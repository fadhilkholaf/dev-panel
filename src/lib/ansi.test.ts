import { describe, expect, test } from "bun:test";
import {
  highlightSegments,
  limitSegments,
  MAX_SEGMENTS,
  parseAnsi,
  PLAIN_STYLE,
  stripAnsi,
  type AnsiStyle,
} from "./ansi";

const E = "\x1b";

/** Segments as [text, only the style fields that differ from plain]. */
function parts(text: string): [string, Partial<AnsiStyle>][] {
  return parseAnsi(text).segments.map(({ text: part, style }) => [
    part,
    Object.fromEntries(
      Object.entries(style).filter(([key, value]) => value !== PLAIN_STYLE[key as keyof AnsiStyle]),
    ),
  ]);
}

describe("SGR", () => {
  test("plain text and empty lines", () => {
    expect(parts("hello\tworld")).toEqual([["hello\tworld", {}]]);
    expect(parts("")).toEqual([]);
    expect(parts(`${E}[31m${E}[0m`)).toEqual([]);
  });

  test("base and bright colours", () => {
    for (let i = 0; i < 8; i += 1) {
      expect(parts(`${E}[${30 + i}mx`)).toEqual([["x", { fg: i }]]);
      expect(parts(`${E}[${90 + i}mx`)).toEqual([["x", { fg: 8 + i }]]);
      expect(parts(`${E}[${40 + i}mx`)).toEqual([["x", { bg: i }]]);
      expect(parts(`${E}[${100 + i}mx`)).toEqual([["x", { bg: 8 + i }]]);
    }
    expect(parts(`${E}[31;42mx${E}[39my${E}[49mz`)).toEqual([
      ["x", { fg: 1, bg: 2 }],
      ["y", { bg: 2 }],
      ["z", {}],
    ]);
  });

  test.each([
    [1, 22, { bold: true }],
    [2, 22, { dim: true }],
    [3, 23, { italic: true }],
    [4, 24, { underline: true }],
    [21, 24, { underline: true }],
    [7, 27, { inverse: true }],
    [9, 29, { strike: true }],
  ])("attribute %d is turned off by %d", (on, off, style) => {
    expect(parts(`${E}[${on}ma${E}[${off}mb`)).toEqual([
      ["a", style],
      ["b", {}],
    ]);
  });

  test("reset, also in the middle and with empty parameters", () => {
    expect(parts(`${E}[1;31ma${E}[0;4mb${E}[mc`)).toEqual([
      ["a", { bold: true, fg: 1 }],
      ["b", { underline: true }],
      ["c", {}],
    ]);
    expect(parts(`${E}[31;;1mx`)).toEqual([["x", { bold: true }]]);
  });

  test("256 colours", () => {
    expect(parts(`${E}[38;5;9mx`)).toEqual([["x", { fg: 9 }]]);
    expect(parts(`${E}[38;5;16mx`)).toEqual([["x", { fg: "rgb(0 0 0)" }]]);
    expect(parts(`${E}[38;5;208mx`)).toEqual([["x", { fg: "rgb(255 135 0)" }]]);
    expect(parts(`${E}[48;5;231mx`)).toEqual([["x", { bg: "rgb(255 255 255)" }]]);
    expect(parts(`${E}[48;5;232;1mx`)).toEqual([["x", { bg: "rgb(8 8 8)", bold: true }]]);
    expect(parts(`${E}[48;5;255mx`)).toEqual([["x", { bg: "rgb(238 238 238)" }]]);
    expect(parts(`${E}[38:5:208mx`)).toEqual([["x", { fg: "rgb(255 135 0)" }]]);
  });

  test("true colour, semicolon and colon forms", () => {
    expect(parts(`${E}[38;2;1;20;255;4mx`)).toEqual([
      ["x", { fg: "rgb(1 20 255)", underline: true }],
    ]);
    expect(parts(`${E}[48:2:1:2:3mx`)).toEqual([["x", { bg: "rgb(1 2 3)" }]]);
    expect(parts(`${E}[48:2::1:2:3mx`)).toEqual([["x", { bg: "rgb(1 2 3)" }]]);
    expect(parts(`${E}[38:2:0:1:2:3;1mx`)).toEqual([["x", { fg: "rgb(1 2 3)", bold: true }]]);
  });

  test("bad colours are ignored and do not leak into other codes", () => {
    expect(parts(`${E}[38;5;256mx`)).toEqual([["x", {}]]);
    expect(parts(`${E}[38;2;1;2;999mx`)).toEqual([["x", {}]]);
    expect(parts(`${E}[38;2;1;4mx`)).toEqual([["x", {}]]);
    expect(parts(`${E}[38;5mx`)).toEqual([["x", {}]]);
    expect(parts(`${E}[38mx`)).toEqual([["x", {}]]);
    expect(parts(`${E}[38:2:1mx`)).toEqual([["x", {}]]);
    expect(parts(`${E}[38:mx`)).toEqual([["x", {}]]);
    expect(parts(`${E}[99999999999999999999;1mx`)).toEqual([["x", { bold: true }]]);
    // Underline colour is not shown, but its numbers must not be read as styles.
    expect(parts(`${E}[58;5;1mx${E}[58;2;1;3;4my`)).toEqual([["xy", {}]]);
  });

  test("underline shapes", () => {
    expect(parts(`${E}[4:3mx${E}[4:0my`)).toEqual([
      ["x", { underline: true }],
      ["y", {}],
    ]);
  });

  test("equal neighbours are merged", () => {
    expect(parts(`${E}[31ma${E}[31mb${E}[0;31mc`)).toEqual([["abc", { fg: 1 }]]);
  });
});

