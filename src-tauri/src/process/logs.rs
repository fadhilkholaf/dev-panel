//! A bounded log per command, and the batching that feeds the UI.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::sync::watch;
use tokio::time::{timeout_at, Instant};

use crate::model::{now_ms, LogEvent, LogLine, LogStream};

pub const MAX_LINES: usize = 5_000;
pub const MAX_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_LINE_BYTES: usize = 16 * 1024;
/// How long to collect output before sending it to the UI in one message.
const BATCH_DELAY: Duration = Duration::from_millis(80);
/// Keeps one message small. The rest of a burst follows in the next batches.
const MAX_BATCH: usize = 1_000;
/// Text without a line ending, such as a prompt, is shown after this long.
const PARTIAL_LINE_DELAY: Duration = Duration::from_secs(1);

pub struct LogBuffer {
    lines: VecDeque<LogLine>,
    bytes: usize,
    next_seq: u64,
    clears: u64,
    max_lines: usize,
    max_bytes: usize,
}

impl LogBuffer {
    pub fn new(max_lines: usize, max_bytes: usize) -> Self {
        Self { lines: VecDeque::new(), bytes: 0, next_seq: 1, clears: 0, max_lines, max_bytes }
    }

    pub fn push(&mut self, stream: LogStream, text: String) {
        self.bytes += text.len();
        self.lines.push_back(LogLine { seq: self.next_seq, time: now_ms(), stream, text });
        self.next_seq += 1;
        while self.lines.len() > self.max_lines || self.bytes > self.max_bytes {
            let Some(oldest) = self.lines.pop_front() else { break };
            self.bytes -= oldest.text.len();
        }
    }

    pub fn clear(&mut self) {
        self.lines = VecDeque::new();
        self.bytes = 0;
        self.clears += 1;
    }

    pub fn lines(&self) -> impl ExactSizeIterator<Item = &LogLine> {
        self.lines.iter()
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }
}

/// Where a subscriber has got to.
#[derive(Clone, Copy)]
struct Cursor {
    next_seq: u64,
    clears: u64,
}

pub struct CommandLog {
    buffer: Mutex<LogBuffer>,
    changed: watch::Sender<()>,
    closed: AtomicBool,
}

impl Default for CommandLog {
    fn default() -> Self {
        Self::with_limits(MAX_LINES, MAX_BYTES)
    }
}

impl CommandLog {
    pub fn with_limits(max_lines: usize, max_bytes: usize) -> Self {
        Self { buffer: Mutex::new(LogBuffer::new(max_lines, max_bytes)), changed: watch::Sender::new(()), closed: AtomicBool::new(false) }
    }

    fn buffer(&self) -> MutexGuard<'_, LogBuffer> {
        self.buffer.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn push(&self, stream: LogStream, lines: Vec<String>) {
        if lines.is_empty() {
            return;
        }
        {
            let mut buffer = self.buffer();
            for line in lines {
                buffer.push(stream, line);
            }
        }
        self.changed.send_replace(());
    }

    pub fn system(&self, text: impl Into<String>) {
        self.push(LogStream::System, vec![text.into()]);
    }

    pub fn clear(&self) {
        self.buffer().clear();
        self.changed.send_replace(());
    }

    /// Nothing more will be logged. Streams end once they have sent everything.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.changed.send_replace(());
    }

    pub fn lines(&self) -> Vec<LogLine> {
        self.buffer().lines().cloned().collect()
    }

    fn snapshot(&self) -> (LogEvent, Cursor) {
        let buffer = self.buffer();
        let event =
            LogEvent::Snapshot { lines: buffer.lines().cloned().collect(), capacity: buffer.max_lines };
        (event, Cursor { next_seq: buffer.next_seq, clears: buffer.clears })
    }

    /// What a subscriber has not seen yet, at most one batch, and whether there
    /// is more. Lines count as skipped only once the buffer has dropped them.
    fn since(&self, cursor: &mut Cursor) -> (Vec<LogEvent>, bool) {
        let buffer = self.buffer();
        let mut events = Vec::new();
        let oldest = buffer.lines.front().map_or(buffer.next_seq, |line| line.seq);
        if buffer.clears != cursor.clears {
            events.push(LogEvent::Cleared);
            cursor.clears = buffer.clears;
            // Lines from before the clear were removed on purpose, not skipped.
            cursor.next_seq = cursor.next_seq.max(oldest);
        }
        let skipped = oldest.saturating_sub(cursor.next_seq);
        cursor.next_seq += skipped;
        let from = (cursor.next_seq - oldest) as usize;
        let to = buffer.lines.len().min(from + MAX_BATCH);
        if to > from || skipped > 0 {
            events.push(LogEvent::Lines { lines: buffer.lines.range(from..to).cloned().collect(), skipped });
            cursor.next_seq += (to - from) as u64;
        }
        (events, cursor.next_seq < buffer.next_seq)
    }

    /// Sends a snapshot and then batches of new lines, until `send` returns
    /// false, the log is closed or the task is aborted. Sleeps completely while nothing is logged.
    pub async fn stream(self: Arc<Self>, send: impl Fn(LogEvent) -> bool) {
        let mut changed = self.changed.subscribe();
        let (snapshot, mut cursor) = self.snapshot();
        if !send(snapshot) {
            return;
        }
        let mut more = self.closed.load(Ordering::SeqCst);
        while more || changed.changed().await.is_ok() {
            tokio::time::sleep(BATCH_DELAY).await;
            changed.borrow_and_update();
            // Read first: everything logged before `close` is then in this batch.
            let closed = self.closed.load(Ordering::SeqCst);
            let (events, remaining) = self.since(&mut cursor);
            more = remaining;
            for event in events {
                if !send(event) {
                    return;
                }
            }
            if closed && !more {
                return;
            }
        }
    }
}

