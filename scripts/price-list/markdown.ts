export type RawTable = { headers: string[]; rows: string[][]; next: number };

/** [text](url) as text, read once from left to right. */
export function stripLinks(cell: string): string {
  let kept = "";
  let from = 0;
  for (;;) {
    const start = cell.indexOf("[", from);
    const close = start < 0 ? -1 : cell.indexOf("]", start);
    if (close < 0) return kept + cell.slice(from);
    if (cell[close + 1] !== "(") {
      // No other "[" before this "]" can start a link either.
      kept += cell.slice(from, close + 1);
      from = close + 1;
      continue;
    }
    const end = cell.indexOf(")", close);
    if (end < 0) return kept + cell.slice(from);
    kept += cell.slice(from, start) + cell.slice(start + 1, close);
    from = end + 1;
  }
}

/** The text without its footnotes, read once from left to right. One that is never closed is text. */
function withoutFootnotes(text: string): string {
  let kept = "";
  let from = 0;
  for (;;) {
    const start = text.indexOf("<sup>", from);
    const end = start < 0 ? -1 : text.indexOf("</sup>", start);
    if (end < 0) return kept + text.slice(from);
    kept += text.slice(from, start);
    from = end + "</sup>".length;
  }
}

/**
 * The source of a pattern, for any case, of a tag or a comment that is whole: a name follows its "<", and no other "<"
 * or ">" comes before its end. So "<128K, $9>" and the "<b $9" of "<b $9 <br>" are no tags, and stay in the text.
 */
export const WHOLE_TAG = String.raw`<(?:\/?[a-z][a-z0-9:._-]*(?:[\s/][^<>]*)?|!--[^<>]*--)>`;
/** A whole tag, or a "<" that would start one with what follows, now or once a tag after it is left out. */
const TAG_OR_START = new RegExp(`${WHOLE_TAG}|<(?=[a-z/!<])`, "gi");

const withoutBackticks = (text: string): string => text.replace(/`/g, "").replace(/\s+/g, " ").trim();
const withoutBold = (text: string): string => text.replace(/\*\*/g, "").replace(/\\([!-/:-@[-`{-~])/g, "$1").trim();

/** A cell without links, tags and the backticks around a name, on one line. */
export function plainCell(cell: string): string {
  // The tags go last. A space after a "<" that is kept keeps it from forming a tag with what follows.
  return withoutBackticks(withoutFootnotes(stripLinks(cell)).replace(TAG_OR_START, (part) => (part === "<" ? "< " : "")));
}

/** A cell as plainCell reads it, also without bold marks and the backslash before an escaped character. */
export function cellText(cell: string): string {
  return withoutBold(plainCell(cell));
}

/** The same of a text whose tags have been left out already: any "<" in it is text, and stays. */
export function taglessText(text: string): string {
  return withoutBold(withoutBackticks(stripLinks(text)));
}

/** The price in force: a struck-through one beside it is the old one. */
export const inForce = (cell: string): string => cell.replace(/~~[^~]*~~/g, "").trim();

/** A line without the marks of the block quotes it is in. */
export function unquoted(line: string): string {
  return line.replace(/^ {0,3}>(?: {0,4}>)* ?/, "");
}

function splitRow(line: string): string[] {
  const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/);
  return cells.map((c) => c.replace(/\\\|/g, "|").trim());
}

/** The pipe table that starts at lines[i], or null when none does. */
export function readTable(lines: string[], i: number): RawTable | null {
  const separator = lines[i + 1];
  if (!lines[i]?.trimStart().startsWith("|") || !separator || !/^\s*\|[\s:|-]+\|\s*$/.test(separator)) return null;
  const headers = splitRow(lines[i]!).map(plainCell);
  const rows: string[][] = [];
  let next = i + 2;
  while (lines[next]?.trimStart().startsWith("|")) rows.push(splitRow(lines[next++]!));
  for (const row of rows) {
    if (row.length !== headers.length) throw new Error(`a table row has ${row.length} cells under ${headers.length} headers: ${row.join(" | ").slice(0, 80)}`);
  }
  return { headers, rows, next };
}

/** The first table under the heading with this text; the heading or the table missing throws. */
export function tableUnder(text: string, heading: string): RawTable {
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^#{1,6} /.test(l) && l.replace(/^#+\s*/, "").trim() === heading);
  if (at < 0) throw new Error(`the heading "${heading}" is gone`);
  for (let i = at + 1; i < lines.length && !/^#{1,6} /.test(lines[i]!); i++) {
    const table = readTable(lines, i);
    if (table) return table;
  }
  throw new Error(`no table under "${heading}"`);
}

/** Where each expected header (lower case) is; a header that is missing or not expected throws. */
export function columns(headers: string[], expected: readonly string[], where: string): Record<string, number> {
  const seen = headers.map((h) => h.toLowerCase());
  const bad = seen.filter((h) => !expected.includes(h));
  const missing = expected.filter((h) => !seen.includes(h));
  if (bad.length || missing.length || new Set(seen).size !== seen.length) {
    throw new Error(`${where}: unknown table shape, headers are [${headers.join(" | ")}], expected [${expected.join(" | ")}]`);
  }
  return Object.fromEntries(expected.map((h) => [h, seen.indexOf(h)]));
}
