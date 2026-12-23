// tmb's one Codex entry for all projects, in the user's Codex folder: what init writes there and takes
// out of a project, what the automatic refresh leaves, and what remove does while other projects use it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { type Actor, openProjectStore, type Store, tieProgram, writeSetting } from "../../../../src/engine/index.ts";
import { refreshProject } from "../../../../src/cli/updates/refresh.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { excludeLines, git, statusLines } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
isolateCodexHome();

const COMMAND = ["/opt/tmb/bin/tmb"];
const NEWER = ["/opt/new/bin/tmb"];
const HUMAN: Actor = { kind: "human" };
const HUMAN_CONFIG = `# mine\nmodel = "o3"\n\n[projects."/work"]\ntrust_level = "trusted"\n`;
// Four spaces, so a rewrite of the file by tmb would show in git.
const HUMAN_HOOKS = `${JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }, null, 4)}\n`;

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-user-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const user = (name: string) => path.join(process.env.CODEX_HOME!, name);
const read = (file: string) => readFileSync(file, "utf8");
const listedProjects = () => (JSON.parse(read(user("tmb-projects.json"))) as { projects: string[] }).projects;
const tmbHookCount = (file: string) => (existsSync(file) ? read(file).split("hook --host codex ").length - 1 : 0);

function newProject(name: string): string {
  const dir = path.join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  return dir;
}

/** Commits a config and hooks file of the team's own in the project. */
function commitOwnFiles(dir: string): void {
  mkdirSync(path.join(dir, ".codex"));
  writeFileSync(path.join(dir, ".codex", "config.toml"), HUMAN_CONFIG);
  writeFileSync(path.join(dir, ".codex", "hooks.json"), HUMAN_HOOKS);
  git(dir, "add", ".codex");
  git(dir, "commit", "-q", "-m", "our Codex files");
}

/** Wires the project as a build before the user-wide entry did, in its own files. */
function wireAsEarlierBuild(dir: string, command: readonly string[] = COMMAND): void {
  mkdirSync(path.join(dir, ".tmb"), { recursive: true });
  adapter.parts.toolServer.register(dir, command);
  adapter.parts.hooksFile.install(dir, command);
}

