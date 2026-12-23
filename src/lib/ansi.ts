// Turns one line of untrusted terminal output into styled text segments.
// Hand-written scanner: every character is looked at a constant number of
// times, so a hostile line cannot make it slow.

/** 0-15 = theme palette, string = a CSS colour built from validated numbers. */
export type AnsiColor = number | string;

export interface AnsiStyle {
  readonly fg: AnsiColor | null;
  readonly bg: AnsiColor | null;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strike: boolean;
  readonly inverse: boolean;
}

export interface AnsiSegment {
  text: string;
  style: AnsiStyle;
}

export interface ParsedLine {
  segments: AnsiSegment[];
}

export interface TextRange {
  start: number;
  end: number;
}

export interface HighlightedSegment extends AnsiSegment {
  match: boolean;
}

export const MAX_SEGMENTS = 500;

export const PLAIN_STYLE: AnsiStyle = Object.freeze({
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  strike: false,
  inverse: false,
});

// Control characters except tab, plus the bidirectional overrides and isolates
// that could make text read differently from what it contains.
// eslint-disable-next-line no-control-regex
const NEEDS_SCAN = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export function parseAnsi(text: string): ParsedLine {
  if (text === "") return { segments: [] };
  if (!NEEDS_SCAN.test(text)) return { segments: [{ text, style: PLAIN_STYLE }] };

  const segments: AnsiSegment[] = [];
  let style = PLAIN_STYLE;
  scan(
    text,
    (part) => {
      const last = segments[segments.length - 1];
      if (last && (segments.length === MAX_SEGMENTS || sameStyle(last.style, style))) {
        last.text += part;
      } else {
        // The last allowed segment collects the rest of the line unstyled.
        const full = segments.length === MAX_SEGMENTS - 1;
        segments.push({ text: part, style: full ? PLAIN_STYLE : style });
      }
    },
    (params) => {
      style = applySgr(style, params);
    },
  );
  return { segments };
}

/** The visible text only: no escapes, control characters or bidi overrides. */
export function stripAnsi(text: string): string {
  if (!NEEDS_SCAN.test(text)) return text;
  let plain = "";
  scan(
    text,
    (part) => {
      plain += part;
    },
    () => {},
  );
  return plain;
}

/** Shortens to at most `limit` characters, without splitting a surrogate pair. */
export function limitSegments(segments: AnsiSegment[], limit: number): AnsiSegment[] {
  const kept: AnsiSegment[] = [];
  let room = limit;
  for (const segment of segments) {
    if (segment.text.length <= room) {
      kept.push(segment);
      room -= segment.text.length;
      continue;
    }
    if (room > 0 && isHighSurrogate(segment.text.charCodeAt(room - 1))) room -= 1;
    if (room > 0) kept.push({ text: segment.text.slice(0, room), style: segment.style });
    break;
  }
  return kept;
}

/** Splits segments at the range edges. Ranges must be sorted and not overlap. */
export function highlightSegments(
  segments: AnsiSegment[],
  ranges: readonly TextRange[],
): HighlightedSegment[] {
  const out: HighlightedSegment[] = [];
  let offset = 0;
  let next = 0;
  for (const { text, style } of segments) {
    let from = 0;
    while (from < text.length) {
      const at = offset + from;
      while (next < ranges.length && ranges[next]!.end <= at) next += 1;
      const range = ranges[next];
      const match = range !== undefined && range.start <= at;
      const edge = range === undefined ? Infinity : match ? range.end : range.start;
      const to = Math.min(text.length, edge - offset);
      out.push({ text: text.slice(from, to), style, match });
      from = to;
    }
    offset += text.length;
  }
  return out;
}

const ESC = 0x1b;
const BEL = 0x07;
const ST = 0x9c;

function scan(
  text: string,
  onText: (part: string) => void,
  onSgr: (params: string) => void,
): void {
  const length = text.length;
  let runStart = 0;
  let i = 0;
  while (i < length) {
    const code = text.charCodeAt(i);
    if (!isDropped(code)) {
      i += 1;
      continue;
    }
    if (i > runStart) onText(text.slice(runStart, i));

    // Two-character introducers and their single-character C1 forms.
    let kind = code;
    let body = i + 1;
    if (code === ESC && body < length) {
      const second = text.charCodeAt(body);
      if (second >= 0x40 && second <= 0x5f) {
        kind = second + 0x40;
        body += 1;
      }
    }

    if (kind === 0x9b) {
      i = scanCsi(text, body, onSgr);
    } else if (
      kind === 0x9d || // OSC
      kind === 0x90 || // DCS
      kind === 0x98 || // SOS
      kind === 0x9e || // PM
      kind === 0x9f // APC
    ) {
      i = skipControlString(text, body);
    } else if (kind === ESC) {
      i = skipShortEscape(text, body);
    } else {
      i = body;
    }
    runStart = i;
  }
  if (length > runStart) onText(text.slice(runStart));
}

/** Returns the index after the sequence. A cut-off sequence is dropped. */
function scanCsi(text: string, start: number, onSgr: (params: string) => void): number {
  let i = start;
  let plainParams = true;
  for (; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0x30 && code <= 0x3f) {
      if (code >= 0x3c) plainParams = false;
      continue;
    }
    if (code >= 0x40 && code <= 0x7e) {
      // "m" with a private prefix or intermediate byte is not a colour change.
      if (code === 0x6d && plainParams) onSgr(text.slice(start, i));
      return i + 1;
    }
    // Not part of a valid sequence: stop here and let the caller look at it.
    if (code < 0x20 || code > 0x2f) return i;
    plainParams = false;
  }
  return i;
}

