import { describe, expect, test } from "bun:test";
import { formatExitCode, formatUptime, plural } from "./format";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("formatUptime", () => {
  test.each([
    [0, "0s"],
    [999, "0s"],
    [42 * SECOND, "42s"],
    [MINUTE - 1, "59s"],
    [MINUTE, "1m 00s"],
    [3 * MINUTE + 5 * SECOND, "3m 05s"],
    [HOUR - 1, "59m 59s"],
    [HOUR, "1h 00m"],
    [2 * HOUR + 14 * MINUTE, "2h 14m"],
    [DAY - 1, "23h 59m"],
    [DAY, "1d 0h"],
    [3 * DAY + 4 * HOUR, "3d 4h"],
  ])("%d ms is %s", (ms, expected) => {
    expect(formatUptime(ms)).toBe(expected);
  });

  test("never shows a negative or invalid time", () => {
    expect(formatUptime(-5000)).toBe("0s");
    expect(formatUptime(Number.NaN)).toBe("0s");
  });
});

test("formatExitCode keeps ordinary codes and shows Windows status codes in hex", () => {
  expect(formatExitCode(0)).toBe("0");
  expect(formatExitCode(1)).toBe("1");
  expect(formatExitCode(-1)).toBe("-1");
  expect(formatExitCode(-1073741510)).toBe("0xC000013A");
  expect(formatExitCode(3221225786)).toBe("0xC000013A");
});

test("plural", () => {
  expect(plural(1, "command")).toBe("1 command");
  expect(plural(2, "command")).toBe("2 commands");
});
