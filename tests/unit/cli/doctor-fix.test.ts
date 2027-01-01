// trustmybot/tmb#160: `tmb doctor --fix` does each fix the Human says yes to; also the planner's session start line, a folder of repos and the hosts' wiring gaps.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { findingsJson, runChecks, runDoctorCommand, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import type { Finding } from "../../../src/cli/commands/doctor/types.ts";
import { writeSettings } from "../../lib/config.ts";
import { git } from "../../lib/git.ts";
import { wireProject } from "../../lib/wired-project.ts";
import { answering, env, host, io, lineAfterChecks, newRecord, notOk, of, PLANNER, project, root, setUpEachTest, stateDir, VERSION, withStore } from "./doctor-fixtures.ts";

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

  test("the summary ends with the advice to run --fix only when run without it", async () => {
    mkdirSync(path.join(stateDir, "builds", "1.1.0"), { recursive: true });
    const plain = io(null);
    await runDoctorCommand([], env(), plain.io);
    expect(plain.out.join("\n")).toEndWith("Run `tmb doctor --fix` to apply the fixes it can do.");
    const fixing = io(answering("n").ask);
    await runDoctorCommand(["--fix"], env(), fixing.io);
    expect(fixing.out.join("\n")).toMatch(/\d+ failures? and \d+ warnings?\.$/);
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
    // The ended session's entry and the run past its role's usual time: two findings, counted, not listed.
    expect(lineAfterChecks(env())).toBe("2 things need a look: `tmb doctor` (checked 2026-11-20T10:00:00.000Z)");
  });

  test("runs no check: with none stored it says nothing, and later the last count with its time, however old", () => {
    withStore(project, (store) => store.appendRun(PLANNER, { role: "worker", startedAt: "2026-11-20T08:00:00.000Z" }));
    expect(sessionStartLine(env())).toBeNull();
    withStore(project, (store) => store.startChecks.setState({ found: { at: "2025-01-02T03:04:05.000Z", things: 41 } }));
    expect(sessionStartLine(env())).toBe("41 things need a look: `tmb doctor` (checked 2025-01-02T03:04:05.000Z)");
  });

  test("a doctor run by hand refreshes the count, after its fixes too, and a plan leaves it as it was", async () => {
    const session = path.join(stateDir, "sessions", "999999.json");
    mkdirSync(path.dirname(session));
    writeFileSync(session, JSON.stringify({ pid: 999999, project }));
    await runDoctorCommand(["--fix", "--plan"], env(), io(null).io);
    expect(sessionStartLine(env())).toBeNull();
    const { io: streams, out } = io(null);
    await runDoctorCommand([], env({ now: () => new Date("2026-11-20T11:00:00Z") }), streams);
    expect(out.join("\n")).toContain("gh: ");
    expect(sessionStartLine(env())).toBe("1 thing needs a look: `tmb doctor` (checked 2026-11-20T11:00:00.000Z)");
    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(session)).toBe(false);
    expect(sessionStartLine(env())).toBeNull();
  });

  // The chain's step 15 (trustmybot/tmb#644): a session started and ended, then the next one starts.
  // The session start opens its own session before doctor runs, and that session is not stuck.
  test("does not count the session that is starting as one with no end", () => {
    const open = (hostSessionId: string) => withStore(project, (store) => store.openSession({ host: "claude-code", hostSessionId, role: "planner" }));
    open("first");
    // Ended with its cost, as one that ended without is a missing measure, which doctor does count.
    const cost = [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    withStore(project, (store) => store.endSession("claude-code", "first", cost));
    const next = open("next");
    expect(lineAfterChecks(env(), { startingSession: next })).toBeNull();
    // A session the start did not open, still with no end, is still counted.
    open("other");
    expect(lineAfterChecks(env(), { startingSession: next })).toStartWith("1 thing needs a look");
    // Unless it too started after the start that the checks follow.
    expect(lineAfterChecks(env(), { startingSession: next, startedAt: "2020-01-01T00:00:00.000Z" })).toBeNull();
  });

  describe("the config file's keys", () => {
    const config = () => path.join(project, ".tmb", "config.toml");
    const withKeys = (lines: string) => writeFileSync(config(), `${lines}\n${readFileSync(config(), "utf8")}`);
    const OLD = 'host_billing.codex = "old-value"\nreview_mode = "old-value"';
    const SAID = `${path.join(".tmb", "config.toml")} sets review_mode, host_billing, which tmb no longer uses (\`tmb doctor --fix\`)`;
    const UNKNOWN = "sets nope, which tmb does not know (`tmb doctor`)";

    test("are named with no check before, by path and with the fix, never by value, until they are fixed", async () => {
      withKeys(`${OLD}\nnope = "old-value"`);
      expect(sessionStartLine(env())).toBe(`${SAID} and ${UNKNOWN}`);
      await runDoctorCommand(["--fix"], env(), io(null).io);
      expect(sessionStartLine(env())).toStartWith(`${path.join(".tmb", "config.toml")} ${UNKNOWN}`);
      writeFileSync(config(), readFileSync(config(), "utf8").replace(/^nope.*\n/m, ""));
      await runDoctorCommand([], env(), io(null).io);
      expect(sessionStartLine(env())).toBeNull();
    });

    test("are left out of the count beside them, which keeps every other finding", () => {
      withKeys(OLD);
      expect(lineAfterChecks(env())).toBe(SAID);
      withStore(project, (store) => store.appendRun(PLANNER, { role: "worker", startedAt: "2026-11-20T08:00:00.000Z" }));
      expect(lineAfterChecks(env())).toBe(`${SAID}; 1 thing needs a look: \`tmb doctor\` (checked 2026-11-20T10:00:00.000Z)`);
    });

    test("an unknown name stays on the one line, with no API key in it", () => {
      const key = ["sk", "ant", "Ab1c".repeat(10)].join("-");
      withKeys(`"${key}" = 1\n"a\\nb" = 1`);
      const line = sessionStartLine(env())!;
      expect(line).toContain("sets <removed>, a b, which tmb does not know");
      expect(line).not.toContain("\n");
    });

    test("a file that does not parse fails nothing and hides nothing else", () => {
      withStore(project, (store) => store.startChecks.setState({ found: { at: "2025-01-02T03:04:05.000Z", things: 2 } }));
      writeFileSync(config(), "base_branch = = 1\n");
      expect(() => sessionStartLine(env())).not.toThrow();
      rmSync(config());
      expect(sessionStartLine(env())).toBe("2 things need a look: `tmb doctor` (checked 2025-01-02T03:04:05.000Z)");
    });
  });

  test("--quick prints one line per finding with its fix, keeps the count, and takes no other option", async () => {
    const quick = async () => {
      const { io: streams, out } = io(null);
      expect(await runDoctorCommand(["--quick"], env(), streams)).toBe(0);
      return out;
    };
    expect(await quick()).toEqual([]);
    const config = path.join(project, ".tmb", "config.toml");
    writeFileSync(config, `review_mode = "old-value"\n${readFileSync(config, "utf8")}`);
    mkdirSync(path.join(stateDir, "sessions"));
    writeFileSync(path.join(stateDir, "sessions", "999999.json"), JSON.stringify({ pid: 999999, project }));
    const lines = await quick();
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("2 things need a look:");
    expect(lines[2]).toBe(`  ! config keys: ${config} still sets the retired key review_mode. Fix: \`tmb doctor --fix\` removes what tmb no longer uses, and keeps the value of a replaced key under its new name`);
    expect(sessionStartLine(env())).toEndWith("; 1 thing needs a look: `tmb doctor` (checked 2026-11-20T10:00:00.000Z)");
    await expect(runDoctorCommand(["--quick", "--fix"], env(), io(null).io)).rejects.toThrow("--quick takes no other option");
  });

  test("settings still empty are shown by doctor and --quick, and left out of the count, which keeps every other finding", async () => {
    writeSettings(project, { base_branch: null, checks: null });
    const EMPTY = "! settings: not set yet: base branch, checks";
    for (const args of [[], ["--quick"]]) {
      const { io: streams, out } = io(null);
      await runDoctorCommand(args, env(), streams);
      expect(out.join("\n")).toContain(EMPTY);
      expect(sessionStartLine(env())).toBeNull();
    }
    withStore(project, (store) => store.appendRun(PLANNER, { role: "worker", startedAt: "2026-11-20T08:00:00.000Z" }));
    expect(lineAfterChecks(env())).toStartWith("1 thing needs a look");
  });

  test("says nothing when doctor finds nothing", () => {
    expect(lineAfterChecks(env())).toBeNull();
  });
});