/** OSC, DCS and friends: everything up to BEL or ST. Hyperlink targets go here. */
function skipControlString(text: string, start: number): number {
  for (let i = start; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === BEL || code === ST) return i + 1;
    if (code === ESC) {
      // ESC \ ends the string; any other escape cancels it and starts anew.
      return text.charCodeAt(i + 1) === 0x5c ? i + 2 : i;
    }
    if (code === 0x18 || code === 0x1a) return i + 1;
  }
  return text.length;
}

/** E.g. ESC ( B (character set) and ESC 7 (save cursor). */
function skipShortEscape(text: string, start: number): number {
  let i = start;
  while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i += 1;
  if (i >= text.length) return i;
  const code = text.charCodeAt(i);
  return code >= 0x30 && code <= 0x7e ? i + 1 : i;
}

function isDropped(code: number): boolean {
  if (code < 0x20) return code !== 0x09;
  if (code < 0x7f) return false;
  if (code <= 0x9f) return true;
  return (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

type MutableStyle = { -readonly [K in keyof AnsiStyle]: AnsiStyle[K] };

function applySgr(current: AnsiStyle, params: string): AnsiStyle {
  if (params === "" || params === "0") return PLAIN_STYLE;
  const style: MutableStyle = { ...current };
  const groups = params.split(";");
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i]!;
    const sub = group.includes(":") ? group.split(":") : null;
    const code = toNumber(sub ? sub[0]! : group);

    if (code === 38 || code === 48 || code === 58) {
      let color: AnsiColor | null;
      if (sub) {
        color = colonColor(sub);
      } else {
        const mode = toNumber(groups[i + 1] ?? "?");
        const used = mode === 5 ? 1 : mode === 2 ? 3 : -1;
        // Incomplete: the remaining numbers have no reliable meaning.
        if (used < 0 || i + 1 + used >= groups.length) return style;
        const values = groups.slice(i + 2, i + 2 + used).map(toNumber);
        color = mode === 5 ? indexedColor(values[0]!) : rgbColor(values);
        i += 1 + used;
      }
      if (color !== null && code === 38) style.fg = color;
      if (color !== null && code === 48) style.bg = color;
      continue;
    }

    // 4:0 to 4:5 choose an underline shape; other codes have no sub-parameters.
    if (sub) {
      if (code === 4) style.underline = toNumber(sub[1]!) !== 0;
      continue;
    }

    if (code === 0) Object.assign(style, PLAIN_STYLE);
    else if (code === 1) style.bold = true;
    else if (code === 2) style.dim = true;
    else if (code === 3) style.italic = true;
    else if (code === 4 || code === 21) style.underline = true;
    else if (code === 7) style.inverse = true;
    else if (code === 9) style.strike = true;
    else if (code === 22) style.bold = style.dim = false;
    else if (code === 23) style.italic = false;
    else if (code === 24) style.underline = false;
    else if (code === 27) style.inverse = false;
    else if (code === 29) style.strike = false;
    else if (code >= 30 && code <= 37) style.fg = code - 30;
    else if (code === 39) style.fg = null;
    else if (code >= 40 && code <= 47) style.bg = code - 40;
    else if (code === 49) style.bg = null;
    else if (code >= 90 && code <= 97) style.fg = code - 90 + 8;
    else if (code >= 100 && code <= 107) style.bg = code - 100 + 8;
  }
  return style;
}

/** Empty counts as 0, like a terminal does. Anything that is not a number is -1. */
function toNumber(value: string): number {
  if (value === "") return 0;
  if (value.length > 4) return -1;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : -1;
}

/** 38:5:n, 38:2:r:g:b, or 38:2:colourspace:r:g:b. */
function colonColor(sub: string[]): AnsiColor | null {
  const mode = toNumber(sub[1]!);
  if (mode === 5 && sub.length >= 3) return indexedColor(toNumber(sub[2]!));
  if (mode === 2 && sub.length === 5) return rgbColor(sub.slice(2, 5).map(toNumber));
  if (mode === 2 && sub.length >= 6) return rgbColor(sub.slice(3, 6).map(toNumber));
  return null;
}

function indexedColor(index: number): AnsiColor | null {
  if (index < 0 || index > 255) return null;
  if (index < 16) return index;
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return rgbColor([level, level, level]);
  }
  const cube = index - 16;
  return rgbColor(
    [Math.floor(cube / 36), Math.floor(cube / 6) % 6, cube % 6].map((step) =>
      step === 0 ? 0 : 55 + step * 40,
    ),
  );
}

function rgbColor(values: number[]): string | null {
  if (values.some((value) => value < 0 || value > 255)) return null;
  return `rgb(${values.join(" ")})`;
}

function sameStyle(a: AnsiStyle, b: AnsiStyle): boolean {
  return (
    a === b ||
    (a.fg === b.fg &&
      a.bg === b.bg &&
      a.bold === b.bold &&
      a.dim === b.dim &&
      a.italic === b.italic &&
      a.underline === b.underline &&
      a.strike === b.strike &&
      a.inverse === b.inverse)
  );
}