/// Turns raw output into lines.
#[derive(Default)]
struct LineAssembler {
    pending: Vec<u8>,
    /// A carriage return was seen; whether it ends or overwrites the line
    /// depends on the next byte.
    carriage_return: bool,
    /// The start of this line was already shown, so its ending adds nothing.
    shown_early: bool,
}

impl LineAssembler {
    fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        let mut lines = Vec::new();
        for &byte in bytes {
            match byte {
                b'\n' if self.shown_early && self.pending.is_empty() => {
                    self.shown_early = false;
                    self.carriage_return = false;
                }
                b'\n' => lines.push(self.take()),
                b'\r' => self.carriage_return = true,
                _ => {
                    if self.carriage_return {
                        // Progress bars redraw one line this way. Keep only the latest.
                        self.pending.clear();
                        self.carriage_return = false;
                    }
                    if self.pending.len() >= MAX_LINE_BYTES && !is_utf8_continuation(byte) {
                        lines.push(self.take());
                    }
                    self.pending.push(byte);
                }
            }
        }
        lines
    }

    fn take(&mut self) -> String {
        self.carriage_return = false;
        self.shown_early = false;
        let line = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending.clear();
        line
    }

    fn flush(&mut self) -> Vec<String> {
        if self.pending.is_empty() {
            return Vec::new();
        }
        let line = self.take();
        self.shown_early = true;
        vec![line]
    }
}

fn is_utf8_continuation(byte: u8) -> bool {
    byte & 0b1100_0000 == 0b1000_0000
}

