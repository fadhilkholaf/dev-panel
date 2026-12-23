import { stripAnsi, type TextRange } from "./ansi";
import type { LogEvent, LogLine } from "./types";

/**
 * One row in the log. Keys are the line's `seq`; a gap sits at `seq + 0.5` of
 * the line before it, so keys are unique, stable and always ascending.
 */
export type LogEntry =
  | { readonly kind: "line"; readonly key: number; readonly line: LogLine }
  | { readonly kind: "gap"; readonly key: number; readonly count: number };

/**
 * A read-only window onto an array that is only ever appended to, so taking
 * one costs nothing and it never changes afterwards.
 */
export class LogRows {
  static readonly EMPTY = new LogRows([], 0, 0, 0);

  constructor(
    private readonly items: readonly LogEntry[],
    private readonly start: number,
    private readonly end: number,
    /** Changes when a snapshot replaced everything. */
    readonly generation: number,
  ) {}

  get length(): number {
    return this.end - this.start;
  }

  at(index: number): LogEntry | undefined {
    return index >= 0 && index < this.length ? this.items[this.start + index] : undefined;
  }

  /** Index of the first row whose key is at least `key`; `length` if none. */
  lowerBound(key: number): number {
    let low = this.start;
    let high = this.end;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.items[middle]!.key < key) low = middle + 1;
      else high = middle;
    }
    return low - this.start;
  }

  /** -1 if there is no such row (any more). */
  indexOfKey(key: number): number {
    const index = this.lowerBound(key);
    return this.at(index)?.key === key ? index : -1;
  }
}

/** Append at the end, drop from the front, both amortised O(1) per row. */
class RowStore {
  private items: LogEntry[] = [];
  private start = 0;

  get length(): number {
    return this.items.length - this.start;
  }

  get first(): LogEntry | undefined {
    return this.items[this.start];
  }

  get last(): LogEntry | undefined {
    return this.length > 0 ? this.items[this.items.length - 1] : undefined;
  }

  push(entry: LogEntry): void {
    this.items.push(entry);
  }

  replaceLast(entry: LogEntry): void {
    // Copy first: views already handed out share the array.
    this.items = this.items.slice(this.start);
    this.start = 0;
    this.items[this.items.length - 1] = entry;
  }

  dropFirst(count: number): void {
    this.start += Math.min(count, this.length);
    // Compacting once a quarter is dead keeps dropped text from piling up
    // while each row is still moved only a few times in its life.
    if (this.start * 4 > this.items.length) {
      this.items = this.items.slice(this.start);
      this.start = 0;
    }
  }

  clear(): void {
    this.items = [];
    this.start = 0;
  }

  view(generation: number): LogRows {
    return new LogRows(this.items, this.start, this.items.length, generation);
  }
}

/** About what Rust keeps per command, so long lines cannot fill the page's memory. */
export const MAX_CHARS = 4 * 1024 * 1024;

const charsIn = (entry: LogEntry) => (entry.kind === "line" ? entry.line.text.length : 0);

export class LogBuffer {
  private readonly store = new RowStore();
  private capacity = Infinity;
  private chars = 0;
  private lastSeq = -1;
  private generation = 0;
  private cached: LogRows | null = null;

  /** The current rows. Returns the same object until something changes. */
  get rows(): LogRows {
    this.cached ??= this.store.view(this.generation);
    return this.cached;
  }

  apply(event: LogEvent): void {
    switch (event.type) {
      case "snapshot":
        this.store.clear();
        this.chars = 0;
        this.capacity = Math.max(1, event.capacity);
        this.lastSeq = -1;
        this.generation += 1;
        this.append(event.lines);
        break;
      case "lines":
        this.appendBatch(event.lines, event.skipped);
        break;
      case "cleared":
        // lastSeq stays: numbering continues after a clear.
        this.store.clear();
        this.chars = 0;
        break;
    }
    this.cached = null;
  }

