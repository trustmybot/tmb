// Where tmb's tool server is registered: the user's private entry in a git work tree, the folder's own
// .mcp.json outside one, and the move from the second to the first for a project an earlier build set up.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter, settingsFile, toolServer } from "../../../../src/adapters/claude-code/index.ts";
import { serverEntry } from "../../../../src/adapters/claude-code/mcp-json.ts";
import { privateTmbEntry, userConfigFile } from "../../../lib/fake-host.ts";
import { excludeLines, git, statusLines } from "../../../lib/git.ts";
import { BINARY, EXE, gitInit, project, readJson, SOURCE, useTempProject } from "./adapter-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

const savedPath = process.env.PATH;
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
const mcpFile = () => path.join(project, ".mcp.json");
/** A .mcp.json laid out as tmb's writer never would, so only git's own bytes equal it. */
const COMMITTED = '{ "mcpServers": { "other": { "command": "other-server" } } }';

beforeEach(() => {
  process.env.CLAUDE_CONFIG_DIR = path.join(project, ".no-claude");
});

afterEach(() => {
  process.env.PATH = savedPath;
  process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  delete process.env.FAKE_CLAUDE_FAILS;
});

function repoWith(mcpJson: string | null): void {
  gitInit(project);
  writeFileSync(path.join(project, ".gitignore"), ".no-claude/\n");
  if (mcpJson !== null) writeFileSync(mcpFile(), mcpJson);
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
}

/** What a build that kept the entry in .mcp.json left there and in the settings. */
function wiredByEarlierBuild(): void {
  toolServer.mcpJson.register(project, BINARY);
  settingsFile.install(project, BINARY);
}

function userConfig(): Record<string, any> {
  return readJson(userConfigFile()) as Record<string, any>;
}

function writeUserConfig(config: unknown): void {
  mkdirSync(path.dirname(userConfigFile()), { recursive: true });
  writeFileSync(userConfigFile(), JSON.stringify(config));
}

const enabled = () => (readJson(settingsFile.path(project)) as { enabledMcpjsonServers?: string[] }).enabledMcpjsonServers;
const repoKey = () => git(project, "rev-parse", "--show-toplevel");

describe("in a git work tree", () => {
  test("setup leaves git status clean and a committed .mcp.json as it is; the private entry runs this tmb", () => {
    repoWith(COMMITTED);
    adapter.setup(project, SOURCE);
    expect(statusLines(project)).toEqual([]);
    expect(readFileSync(mcpFile(), "utf8")).toBe(COMMITTED);
    expect(privateTmbEntry(project)).toMatchObject({ command: SOURCE[0], args: [SOURCE[1], "mcp", "--host", "claude-code"] });
    expect(enabled()).toBeUndefined();
    expect(adapter.wiredCommand(project)).toEqual(SOURCE);
    expect(adapter.wiringGaps(project, SOURCE)).toEqual([]);
  });

  test("setup makes no .mcp.json where there is none", () => {
    repoWith(null);
    adapter.setup(project, BINARY);
    expect(statusLines(project)).toEqual([]);
    expect(existsSync(mcpFile())).toBe(false);
  });

  test("setup and remove change only tmb's entry in the user's config", () => {
    repoWith(null);
    const mine = { type: "stdio", command: "mine", args: [], env: {} };
    const before = { theme: "dark", projects: { "/elsewhere": { mcpServers: { tmb: mine } }, [repoKey()]: { allowedTools: ["x"], mcpServers: { mine } } } };
    writeUserConfig(before);
    adapter.setup(project, BINARY);
    adapter.setup(project, SOURCE);
    const after = userConfig();
    expect(after.projects[repoKey()].mcpServers.tmb.command).toBe(SOURCE[0]);
    delete after.projects[repoKey()].mcpServers.tmb;
    expect(after).toEqual(before);
    adapter.remove(project);
    expect(userConfig()).toEqual(before);
  });

  test("an entry that runs the command already is left alone, whatever fields Claude Code added", () => {
    repoWith(null);
    writeUserConfig({ projects: { [repoKey()]: { mcpServers: { tmb: { type: "stdio", ...serverEntry(BINARY), env: { A: "b" } } } } } });
    process.env.FAKE_CLAUDE_FAILS = "add,remove";
    expect(toolServer.register(project, BINARY).changed).toBe(false);
  });

  test("a changed entry is put back with its variables when the add fails, and the failure names the command", () => {
    repoWith(null);
    const old = { type: "stdio", command: "/old/tmb", args: ["mcp"], env: { A: "b=c d" } };
    writeUserConfig({ projects: { [repoKey()]: { mcpServers: { tmb: old } } } });
    process.env.FAKE_CLAUDE_FAILS = `add ${EXE}`;
    expect(() => toolServer.register(project, BINARY)).toThrow(/`claude mcp add -s local tmb -- .*` exited 1: the fake claude fails mcp add; the entry it replaced was put back/);
    expect(userConfig().projects[repoKey()].mcpServers.tmb).toEqual(old);
    process.env.FAKE_CLAUDE_FAILS = "add";
    expect(() => toolServer.register(project, BINARY)).toThrow(/which ran `\/old\/tmb mcp`, could not be put back/);
  });

  test("a subfolder and a linked worktree find the main checkout's entry", () => {
    repoWith(null);
    adapter.setup(project, BINARY);
    const sub = path.join(project, "sub");
    mkdirSync(sub);
    const worktree = path.join(project, ".no-claude", "wt");
    git(project, "worktree", "add", "-q", worktree);
    for (const dir of [sub, worktree]) expect(toolServer.wiredCommand(dir)).toEqual(BINARY);
    expect(toolServer.gaps(worktree, BINARY)).toEqual([]);
  });

  test("doctor's gaps name a missing entry, another command and a config that cannot be read", () => {
    repoWith(null);
    expect(toolServer.gaps(project, BINARY)).toEqual([`${userConfigFile()} does not register the tmb tool server for this repo`]);
    adapter.setup(project, BINARY);
    expect(adapter.wiringGaps(project, BINARY)).toEqual([]);
    expect(toolServer.gaps(project, SOURCE)).toEqual([`${userConfigFile()} registers the tmb tool server with another command than this tmb's`]);
    writeFileSync(userConfigFile(), "{ not json");
    expect(toolServer.gaps(project, BINARY)[0]).toContain(`${userConfigFile()} cannot be read`);
    expect(toolServer.wiredCommand(project)).toBeNull();
  });
});

