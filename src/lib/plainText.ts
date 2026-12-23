// For text that other programs and servers supply. React already keeps it from becoming HTML.
// Invisible characters that change the direction of the text could still make a name look like
// another one, or rearrange the sentence around it.
import { stripAnsi } from "./ansi";

export const plainLine = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "\uFFFD").trim();

/** Keeps line breaks and tabs, and drops terminal colours. */
export const plainLines = (text: string) =>
  text
    .split(/\r\n|\r|\n/)
    .map((line) => stripAnsi(line).replace(/[^\P{Cc}\t]|\p{Cf}/gu, "\uFFFD"))
    .join("\n")
    .trim();
