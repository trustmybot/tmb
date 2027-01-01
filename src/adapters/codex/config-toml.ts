// Codex's config.toml, where it finds tool servers: the user's, or a project's own. tmb adds
// and removes only its own table, [mcp_servers.tmb], and in a table already there sets only the keys
// serverEntry returns: every other byte of the file, the table's other keys too, is the Human's and stays.
// Bun's built-in parser reads the file; tmb takes no TOML package.
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import path from "node:path";
import { tomlTableBlock, withTomlKey } from "../../engine/index.ts";
import { gitVersionOf, isObject, type JsonObject, writeWhole } from "../common/index.ts";
import { clearCreated, readCreated, recordCreated } from "./created-marker.ts";
import { APPROVAL_KEY, APPROVAL_NONE_PER_CALL, FILES, HOST_ID, SERVER_KEY, SERVERS_TABLE } from "./host.ts";

/** The words tmb's table puts after the tmb command: its tool server for this host. */
const SERVER_WORDS = ["mcp", "--host", HOST_ID] as const;

const TABLE_PATH = [SERVERS_TABLE, SERVER_KEY] as const;

/** The keys of the table that are tmb's, as Codex reads them; any other key there is the user's. */
export type ServerEntry = { command: string; args: string[]; [APPROVAL_KEY]: string };

/** tmb's table: the tmb command, then its tool server for this host, with its tools approved for every call. */
export function serverEntry(tmbCommand: readonly string[]): ServerEntry {
  const [command, ...rest] = tmbCommand;
  if (command === undefined || command === "") throw new Error("the tmb command is empty; tmb cannot register a tool server without a program to run");
  return { command, args: [...rest, ...SERVER_WORDS], [APPROVAL_KEY]: APPROVAL_NONE_PER_CALL };
}

// JSON's escapes are all TOML basic-string escapes; TOML alone refuses a raw DEL.
export const tomlString = (text: string): string => JSON.stringify(text).replace(/\x7f/g, "\\u007f");

function parse(text: string, file: string): JsonObject {
  try {
    const parsed: unknown = Bun.TOML.parse(text);
    return isObject(parsed) ? parsed : {};
  } catch (error) {
    throw new Error(`${file} is not valid TOML (${error instanceof Error ? error.message : String(error)}); fix it, then run tmb again`);
  }
}

/** tmb's table as the parsed config holds it, or undefined when it holds none. Throws when the servers' table is not a table. */
function tmbEntryOf(config: JsonObject, file: string): unknown {
  const servers = config[SERVERS_TABLE];
  if (servers === undefined) return undefined;
  if (!isObject(servers)) throw new Error(`${SERVERS_TABLE} in ${file} is not a table`);
  return servers[SERVER_KEY];
}

const HEADER = /^\s*(\[\[?)\s*(.*?)\s*(\]\]?)\s*(#.*)?\r?$/;
const BARE_KEY = /^[A-Za-z0-9_-]+/;

/** A header's key path, such as ["mcp_servers", "tmb"] for `[mcp_servers."tmb"]`; null when it is not one tmb can read. */
function headerKeys(inside: string): string[] | null {
  const keys: string[] = [];
  let rest = inside.trim();
  while (true) {
    let key: string;
    if (rest.startsWith('"')) {
      const match = /^"(?:[^"\\]|\\.)*"/.exec(rest);
      if (!match) return null;
      try {
        key = JSON.parse(match[0]) as string;
      } catch {
        return null;
      }
      rest = rest.slice(match[0].length);
    } else if (rest.startsWith("'")) {
      const end = rest.indexOf("'", 1);
      if (end < 0) return null;
      key = rest.slice(1, end);
      rest = rest.slice(end + 1);
    } else {
      const match = BARE_KEY.exec(rest);
      if (!match) return null;
      key = match[0];
      rest = rest.slice(key.length);
    }
    keys.push(key);
    rest = rest.trimStart();
    if (rest === "") return keys;
    if (!rest.startsWith(".")) return null;
    rest = rest.slice(1).trimStart();
  }
}

type Header = { line: number; keys: string[] | null; arrayTable: boolean };

/**
 * The table headers of the text's lines, skipping lines inside a multi-line string. A line of a
 * multi-line array that reads like a header is taken as one; such a line can only end tmb's
 * table early, never take the text after the table into it.
 */
function headersOf(lines: readonly string[]): Header[] {
  const headers: Header[] = [];
  let open: string | null = null;
  lines.forEach((line, index) => {
    if (open === null) {
      const match = HEADER.exec(line);
      if (match) headers.push({ line: index, keys: headerKeys(match[2]!), arrayTable: match[1] === "[[" });
    }
    let from = 0;
    while (true) {
      if (open !== null) {
        const end = line.indexOf(open, from);
        if (end < 0) break;
        open = null;
        from = end + 3;
        continue;
      }
      const candidates = ['"""', "'''"].map((delimiter) => ({ delimiter, at: line.indexOf(delimiter, from) })).filter((found) => found.at >= 0);
      if (candidates.length === 0) break;
      const first = candidates.reduce((a, b) => (a.at <= b.at ? a : b));
      open = first.delimiter;
      from = first.at + 3;
    }
  });
  return headers;
}

