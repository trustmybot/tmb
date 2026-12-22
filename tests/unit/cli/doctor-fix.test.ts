// trustmybot/tmb#160: `tmb doctor --fix` does each fix the Human says yes to; also the planner's session start line, a folder of repos and the hosts' wiring gaps.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { findingsJson, runChecks, runDoctorCommand, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import type { Finding } from "../../../src/cli/commands/doctor/types.ts";
import { indexProject } from "../../../src/engine/workspace/fresh.ts";
import { HandlerError } from "../../../src/engine/tools/handlers/index.ts";
import { DOCTOR_HEADING, handleEvent, tieProgram, writeSetting } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { answering, env, HUMAN, io, notOk, of, PLANNER, project, root, setUpEachTest, stateDir, VERSION, withStore } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("--fix", () => {
  test("with no terminal it changes nothing and says so", async () => {
    const old = path.join(stateDir, "builds", "1.1.0");
    mkdirSync(old, { recursive: true });
    const { err, io: streams } = io(null);
    await runDoctorCommand(["--fix"], env(), streams);
    expect(existsSync(old)).toBe(true);
    expect(err.join("\n")).toContain("nothing was changed");
  });

  test("several fixes requiring confirmation print one list, ask once, and apply all on y or none on n", async () => {
    const old = path.join(stateDir, "builds", "1.1.0");
    mkdirSync(old, { recursive: true });
    writeFileSync(path.join(old, "tmb"), "x".repeat(1024));
    mkdirSync(path.join(stateDir, "sessions"), { recursive: true });
    const session = path.join(stateDir, "sessions", "999999.json");
    writeFileSync(session, JSON.stringify({ pid: 999999, project, startedAt: "2026-11-19T09:00:00Z" }));
    const worktree = path.join(root, "wt-clean");
    git(project, "worktree", "add", "-q", "-b", "task/clean", worktree);
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "done", state: "done", branch: "task/clean", worktree, commitSha: git(worktree, "rev-parse", "HEAD") });
    });

    const no = answering("n");
    const noStreams = io(no.ask);
    await runDoctorCommand(["--fix"], env(), noStreams.io);
    expect(no.asked).toEqual(["Apply all 3 fixes? [y/N] "]);
    const listed = noStreams.err.join("\n");
    expect(listed).toContain("Delete the old build tmb 1.1.0");
    expect(listed).toContain("Remove 1 session entry of ended processes");
    expect(listed).toContain("Remove the worktree");
    expect(existsSync(old)).toBe(true);
    expect(existsSync(session)).toBe(true);
    expect(existsSync(worktree)).toBe(true);
    expect(git(project, "branch", "--list", "task/clean")).toContain("task/clean");

    const yes = answering("y");
    const yesStreams = io(yes.ask);
    await runDoctorCommand(["--fix"], env(), yesStreams.io);
    expect(yes.asked).toEqual(["Apply all 3 fixes? [y/N] "]);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(session)).toBe(false);
    expect(existsSync(worktree)).toBe(false);
    expect(git(project, "branch", "--list", "task/clean")).toBe("");
  });

  test("a non-destructive fix runs without asking alongside fixes that require confirmation", async () => {
    const config = path.join(project, ".tmb", "config.toml");
    const before = readFileSync(config, "utf8");
    writeFileSync(config, `host = "claude-code"\n${before}`);
    const old = path.join(stateDir, "builds", "1.1.0");
    mkdirSync(old, { recursive: true });
    writeFileSync(path.join(old, "tmb"), "x".repeat(1024));
    mkdirSync(path.join(stateDir, "sessions"), { recursive: true });
    const session = path.join(stateDir, "sessions", "999999.json");
    writeFileSync(session, JSON.stringify({ pid: 999999, project, startedAt: "2026-11-19T09:00:00Z" }));

    const no = answering("n");
    await runDoctorCommand(["--fix"], env(), io(no.ask).io);
    expect(no.asked).toEqual(["Apply all 2 fixes? [y/N] "]);
    // Non-destructive fix ran without asking; destructive fixes were kept on "n".
    expect(readFileSync(config, "utf8")).toBe(before);
    expect(existsSync(old)).toBe(true);
    expect(existsSync(session)).toBe(true);
  });

  test("no answer (EOF) stops without applying fixes that need confirmation", async () => {
    const old = path.join(stateDir, "builds", "1.1.0");
    mkdirSync(old, { recursive: true });
    mkdirSync(path.join(stateDir, "sessions"), { recursive: true });
    const session = path.join(stateDir, "sessions", "999999.json");
    writeFileSync(session, JSON.stringify({ pid: 999999, project, startedAt: "2026-11-19T09:00:00Z" }));

    const eof = answering();
    const streams = io(eof.ask);
    await runDoctorCommand(["--fix"], env(), streams.io);
    expect(eof.asked).toEqual(["Apply all 2 fixes? [y/N] "]);
    expect(streams.err.join("\n")).toContain("No answer: stopped asking. Nothing more was changed.");
    expect(existsSync(old)).toBe(true);
    expect(existsSync(session)).toBe(true);
  });

  test("a check that throws looks like tmb's bug and names `tmb feedback`", async () => {
    const throwing = env({ gh: () => { throw new Error("boom"); } });
    const bugs: Finding[] = [];
    const { io: streams } = io(null);
    expect(await runDoctorCommand([], throwing, { ...streams, keepBug: (finding) => bugs.push(finding) })).toBe(1);
    expect(bugs).toHaveLength(1);
    expect(bugs[0]!.fix!.say).toContain("tmb feedback");
    expect(findingsJson(bugs)).toContain('"bug": true');
  });
});