/// Copies a pipe into the log until it closes.
pub async fn capture(mut pipe: impl AsyncRead + Unpin, stream: LogStream, log: Arc<CommandLog>) {
    let mut chunk = vec![0; 16 * 1024];
    let mut assembler = LineAssembler::default();
    // When unfinished text is due to be shown. Counted from when the line began,
    // so that a progress display that never pauses still appears.
    let mut due: Option<Instant> = None;
    loop {
        let read = pipe.read(&mut chunk);
        let result = match due {
            None => Some(read.await),
            Some(at) => timeout_at(at, read).await.ok(),
        };
        match result {
            Some(Ok(0) | Err(_)) => break,
            Some(Ok(n)) => {
                let lines = assembler.push(&chunk[..n]);
                if !lines.is_empty() || assembler.pending.is_empty() {
                    due = None;
                }
                log.push(stream, lines);
            }
            None => {}
        }
        if due.is_some_and(|at| at <= Instant::now()) {
            log.push(stream, assembler.flush());
            due = None;
        } else if !assembler.pending.is_empty() {
            due = due.or_else(|| Some(Instant::now() + PARTIAL_LINE_DELAY));
        }
    }
    log.push(stream, assembler.flush());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(log: &CommandLog) -> Vec<String> {
        log.lines().into_iter().map(|line| line.text).collect()
    }

    #[test]
    fn keeps_only_the_newest_lines() {
        let mut buffer = LogBuffer::new(3, 1_000);
        for i in 1..=10 {
            buffer.push(LogStream::Stdout, format!("line {i}"));
        }
        let kept: Vec<_> = buffer.lines().map(|l| (l.seq, l.text.as_str())).collect();
        assert_eq!(kept, [(8, "line 8"), (9, "line 9"), (10, "line 10")]);
    }

    #[test]
    fn keeps_within_the_byte_limit() {
        let mut buffer = LogBuffer::new(1_000, 100);
        for _ in 0..50 {
            buffer.push(LogStream::Stdout, "x".repeat(30));
        }
        assert_eq!(buffer.lines().len(), 3);
        assert_eq!(buffer.bytes(), 90);
    }

    #[test]
    fn clearing_empties_the_buffer_but_keeps_counting() {
        let mut buffer = LogBuffer::new(10, 100);
        buffer.push(LogStream::Stdout, "a".into());
        buffer.clear();
        assert_eq!((buffer.lines().len(), buffer.bytes()), (0, 0));
        buffer.push(LogStream::Stdout, "b".into());
        assert_eq!(buffer.lines().next().unwrap().seq, 2);
    }

    #[test]
    fn assembles_lines_across_chunks() {
        let mut lines = LineAssembler::default();
        assert_eq!(lines.push(b"one\r\ntw"), ["one"]);
        assert_eq!(lines.push(b"o\n\nthree\r"), ["two", ""]);
        assert_eq!(lines.push(b"\nfour"), ["three"]);
        assert_eq!(lines.flush(), ["four"]);
        assert!(lines.flush().is_empty());
    }

    #[test]
    fn carriage_return_overwrites_like_a_terminal() {
        let mut lines = LineAssembler::default();
        assert_eq!(lines.push(b"10%\r50%\r100%\n"), ["100%"]);
    }

    #[test]
    fn splits_endless_lines_without_breaking_characters() {
        let mut lines = LineAssembler::default();
        let input = "\u{e9}".repeat(MAX_LINE_BYTES);
        let mut out = lines.push(input.as_bytes());
        out.extend(lines.flush());
        assert_eq!(out.concat(), input);
        assert!(out.iter().all(|line| line.len() <= MAX_LINE_BYTES + 3));
    }

    #[test]
    fn invalid_utf8_is_replaced_not_dropped() {
        assert_eq!(LineAssembler::default().push(b"a\xffb\n"), ["a\u{fffd}b"]);
    }

    #[tokio::test(start_paused = true)]
    async fn shows_a_prompt_that_has_no_line_ending() {
        let (mut writer, reader) = tokio::io::duplex(64);
        let log = Arc::new(CommandLog::default());
        let task = tokio::spawn(capture(reader, LogStream::Stdout, log.clone()));
        tokio::io::AsyncWriteExt::write_all(&mut writer, b"Continue? ").await.unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(texts(&log), ["Continue? "]);
        tokio::io::AsyncWriteExt::write_all(&mut writer, b"\r\nyes\n").await.unwrap();
        drop(writer);
        task.await.unwrap();
        assert_eq!(texts(&log), ["Continue? ", "yes"]);
    }

    fn collect(log: &Arc<CommandLog>) -> (Arc<Mutex<Vec<LogEvent>>>, tokio::task::JoinHandle<()>) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = events.clone();
        let task = tokio::spawn(log.clone().stream(move |event| {
            sink.lock().unwrap().push(event);
            true
        }));
        (events, task)
    }

    fn batches(events: &[LogEvent]) -> Vec<(usize, u64)> {
        events
            .iter()
            .filter_map(|event| match event {
                LogEvent::Lines { lines, skipped } => Some((lines.len(), *skipped)),
                _ => None,
            })
            .collect()
    }

    #[tokio::test(start_paused = true)]
    async fn a_burst_that_fits_the_buffer_arrives_completely_in_batches() {
        let log = Arc::new(CommandLog::default());
        log.system("before");
        let (events, task) = collect(&log);
        tokio::time::sleep(Duration::from_millis(1)).await;
        for i in 0..2_500 {
            log.push(LogStream::Stdout, vec![i.to_string()]);
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
        task.abort();
        let events = events.lock().unwrap();
        assert!(matches!(&events[0], LogEvent::Snapshot { lines, .. } if lines.len() == 1));
        assert_eq!(batches(&events), [(1_000, 0), (1_000, 0), (500, 0)]);
    }

    #[tokio::test(start_paused = true)]
    async fn lines_the_buffer_dropped_are_reported_as_skipped() {
        let log = Arc::new(CommandLog::with_limits(100, MAX_BYTES));
        let (events, task) = collect(&log);
        tokio::time::sleep(Duration::from_millis(1)).await;
        log.push(LogStream::Stdout, (0..250).map(|i| i.to_string()).collect());
        tokio::time::sleep(Duration::from_secs(1)).await;
        task.abort();
        assert_eq!(batches(&events.lock().unwrap()), [(100, 150)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_progress_display_that_never_pauses_is_still_shown() {
        let (mut writer, reader) = tokio::io::duplex(64);
        let log = Arc::new(CommandLog::default());
        tokio::spawn(capture(reader, LogStream::Stdout, log.clone()));
        for i in 0..20 {
            tokio::io::AsyncWriteExt::write_all(&mut writer, format!("\r{i}%").as_bytes()).await.unwrap();
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let shown = texts(&log).len();
        assert!((4..=6).contains(&shown), "about once a second, got {shown}");
    }

    #[tokio::test(start_paused = true)]
    async fn clearing_reaches_subscribers_and_is_not_counted_as_skipped() {
        let log = Arc::new(CommandLog::default());
        let (events, task) = collect(&log);
        tokio::time::sleep(Duration::from_millis(1)).await;
        log.system("lost");
        log.clear();
        log.system("kept");
        tokio::time::sleep(Duration::from_secs(1)).await;
        task.abort();
        let events = events.lock().unwrap();
        assert!(matches!(events[1], LogEvent::Cleared));
        assert!(matches!(&events[2], LogEvent::Lines { lines, skipped: 0 } if lines.len() == 1));
    }
}
