// After an update, a project's host files catch up by themselves (trustmybot/tmb#128): when a session
// starts under the wired program and another version, tmb redoes init's wiring for each host the
// project is set up for. It never waits for a task or a run, leaves another program's project alone
// and never fails the session. The host is made up: what each adapter writes is its own tests'.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { openRecord, refreshesOf } from "../../lib/record.ts";
import { hookWithGateFirst, pushGateOffLine, wireProject } from "../../lib/wired-project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "a" };
const A = "1.0.0";
const B = "1.1.0";
const commandOf = (program: string): string[] => [path.join(tmpdir(), "tmb bin", program)];

let root: string;
/** What the made-up host's next refresh says it did, the edited files it kept, and why it fails. */
let next: { lines: string[]; conflicts: { file: string; shipped: boolean }[]; fails: string | null };
const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-refresh-"));
  process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
  process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
  next = { lines: ["Wrote the host's file."], conflicts: [], fails: null };
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

/** The made-up host's wiring: one file that holds the command it runs. */
const hostFile = (dir: string) => path.join(dir, "host-a.json");
const wired = (dir: string) => (existsSync(hostFile(dir)) ? (JSON.parse(readFileSync(hostFile(dir), "utf8")) as string[]) : null);

const host = {
  id: "a",
  name: "Host A",
  detect: () => ({ installed: true }),
  setup(dir: string, command: readonly string[]) {
    openRecord({}, dir).store.close();
    writeFileSync(hostFile(dir), JSON.stringify(command));
    return ["Wrote the host's file."];
  },
  refresh(dir: string, command: readonly string[]) {
    if (next.fails !== null) throw new Error(next.fails);
    writeFileSync(hostFile(dir), JSON.stringify(command));
    return next.lines;
  },
  conflicts: () => next.conflicts,
  wiredCommand: wired,
} as unknown as HostAdapter;

function newProject(): string {
  const dir = path.join(root, "p");
  mkdirSync(dir);
  expect(spawnSync("git", ["init", "-q"], { cwd: dir, timeout: 10_000 }).status).toBe(0);
  return dir;
}

/** What `tmb init` of `program` at `version` leaves: the host's wiring, git's push hook, the tie and the host setting. */
async function wire(dir: string, version: string, program = "tmb"): Promise<void> {
  await runInit({ projectDir: dir, tmbCommand: commandOf(program), program: { name: program, version }, adapters: [host], supportedHostIds: ["a"], flags: {}, out: () => {} });
}

