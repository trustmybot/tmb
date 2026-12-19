// The project's .codex/config.toml, where Codex finds project-scoped tool servers. tmb adds,
// replaces and removes only its own table, [mcp_servers.tmb], by editing the text between that
// table's header and the next header: every other byte of the file is the Human's and stays.
// Bun's built-in parser reads the file; tmb takes no TOML package.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ignoreInGit, isObject, type JsonObject, readJsonObject, writeJsonObject } from "../common/index.ts";
import { APPROVAL_KEY, APPROVAL_NONE_PER_CALL, FILES, HOST_ID, SERVER_KEY, SERVERS_TABLE } from "./host.ts";

/** The words tmb's table puts after the tmb command: its tool server for this host. */
const SERVER_WORDS = ["mcp", "--host", HOST_ID] as const;

/** tmb's table, as Codex reads it. */
export type ServerEntry = { command: string; args: string[]; [APPROVAL_KEY]: string };

/** tmb's table: the tmb command, then its tool server for this host, with its tools approved for every call. */
export function serverEntry(tmbCommand: readonly string[]): ServerEntry {
  const [command, ...rest] = tmbCommand;
  if (command === undefined || command === "") throw new Error("the tmb command is empty; tmb cannot register a tool server without a program to run");
  return { command, args: [...rest, ...SERVER_WORDS], [APPROVAL_KEY]: APPROVAL_NONE_PER_CALL };
}

// JSON's escapes are all TOML basic-string escapes; TOML alone refuses a raw DEL.
const tomlString = (text: string): string => JSON.stringify(text).replace(/\x7f/g, "\\u007f");

/** tmb's table as the lines setup writes, header first. */
function tableLines(entry: ServerEntry): string[] {
  return [
    `[${SERVERS_TABLE}.${SERVER_KEY}]`,
    `command = ${tomlString(entry.command)}`,
    `args = [${entry.args.map(tomlString).join(", ")}]`,
    `${APPROVAL_KEY} = ${tomlString(entry[APPROVAL_KEY])}`,
  ];
}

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
 * multi-line array that reads like a header is taken as one; tmb's own table holds none, so such a
 * line can only end tmb's table early, never take the Human's text into it.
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

/** The text with tmb's table written in place of the one there, or appended after a blank line. */
function withTable(text: string, region: { start: number; end: number } | null, entry: ServerEntry): string {
  const table = tableLines(entry);
  if (region === null) {
    if (text === "") return `${table.join("\n")}\n`;
    const base = text.endsWith("\n") ? text : `${text}\n`;
    return `${base}\n${table.join("\n")}\n`;
  }
  const lines = text.split("\n");
  lines.splice(region.start, region.end - region.start, ...table);
  return lines.join("\n");
}

/** The text without tmb's table, and without the blank line setup put before it. */
function withoutTable(text: string, region: { start: number; end: number }): string {
  const lines = text.split("\n");
  lines.splice(region.start, region.end - region.start);
  const at = region.start;
  if (at === 0) {
    if (lines.length > 1 && isBlank(lines[0])) lines.splice(0, 1);
  } else if (isBlank(lines[at - 1]) && (at >= lines.length || isBlank(lines[at]))) {
    lines.splice(at - 1, 1);
  }
  return lines.join("\n");
}

/** What setup created: the config file and the .codex folder. */
type Created = { config: boolean; folder: boolean };

export type RegisterResult = { file: string; changed: boolean; created: boolean; gitignoreChanged: boolean };
export type UnregisterResult = { file: string; removed: boolean; fileDeleted: boolean; folderDeleted: boolean };

/** tmb's tool server table in the project's .codex/config.toml. */
export class CodexConfigFile {
  path(projectDir: string): string {
    return path.join(projectDir, FILES.config);
  }

  private markerPath(projectDir: string): string {
    return path.join(projectDir, FILES.createdMarker);
  }

  private created(projectDir: string): Created {
    const marker = this.markerPath(projectDir);
    if (!existsSync(marker)) return { config: false, folder: false };
    const recorded = readJsonObject(marker);
    return { config: recorded.config === true, folder: recorded.folder === true };
  }

  private read(projectDir: string): { text: string; entry: unknown } {
    const file = this.path(projectDir);
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    return { text, entry: tmbEntryOf(parse(text, file), file) };
  }

  /** Whether the project's config holds tmb's table. Reads only; false when the file cannot be read. */
  registers(projectDir: string): boolean {
    try {
      return this.read(projectDir).entry !== undefined;
    } catch {
      return false;
    }
  }

  register(projectDir: string, tmbCommand: readonly string[]): RegisterResult {
    const file = this.path(projectDir);
    const existed = existsSync(file);
    const folderExisted = existsSync(path.dirname(file));
    const { text, entry: current } = this.read(projectDir);
    const entry = serverEntry(tmbCommand);

    const changed = JSON.stringify(current) !== JSON.stringify(entry);
    if (changed) {
      const lines = text.split("\n");
      const region = tmbRegion(lines);
      if (region === null && current !== undefined) {
        throw new Error(`${file} sets ${SERVERS_TABLE}.${SERVER_KEY} without a [${SERVERS_TABLE}.${SERVER_KEY}] header, as dotted keys or an inline table, which tmb does not edit; delete it, then run tmb init again`);
      }
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, withTable(text, region, entry));
      if (!existed) writeJsonObject(this.markerPath(projectDir), { config: true, folder: !folderExisted });
    }
    // A config tmb made holds only a machine-specific path, so it stays out of git.
    const gitignoreChanged = this.created(projectDir).config && ignoreInGit(projectDir, FILES.configGitignoreEntry);
    return { file, changed, created: !existed && changed, gitignoreChanged };
  }

  unregister(projectDir: string): UnregisterResult {
    const file = this.path(projectDir);
    const folder = path.dirname(file);
    const created = this.created(projectDir);
    const result: UnregisterResult = { file, removed: false, fileDeleted: false, folderDeleted: false };

    if (existsSync(file)) {
      const { text, entry } = this.read(projectDir);
      const region = entry === undefined ? null : tmbRegion(text.split("\n"));
      if (entry !== undefined && region === null) {
        throw new Error(`${file} sets ${SERVERS_TABLE}.${SERVER_KEY} without a [${SERVERS_TABLE}.${SERVER_KEY}] header, which tmb does not edit; delete it yourself`);
      }
      if (region !== null) {
        const rest = withoutTable(text, region);
        result.removed = true;
        if (created.config && rest.trim() === "") {
          rmSync(file);
          result.fileDeleted = true;
        } else {
          writeFileSync(file, rest);
        }
      }
    }
    if (created.folder && existsSync(folder) && readdirSync(folder).length === 0) {
      rmdirSync(folder);
      result.folderDeleted = true;
    }
    rmSync(this.markerPath(projectDir), { force: true });
    return result;
  }

  /**
   * The tmb command tmb's table runs: its command and args without the tool server words
   * `serverEntry` adds. Null when there is no table, or the file or the table cannot be read. Never throws.
   */
  wiredCommand(projectDir: string): string[] | null {
    let entry: unknown;
    try {
      entry = this.read(projectDir).entry;
    } catch {
      return null;
    }
    if (!isObject(entry) || typeof entry.command !== "string" || entry.command === "") return null;
    const args = entry.args ?? [];
    if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) return null;
    const words = args as string[];
    const tail = words.slice(-SERVER_WORDS.length);
    const own = tail.length === SERVER_WORDS.length && tail.every((word, index) => word === SERVER_WORDS[index]);
    return [entry.command, ...(own ? words.slice(0, -SERVER_WORDS.length) : words)];
  }
}
