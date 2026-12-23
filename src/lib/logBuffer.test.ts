import { describe, expect, test } from "bun:test";
import {
  entryText,
  findRanges,
  foldCase,
  gapText,
  LogBuffer,
  LogRows,
  LogSearch,
  MAX_CHARS,
} from "./logBuffer";
import type { LogLine } from "./types";

const line = (seq: number, text = `line ${seq}`): LogLine => ({
  seq,
  time: 0,
  stream: "stdout",
  text,
});
const range = (from: number, to: number, text?: (seq: number) => string) =>
  Array.from({ length: to - from + 1 }, (_, i) => line(from + i, text?.(from + i)));

function keys(rows: LogRows): number[] {
  return Array.from({ length: rows.length }, (_, i) => rows.at(i)!.key);
}

function bufferWith(lines: LogLine[], capacity = 5): LogBuffer {
  const buffer = new LogBuffer();
  buffer.apply({ type: "snapshot", lines, capacity });
  return buffer;
}

describe("LogBuffer", () => {
  test("snapshot replaces everything and sets the capacity", () => {
    const buffer = bufferWith(range(1, 3));
    const before = buffer.rows;
    buffer.apply({ type: "snapshot", lines: range(10, 19), capacity: 4 });
    expect(keys(buffer.rows)).toEqual([16, 17, 18, 19]);
    expect(buffer.rows.generation).not.toBe(before.generation);
    expect(keys(before)).toEqual([1, 2, 3]);
  });

  test("appends and drops the oldest rows", () => {
    const buffer = bufferWith(range(1, 3));
    for (let seq = 4; seq <= 40; seq += 1) {
      buffer.apply({ type: "lines", lines: [line(seq)], skipped: 0 });
      expect(keys(buffer.rows)).toEqual(
        range(Math.max(1, seq - 4), seq).map((entry) => entry.seq),
      );
    }
  });

  test("ignores lines it already has", () => {
    const buffer = bufferWith(range(1, 3), 10);
    buffer.apply({ type: "lines", lines: range(2, 5), skipped: 0 });
    expect(keys(buffer.rows)).toEqual([1, 2, 3, 4, 5]);
    buffer.apply({ type: "lines", lines: range(1, 5), skipped: 7 });
    expect(keys(buffer.rows)).toEqual([1, 2, 3, 4, 5]);
  });

  test("skipped lines become a marker before the new lines", () => {
    const buffer = bufferWith(range(1, 2), 10);
    buffer.apply({ type: "lines", lines: range(415, 416), skipped: 412 });
    expect(keys(buffer.rows)).toEqual([1, 2, 2.5, 415, 416]);
    expect(buffer.rows.at(2)).toEqual({ kind: "gap", key: 2.5, count: 412 });
    expect(entryText(buffer.rows.at(2)!)).toBe("[412 lines not shown: output was too fast]");
    expect(gapText(1)).toBe("1 line not shown: output was too fast");
  });

  test("markers in a row are merged without changing earlier views", () => {
    const buffer = bufferWith(range(1, 2), 10);
    buffer.apply({ type: "lines", lines: [], skipped: 3 });
    const before = buffer.rows;
    buffer.apply({ type: "lines", lines: [], skipped: 4 });
    expect(before.at(2)).toEqual({ kind: "gap", key: 2.5, count: 3 });
    expect(buffer.rows.at(2)).toEqual({ kind: "gap", key: 2.5, count: 7 });
    expect(buffer.rows.length).toBe(3);
  });

  test("clear empties the log but keeps the numbering", () => {
    const buffer = bufferWith(range(1, 3));
    const before = buffer.rows;
    buffer.apply({ type: "cleared" });
    expect(buffer.rows.length).toBe(0);
    expect(before.length).toBe(3);
    buffer.apply({ type: "lines", lines: range(2, 4), skipped: 0 });
    expect(keys(buffer.rows)).toEqual([4]);
  });

  test("views never change after they were taken", () => {
    const buffer = bufferWith(range(1, 5));
    const view = buffer.rows;
    buffer.apply({ type: "lines", lines: range(6, 60), skipped: 0 });
    expect(keys(view)).toEqual([1, 2, 3, 4, 5]);
    expect(view.at(5)).toBeUndefined();
    expect(view.at(-1)).toBeUndefined();
  });

  test("the same view is returned until something changes", () => {
    const buffer = bufferWith(range(1, 5));
    expect(buffer.rows).toBe(buffer.rows);
  });

  test("finds rows by key", () => {
    const buffer = bufferWith(range(1, 20), 10);
    expect(buffer.rows.indexOfKey(11)).toBe(0);
    expect(buffer.rows.indexOfKey(20)).toBe(9);
    expect(buffer.rows.indexOfKey(3)).toBe(-1);
    expect(buffer.rows.indexOfKey(11.5)).toBe(-1);
    expect(buffer.rows.lowerBound(0)).toBe(0);
    expect(buffer.rows.lowerBound(12.5)).toBe(2);
    expect(buffer.rows.lowerBound(99)).toBe(10);
  });

  test("appending single lines to a large buffer is cheap", () => {
    const buffer = bufferWith(range(1, 50_000), 50_000);
    const start = performance.now();
    for (let seq = 50_001; seq <= 250_000; seq += 1) {
      buffer.apply({ type: "lines", lines: [line(seq)], skipped: 0 });
      void buffer.rows;
    }
    // Copying the buffer for every line would take minutes.
    expect(performance.now() - start).toBeLessThan(2000);
    expect(buffer.rows.length).toBe(50_000);
  });
});

