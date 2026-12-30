// Writes the project's settings as TOML: the shapes tmb's settings take, and nothing more. Bun's
// built-in parser reads the text back (trustmybot/tmb#305), and names no key's line, so the lines
// come from a scan of the text here; tmb takes no TOML package.

/** A value the settings hold: a text, a flag, a number, a list of texts or inline tables, or a table of these. */
export type TomlValue = string | boolean | number | readonly string[] | readonly TomlTable[] | TomlTable;
export type TomlTable = { [key: string]: TomlValue };

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

// JSON's escapes are all TOML basic-string escapes; TOML alone refuses a raw DEL.
const tomlString = (text: string): string => JSON.stringify(text).replace(/\x7f/g, "\\u007f");

/** A key as TOML writes it: bare when it can be, else quoted, as `apps/web` must be. */
export const tomlKey = (key: string): string => (BARE_KEY.test(key) ? key : tomlString(key));

function isTable(value: TomlValue): value is TomlTable {
  return typeof value === "object" && !Array.isArray(value);
}

function scalarText(key: string, value: Exclude<TomlValue, TomlTable>): string {
  if (typeof value === "string") return tomlString(value);
  if (typeof value === "boolean") return String(value);
  // String() writes an integer as TOML's integer and any other finite number as a TOML float.
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (Array.isArray(value) && (value.every((item) => typeof item === "string") || value.every((item) => item !== null && isTable(item)))) {
    return `[${value.map((item) => inline(key, item)).join(", ")}]`;
  }
  throw new Error(`${key} cannot be written as TOML: a setting holds texts, flags, numbers, lists of texts or inline tables, and tables, got ${JSON.stringify(value)}`);
}

function lines(prefix: string, value: TomlValue): string[] {
  if (value === null || value === undefined) throw new Error(`${prefix} cannot be written as TOML: it has no value`);
  if (!isTable(value)) return [`${prefix} = ${scalarText(prefix, value)}`];
  const keys = Object.keys(value);
  if (keys.length === 0) return [`${prefix} = {}`];
  return keys.flatMap((key) => lines(`${prefix}.${tomlKey(key)}`, value[key]!));
}

/** A table's values as dotted-key lines, in its key order: the lines under a `[header]`, or at the top of the file. */
export function tomlLines(table: TomlTable): string[] {
  return Object.keys(table).flatMap((key) => lines(tomlKey(key), table[key]!));
}

/** A `[header]` line for the table at `path` and its values, so each table of a file stands on its own. */
export function tomlTableBlock(path: readonly string[], table: TomlTable): string[] {
  return [`[${path.map(tomlKey).join(".")}]`, ...tomlLines(table)];
}

function inline(key: string, value: TomlValue): string {
  if (!isTable(value)) return scalarText(key, value);
  const keys = Object.keys(value);
  return keys.length === 0 ? "{}" : `{ ${keys.map((inner) => `${tomlKey(inner)} = ${inline(`${key}.${tomlKey(inner)}`, value[inner]!)}`).join(", ")} }`;
}

/** A `[header]` line for the table at `path`, then one line per key, each value that is a table as an inline table: `worker = { model = "a", effort = "b" }`. */
export function tomlInlineTableBlock(path: readonly string[], table: TomlTable): string[] {
  return [`[${path.map(tomlKey).join(".")}]`, ...Object.keys(table).map((key) => `${tomlKey(key)} = ${inline(tomlKey(key), table[key]!)}`)];
}

const BARE_KEY_CHAR = /[A-Za-z0-9_-]/;

/** A quoted key's text: a basic string's escapes read as JSON's, which they are but for a few. */
function basicStringText(quoted: string): string {
  try {
    return JSON.parse(quoted) as string;
  } catch {
    return quoted.slice(1, -1);
  }
}

function parsedValue(value: string): unknown {
  try {
    return (Bun.TOML.parse("value = " + value) as { value?: unknown }).value;
  } catch {
    return undefined;
  }
}

/** A comment of a TOML text: its 1-based line, and what follows its `#`. */
export type TomlComment = { line: number; text: string };

/** The comments of a TOML text that parses, in its order. */
export function tomlComments(text: string): TomlComment[] {
  return scanToml(text).comments;
}

/**
 * The 1-based line each key of a TOML text is set on, by its path of keys: a table's header line,
 * a key's own line, and for each table a dotted key or header passes through, the first line that
 * names it, so `repos."apps/web".checks` on line 4 gives ["repos", "apps/web", "checks"] line 4.
 * A key inside an inline table has no line of its own: its table's is the nearest. Meant for a
 * text that parses, or use `recover` to resume outside complete values when syntax is malformed
 * and record assignments as written as well as under their apparent table. A path
 * it did not see reads null.
 */
export function tomlKeyLines(text: string, { recover = false } = {}): (path: readonly string[]) => number | null {
  const { found } = scanToml(text, recover);
  return (path) => found.get(JSON.stringify(path)) ?? null;
}