describe("other sequences", () => {
  test("cursor movement, erase and private modes are dropped", () => {
    expect(stripAnsi(`a${E}[2Kb${E}[1;1Hc${E}[?25ld${E}[!pe${E}[1 qf`)).toBe("abcdef");
    expect(parts(`${E}[>4;2mx${E}[?1my`)).toEqual([["xy", {}]]);
  });

  test("C1 forms work like the escape forms", () => {
    expect(parts("\x9b31mred")).toEqual([["red", { fg: 1 }]]);
    expect(stripAnsi("a\x9d0;title\x9cb\x90data\x9cc")).toBe("abc");
  });

  test("OSC ended by BEL, by ST, or not at all", () => {
    expect(stripAnsi(`${E}]0;title\x07text`)).toBe("text");
    expect(stripAnsi(`${E}]0;title${E}\\text`)).toBe("text");
    expect(stripAnsi(`before${E}]0;never ends`)).toBe("before");
    expect(stripAnsi(`before${E}]0;ends in escape${E}`)).toBe("before");
    expect(parts(`${E}]0;cut off${E}[31mred`)).toEqual([["red", { fg: 1 }]]);
  });

  test("hyperlinks keep only their text", () => {
    const link = `${E}]8;;https://evil.example${E}\\click here${E}]8;;${E}\\ now`;
    expect(parts(link)).toEqual([["click here now", {}]]);
  });

  test("DCS, SOS, PM and APC strings are dropped", () => {
    for (const kind of ["P", "X", "^", "_"]) {
      expect(stripAnsi(`a${E}${kind}payload${E}\\b`)).toBe("ab");
    }
  });

  test("short escapes are dropped", () => {
    expect(stripAnsi(`a${E}(Bb${E}7c${E}cd${E}=e${E}#8f`)).toBe("abcdef");
  });

  test("cut-off sequences leave nothing behind", () => {
    for (const tail of [E, `${E}[`, `${E}[3`, `${E}[38;2;1`, `${E}(`, `${E}]8;;x`, "\x9b", "\x9d"]) {
      expect(stripAnsi(`text${tail}`)).toBe("text");
    }
  });

  test("an invalid sequence does not swallow the text after it", () => {
    expect(stripAnsi(`${E}[31é`)).toBe("é");
    expect(parts(`${E}[31${E}[32mx`)).toEqual([["x", { fg: 2 }]]);
    expect(stripAnsi(`${E}é`)).toBe("é");
  });

  test("control characters are dropped, tab stays", () => {
    expect(stripAnsi("a\x00b\x07c\x08d\re\x7ff\x85g\th")).toBe("abcdefg\th");
  });

  test("bidirectional overrides are dropped, right-to-left text stays", () => {
    expect(stripAnsi("a\u202e\u202d\u202a\u202b\u202c\u2066\u2067\u2068\u2069b")).toBe("ab");
    expect(stripAnsi("שלום")).toBe("שלום");
  });

  test("markup stays literal text", () => {
    const html = `<img src=x onerror="alert(1)"><script>alert(1)</script>&lt;`;
    expect(parts(html)).toEqual([[html, {}]]);
    expect(parts(`${E}[31m${html}`)).toEqual([[html, { fg: 1 }]]);
  });

  test("emoji and other astral characters survive", () => {
    expect(stripAnsi(`${E}[1m✓ \u{1f680}${E}[0m`)).toBe("✓ \u{1f680}");
  });
});

