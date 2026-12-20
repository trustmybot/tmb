// The .codex/config.toml table tmb registers its tool server in, and takes out of again, byte for byte.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CodexConfigFile, serverEntry } from "../../../../src/adapters/codex/config-toml.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const COMMAND = ["/opt/tmb/bin/tmb"];
const SOURCE = ["/usr/local/bin/bun", "/src/tmb/src/cli/index.ts"];
const config = new CodexConfigFile();

let project: string;
let file: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-config-")));
  mkdirSync(path.join(project, ".tmb"));
  file = path.join(project, ".codex", "config.toml");
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const read = () => readFileSync(file, "utf8");
const parsed = () => Bun.TOML.parse(read()) as { mcp_servers?: Record<string, unknown> } & Record<string, unknown>;

function seed(text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

describe(".codex/config.toml", () => {
  test("a fresh project gets the folder and the file with tmb's table, its command, args and approval mode", () => {
    const result = config.register(project, COMMAND);
    expect(result).toMatchObject({ changed: true, created: true });
    expect(parsed()).toEqual({ mcp_servers: { tmb: { command: COMMAND[0], args: ["mcp", "--host", "codex"], default_tools_approval_mode: "approve" } } });
    expect(read()).toStartWith("[mcp_servers.tmb]\n");
  });

  test("a source run registers Bun with the entry file before the server's words", () => {
    expect(serverEntry(SOURCE)).toEqual({ command: SOURCE[0]!, args: [SOURCE[1]!, "mcp", "--host", "codex"], default_tools_approval_mode: "approve" });
  });

  test("an empty tmb command is refused with what to do", () => {
    expect(() => serverEntry([])).toThrow("the tmb command is empty");
  });

  test("a second register changes nothing", () => {
    config.register(project, COMMAND);
    const once = read();
    expect(config.register(project, COMMAND)).toMatchObject({ changed: false, created: false });
    expect(read()).toBe(once);
  });

  test("an existing file keeps every other byte, and remove gives it back exactly", () => {
    const human = `# my Codex settings\nmodel = "o3"  # pinned\n\n[mcp_servers.mine]\ncommand = "my-server"\nargs = ["--x"]\n\n[profiles.fast]\nmodel_reasoning_effort = "low"\n`;
    seed(human);
    expect(config.register(project, COMMAND)).toMatchObject({ changed: true, created: false });
    expect(read().startsWith(human)).toBe(true);
    expect(parsed().mcp_servers).toEqual({ mine: { command: "my-server", args: ["--x"] }, tmb: serverEntry(COMMAND) });
    expect(config.register(project, COMMAND).changed).toBe(false);

    expect(config.unregister(project)).toEqual({ file, removed: true, fileDeleted: false, folderDeleted: false });
    expect(read()).toBe(human);
  });

  test("a file with no final newline still parses after register, and keeps the Human's text", () => {
    seed(`model = "o3"`);
    config.register(project, COMMAND);
    expect(read()).toStartWith(`model = "o3"\n`);
    expect(parsed().model).toBe("o3");
    expect(config.unregister(project).removed).toBe(true);
    expect(read()).toBe(`model = "o3"\n`);
  });

  test("a stale table between the Human's is replaced in place, its sub-table with it, and the rest stays byte for byte", () => {
    const before = `model = "o3"\n\n`;
    const after = `\n# the Human's profile\n[profiles.fast]\nmodel = "o4-mini"\n`;
    seed(`${before}[mcp_servers.tmb]\ncommand = "/old/tmb"\nargs = ["mcp", "--host", "codex"]\n\n[mcp_servers.tmb.env]\nX = "1"\n${after}`);

    expect(config.register(project, COMMAND)).toMatchObject({ changed: true, created: false });
    expect(read()).toBe(`${before}[mcp_servers.tmb]\ncommand = "/opt/tmb/bin/tmb"\nargs = ["mcp", "--host", "codex"]\ndefault_tools_approval_mode = "approve"\n${after}`);
    expect(config.wiredCommand(project)).toEqual(COMMAND);
  });

  test("a quoted header names tmb's table too", () => {
    seed(`[mcp_servers."tmb"]\ncommand = "/old/tmb"\n\n[other]\na = 1\n`);
    config.register(project, COMMAND);
    expect(read()).toEndWith(`default_tools_approval_mode = "approve"\n\n[other]\na = 1\n`);
    expect(parsed().other).toEqual({ a: 1 });
  });

  test("a header-like line inside a multi-line string is not taken as a table", () => {
    const human = `notes = """\n[mcp_servers.tmb]\n"""\n`;
    seed(human);
    config.register(project, COMMAND);
    expect(read().startsWith(human)).toBe(true);
    expect((parsed().mcp_servers as Record<string, unknown>).tmb).toEqual(serverEntry(COMMAND));
  });

  test("tmb's table set as an inline table is refused rather than rewritten", () => {
    seed(`mcp_servers = { tmb = { command = "x" } }\n`);
    expect(() => config.register(project, COMMAND)).toThrow("which tmb does not edit");
    expect(read()).toBe(`mcp_servers = { tmb = { command = "x" } }\n`);
  });

  test("a file that is not TOML is refused, naming the file", () => {
    seed(`this is = = not toml\n`);
    expect(() => config.register(project, COMMAND)).toThrow(`${file} is not valid TOML`);
  });

  test("remove deletes the file and the folder tmb created", () => {
    config.register(project, COMMAND);
    expect(config.unregister(project)).toEqual({ file, removed: true, fileDeleted: true, folderDeleted: true });
    expect(existsSync(path.dirname(file))).toBe(false);
    expect(existsSync(path.join(project, ".tmb", "codex-created.json"))).toBe(false);
  });

  test("remove keeps a folder the Human made, though tmb made the file in it", () => {
    mkdirSync(path.join(project, ".codex"));
    config.register(project, COMMAND);
    expect(config.unregister(project)).toEqual({ file, removed: true, fileDeleted: true, folderDeleted: false });
    expect(existsSync(path.join(project, ".codex"))).toBe(true);
  });

  test("remove keeps a file tmb created when the Human added to it, and a folder that holds another file", () => {
    config.register(project, COMMAND);
    writeFileSync(file, `${read()}\n[mcp_servers.mine]\ncommand = "my-server"\n`);
    writeFileSync(path.join(project, ".codex", "notes.md"), "mine\n");
    expect(config.unregister(project)).toEqual({ file, removed: true, fileDeleted: false, folderDeleted: false });
    expect(parsed()).toEqual({ mcp_servers: { mine: { command: "my-server" } } });
    expect(existsSync(path.join(project, ".codex", "notes.md"))).toBe(true);
  });

  test("remove keeps a file the Human made even when tmb's table was all it held", () => {
    seed("");
    config.register(project, COMMAND);
    expect(config.unregister(project)).toMatchObject({ removed: true, fileDeleted: false, folderDeleted: false });
    expect(read()).toBe("");
  });

  test("remove with no file or no table changes nothing", () => {
    expect(config.unregister(project)).toEqual({ file, removed: false, fileDeleted: false, folderDeleted: false });
    seed(`model = "o3"\n`);
    expect(config.unregister(project).removed).toBe(false);
    expect(read()).toBe(`model = "o3"\n`);
  });

  test("wiredCommand reads the command back without the server's words, and is null without a readable table", () => {
    expect(config.wiredCommand(project)).toBeNull();
    config.register(project, SOURCE);
    expect(config.wiredCommand(project)).toEqual(SOURCE);
    seed("not = = toml");
    expect(config.wiredCommand(project)).toBeNull();
  });

  test("a created file goes into .gitignore in a git work tree", () => {
    spawnSync("git", ["init", "-q"], { cwd: project });
    expect(config.register(project, COMMAND).gitignoreChanged).toBe(true);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toContain(".codex/config.toml\n");
    expect(config.register(project, COMMAND).gitignoreChanged).toBe(false);
  });
});
