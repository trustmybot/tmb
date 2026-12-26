export type RawTable = { headers: string[]; rows: string[][]; next: number };

/** [text](url) as text. */
export function stripLinks(cell: string): string {
  return cell.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}

/** A cell without links, tags and the backticks around a name, on one line. */
export function plainCell(cell: string): string {
  return stripLinks(cell)
    .replace(/<sup>[\s\S]*?<\/sup>/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A cell as plainCell reads it, also without bold marks and the backslash before an escaped character. */
export function cellText(cell: string): string {
  return plainCell(cell).replace(/\*\*/g, "").replace(/\\([!-/:-@[-`{-~])/g, "$1").trim();
}

/** The price in force: a struck-through one beside it is the old one. */
export const inForce = (cell: string): string => cell.replace(/~~[^~]*~~/g, "").trim();

/** A line without the marks of the block quotes it is in. */
export function unquoted(line: string): string {
  return line.replace(/^(?: {0,3}> ?)+/, "");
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