describe("limits", () => {
  test("the number of segments is capped and no text is lost", () => {
    const line = Array.from({ length: 2000 }, (_, i) => `${E}[${31 + (i % 6)}m${i % 10}`).join("");
    const { segments } = parseAnsi(line);
    expect(segments.length).toBe(MAX_SEGMENTS);
    expect(segments[MAX_SEGMENTS - 1]!.style).toEqual(PLAIN_STYLE);
    expect(segments.map((segment) => segment.text).join("")).toBe(stripAnsi(line));
    expect(stripAnsi(line).length).toBe(2000);
  });

  test("hostile 64 KB lines parse quickly", () => {
    const fill = (unit: string) => unit.repeat(Math.ceil(65536 / unit.length)).slice(0, 65536);
    const lines = [
      E,
      `${E}[`,
      `${E}[1;`,
      `${E}]`,
      `${E}]8;;`,
      `${E}P`,
      `${E}( `,
      `${E}[1mx`,
      `${E}[31ma${E}[32mb`,
      `x${E}`,
      "a\x01",
      "\u202e",
      "\x9b",
      "\x9d\x9c",
    ].map(fill);
    lines.push(`${E}[${fill("1;")}m`, `${E}[${fill("38;5;1;")}m`, `${E}[${fill("1:")}m`);
    for (const line of lines) {
      parseAnsi(line); // warm up
      const start = performance.now();
      parseAnsi(line);
      stripAnsi(line);
      // A few ms in practice; the margin is for busy machines.
      expect(performance.now() - start).toBeLessThan(60);
    }
  });
});

describe("limitSegments", () => {
  const segments = parseAnsi(`abc${E}[31mdef`).segments;

  test("cuts inside and between segments", () => {
    const cut = (limit: number) => limitSegments(segments, limit).map((segment) => segment.text);
    expect(cut(10)).toEqual(["abc", "def"]);
    expect(cut(4)).toEqual(["abc", "d"]);
    expect(cut(3)).toEqual(["abc"]);
    expect(cut(0)).toEqual([]);
  });

  test("does not split a surrogate pair", () => {
    const emoji = [{ text: "a\u{1f680}b", style: PLAIN_STYLE }];
    expect(limitSegments(emoji, 2)[0]!.text).toBe("a");
    expect(limitSegments(emoji, 3)[0]!.text).toBe("a\u{1f680}");
  });
});

describe("highlightSegments", () => {
  const highlighted = (line: string, ranges: { start: number; end: number }[]) =>
    highlightSegments(parseAnsi(line).segments, ranges).map(({ text, match }) =>
      match ? `[${text}]` : text,
    );

  test("no ranges leaves the segments alone", () => {
    expect(highlighted(`ab${E}[31mcd`, [])).toEqual(["ab", "cd"]);
  });

  test("a match can span segments", () => {
    expect(highlighted(`he${E}[31mll${E}[0mo!`, [{ start: 1, end: 5 }])).toEqual([
      "h",
      "[e]",
      "[ll]",
      "[o]",
      "!",
    ]);
  });

  test("several and adjacent matches in one segment", () => {
    const ranges = [
      { start: 0, end: 1 },
      { start: 1, end: 2 },
      { start: 3, end: 4 },
    ];
    expect(highlighted("abcd", ranges)).toEqual(["[a]", "[b]", "c", "[d]"]);
  });
});