describe("the planner's session start", () => {
  test("says only how many things need a look, in one line", () => {
    withStore(project, (store) => store.appendRun(PLANNER, { role: "worker", startedAt: "2026-11-20T08:00:00.000Z" }));
    mkdirSync(path.join(stateDir, "sessions"));
    writeFileSync(path.join(stateDir, "sessions", "999999.json"), JSON.stringify({ pid: 999999, project }));
    const line = sessionStartLine(env());
    // The ended session's entry and the run past its role's usual time: two findings, counted, not listed.
    expect(line).toBe("2 things need a look: `tmb doctor`");
    const answer = handleEvent({ type: "session-start", projectDir: project, unattended: false, doctor: () => line });
    expect(answer.context).toContain(DOCTOR_HEADING);
    expect(answer.context).toContain("2 things need a look");
  });

  // The chain's step 15 (trustmybot/tmb#644): a session started and ended, then the next one starts.
  // The session start opens its own session before doctor runs, and that session is not stuck.
  test("does not count the session that is starting as one with no end", () => {
    const start = (hostSessionId: string) =>
      handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "claude-code", hostSessionId, doctor: (_dir, session) => sessionStartLine(env(), session) });
    start("first");
    // Ended with its cost, as one that ended without is a missing measure, which doctor does count.
    const cost = [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    handleEvent({ type: "session-end", projectDir: project, host: "claude-code", hostSessionId: "first", cost });
    expect(start("next").context).not.toContain(DOCTOR_HEADING);
    // A session the start did not open, still with no end, is still counted.
    withStore(project, (store) => store.openSession({ host: "claude-code", hostSessionId: "other", role: "planner" }));
    expect(start("next").context).toContain("1 thing needs a look");
  });

  test("says nothing when doctor finds nothing", () => {
    expect(sessionStartLine(env())).toBeNull();
    const answer = handleEvent({ type: "session-start", projectDir: project, unattended: false, doctor: () => null });
    expect(answer.context).not.toContain(DOCTOR_HEADING);
  });
});

// trustmybot/tmb#258: a project set up before workspaces, in a folder that is no repo and holds
// repos, which the record does not name. Its record treats the folder as the one repo.
describe("a folder of repos the record does not name", () => {
  let folder: string;
  beforeEach(() => {
    folder = path.join(root, "folder");
    for (const name of ["plugin", "tmb"]) {
      const dir = path.join(folder, name);
      mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q", "-b", "dev");
      git(dir, "config", "user.email", "t@example.com");
      git(dir, "config", "user.name", "T");
      writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "first");
    }
    const command = env().tmbCommand;
    claudeCode.setup(folder, command);
    withStore(folder, (store) => {
      tieProgram(store, HUMAN, { program: "tmb", version: VERSION, command: [...command] });
      writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
      writeSetting(store, HUMAN, "base_branch", "dev");
      writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
      writeSetting(store, HUMAN, "checks", ["bun test"]);
    });
  });

  test("doctor says the push gate is off and the repos are not set, naming them and init run again", () => {
    const findings = runChecks(env({ cwd: folder }));
    const gate = of(findings, "host files").find((finding) => finding.summary.includes("push gate"))!;
    expect(gate.status).toBe("warn");
    expect(gate.summary).toBe("the push gate is off: this folder is not a git repo, and the record names none of the 2 repos in it");
    expect(gate.details).toEqual(["plugin", "tmb"]);
    expect(gate.fix!.say).toContain("`tmb init`, run again in the project folder, names them and writes the push hook in each");
    expect(gate.fix!.say).toContain("meets the push gate at its next push");
    const settings = of(findings, "settings");
    expect(settings.map((finding) => finding.status)).toEqual(["warn"]);
    expect(settings[0]!.summary).toContain("the repos are not set");
    expect(settings[0]!.details).toEqual(["plugin", "tmb"]);
    expect(findings.some((finding) => finding.summary.includes("every setting is set"))).toBe(false);
  });

  test("the code graph's fix is init run again, and tmb index says the same", async () => {
    const [graph] = of(runChecks(env({ cwd: folder })), "code graph");
    expect(graph!.status).toBe("warn");
    expect(graph!.summary).toContain("no code graph can be built here");
    expect(graph!.fix!.say).toContain("`tmb init`, run again");
    const error = await withStore(folder, (store) => indexProject(folder, store, { rebuild: false })).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HandlerError);
    expect((error as HandlerError).message).toContain("holds the repos plugin, tmb, which the record does not name. Run `tmb init` there again");
  });

  test("the planner's session start says the gate is off in its one line", () => {
    expect(sessionStartLine(env({ cwd: folder }))).toStartWith("the push gate is off: the record names none of the 2 repos in this folder; ");
  });

  test("a project that is a repo itself is not such a folder", () => {
    const findings = runChecks(env());
    expect(notOk(findings)).toEqual([]);
    expect(of(findings, "host files").some((finding) => finding.summary === "git's pre-push hook runs the push gate")).toBe(true);
  });
});

describe("the hosts' wiring gaps", () => {
  for (const adapter of [claudeCode]) {
    test(`${adapter.name}: none after setup, one after a role file is removed`, () => {
      const dir = path.join(root, `wired-${adapter.id}`);
      mkdirSync(dir);
      git(dir, "init", "-q");
      const command = ["/opt/tmb/bin/tmb"];
      adapter.setup(dir, command);
      expect(adapter.wiringGaps!(dir, command)).toEqual([]);
      expect(adapter.wiringGaps!(dir, ["/elsewhere/tmb"]).length).toBeGreaterThan(0);
    });
  }
});