/** One pass over a TOML text: the line of each path of keys, the path as JSON, and the comments. */
function scanToml(text: string, recover = false): { found: ReadonlyMap<string, number>; comments: TomlComment[] } {
  const comments: TomlComment[] = [];
  const found = new Map<string, number>();
  const record = (path: readonly string[], line: number): void => {
    for (let length = 1; length <= path.length; length++) {
      const key = JSON.stringify(path.slice(0, length));
      if (!found.has(key)) found.set(key, line);
    }
  };
  let at = 0;
  let line = 1;
  const skipBlanks = (): void => {
    while (text[at] === " " || text[at] === "\t") at++;
  };
  const skipToLineEnd = (): void => {
    while (at < text.length && text[at] !== "\n") at++;
  };
  const skipComment = (): void => {
    const start = at + 1;
    skipToLineEnd();
    comments.push({ line, text: text.slice(start, at) });
  };
  const checkedUntil = new Map<string, number>();
  const skipString = (quote: string, multiline = true): boolean => {
    const triple = quote.repeat(3);
    if (multiline && text.startsWith(triple, at)) {
      if (at < (checkedUntil.get(quote) ?? 0)) {
        skipToLineEnd();
        return false;
      }
      let closing = at + 3;
      let newlines = 0;
      while (closing < text.length && !text.startsWith(triple, closing)) {
        if (quote === '"' && text[closing] === "\\") closing++;
        if (text[closing] === "\n") newlines++;
        closing++;
      }
      let end = closing + 3;
      // Up to two quotes may close the content just before the closing three.
      for (let extra = 0; extra < 2 && text[end] === quote; extra++) end++;
      if (recover && (closing >= text.length || parsedValue(text.slice(at, end)) === undefined)) {
        // The first unescaped closing delimiter bounds this search even if the string is invalid.
        checkedUntil.set(quote, closing);
        skipToLineEnd();
        return false;
      }
      at = end;
      line += newlines;
      return true;
    }
    at++;
    while (at < text.length && text[at] !== quote && text[at] !== "\n") {
      if (quote === '"' && text[at] === "\\" && text[at + 1] !== "\n") at++;
      at++;
    }
    if (text[at] !== quote) return false;
    at++;
    return true;
  };
  const readKey = (): string[] => {
    const path: string[] = [];
    for (;;) {
      skipBlanks();
      const start = at;
      const quote = text[at];
      if (recover && (quote === '"' || quote === "'") && text.startsWith(quote.repeat(3), at)) return path;
      if (quote === '"') {
        skipString(quote, false);
        path.push(basicStringText(text.slice(start, at)));
      } else if (quote === "'") {
        skipString(quote, false);
        path.push(text.slice(start + 1, at - 1));
      } else {
        while (at < text.length && BARE_KEY_CHAR.test(text[at]!)) at++;
        path.push(text.slice(start, at));
      }
      skipBlanks();
      if (text[at] !== ".") return path;
      at++;
    }
  };
  const skipValue = (collectionProbe = false): boolean => {
    const ends: string[] = [];
    let inlineTables = 0;
    while (at < text.length) {
      const char = text[at]!;
      if (char === "\n" && !collectionProbe && (recover || ends.length === 0)) return false;
      if (char === '"' || char === "'") {
        if (!skipString(char) && collectionProbe) return false;
        continue;
      }
      if (char === "#") {
        skipComment();
        continue;
      }
      if (char === "\n") line++;
      else if (char === "[" || char === "{") {
        ends.push(char === "[" ? "]" : "}");
        if (char === "{") inlineTables++;
      } else if (char === "]" || char === "}") {
        const expected = ends.pop();
        if (char === "}") inlineTables--;
        if (collectionProbe) {
          if (expected !== char) return false;
          if (ends.length === 0) {
            at++;
            return true;
          }
        }
      } else if (collectionProbe && char === "=" && inlineTables === 0) {
        // Assignments cannot be array elements. Let recovery consider the next setting.
        return false;
      }
      at++;
    }
    return false;
  };
  // A failed lookahead leaves later declarations visible without probing the same span again.
  let checkedCollectionUntil = 0;
  const skipCompleteCollection = (): string[] => {
    if (at < checkedCollectionUntil || (text[at] !== "[" && text[at] !== "{")) return [];
    const start = at;
    const startLine = line;
    const commentsBefore = comments.length;
    if (skipValue(true)) {
      const value = parsedValue(text.slice(start, at));
      if (Array.isArray(value)) return [];
      if (typeof value === "object" && value !== null) return Object.keys(value);
    }
    checkedCollectionUntil = at;
    at = start;
    line = startLine;
    comments.length = commentsBefore;
    return [];
  };
  let table: string[] = [];
  while (at < text.length) {
    skipBlanks();
    const start = at;
    const char = text[at];
    if (char === "\n") {
      line++;
      at++;
    } else if (char === "#") {
      skipComment();
    } else if (char === "\r") {
      skipToLineEnd();
    } else if (char === "[") {
      const closing = text[at + 1] === "[" ? "]]" : "]";
      at += closing.length;
      const path = readKey();
      if (recover) {
        const closed = text.startsWith(closing, at);
        if (closed) at += closing.length;
        const end = at;
        skipBlanks();
        const suffix = text[at];
        const arrayValue = (suffix === "," || suffix === "]" || suffix === "}")
          && Array.isArray(parsedValue(text.slice(start, end) + (closed ? "" : closing)));
        if (!arrayValue) {
          record(path, line);
          if (closed) table = path;
        }
        skipValue();
      } else {
        record(path, line);
        table = path;
        while (at < text.length && text[at] !== "\n" && text[at] !== "#") at++;
        if (text[at] === "#") skipComment();
      }
    } else {
      const path = readKey();
      skipBlanks();
      if (!recover || text[at] === "=") {
        const assignmentLine = line;
        const declaredPath = [...table, ...path];
        record(declaredPath, assignmentLine);
        if (recover && table.length > 0) record(path, assignmentLine);
        if (text[at] === "=") at++;
        if (recover) {
          skipBlanks();
          for (const key of skipCompleteCollection()) {
            record([...declaredPath, key], assignmentLine);
            if (table.length > 0) record([...path, key], assignmentLine);
          }
        }
      }
      skipValue();
    }
    if (at === start) at++;
  }
  return { found, comments };
}