function withStore<T>(dir: string, use: (store: Store) => T): T {
  const opened = openRecord({}, dir);
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

const tie = (dir: string) => withStore(dir, (store) => JSON.parse(store.newestSettingChange("program", null, true)!.newValue!) as { program: string; version: string; command: string[] });
/** Adds a program row to the record, wiring nothing. */
const tieRow = (dir: string, program: string, version: string) =>
  withStore(dir, (store) => void store.recordSettingChange(HUMAN, { key: "program", oldValue: null, newValue: JSON.stringify({ program, version, command: commandOf(program) }) }));
const refresh = (dir: string, version = B, program = "tmb") => refreshProject({ projectDir: dir, program: { name: program, version }, tmbCommand: commandOf("tmb"), adapters: [host] });
/** The refreshes the record holds: each a change of the program tie whose event names the refresh. */
const refreshes = (dir: string) => withStore(dir, refreshesOf);

describe("refreshing a project's host files after an update", () => {
  test("a project wired by A, opened by B, is rewired, tied to B, and keeps one refresh with what it changed", async () => {
    const dir = newProject();
    await wire(dir, A);

    const line = refresh(dir);
    expect(line).toContain(`tmb refreshed this project's host files from tmb ${A} to ${B}`);
    expect(line).toContain("takes effect from the next session");
    expect(refreshes(dir)).toHaveLength(1);
    expect(refreshes(dir)[0]).toMatchObject({ program: "tmb", from: A, to: B, hosts: ["a"] });
    expect(refreshes(dir)[0]!.changed).toContain("Wrote the host's file.");
    expect(tie(dir)).toEqual({ program: "tmb", version: B, command: commandOf("tmb") });
  });

  test("an edited file the host kept counts as no change, is named with how to take tmb's, is written to the conflict log and fails nothing (trustmybot/tmb#461)", async () => {
    const dir = newProject();
    await wire(dir, A);
    next.lines = [".claude/agents/reviewer.md differs from what tmb wrote, so it was kept as yours; delete it and run tmb init."];
    next.conflicts = [{ file: ".claude/agents/reviewer.md", shipped: true }];
    const log = path.join(dir, ".tmb", "init-conflicts.log");

    expect(refresh(dir)).toContain(`tmb refreshed this project's host files from tmb ${A} to ${B}: nothing else in them needed to change.`);
    expect(refreshes(dir)[0]!.changed).toEqual([]);
    expect(readFileSync(log, "utf8")).toStartWith(".claude/agents/reviewer.md: this version still ships it; ");

    // Settled: the next refresh deletes the log.
    next = { lines: ["Wrote the host's file."], conflicts: [], fails: null };
    refresh(dir, "1.2.0");
    expect(existsSync(log)).toBe(false);
  });

  test("a file without tmb's mark is named with the step that takes tmb's, and is no change", async () => {
    const dir = newProject();
    await wire(dir, A);
    const file = ".claude/skills/tmb-planning/SKILL.md";
    next.lines = ["Wrote the host's file.", `${file} is not tmb's, so it was kept as it is and the tmb-planning skill was not written.`];

    const line = refresh(dir)!;
    expect(line).toContain(`to ${B}: 1 change, kept in the record.`);
    expect(line).toEndWith(
      `Not updated, as it is edited or not tmb's: ${file}. To take tmb's version, move or delete the file (for a skill, its whole folder), then run \`tmb init --host a\`.`,
    );
    expect(refreshes(dir)[0]!.changed).toEqual(["Wrote the host's file."]);
  });

  test("of more than three kept files, the line names three and points to doctor for the rest", async () => {
    const dir = newProject();
    await wire(dir, A);
    const kept = (names: string[]) => names.map((name) => `${name}.md is not tmb's, so it was kept as it is and the ${name} role was not written.`);
    next.lines = kept(["a", "b", "c"]);
    expect(refresh(dir)).toContain("as they are edited or not tmb's: a.md, b.md and c.md. To take");
    next.lines = kept(["a", "b", "c", "d", "e"]);
    expect(refresh(dir, "1.2.0")).toContain("as they are edited or not tmb's: a.md, b.md, c.md and 2 more: `tmb doctor`. To take");
  });

  test("an edited file this version no longer ships is no change, and has no version of tmb's to take", async () => {
    const dir = newProject();
    await wire(dir, A);
    next.lines = ["old.md differs from what tmb wrote, so it was kept as yours; this version no longer has that role, so delete the file once you no longer want it."];
    expect(refresh(dir)).not.toContain("Not updated");
    expect(refreshes(dir)[0]!.changed).toEqual([]);
  });

  const hookOf = (dir: string) => path.join(dir, ".git", "hooks", "pre-push");

  test("another tool's pre-push hook, left alone, is no change, and the session start says once that the push gate is off (trustmybot/tmb#945)", async () => {
    const dir = newProject();
    await wire(dir, A);
    const foreign = "#!/bin/sh\nexec lefthook run pre-push\n";
    writeFileSync(hookOf(dir), foreign);
    next.lines = [];

    const line = refresh(dir)!;
    expect(line).toContain(`to ${B}: nothing in them needed to change.`);
    expect(refreshes(dir)[0]!.changed).toEqual([]);
    expect(readFileSync(hookOf(dir), "utf8")).toBe(foreign);
    // The session start joins the refresh with the line that says the gate is off at every start (src/cli/commands/hook.ts).
    const said = [line, pushGateOffLine(dir)].join("\n");
    expect(said.split("The push gate is off in ")).toHaveLength(2);
    expect(line).not.toContain("push gate");
  });

  test("outside a git work tree no hook was written, which is no change, and the refresh says that the push gate is off (trustmybot/tmb#945)", async () => {
    const dir = newProject();
    await wire(dir, A);
    rmSync(path.join(dir, ".git"), { recursive: true });
    next.lines = [];

    const line = refresh(dir)!;
    expect(line).toContain(`to ${B}: nothing in them needed to change.`);
    expect(line).toContain("Not a git work tree, so git's pre-push hook was not written; the push gate is off here.");
    expect(refreshes(dir)[0]!.changed).toEqual([]);
    expect(pushGateOffLine(dir)).toBeNull();
  });

  test("the push gate of another tmb project in the repo, left alone, is no change and is said", async () => {
    const dir = newProject();
    await wire(dir, A);
    const other = path.join(dir, "other");
    mkdirSync(other);
    rmSync(hookOf(dir));
    const record = openRecord({}, other);
    wireProject(record, { program: "tmb", version: A, command: commandOf("tmb") });
    record.close();
    next.lines = [];

    const line = refresh(dir)!;
    expect(line).toContain(`to ${B}: nothing in them needed to change.`);
    expect(line).toContain("the push gate is off for this project.");
    expect(refreshes(dir)[0]!.changed).toEqual([]);
  });

  test("another tool's hook that runs the push gate first is no change, and nothing says the gate is off", async () => {
    const dir = newProject();
    await wire(dir, A);
    writeFileSync(hookOf(dir), hookWithGateFirst(dir));
    next.lines = [];

    const line = refresh(dir)!;
    expect(line).toContain(`to ${B}: nothing in them needed to change.`);
    expect(line).not.toContain("push gate");
    expect(refreshes(dir)[0]!.changed).toEqual([]);
  });

  test("a push gate the refresh wrote is a change", async () => {
    const dir = newProject();
    await wire(dir, A);
    rmSync(hookOf(dir));
    next.lines = [];

    expect(refresh(dir)).toContain(`to ${B}: 1 change, kept in the record.`);
    expect(refreshes(dir)[0]!.changed).toEqual([expect.stringContaining("Wrote git's pre-push hook ")]);
    expect(existsSync(hookOf(dir))).toBe(true);
  });

  test("a second session start with B changes nothing and records nothing", async () => {
    const dir = newProject();
    await wire(dir, A);
    refresh(dir);
    const audits = withStore(dir, (store) => store.listSettingChanges().length);

    expect(refresh(dir)).toBeNull();
    expect(withStore(dir, (store) => store.listSettingChanges().length)).toBe(audits);
  });

  /** A task in progress with a live run in the session `id`. */
  const running = (dir: string, id: string) =>
    withStore(dir, (store) => {
      const issueId = store.createIssue(HUMAN, { title: "work" });
      const taskId = store.appendTask(PLANNER, { issueId, title: "a task", state: "in_progress" });
      const session = store.openSession({ host: "a", hostSessionId: id, role: "worker" });
      store.appendRun({ kind: "agent", role: "worker", host: "a", session }, { role: "worker", taskId });
      return taskId;
    });

  test("a task in progress with a live run does not hold the refresh back: the next session start refreshes", async () => {
    const dir = newProject();
    await wire(dir, A);
    running(dir, "busy");
    expect(refresh(dir)).toContain("tmb refreshed");
    expect(refreshes(dir)).toHaveLength(1);
  });

  test("a task in progress whose run's session is gone does not hold the refresh back", async () => {
    const dir = newProject();
    await wire(dir, A);
    running(dir, "gone");
    expect(refresh(dir)).toContain("tmb refreshed");
  });

  test("a dropped task holds nothing back: it counts as ended for the refresh", async () => {
    const dir = newProject();
    await wire(dir, A);
    withStore(dir, (store) => {
      const issueId = store.createIssue(HUMAN, { title: "work" });
      const taskId = store.appendTask(PLANNER, { issueId, title: "a task", state: "in_progress" });
      store.updateTask(PLANNER, taskId, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "the approach is wrong" }, abandonReason: "the approach is wrong" });
    });
    expect(refresh(dir)).toContain("tmb refreshed");
    expect(refreshes(dir)).toHaveLength(1);
  });

  test("a project wired by another program is left alone", async () => {
    const dir = newProject();
    await wire(dir, A, "tmb-dev");
    expect(refresh(dir)).toBeNull();
    expect(wired(dir)).toEqual(commandOf("tmb-dev"));
    expect(tie(dir).program).toBe("tmb-dev");
  });

  test("the wiring names the program, not the record: a row naming another program does not stop the refresh", async () => {
    const dir = newProject();
    await wire(dir, A);
    tieRow(dir, "tmb-dev", A);
    expect(refresh(dir)).toContain(`from tmb-dev ${A} to tmb ${B}`);
  });

  test("a project wired by another program is left alone even when the record's newest row names this one", async () => {
    const dir = newProject();
    await wire(dir, A, "tmb-dev");
    tieRow(dir, "tmb", A);
    expect(refresh(dir)).toBeNull();
    expect(wired(dir)).toEqual(commandOf("tmb-dev"));
  });

  test("a project with no wiring is left alone", async () => {
    const dir = newProject();
    await wire(dir, A);
    rmSync(hostFile(dir));
    expect(refresh(dir)).toBeNull();
    expect(wired(dir)).toBeNull();
  });

  test("an older program refreshes a project a newer one wired", async () => {
    const dir = newProject();
    await wire(dir, B);
    expect(refresh(dir, A)).toContain(`from tmb ${B} to ${A}`);
    expect(tie(dir).version).toBe(A);
  });

  test("a project with no record, or no tie, is not touched", () => {
    const dir = newProject();
    expect(refresh(dir)).toBeNull();
    expect(existsSync(path.join(dir, ".tmb"))).toBe(false);
    openRecord({}, dir).store.close();
    writeFileSync(hostFile(dir), JSON.stringify(commandOf("tmb")));
    expect(refresh(dir)).toBeNull();
    expect(refreshes(dir)).toEqual([]);
  });

  test("a failed refresh never throws: it says what failed, names tmb init, records nothing and is tried again", async () => {
    const dir = newProject();
    await wire(dir, A);
    next.fails = "the host file is not JSON";
    const line = refresh(dir);
    expect(line).toContain(`tmb could not refresh this project's host files from tmb ${A} to ${B}: the host file is not JSON`);
    expect(line).toContain("`tmb init`");
    expect(refreshes(dir)).toHaveLength(0);
    expect(tie(dir).version).toBe(A);

    next.fails = null;
    expect(refresh(dir)).toContain("tmb refreshed");
  });
});