const isTmbPath = (keys: readonly string[] | null, exact: boolean) =>
  keys !== null && keys[0] === SERVERS_TABLE && keys[1] === SERVER_KEY && (exact ? keys.length === 2 : keys.length >= 2);

/**
 * Where tmb's table sits in the lines: from its header to the next header that is not one of its
 * own sub-tables, less the blank and comment lines at its end, which belong to what follows. Null
 * when the text has no `[mcp_servers.tmb]` header.
 */
function tmbRegion(lines: readonly string[]): { start: number; end: number } | null {
  const headers = headersOf(lines);
  const index = headers.findIndex((header) => !header.arrayTable && isTmbPath(header.keys, true));
  if (index < 0) return null;
  const start = headers[index]!.line;
  const next = headers.slice(index + 1).find((header) => header.arrayTable || !isTmbPath(header.keys, false));
  let end = next === undefined ? lines.length : next.line;
  while (end > start + 1 && /^\s*(#.*)?\r?$/.test(lines[end - 1]!)) end--;
  return { start, end };
}

const isBlank = (line: string | undefined) => line !== undefined && line.trim() === "";

/** The text with tmb's table after everything else, set off by a blank line. */
function withNewTable(text: string, entry: ServerEntry): string {
  const table = `${tomlTableBlock(TABLE_PATH, entry).join("\n")}\n`;
  if (text === "") return table;
  return `${text.endsWith("\n") ? text : `${text}\n`}\n${table}`;
}

/** The keys of `entry` that the table there does not hold with tmb's value. */
const outdatedKeys = (current: unknown, entry: ServerEntry) =>
  Object.entries(entry).filter(([key, value]) => !isObject(current) || JSON.stringify(current[key]) !== JSON.stringify(value));

const BYTE_ORDER_MARK = "\uFEFF";

/** The text without tmb's table, and without the blank line setup put before it; a byte order mark stays first. */
function withoutTable(text: string, region: { start: number; end: number }): string {
  const mark = text.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK : "";
  const lines = text.slice(mark.length).split("\n");
  lines.splice(region.start, region.end - region.start);
  const at = region.start;
  if (at === 0) {
    if (lines.length > 1 && isBlank(lines[0])) lines.splice(0, 1);
  } else if (isBlank(lines[at - 1]) && (at >= lines.length || isBlank(lines[at]))) {
    lines.splice(at - 1, 1);
  }
  return mark + lines.join("\n");
}

export type RegisterResult = { file: string; changed: boolean; created: boolean };
export type UnregisterResult = { file: string; removed: boolean; fileDeleted: boolean; folderDeleted: boolean };
/** `replaced` is the tmb command the table ran before, when it ran another one. */
export type TablePut = { changed: boolean; created: boolean; replaced: string[] | null };
/** `heldByGit` is whether the file git holds has a tmb table of its own, so git shows the removal as a change. */
export type TakenOut = { removed: boolean; fileDeleted: boolean; heldByGit: boolean };

/** The tmb command a table runs, without the tool server words `serverEntry` adds; null when it holds none that can be started. */
function commandOfEntry(entry: unknown): string[] | null {
  if (!isObject(entry) || typeof entry.command !== "string" || entry.command === "") return null;
  const args = entry.args ?? [];
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) return null;
  const words = args as string[];
  const tail = words.slice(-SERVER_WORDS.length);
  const own = tail.length === SERVER_WORDS.length && tail.every((word, index) => word === SERVER_WORDS[index]);
  return [entry.command, ...(own ? words.slice(0, -SERVER_WORDS.length) : words)];
}

/** tmb's table in one Codex config file, the user's or a project's. */
export class ConfigTable {
  constructor(readonly file: string) {}

  private read(): { text: string; config: JsonObject; entry: unknown } {
    const text = existsSync(this.file) ? readFileSync(this.file, "utf8") : "";
    const config = parse(text, this.file);
    return { text, config, entry: tmbEntryOf(config, this.file) };
  }

  /** Where tmb's table is in `text`; null when there is none. Throws when `entry` is written in a form tmb does not edit. */
  private regionOf(text: string, entry: unknown): { start: number; end: number } | null {
    const region = entry === undefined ? null : tmbRegion(text.split("\n"));
    if (region === null && entry !== undefined) {
      throw new Error(`${this.file} sets ${SERVERS_TABLE}.${SERVER_KEY} without a [${SERVERS_TABLE}.${SERVER_KEY}] header, as dotted keys or an inline table, which tmb does not edit; delete it yourself, then run tmb again`);
    }
    return region;
  }

  /** Throws, naming the file, when tmb cannot read it or edit its table there. Never writes. */
  check(): void {
    const { text, entry } = this.read();
    this.regionOf(text, entry);
  }

  /** The parsed config; an empty one when the file cannot be read. Never throws. */
  settings(): JsonObject {
    try {
      return this.read().config;
    } catch {
      return {};
    }
  }

  /** Whether the file holds tmb's table; false when it cannot be read. Never throws. */
  registers(): boolean {
    try {
      return this.read().entry !== undefined;
    } catch {
      return false;
    }
  }

  /** The tmb command the table runs; null when there is no table, or the file or the table cannot be read. Never throws. */
  command(): string[] | null {
    try {
      return commandOfEntry(this.read().entry);
    } catch {
      return null;
    }
  }

  /** Sets tmb's keys in the table there, or adds the table after everything else; `newMode` is for a file not there yet. */
  put(tmbCommand: readonly string[], newMode?: number): TablePut {
    const existed = existsSync(this.file);
    const { text, entry: current } = this.read();
    const entry = serverEntry(tmbCommand);
    const outdated = outdatedKeys(current, entry);
    if (outdated.length === 0) return { changed: false, created: false, replaced: null };
    const next = this.regionOf(text, current) === null
      ? withNewTable(text, entry)
      : outdated.reduce((rest, [key, value]) => withTomlKey(rest, [...TABLE_PATH, key], value), text);
    writeWhole(this.file, next, newMode);
    const before = commandOfEntry(current);
    return { changed: true, created: !existed, replaced: JSON.stringify(before) === JSON.stringify(tmbCommand) ? null : before };
  }

  /**
   * Takes tmb's table out. When what is left says what git holds, given as `held`, git's own bytes go
   * back, so git status shows no change; a file left empty is deleted when `mayDelete`.
   */
  takeOut(mayDelete: boolean, held: Buffer | null = null): TakenOut {
    const { text, entry } = this.read();
    const region = this.regionOf(text, entry);
    if (region === null) return { removed: false, fileDeleted: false, heldByGit: false };
    const rest = withoutTable(text, region);
    const heldText = held?.toString("utf8");
    if (held !== null && heldText!.trimEnd() === rest.trimEnd()) writeWhole(this.file, held);
    else if (mayDelete && rest.trim() === "") {
      rmSync(this.file);
      return { removed: true, fileDeleted: true, heldByGit: false };
    } else writeWhole(this.file, rest);
    return { removed: true, fileDeleted: false, heldByGit: heldText !== undefined && tmbRegion(heldText.split("\n")) !== null };
  }
}

/** tmb's tool server table in a project's own .codex/config.toml, where an earlier build put it. */
export class CodexConfigFile {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.config);
  }

  private table(projectDir: string): ConfigTable {
    return new ConfigTable(this.path(projectDir));
  }

  check(projectDir: string): void {
    this.table(projectDir).check();
  }

  settings(projectDir: string): JsonObject {
    return this.table(projectDir).settings();
  }

  /** Whether the project's config holds tmb's table. Reads only; false when the file cannot be read. */
  registers(projectDir: string): boolean {
    return this.table(projectDir).registers();
  }

  register(projectDir: string, tmbCommand: readonly string[]): RegisterResult {
    const file = this.path(projectDir);
    const folderExisted = existsSync(path.dirname(file));
    const { changed, created } = this.table(projectDir).put(tmbCommand);
    if (created) recordCreated(projectDir, { config: true, folder: !folderExisted });
    return { file, changed, created };
  }

  /** Takes tmb's table out of the project's config, and leaves the folder and the marker as they are. */
  takeOut(projectDir: string): TakenOut & { file: string } {
    return { file: this.path(projectDir), ...this.table(projectDir).takeOut(readCreated(projectDir).config, gitVersionOf(projectDir, FILES.configPosixPath)) };
  }

  /** Takes tmb's table out, then the .codex folder when tmb created it and nothing is left in it, then the marker. */
  unregister(projectDir: string): UnregisterResult {
    const { file, removed, fileDeleted } = this.takeOut(projectDir);
    const folder = path.dirname(file);
    const folderDeleted = readCreated(projectDir).folder && existsSync(folder) && readdirSync(folder).length === 0;
    if (folderDeleted) rmdirSync(folder);
    clearCreated(projectDir);
    return { file, removed, fileDeleted, folderDeleted };
  }

  /** The tmb command the project's own table runs. Null when there is none, or the file or the table cannot be read. Never throws. */
  wiredCommand(projectDir: string): string[] | null {
    return this.table(projectDir).command();
  }
}