describe("a project an earlier build set up in .mcp.json", () => {
  test("moves to the private entry, and .mcp.json gets git's bytes back when only tmb's entry differed", () => {
    repoWith(COMMITTED);
    wiredByEarlierBuild();
    expect(statusLines(project)).toContain(" M .mcp.json");
    expect(adapter.wiredCommand(project)).toEqual(BINARY);
    expect(adapter.wiringGaps(project, BINARY).join("\n")).toContain(".mcp.json still registers the tmb tool server");

    adapter.setup(project, BINARY);
    expect(statusLines(project)).toEqual([]);
    expect(readFileSync(mcpFile(), "utf8")).toBe(COMMITTED);
    expect(enabled()).toBeUndefined();
    expect(privateTmbEntry(project)).toMatchObject({ command: EXE });
    expect(adapter.wiringGaps(project, BINARY)).toEqual([]);
  });

  test("a committed file with no server list gets its bytes back too", () => {
    repoWith("{}\n");
    wiredByEarlierBuild();
    adapter.setup(project, BINARY);
    expect(readFileSync(mcpFile(), "utf8")).toBe("{}\n");
  });

  test("the Human's own uncommitted servers stay, and so do the other enabled ones", () => {
    repoWith(COMMITTED);
    const servers = { other: { command: "other-server" }, mine: { command: "mine" } };
    writeFileSync(mcpFile(), JSON.stringify({ mcpServers: servers }));
    mkdirSync(path.join(project, ".claude"));
    writeFileSync(settingsFile.path(project), JSON.stringify({ enabledMcpjsonServers: ["mine"] }));
    wiredByEarlierBuild();
    adapter.setup(project, BINARY);
    expect(readJson(mcpFile())).toEqual({ mcpServers: servers });
    expect(enabled()).toEqual(["mine"]);
  });

  test("a .mcp.json tmb made goes, with its line in .git/info/exclude, so a later one of the Human's shows to git", () => {
    repoWith(null);
    wiredByEarlierBuild();
    adapter.writeRoles(project, []);
    expect(excludeLines(project)).toContain("/.mcp.json");
    adapter.setup(project, BINARY);
    expect(existsSync(mcpFile())).toBe(false);
    expect(excludeLines(project)).not.toContain("/.mcp.json");
    writeFileSync(mcpFile(), COMMITTED);
    adapter.setup(project, BINARY);
    expect(statusLines(project)).toEqual(["?? .mcp.json"]);
  });

  test("a tmb entry git itself holds is left with its enabled line, in one line, and is no gap", () => {
    repoWith(JSON.stringify({ mcpServers: { tmb: serverEntry(["/theirs/tmb"]) } }));
    settingsFile.install(project, BINARY);
    const lines = adapter.setup(project, BINARY);
    expect(lines.filter((line) => line.includes("left as it is"))).toHaveLength(1);
    expect(statusLines(project)).toEqual([]);
    expect(enabled()).toEqual(["tmb"]);
    expect(adapter.wiredCommand(project)).toEqual(BINARY);
    expect(adapter.wiringGaps(project, BINARY)).toEqual([]);
  });

  test("a `claude` that fails leaves .mcp.json and the enabled entry as they are, and the failure names the command", () => {
    repoWith(COMMITTED);
    wiredByEarlierBuild();
    const before = readFileSync(mcpFile(), "utf8");
    process.env.FAKE_CLAUDE_FAILS = "add";
    expect(() => adapter.setup(project, BINARY)).toThrow(/`claude mcp add -s local tmb -- .*` exited 1: the fake claude fails mcp add/);
    expect(readFileSync(mcpFile(), "utf8")).toBe(before);
    expect(enabled()).toEqual(["tmb"]);
    expect(adapter.wiredCommand(project)).toEqual(BINARY);
  });

  // Windows links need extra rights.
  test.skipIf(process.platform === "win32")("a missing `claude` leaves .mcp.json as it is, and the failure says so", () => {
    repoWith(COMMITTED);
    wiredByEarlierBuild();
    const before = readFileSync(mcpFile(), "utf8");
    // git alone: its own folder may hold a real claude, which no test may run.
    const onlyGit = path.join(project, ".no-claude", "bin");
    mkdirSync(onlyGit, { recursive: true });
    symlinkSync(Bun.which("git", { PATH: savedPath! })!, path.join(onlyGit, "git"));
    process.env.PATH = onlyGit;
    expect(() => adapter.setup(project, BINARY)).toThrow(/`claude mcp add -s local tmb -- .*` could not run: no `claude` is on the PATH/);
    expect(readFileSync(mcpFile(), "utf8")).toBe(before);
  });

  test("remove takes tmb's entry out of both places and leaves the rest", () => {
    repoWith(COMMITTED);
    adapter.setup(project, BINARY);
    wiredByEarlierBuild();
    const lines = adapter.remove(project).join("\n");
    expect(lines).toContain(`Removed the tmb tool server from ${userConfigFile()}.`);
    expect(lines).toContain("Removed the tmb tool server from .mcp.json.");
    expect(privateTmbEntry(project)).toBeUndefined();
    expect(readFileSync(mcpFile(), "utf8")).toBe(COMMITTED);
    expect(statusLines(project)).toEqual([]);
  });
});

describe("a workspace folder in no git work tree", () => {
  test("keeps the entry in its own .mcp.json, enabled, and never runs claude", () => {
    process.env.FAKE_CLAUDE_FAILS = "add,remove";
    adapter.setup(project, BINARY);
    expect(readJson(mcpFile())).toEqual({ mcpServers: { tmb: serverEntry(BINARY) } });
    expect(enabled()).toEqual(["tmb"]);
    expect(existsSync(userConfigFile())).toBe(false);
    expect(adapter.wiredCommand(project)).toEqual(BINARY);
    expect(adapter.wiringGaps(project, BINARY)).toEqual([]);
    adapter.remove(project);
    expect(existsSync(mcpFile())).toBe(false);
  });
});

describe("the wired command read from .mcp.json", () => {
  test("no entry, a file that cannot be read, or an entry with no program wires nothing", () => {
    expect(adapter.wiredCommand(project)).toBeNull();
    writeFileSync(mcpFile(), "{ not json");
    expect(adapter.wiredCommand(project)).toBeNull();
    writeFileSync(mcpFile(), JSON.stringify({ mcpServers: { tmb: { args: ["mcp"] } } }));
    expect(adapter.wiredCommand(project)).toBeNull();
  });
});