// trustmybot/tmb#258: a project set up before workspaces, in a folder that is no repo and holds
// repos, which the record does not name. Its record treats the folder as the one repo.
describe("a folder of repos the record does not name", () => {
  let folder: string;
  beforeEach(() => {
    const made = newRecord({ host_roles: { "claude-code": "planner" }, base_branch: "dev", checks: ["bun test"] });
    folder = made.dir;
    for (const name of ["plugin", "tmb"]) {
      const dir = path.join(folder, name);
      mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q", "-b", "dev");
      writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "first");
    }
    const command = env().tmbCommand;
    host.setup(folder, command);
    wireProject(made, { program: "tmb", version: VERSION, command });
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

  test("the code graph's fix is init run again", () => {
    const [graph] = of(runChecks(env({ cwd: folder })), "code graph");
    expect(graph!.status).toBe("warn");
    expect(graph!.summary).toContain("no code graph can be built here");
    expect(graph!.fix!.say).toContain("`tmb init`, run again");
  });

  test("the planner's session start says the gate is off in its one line", () => {
    expect(sessionStartLine(env({ cwd: folder }))).toBe("the push gate is off: the record names none of the 2 repos in this folder");
  });

  test("a project that is a repo itself is not such a folder", () => {
    const findings = runChecks(env());
    expect(notOk(findings)).toEqual([]);
    expect(of(findings, "host files").some((finding) => finding.summary === "git's pre-push hook runs the push gate")).toBe(true);
  });
});