describe("findRanges and foldCase", () => {
  test("ignores case and treats the text literally", () => {
    expect(findRanges("Error: ERROR", "error", 10)).toEqual([
      { start: 0, end: 5 },
      { start: 7, end: 12 },
    ]);
    expect(findRanges("a.b.*", ".*", 10)).toEqual([{ start: 3, end: 5 }]);
    expect(findRanges("aaaa", "a", 2)).toHaveLength(2);
    expect(findRanges("abc", "", 10)).toEqual([]);
  });

  test("folding never changes the length", () => {
    // "İ" becomes two characters when lowercased.
    expect("İ".toLowerCase().length).toBe(2);
    expect(foldCase("İX")).toBe("İx");
    expect(findRanges("İİ Warn", "warn", 10)).toEqual([{ start: 3, end: 7 }]);
  });
});

describe("LogSearch", () => {
  const evenIsError = (seq: number) => (seq % 2 === 0 ? `\x1b[31mER\x1b[1mROR\x1b[0m ${seq}` : "ok");

  test("finds matches across colour changes and follows new and dropped rows", () => {
    const buffer = bufferWith(range(1, 6, evenIsError), 6);
    const search = new LogSearch("error");
    expect(keys(search.update(buffer.rows).matches)).toEqual([2, 4, 6]);
    buffer.apply({ type: "lines", lines: range(7, 9, evenIsError), skipped: 5 });
    expect(keys(buffer.rows)).toEqual([5, 6, 6.5, 7, 8, 9]);
    const { matches, done } = search.update(buffer.rows);
    expect(done).toBe(true);
    expect(keys(matches)).toEqual([6, 8]);
    // Repeating it changes nothing.
    expect(keys(search.update(buffer.rows).matches)).toEqual([6, 8]);
  });

  test("starts over after a snapshot, which may contain lines skipped before", () => {
    const buffer = bufferWith(range(1, 2, evenIsError), 10);
    const search = new LogSearch("error");
    search.update(buffer.rows);
    buffer.apply({ type: "lines", lines: range(5, 6, evenIsError), skipped: 2 });
    expect(keys(search.update(buffer.rows).matches)).toEqual([2, 6]);
    buffer.apply({ type: "snapshot", lines: range(1, 6, evenIsError), capacity: 10 });
    expect(keys(search.update(buffer.rows).matches)).toEqual([2, 4, 6]);
  });

  test("is empty after a clear", () => {
    const buffer = bufferWith(range(1, 6, evenIsError), 6);
    const search = new LogSearch("error");
    search.update(buffer.rows);
    buffer.apply({ type: "cleared" });
    expect(search.update(buffer.rows).matches.length).toBe(0);
    buffer.apply({ type: "lines", lines: range(7, 8, evenIsError), skipped: 0 });
    expect(keys(search.update(buffer.rows).matches)).toEqual([8]);
  });

  test("large logs are searched in slices", () => {
    const rows = bufferWith(range(1, 100, () => "0123456789"), 100).rows;
    const search = new LogSearch("9");
    const first = search.update(rows, 250);
    expect(first.done).toBe(false);
    expect(first.matches.length).toBe(25);
    let result = first;
    while (!result.done) result = search.update(rows, 250);
    expect(result.matches.length).toBe(100);
    expect(first.matches.length).toBe(25);
  });
});

test("long lines are limited by size, not only by count", () => {
  const buffer = new LogBuffer();
  const long = "x".repeat(16 * 1024);
  buffer.apply({ type: "snapshot", lines: [], capacity: 5000 });
  for (let from = 1; from <= 1000; from += 100) {
    buffer.apply({ type: "lines", lines: range(from, from + 99, () => long), skipped: 0 });
  }
  expect(buffer.rows.length).toBe(MAX_CHARS / long.length);
  expect(buffer.rows.at(buffer.rows.length - 1)?.key).toBe(1000);
  buffer.apply({ type: "cleared" });
  buffer.apply({ type: "lines", lines: range(1001, 1002), skipped: 0 });
  expect(buffer.rows.length).toBe(2);
});
