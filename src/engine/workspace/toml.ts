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

export const BYTE_ORDER_MARK = "\uFEFF";
const BARE_KEY_CHAR = /[A-Za-z0-9_-]/;

/** Use the file reader's escape rules, keeping malformed keys available for recovery. */
function basicStringText(quoted: string): string {
  const value = parsedValue(quoted);
  return typeof value === "string" ? value : quoted.slice(1, -1);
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

/** Rename only the first key of headers and top-level assignments, preserving the original values. */
export function renameTomlRootKey(text: string, key: string, replacement: string): string {
  let result = "";
  let copied = 0;
  scanToml(text, false, (name, from, to) => {
    if (name !== key) return;
    result += text.slice(copied, from) + tomlKey(replacement);
    copied = to;
  });
  return result + text.slice(copied);
}

/** Add a missing string to an existing top-level table in the form used by its first declaration. */
export function addTomlTableEntry(text: string, table: string, key: string, value: string): string {
  const entry = scanToml(text).entries.find(({ path }) => path[0] === table);
  const assignment = `${tomlKey(key)} = ${tomlString(value)}`;
  if (entry?.kind === "header" || (entry?.kind === "line" && entry.path.length > 1)) {
    const prefix = entry.kind === "header" ? "" : tomlKey(table) + ".";
    const before = text.slice(0, entry.to);
    const end = lineEndOf(text);
    const line = prefix + assignment;
    return before + (before.endsWith("\n") ? line + end : end + line) + text.slice(entry.to);
  }
  const start = entry?.value?.from;
  if (start === undefined || text[start] !== "{") throw new Error(`${table} is no table: add ${key} by hand`);
  const rest = text.slice(start + 1).trimStart();
  return text.slice(0, start + 1) + " " + assignment + (rest.startsWith("}") ? " " : ", ") + rest;
}

/** The line end a text uses: that of its first line. */
export const lineEndOf = (text: string): string => (/\r?\n/.exec(text)?.[0] ?? "\n");

const startsWith = (path: readonly string[], start: readonly string[]): boolean => start.every((key, at) => path[at] === key);
const samePath = (path: readonly string[], other: readonly string[]): boolean => path.length === other.length && startsWith(path, other);

/** The value at a path of keys, undefined where there is none. */
export function tomlAt(table: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((value, key) => (typeof value === "object" && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined), table);
}

/**
 * A TOML text that parses, without the key at `path` and everything below it, whichever way the
 * text writes it; the comment on a removed line goes with it, and every other line stays. `instead`
 * stands in the key's place, in the same table. A table that only the key made stays, empty.
 */
export function withoutTomlKey(text: string, path: readonly string[], instead: TomlTable = {}): string {
  const parent = path.slice(0, -1);
  const entries = scanToml(text).entries;
  const at = entries.findIndex((entry) => startsWith(entry.path, path));
  const entry = entries[at];
  if (entry === undefined) return text;
  const place = entry.kind === "header" ? [] : parent.slice(entry.table.length);
  const inPlace = (lines: readonly string[]): string[] => lines.map((line) => [...place.map(tomlKey), line].join("."));
  const replaced = (by: readonly string[]): string => {
    if (entry.kind === "inline") {
      const beside = entries.filter((other) => other.kind === "inline" && other.within === entry.within);
      const own = beside.indexOf(entry);
      if (by.length > 0) return text.slice(0, entry.from) + by.join(", ") + text.slice(entry.to);
      if (beside[own + 1] !== undefined) return text.slice(0, entry.from) + text.slice(beside[own + 1]!.from);
      if (own > 0) return text.slice(0, beside[own - 1]!.to) + text.slice(entry.to);
      return text.slice(0, entry.from).trimEnd() + text.slice(entry.to).trimStart();
    }
    const nextHeader = entries.findIndex((other, index) => index > at && other.kind === "header");
    const gone = entry.kind === "header" ? entries.slice(at, nextHeader === -1 ? undefined : nextHeader).filter(({ kind }) => kind !== "inline") : [entry];
    const kept = gone.reduceRight((rest, { from, to }) => rest.slice(0, from) + rest.slice(to), text);
    return kept.slice(0, entry.from) + by.map((line) => `${line}${lineEndOf(text)}`).join("") + kept.slice(entry.from);
  };
  const plain = replaced(entry.kind === "header" ? [] : inPlace(tomlLines(instead)));
  const parentGone = tomlAt(Bun.TOML.parse(plain), parent) === undefined;
  const result = !parentGone ? plain : replaced([entry.kind === "header" ? `[${parent.map(tomlKey).join(".")}]` : `${place.map(tomlKey).join(".")} = {}`]);
  return withoutTomlKey(result, path);
}

/**
 * A TOML text that parses, with the key at `path` set to `value`: only the old value's own text is
 * replaced, and a missing key goes after the last key under its table's header. Every other byte
 * stays, but for a key written as a table or dotted keys, whose lines go. Throws when a missing
 * key's table has no header.
 */
export function withTomlKey(text: string, path: readonly string[], value: Exclude<TomlValue, TomlTable>): string {
  const key = tomlKey(path.at(-1)!);
  const written = scalarText(key, value);
  const old = scanToml(text).entries.find((entry) => entry.kind === "line" && samePath(entry.path, path))?.value;
  if (old !== undefined) return text.slice(0, old.from) + written + text.slice(old.to);
  const parent = path.slice(0, -1);
  const rest = withoutTomlKey(text, path);
  const last = scanToml(rest).entries.findLast((entry) => entry.kind !== "inline" && samePath(entry.table, parent));
  if (last === undefined) {
    const name = parent.map(tomlKey).join(".");
    throw new Error(`${key} cannot be added: ${name} has no [${name}] header`);
  }
  const lineEnd = lineEndOf(text);
  const before = rest.slice(0, last.to);
  return `${before}${before.endsWith("\n") ? "" : lineEnd}${key} = ${written}${lineEnd}${rest.slice(last.to)}`;
}

/**
 * Where a TOML text sets something: a table's header line, a `key = value` line, or an entry of an
 * inline table. `path` is its whole path of keys and `table` that of the table it stands in; `from`
 * and `to` are where it starts and ends, a line with its line end. Entries of one inline table share `within`.
 * A line's `value` is where its value alone starts and ends, without the comment after it.
 */
type TomlEntry = { kind: "header" | "line" | "inline"; path: string[]; table: string[]; from: number; to: number; within?: number; value?: { from: number; to: number } };

/** One pass over a TOML text: the line of each path of keys, the path as JSON, the comments and, unless it recovers, the entries. */
function scanToml(text: string, recover = false, onRootKey?: (key: string, from: number, to: number) => void): { found: ReadonlyMap<string, number>; comments: TomlComment[]; entries: TomlEntry[] } {
  const comments: TomlComment[] = [];
  const entries: TomlEntry[] = [];
  const found = new Map<string, number>();
  const record = (path: readonly string[], line: number): void => {
    for (let length = 1; length <= path.length; length++) {
      const key = JSON.stringify(path.slice(0, length));
      if (!found.has(key)) found.set(key, line);
    }
  };
  let at = text.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK.length : 0;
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
  const readKey = (root = false): string[] => {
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
      if (root && path.length === 1) onRootKey?.(path[0]!, start, at);
      skipBlanks();
      if (text[at] !== ".") return path;
      at++;
    }
  };
  // Stops at the first line end outside brackets and strings; one in an inline table, at its comma or brace too.
  const skipValue = ({ collectionProbe = false, inline = false } = {}): boolean => {
    const ends: string[] = [];
    let inlineTables = 0;
    while (at < text.length) {
      const char = text[at]!;
      if (inline && ends.length === 0 && (char === "\n" || char === "," || char === "}")) return false;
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
    if (skipValue({ collectionProbe: true })) {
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
  const skipInlineSpace = (): void => {
    for (; at < text.length; at++) {
      if (text[at] === "#") skipComment();
      if (text[at] === "\n") line++;
      else if (!/[\s,]/.test(text[at] ?? "")) return;
    }
  };
  const readInlineTable = (table: string[]): void => {
    const within = at++;
    for (skipInlineSpace(); at < text.length && text[at] !== "}"; skipInlineSpace()) {
      const from = at;
      const path = [...table, ...readKey()];
      const entry: TomlEntry = { kind: "inline", path, table, from, to: from, within };
      entries.push(entry);
      if (text[at] === "=") at++;
      skipBlanks();
      if (text[at] === "{") readInlineTable(path);
      else skipValue({ inline: true });
      entry.to = from + text.slice(from, at).trimEnd().length;
      if (at === from) at++;
    }
    at++;
  };
  const endOfLine = (): number => Math.min(at + 1, text.length);
  let table: string[] = [];
  while (at < text.length) {
    const from = at;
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
      const path = readKey(true);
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
        entries.push({ kind: "header", path, table, from, to: endOfLine() });
      }
    } else if (recover) {
      const path = readKey();
      skipBlanks();
      if (text[at] === "=") {
        const assignmentLine = line;
        const declaredPath = [...table, ...path];
        record(declaredPath, assignmentLine);
        if (table.length > 0) record(path, assignmentLine);
        at++;
        skipBlanks();
        for (const key of skipCompleteCollection()) {
          record([...declaredPath, key], assignmentLine);
          if (table.length > 0) record([...path, key], assignmentLine);
        }
      }
      skipValue();
    } else {
      const entry: TomlEntry = { kind: "line", path: [...table, ...readKey(table.length === 0)], table, from, to: from };
      entries.push(entry);
      record(entry.path, line);
      skipBlanks();
      if (text[at] === "=") at++;
      skipBlanks();
      const valueFrom = at;
      const commentsBefore = comments.length;
      if (text[at] === "{") readInlineTable(entry.path);
      skipValue();
      const lastComment = comments.length > commentsBefore ? comments.at(-1)! : null;
      const valueTo = lastComment?.line === line ? at - lastComment.text.length - 1 : at;
      entry.value = { from: valueFrom, to: valueFrom + text.slice(valueFrom, valueTo).trimEnd().length };
      entry.to = endOfLine();
    }
    if (at === start) at++;
  }
  return { found, comments, entries };
}
