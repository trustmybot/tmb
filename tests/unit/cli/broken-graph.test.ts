// A graph that cannot be used, as the commands and reports meet it: each names it with the lookups'
// line and fix and goes on with the other repos. Each command runs without the test flag, on a machine of
// its own, with tool installs off: in this process, but for the damaged file of a project with one repo,
// where each is a child.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { watchBackgroundBuilds } from "../../lib/background-build.ts";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { fakeClaudeFolder } from "../../lib/fake-host.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { initLog } from "../../lib/init-log.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { openRecord, runTool, type TestRecord } from "../../lib/record.ts";
import { copyIndexedProject, firstCommit, installsOffState, tmbHere } from "./graph-project-fixtures.ts";

setDefaultTimeout(30_000);

let scratch: string;
let env: Record<string, string>;

/** The environment of a machine in `scratch`, with its programs written there. */
function machine(scratch: string): Record<string, string> {
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  return {
    PATH: `${signedOutGh(scratch).bin}${path.delimiter}${fakeClaudeFolder(scratch)}${path.delimiter}${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
    HOME: path.join(scratch, "home"),
    XDG_STATE_HOME: path.join(scratch, "xdg-state"),
    XDG_CACHE_HOME: path.join(scratch, "xdg-cache"),
    XDG_CONFIG_HOME: path.join(scratch, "xdg-config"),
    CLAUDE_CONFIG_DIR: path.join(scratch, "claude-config"),
    TMB_STATE_DIR: installsOffState(),
    TMB_NO_UPDATE: "1",
    TMB_NO_FEEDBACK: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
}

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-broken-graph-")));
  env = machine(scratch);
});

afterEach(() => {
  // A test that left something read-only would otherwise keep the folder on disk.
  spawnSync("chmod", ["-R", "u+w", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

const run = (dir: string, command: string, args: string[], input?: string) => spawnSync(command, args, { cwd: dir, env, encoding: "utf8", input });
const tmb = (dir: string, ...args: string[]) => tmbHere(dir, args, { env });
/** The same command as a process of its own. */
const tmbChild = (dir: string, args: string[], input?: string) => run(dir, process.execPath, [CLI_ENTRY, ...args], input);

const project = (): Promise<string> => copyIndexedProject(scratch, "project", { ".": { "a.ts": "export function pick() {}\n" } }, machine);

/** Uses a project no init set up, with only its record and the graph of `files`, or of an empty commit. */
async function withGraphOf<T>(files: Record<string, string>, use: (dir: string, record: TestRecord) => Promise<T>): Promise<T> {
  const dir = path.join(scratch, "project");
  firstCommit(dir, files);
  const record = openRecord({ base_branch: "main" }, dir);
  try {
    await buildFirstGraph(dir, record.store);
    return await use(dir, record);
  } finally {
    record.close();
  }
}

function damage(file: string): void {
  rmSync(`${file}-wal`, { force: true });
  rmSync(`${file}-shm`, { force: true });
  writeFileSync(file, "not a database at all ".repeat(200));
}

const SESSION_START = ["hook", "session-start", "--host", "claude-code"];
const sessionStartInput = (dir: string): string => JSON.stringify({ session_id: "s", cwd: dir, hook_event_name: "SessionStart", source: "startup" });
const sessionStart = async (dir: string): Promise<string> => (await tmbHere(dir, SESSION_START, { env, input: sessionStartInput(dir) })).stdout;

const count = (text: string, part: string): number => text.split(part).length - 1;

/** Leaves a database as Linux leaves it after its last close: all of it in the file, no -wal or -shm. */
function dropSideFiles(file: string): void {
  const db = new Database(file);
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  rmSync(`${file}-wal`, { force: true });
  rmSync(`${file}-shm`, { force: true });
}

describe("a workspace with one damaged graph", () => {
  async function workspace(): Promise<string> {
    const files = { "a.ts": "export function pick() {}\n" };
    const root = await copyIndexedProject(scratch, "workspace", { one: files, two: files }, machine);
    damage(path.join(root, "one/.code-graph/graph.db"));
    writeFileSync(path.join(root, "two/b.ts"), "export function newer() {}\n");
    run(path.join(root, "two"), "git", ["add", "-A"]);
    run(path.join(root, "two"), "git", ["commit", "-q", "-m", "second"]);
    return root;
  }
  const BROKEN = "The code graph of the repo one cannot be built: its graph file ";
  const FIX = "(file is not a database). To fix it, delete ";

  test("a build brings the other repo up to date and names the broken one with its fix", async () => {
    const result = await tmb(await workspace(), "dashboard", "--build-graph");
    expect(result.status).toBe(1);
    const [one, two] = JSON.parse(result.stdout) as { repo: string; files?: number; error?: string }[];
    expect(two).toMatchObject({ repo: "two", files: 2 });
    expect(one!.error).toStartWith(BROKEN);
    expect(one!.error).toContain(FIX);
  });

  test("tools lists the other repo and names the broken one with its fix", async () => {
    const root = await workspace();
    const result = await tmb(root, "tools");
    expect(result.status).toBe(1);
    expect(result.stdout).toStartWith("two: typescript: ");
    expect(result.stderr).toStartWith(`tmb tools: ${BROKEN}`);
    expect(result.stderr).toContain(FIX);
    const [one, two] = JSON.parse((await tmb(root, "tools", "--json")).stdout) as { repo: string; tools: unknown; error?: string }[];
    expect(one).toMatchObject({ repo: "one", tools: null });
    expect(one!.error).toContain(FIX);
    expect(two!.tools).toHaveLength(1);
    const install = await tmb(root, "tools", "install");
    expect(install.status).toBe(1);
    expect(install.stderr).toContain(BROKEN);
    // The other repo's languages are still read, and their tool looked for.
    expect(install.stderr).toContain("the TypeScript compiler was not installed");
  });

  test("doctor keeps the other repo's graph line and names the broken one once", async () => {
    const { stdout, status } = await tmb(await workspace(), "doctor");
    expect(status).toBe(1);
    expect(count(stdout, BROKEN)).toBe(1);
    expect(stdout).toContain(FIX);
    expect(stdout).toContain("code graph of two");
    expect(stdout).not.toContain("the check itself failed");
  });

  test("the session start names it once", async () => {
    const output = await sessionStart(await workspace());
    expect(count(output, BROKEN)).toBe(1);
    expect(output).toContain(FIX);
  });

  test("init run again names it and goes on with the other repo", async () => {
    const root = await workspace();
    const builds = watchBackgroundBuilds(path.join(scratch, "builds"));
    Object.assign(env, builds.env);
    const result = await tmb(root, "init", "--host", "claude-code");
    // Before any check, so a failed one does not remove the folder under the build.
    await builds.untilEnded(1);
    expect(result.status).toBe(0);
    const log = initLog(root);
    expect(log).toContain(`\n${BROKEN}`);
    expect(log).toContain("\nUpdating the code graph of two in the background;");
    // The screen only says that something is left: the planner reads what from its session start.
    expect(result.stdout).toContain("Some things are left;");
    const session = await sessionStart(root);
    expect(count(session, BROKEN)).toBe(1);
    expect(session).toContain(FIX);
  });
});

describe("a graph that cannot be used", () => {
  const PREFIX = "The code graph of this project cannot be built: ";

  for (const [name, target, mode] of [
    ["a read-only file", ".code-graph/graph.db", 0o444],
    ["a read-only folder", ".code-graph", 0o555],
  ] as const) {
    test(`${name}: a build, doctor and the session start say the lookups' line and fix`, async () => {
      const dir = await project();
      // Held open, so the record keeps its side files and opens in a read-only folder on every system.
      const record = new Database(path.join(dir, ".tmb/trajectory.db"));
      record.query("PRAGMA user_version").get();
      chmodSync(path.join(dir, target), mode);
      const line = `${PREFIX}${path.join(dir, target)} is not writable`;
      const fix = `\`chmod u+w ${path.join(dir, target)}\``;
      const build = await tmb(dir, "dashboard", "--build-graph");
      expect(build.status).toBe(1);
      expect(build.stderr).toStartWith(line);
      expect(build.stderr).toContain(fix);
      const doctor = await tmb(dir, "doctor");
      expect(doctor.status).toBe(1);
      expect(count(doctor.stdout, line)).toBe(1);
      expect(doctor.stdout).toContain(fix);
      const session = await sessionStart(dir);
      expect(count(session, line)).toBe(1);
      expect(session).toContain(fix);
      record.close();
    });
  }

  test("a read-only folder with no side files: each command and the session start name the folder, never an unreadable record", async () => {
    const dir = await project();
    const folder = path.join(dir, ".tmb");
    dropSideFiles(path.join(folder, "trajectory.db"));
    chmodSync(folder, 0o555);
    const line = `${folder} is not writable (`;
    const fix = `\`chmod u+w ${folder}\``;
    const never = /not a readable|cannot be read|could not read|cannot read|[Mm]ove (it|the record)/;
    for (const args of [["dashboard", "--build-graph"], ["tools"], ["tools", "install"], ["config"], ["issue", "list"]]) {
      const result = await tmb(dir, ...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toStartWith(`tmb: cannot use the record: ${line}`);
      expect(result.stderr).toContain(fix);
      expect(result.stderr).not.toMatch(never);
    }
    const doctor = await tmb(dir, "doctor");
    expect(doctor.status).toBe(1);
    expect(doctor.stdout).toContain(line);
    expect(doctor.stdout).toContain(fix);
    expect(doctor.stdout).not.toMatch(never);
    const session = await sessionStart(dir);
    expect(session).toContain(line);
    expect(session).toContain(fix);
    expect(session).not.toMatch(never);
  });

  test("a healthy graph whose side files are gone is not reported", async () => {
    const dir = await project();
    const file = path.join(dir, ".code-graph/graph.db");
    const db = new Database(file);
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    expect(await sessionStart(dir)).not.toContain("cannot be built");
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
    expect((await tmb(dir, "doctor")).stdout).not.toContain("cannot be built");
  });

  test("an older graph is no fault: the session start names no unusable graph", async () => {
    const dir = await project();
    const db = new Database(path.join(dir, ".code-graph/graph.db"));
    db.run("PRAGMA user_version = 1");
    db.close();
    expect(await sessionStart(dir)).not.toContain("cannot be built");
  });

  test("a newer code-graph's graph: doctor and the session start give the refusal's line", async () => {
    const dir = await project();
    const db = new Database(path.join(dir, ".code-graph/graph.db"));
    db.run("PRAGMA user_version = 100000");
    db.close();
    const line = `${PREFIX}its graph file ${path.join(dir, ".code-graph/graph.db")} (schema 100000) was written by a code-graph newer than the one in use. To fix it, run \`tmb code-graph install\``;
    expect((await tmb(dir, "doctor")).stdout).toContain(line);
    expect(await sessionStart(dir)).toContain(line);
  });

  test("a damaged file: the commands give the same line, never only SQLite's", async () => {
    const dir = await project();
    const file = path.join(dir, ".code-graph/graph.db");
    damage(file);
    const line = `${PREFIX}its graph file ${file} is damaged (file is not a database). To fix it, delete `;
    expect(tmbChild(dir, ["dashboard", "--build-graph"]).stderr).toStartWith(line);
    expect(tmbChild(dir, ["tools"]).stderr).toStartWith(`tmb tools: ${line}`);
    expect(tmbChild(dir, ["doctor"]).stdout).toContain(line);
    expect(tmbChild(dir, SESSION_START, sessionStartInput(dir)).stdout).toContain(line);
  });
});

test("code_graph_map of a repo with only an empty commit answers with no directories", async () => {
  const answer = await withGraphOf({}, (dir, { store }) => runTool("code_graph_map", store, { kind: "agent", role: "planner", host: "test" }, {}, { projectDir: dir }));
  expect((answer as { dirs: unknown[] }).dirs).toEqual([]);
});

test("tools names the languages of a shared tool on one line", async () => {
  const { stdout } = await withGraphOf({ "a.ts": "export function pick() {}\n", "b.js": "export function other() {}\n" }, (dir) => tmb(dir, "tools"));
  const tools = stdout.trimEnd().split("\n");
  expect(tools).toHaveLength(1);
  expect(tools[0]).toStartWith("javascript and typescript: the TypeScript compiler is missing");
});
