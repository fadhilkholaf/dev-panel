import { expect, test } from "bun:test";
import { plainLine, plainLines } from "./plainText";

test("plainLine makes hidden characters visible", () => {
  expect(plainLine(" nginx \u202Eexe.txt ")).toBe("nginx \uFFFDexe.txt");
  expect(plainLine("a\nb\u0007")).toBe("a\uFFFDb\uFFFD");
  expect(plainLine("<b>Zoë</b>")).toBe("<b>Zoë</b>");
});

test("plainLines keeps the lines, tabs and nothing else that is invisible", () => {
  expect(plainLines("one\r\ntwo\r\tthree\n\n")).toBe("one\ntwo\n\tthree");
  expect(plainLines("\u001b[31mred\u001b[0m")).toBe("red");
  expect(plainLines("a\u200Bb")).toBe("a\uFFFDb");
  expect(plainLines("a\u202Eb\u0007")).not.toMatch(/[\u202E\u0007]/);
});