  private appendBatch(lines: LogLine[], skipped: number): void {
    const newest = lines[lines.length - 1];
    // A batch the snapshot already contained: its gap is covered as well.
    if (newest && newest.seq <= this.lastSeq) return;
    if (skipped > 0) this.addGap(skipped);
    this.append(lines);
  }

  private addGap(count: number): void {
    const last = this.store.last;
    if (last?.kind === "gap") {
      this.store.replaceLast({ ...last, count: last.count + count });
    } else {
      this.store.push({ kind: "gap", key: this.lastSeq + 0.5, count });
    }
  }

  private append(lines: LogLine[]): void {
    for (const line of lines) {
      if (line.seq <= this.lastSeq) continue;
      this.lastSeq = line.seq;
      this.store.push({ kind: "line", key: line.seq, line });
      this.chars += line.text.length;
    }
    let excess = Math.max(0, this.store.length - this.capacity);
    const rows = this.store.view(0);
    for (let i = 0; i < excess || (this.chars > MAX_CHARS && i < rows.length); i += 1) {
      this.chars -= charsIn(rows.at(i)!);
      excess = Math.max(excess, i + 1);
    }
    if (excess > 0) this.store.dropFirst(excess);
  }
}

export function gapText(count: number): string {
  const lines = count === 1 ? "1 line" : `${count.toLocaleString("en-US")} lines`;
  return `${lines} not shown: output was too fast`;
}

/** Plain text of a row, in full, for copying. */
export function entryText(entry: LogEntry): string {
  return entry.kind === "line" ? stripAnsi(entry.line.text) : `[${gapText(entry.count)}]`;
}

/**
 * Lower case with the same length as the input, so that positions found in the
 * result are valid in the original.
 */
export function foldCase(text: string): string {
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;
  let folded = "";
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charAt(i).toLowerCase();
    folded += unit.length === 1 ? unit : text.charAt(i);
  }
  return folded;
}

/** `needle` must already be folded. */
export function findRanges(text: string, needle: string, max: number): TextRange[] {
  const ranges: TextRange[] = [];
  if (needle === "") return ranges;
  const haystack = foldCase(text);
  let from = haystack.indexOf(needle);
  while (from !== -1 && ranges.length < max) {
    ranges.push({ start: from, end: from + needle.length });
    from = haystack.indexOf(needle, from + needle.length);
  }
  return ranges;
}

/**
 * Finds the lines that contain a text and keeps the result up to date: each
 * line is examined once, however often `update` is called.
 */
export class LogSearch {
  private readonly store = new RowStore();
  private scannedKey = -Infinity;
  private generation = -1;

  /** `needle` must already be folded and not empty. */
  constructor(private readonly needle: string) {}

  /**
   * Examines new rows, at most about `maxChars` characters of them so that huge
   * logs do not freeze the window. `done` is false if some are left.
   * Calling it again with the same rows changes nothing.
   */
  update(rows: LogRows, maxChars = 4_000_000): { matches: LogRows; done: boolean } {
    if (rows.generation !== this.generation) {
      // A snapshot can bring back lines that were skipped earlier.
      this.generation = rows.generation;
      this.scannedKey = -Infinity;
      this.store.clear();
    }

    const oldestKey = rows.at(0)?.key ?? Infinity;
    if (this.store.length > 0) {
      this.store.dropFirst(this.store.view(0).lowerBound(oldestKey));
    }

    let index = rows.lowerBound(this.scannedKey);
    if (rows.at(index)?.key === this.scannedKey) index += 1;
    let chars = 0;
    for (; index < rows.length && chars < maxChars; index += 1) {
      const entry = rows.at(index)!;
      this.scannedKey = entry.key;
      if (entry.kind !== "line") continue;
      chars += entry.line.text.length;
      if (foldCase(stripAnsi(entry.line.text)).includes(this.needle)) this.store.push(entry);
    }
    return { matches: this.store.view(this.generation), done: index >= rows.length };
  }
}
