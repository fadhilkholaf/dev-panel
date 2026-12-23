import { memo, type CSSProperties, type ReactElement } from "react";
import {
  highlightSegments,
  limitSegments,
  parseAnsi,
  type AnsiStyle,
  type HighlightedSegment,
  type ParsedLine,
} from "../lib/ansi";
import { entryText, findRanges, gapText, type LogEntry, type LogRows } from "../lib/logBuffer";
import type { LogLine } from "../lib/types";

const MAX_HIGHLIGHTS_PER_ROW = 500;

export interface LogRowProps {
  entry: LogEntry;
  showTime: boolean;
  /** Characters to show before the line is cut. */
  limit: number;
  /** Case-folded search text, or empty. */
  needle: string;
  /** This row is the current search match. */
  current: boolean;
}

export const LogRow = memo(function LogRow(props: LogRowProps): ReactElement {
  const { entry, showTime } = props;
  if (entry.kind === "gap") {
    return (
      <div className="log-row log-row-gap">
        <span className="log-gutter" />
        <span className="log-text">{gapText(entry.count)}</span>
      </div>
    );
  }
  const { stream, time } = entry.line;
  return (
    <div className={`log-row log-row-${stream}${props.current ? " log-row-current" : ""}`}>
      <span className="log-gutter" title={STREAM_TITLES[stream]}>
        {stream !== "stdout" && (
          <>
            <span className="log-mark" aria-hidden="true" />
            <span className="log-sr">{stream === "stderr" ? "stderr:" : "App message:"}</span>
          </>
        )}
      </span>
      {showTime && <span className="log-time">{formatTime(time)}</span>}
      <LineText {...props} line={entry.line} />
    </div>
  );
});

const STREAM_TITLES = {
  stdout: undefined,
  stderr: "Written to stderr. Many tools use it for normal messages.",
  system: "Message from this app",
};

function LineText({ line, limit, needle }: LogRowProps & { line: LogLine }): ReactElement {
  const { parsed, length } = parseCached(line);
  const segments = length > limit ? limitSegments(parsed.segments, limit) : parsed.segments;
  const shown = segments.map((segment) => segment.text).join("");
  const hidden = length - shown.length;
  const pieces = highlightSegments(
    segments,
    needle === "" ? [] : findRanges(shown, needle, MAX_HIGHLIGHTS_PER_ROW),
  );
  return (
    <>
      <span className="log-text">
        {pieces.map((piece, index) => (
          <Piece key={index} {...piece} />
        ))}
      </span>
      {hidden > 0 && (
        <span className="log-cut" title="Copy includes the full line.">
          {`… ${hidden.toLocaleString("en-US")} more characters`}
        </span>
      )}
    </>
  );
}

function Piece({ text, style, match }: HighlightedSegment): ReactElement {
  const content = match ? <mark className="log-match">{text}</mark> : text;
  const look = pieceLook(style);
  if (look === null) return <>{content}</>;
  return (
    <span className={look.className} style={look.style}>
      {content}
    </span>
  );
}

function pieceLook(style: AnsiStyle): { className: string; style?: CSSProperties } | null {
  const { fg, bg } = style;
  const classes = ["ansi"];
  const custom: Record<string, string> = {};
  if (typeof fg === "number") classes.push(`ansi-fg-${fg}`);
  if (typeof fg === "string") custom["--ansi-fg"] = fg;
  if (typeof bg === "number") classes.push(`ansi-bg-${bg}`);
  if (typeof bg === "string") custom["--ansi-bg"] = bg;
  if (style.bold) classes.push("ansi-bold");
  if (style.dim) classes.push("ansi-dim");
  if (style.italic) classes.push("ansi-italic");
  if (style.underline) classes.push("ansi-underline");
  if (style.strike) classes.push("ansi-strike");
  if (style.inverse) classes.push("ansi-inverse");

  // Palette colours are only tuned for our own backgrounds. On a background
  // the program chose itself, use whichever of black and white can be read.
  const [front, back] = style.inverse ? [bg, fg] : [fg, bg];
  if (typeof back === "string" && typeof front !== "string") custom.color = readableOn(back);

  const hasCustom = Object.keys(custom).length > 0;
  if (classes.length === 1 && !hasCustom) return null;
  return { className: classes.join(" "), style: hasCustom ? (custom as CSSProperties) : undefined };
}

function readableOn(rgb: string): string {
  const [r = 0, g = 0, b = 0] = (rgb.match(/\d+/g) ?? []).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  // 0.179 is the luminance at which black and white have equal contrast.
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "black" : "white";
}

// Rows unmount while scrolling; parsing the same line again would be waste.
const parsedLines = new WeakMap<LogLine, { parsed: ParsedLine; length: number }>();

function parseCached(line: LogLine): { parsed: ParsedLine; length: number } {
  let result = parsedLines.get(line);
  if (!result) {
    const parsed = parseAnsi(line.text);
    const length = parsed.segments.reduce((total, segment) => total + segment.text.length, 0);
    result = { parsed, length };
    parsedLines.set(line, result);
  }
  return result;
}

function formatTime(time: number): string {
  const date = new Date(time);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  const clock = [date.getHours(), date.getMinutes(), date.getSeconds()].map((n) => pad(n));
  return `${clock.join(":")}.${pad(date.getMilliseconds(), 3)}`;
}

/** Offsets count characters of the visible text; Infinity = to the end of the line. */
export interface LogSelection {
  startKey: number;
  startOffset: number;
  endKey: number;
  endOffset: number;
}

/** The part of the page selection that lies in rows (elements with data-key) under `root`. */
export function readLogSelection(root: HTMLElement): LogSelection | null {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(root)) return null;
  const texts = [...root.querySelectorAll<HTMLElement>("[data-key] .log-text")].filter((text) =>
    range.intersectsNode(text),
  );
  const first = texts[0];
  const last = texts[texts.length - 1];
  if (!first || !last) return null;

  // Reaches past the rows on both sides: Ctrl+A. Most rows are not on screen,
  // so the first and last ones here are not the real ends.
  if (!inRow(range.startContainer) && !inRow(range.endContainer)) {
    return { startKey: -Infinity, startOffset: 0, endKey: Infinity, endOffset: Infinity };
  }

  const endOffset = offsetIn(last, range.endContainer, range.endOffset);
  return {
    startKey: rowKey(first),
    startOffset: offsetIn(first, range.startContainer, range.startOffset) ?? 0,
    endKey: rowKey(last),
    endOffset:
      endOffset === null || endOffset >= (last.textContent?.length ?? 0) ? Infinity : endOffset,
  };
}

function inRow(node: Node): boolean {
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest("[data-key]") != null;
}

/** Rows between the ends may not be on screen, so the text comes from the data. */
export function selectedText(rows: LogRows, selection: LogSelection): string {
  const lines: string[] = [];
  for (let i = rows.lowerBound(selection.startKey); i < rows.length; i += 1) {
    const entry = rows.at(i)!;
    if (entry.key > selection.endKey) break;
    let text = entryText(entry);
    if (entry.kind === "line") {
      if (entry.key === selection.endKey) text = text.slice(0, selection.endOffset);
      if (entry.key === selection.startKey) text = text.slice(selection.startOffset);
    }
    lines.push(text);
  }
  return lines.join("\n");
}

function rowKey(text: HTMLElement): number {
  return Number(text.closest<HTMLElement>("[data-key]")?.dataset.key);
}

function offsetIn(text: HTMLElement, container: Node, offset: number): number | null {
  if (!text.contains(container)) return null;
  const before = document.createRange();
  before.setStart(text, 0);
  before.setEnd(container, offset);
  return before.toString().length;
}