function withStore<T>(dir: string, use: (store: Store) => T): T {
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** Records that `version` of tmb last wired the project, with Codex as its host. */
function tie(dir: string, version: string): void {
  withStore(dir, (store) => {
    tieProgram(store, HUMAN, { program: "tmb", version, command: [...COMMAND] });
    writeSetting(store, HUMAN, "host_roles", { codex: "planner" });
  });
}

const refresh = (dir: string, tmbCommand = COMMAND) => refreshProject({ projectDir: dir, program: { name: "tmb", version: "2.0.0" }, tmbCommand, adapters: [adapter] });

describe("init", () => {
  test("in a repo that commits its own config and hooks leaves git status clean and wires the user's folder", () => {
    const dir = newProject("app");
    commitOwnFiles(dir);
    adapter.setup(dir, COMMAND);
    expect(statusLines(dir)).toEqual([]);
    expect(read(path.join(dir, ".codex", "config.toml"))).toBe(HUMAN_CONFIG);
    expect(read(user("config.toml"))).toContain(`command = "${COMMAND[0]}"`);
    expect(read(user("config.toml"))).not.toContain("cwd");
    expect(tmbHookCount(user("hooks.json"))).toBe(6);
    expect(listedProjects()).toEqual([dir]);
    expect(adapter.wiredCommand(dir)).toEqual(COMMAND);
    expect(adapter.wiringGaps(dir)).toEqual([]);
  });

  test("keeps every other byte of the user's config, every other hook, the file modes and a symlink", () => {
    const real = path.join(root, "dotfiles-config.toml");
    writeFileSync(real, HUMAN_CONFIG);
    chmodSync(real, 0o600);
    symlinkSync(real, user("config.toml"));
    writeFileSync(user("hooks.json"), HUMAN_HOOKS);
    chmodSync(user("hooks.json"), 0o640);
    const dir = newProject("app");
    adapter.setup(dir, COMMAND);

    expect(read(real).startsWith(HUMAN_CONFIG)).toBe(true);
    expect(lstatSync(user("config.toml")).isSymbolicLink()).toBe(true);
    if (process.platform !== "win32") expect([statSync(real).mode & 0o777, statSync(user("hooks.json")).mode & 0o777, statSync(user("tmb-projects.json")).mode & 0o777]).toEqual([0o600, 0o640, 0o600]);
    expect(JSON.parse(read(user("hooks.json"))).hooks.SessionStart[0]).toEqual({ hooks: [{ type: "command", command: "echo mine" }] });
    expect(readdirSync(process.env.CODEX_HOME!).sort()).toEqual(["config.toml", "hooks.json", "tmb-projects.json"]);

    adapter.remove(dir);
    expect(read(real)).toBe(HUMAN_CONFIG);
    expect(JSON.parse(read(user("hooks.json")))).toEqual(JSON.parse(HUMAN_HOOKS));
    expect(existsSync(user("tmb-projects.json"))).toBe(false);
  });

  test("an entry that runs another program is replaced, in one line that names both", () => {
    const [first, second] = [newProject("one"), newProject("two")];
    adapter.setup(first, COMMAND);
    const lines = adapter.setup(second, NEWER).filter((line) => line.includes(COMMAND[0]!));
    expect(lines).toEqual([`Replaced the tmb program in ${user("config.toml")}: every project that uses this entry now runs \`${NEWER[0]}\`, not \`${COMMAND[0]}\`.`]);
    expect(adapter.wiredCommand(first)).toEqual(NEWER);
    expect(tmbHookCount(user("hooks.json"))).toBe(6);
    expect(read(user("hooks.json"))).not.toContain(COMMAND[0]!);
  });

  test.each([
    ["config.toml", "not = = toml"],
    ["hooks.json", "{ not json"],
    ["tmb-projects.json", '{ "projects": "mine" }'],
  ])("a user's %s it cannot read is named, and nothing is written", (name, text) => {
    writeFileSync(user(name), text);
    const dir = newProject("app");
    wireAsEarlierBuild(dir);
    const before = read(path.join(dir, ".codex", "config.toml"));
    expect(() => adapter.setup(dir, COMMAND)).toThrow(user(name));
    expect(readdirSync(process.env.CODEX_HOME!)).toEqual([name]);
    expect(read(user(name))).toBe(text);
    expect(read(path.join(dir, ".codex", "config.toml"))).toBe(before);
    expect(existsSync(path.join(dir, ".codex", "agents"))).toBe(false);
  });

  test("a project whose .codex is the user's Codex folder keeps the one entry", () => {
    const dir = newProject("home");
    process.env.CODEX_HOME = path.join(dir, ".codex");
    adapter.setup(dir, COMMAND);
    expect(adapter.setup(dir, COMMAND).filter((line) => line.startsWith("Removed"))).toEqual([]);
    expect(adapter.wiredCommand(dir)).toEqual(COMMAND);
    expect(adapter.needsSetup(dir)).toBe(false);
    expect(tmbHookCount(user("hooks.json"))).toBe(6);
    adapter.remove(dir);
    expect(existsSync(user("config.toml"))).toBe(false);
  });
});

describe("a project wired in its own files", () => {
  test("is moved by init: the files tmb made go, their git lines too, and nothing is wired twice", () => {
    const dir = newProject("app");
    wireAsEarlierBuild(dir);
    expect(adapter.needsSetup(dir)).toBe(true);
    adapter.refresh(dir, COMMAND);
    expect(excludeLines(dir)).toEqual(expect.arrayContaining(["/.codex/config.toml", "/.codex/hooks.json"]));

    const lines = adapter.setup(dir, COMMAND);
    expect(lines).toEqual(expect.arrayContaining(["Removed tmb's earlier hooks and the now-empty .codex/hooks.json.", "Removed the earlier tmb tool server and the now-empty .codex/config.toml."]));
    expect(readdirSync(path.join(dir, ".codex"))).toEqual(["agents"]);
    expect(excludeLines(dir).filter((line) => /config\.toml|hooks\.json/.test(line))).toEqual([]);
    expect(statusLines(dir)).toEqual([]);
    expect(tmbHookCount(user("hooks.json"))).toBe(6);
    expect(adapter.needsSetup(dir)).toBe(false);

    adapter.remove(dir);
    expect(readdirSync(dir).sort()).toEqual([".git", ".tmb"]);
  });

  test("in files the repo commits gets git's own bytes back", () => {
    const dir = newProject("app");
    commitOwnFiles(dir);
    wireAsEarlierBuild(dir);
    expect(statusLines(dir)).not.toEqual([]);
    adapter.setup(dir, COMMAND);
    expect(statusLines(dir)).toEqual([]);
    expect(read(path.join(dir, ".codex", "hooks.json"))).toBe(HUMAN_HOOKS);
  });

  test("with tmb's wiring committed, says that git shows its removal", () => {
    const dir = newProject("app");
    wireAsEarlierBuild(dir);
    git(dir, "add", "-f", ".codex");
    git(dir, "commit", "-q", "-m", "tmb's files");
    writeFileSync(path.join(dir, ".codex", "config.toml"), `model = "o3"\n\n${read(path.join(dir, ".codex", "config.toml"))}`);
    expect(adapter.setup(dir, COMMAND).some((line) => line.startsWith("git holds tmb's wiring in .codex/config.toml"))).toBe(true);
    expect(tmbHookCount(path.join(dir, ".codex", "hooks.json"))).toBe(0);
  });

  test("stays wired there through the automatic refresh, which writes nothing in the user's folder", () => {
    const dir = newProject("app");
    wireAsEarlierBuild(dir, NEWER);
    tie(dir, "1.0.0");
    expect(refresh(dir)).toContain("tmb refreshed this project's host files");
    expect(adapter.parts.toolServer.wiredCommand(dir)).toEqual(COMMAND);
    expect(tmbHookCount(path.join(dir, ".codex", "hooks.json"))).toBe(6);
    expect(readdirSync(process.env.CODEX_HOME!)).toEqual([]);
  });

  test("is no doctor finding beside the shared hooks, which stay silent there, but is one beside hooks an earlier build put in the user's file", () => {
    const [old, moved] = [newProject("old"), newProject("moved")];
    adapter.setup(old, COMMAND);
    adapter.remove(old);
    wireAsEarlierBuild(old);
    adapter.setup(moved, COMMAND);
    expect(adapter.wiringGaps(old).some((gap) => gap.includes("twice"))).toBe(false);
    writeFileSync(user("hooks.json"), read(user("hooks.json")).replaceAll("--shared ", ""));
    expect(adapter.wiringGaps(old).some((gap) => gap.includes("runs each of them twice"))).toBe(true);
    adapter.setup(old, COMMAND);
    expect(adapter.wiringGaps(old)).toEqual([]);
  });
});

describe("the automatic refresh", () => {
  test("brings the entry of a project already on it up to date", () => {
    const dir = newProject("app");
    adapter.setup(dir, COMMAND);
    tie(dir, "1.0.0");
    const hooks = JSON.parse(read(user("hooks.json")));
    delete hooks.hooks.SubagentStop;
    writeFileSync(user("hooks.json"), JSON.stringify(hooks));
    expect(adapter.wiringGaps(dir)).toEqual([`${user("hooks.json")} does not wire the SubagentStop hook of tmb's`]);
    expect(refresh(dir, NEWER)).toContain("tmb refreshed this project's host files");
    expect(adapter.wiredCommand(dir)).toEqual(NEWER);
    expect(tmbHookCount(user("hooks.json"))).toBe(6);
    expect(existsSync(path.join(dir, ".codex", "config.toml"))).toBe(false);
  });

  test("after another program's init took over the entry, names the program that wired the project before, at the same version too", () => {
    const [mine, other] = [newProject("mine"), newProject("other")];
    adapter.setup(mine, ["/opt/tmb/bin/tmb-dev"]);
    withStore(mine, (store) => {
      tieProgram(store, HUMAN, { program: "tmb-dev", version: "2.0.0", command: ["/opt/tmb/bin/tmb-dev"] });
      writeSetting(store, HUMAN, "host_roles", { codex: "planner" });
    });
    expect(refresh(mine)).toBeNull();
    adapter.setup(other, COMMAND);
    expect(refresh(mine)).toStartWith("tmb refreshed this project's host files from tmb-dev 2.0.0 to tmb 2.0.0:");
    expect(read(path.join(mine, ".git", "hooks", "pre-push"))).toContain(COMMAND[0]!);
    expect(refresh(mine)).toBeNull();
  });

  test("wires no project that is wired nowhere", () => {
    const [on, off] = [newProject("on"), newProject("off")];
    adapter.setup(on, COMMAND);
    adapter.refresh(off, COMMAND);
    expect(listedProjects()).toEqual([on]);
    expect(existsSync(path.join(off, ".codex", "config.toml"))).toBe(false);
    expect(adapter.wiredCommand(off)).toBeNull();
    expect(adapter.needsSetup(off)).toBe(true);
  });
});

describe("remove", () => {
  test("with two projects on the entry the first removal keeps it, saying why, and the last takes it out", () => {
    const [first, second] = [newProject("one"), newProject("two")];
    adapter.setup(first, COMMAND);
    adapter.setup(second, COMMAND);
    expect(adapter.remove(first)).toContain(`Kept the tmb tool server and hooks in ${process.env.CODEX_HOME}: 1 other project uses them (${second}).`);
    expect(listedProjects()).toEqual([second]);
    expect(adapter.wiredCommand(first)).toBeNull();
    expect(adapter.wiredCommand(second)).toEqual(COMMAND);
    expect(tmbHookCount(user("hooks.json"))).toBe(6);

    adapter.remove(second);
    expect(readdirSync(process.env.CODEX_HOME!)).toEqual([]);
  });

  test("a listed project whose record is gone does not keep the entry", () => {
    const [first, second] = [newProject("one"), newProject("two")];
    adapter.setup(first, COMMAND);
    adapter.setup(second, COMMAND);
    rmSync(first, { recursive: true });
    adapter.remove(second);
    expect(readdirSync(process.env.CODEX_HOME!)).toEqual([]);
  });

  test("a project not on the list leaves the entry alone", () => {
    const [on, off] = [newProject("on"), newProject("off")];
    adapter.setup(on, COMMAND);
    expect(adapter.remove(off)).toContain("No tmb tool server found in .codex/config.toml; nothing to remove.");
    expect(adapter.wiredCommand(on)).toEqual(COMMAND);
  });

  test("a user's config it cannot read is named, and the project keeps its files", () => {
    const dir = newProject("app");
    adapter.setup(dir, COMMAND);
    writeFileSync(user("config.toml"), "not = = toml");
    expect(() => adapter.remove(dir)).toThrow(`${user("config.toml")} is not valid TOML`);
    expect(existsSync(path.join(dir, ".codex", "agents", "worker.toml"))).toBe(true);
    expect(tmbHookCount(user("hooks.json"))).toBe(6);
  });
});
