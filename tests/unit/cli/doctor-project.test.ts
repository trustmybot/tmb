// trustmybot/tmb#160: `tmb doctor`'s checks of the project. Each check here is broken once and found.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { exitCode, runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { ghCheck } from "../../../src/cli/commands/doctor/place-checks.ts";
import { settingsCheck, unfinishedWork } from "../../../src/cli/commands/doctor/state-checks.ts";
import type { Settings } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { wireProject } from "../../lib/wired-project.ts";
import { answering, env, host, HUMAN, io, lineAfterChecks, newRecord, notOk, of, PLANNER, project, record as healthy, root, setUpEachTest, stateDir, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("the project", () => {
  test("an unreadable record fails, and the machine checks still run", async () => {
    healthy.store.close();
    writeFileSync(healthy.path, "this is not a database, it only looks like one ".repeat(200));
    const findings = runChecks(env());
    const [record] = of(findings, "record");
    expect(record!.status).toBe("fail");
    expect(of(findings, "state folder")[0]!.status).toBe("ok");
    expect(of(findings, "gh")[0]!.status).toBe("ok");
    expect(of(findings, "record checks")[0]!.summary).toContain("skipped");
    expect(exitCode(findings)).toBe(1);
  });

  test("a config file that does not parse is one finding naming its file and line, and the checks that read the record still run on the defaults", () => {
    const config = path.join(project, ".tmb", "config.toml");
    writeFileSync(config, `${readFileSync(config, "utf8")}checks = = ["x"]\n`);
    const line = readFileSync(config, "utf8").split("\n").length - 1;
    const findings = runChecks(env());
    const parseFindings = findings.filter((finding) => finding.summary.includes("does not parse"));
    expect(parseFindings).toHaveLength(1);
    const [record] = of(findings, "record");
    expect(record).toBe(parseFindings[0]);
    expect(record!.status).toBe("fail");
    expect(record!.summary).toContain(`${config} does not parse as TOML at line ${line}`);
    expect(record!.fix!.say).toContain(config);
    expect(of(findings, "record checks")).toHaveLength(0);
    // The settings check reads the defaults: nothing is set.
    const [settings] = notOk(of(findings, "settings"));
    expect(settings!.summary).toBe("not set yet: base branch, checks");
    expect(of(findings, "unfinished work").length).toBeGreaterThan(0);
    expect(of(findings, "open tasks").length).toBeGreaterThan(0);
    expect(findings.some((finding) => finding.bug === true)).toBe(false);
  });

  test("a config file deleted after tmb wrote it stays deleted after doctor reads the record, which reads the defaults", () => {
    const config = path.join(project, ".tmb", "config.toml");
    expect(existsSync(config)).toBe(true);
    rmSync(config);
    const findings = runChecks(env());
    expect(existsSync(config)).toBe(false);
    expect(of(findings, "record")[0]!.status).toBe("ok");
    const [settings] = notOk(of(findings, "settings"));
    expect(settings!.summary).toBe("not set yet: base branch, checks");
  });

  test("a record a newer tmb reshaped names the program to use", () => {
    const db = new Database(healthy.path);
    db.run("PRAGMA user_version = 999");
    db.close();
    const [record] = of(runChecks(env()), "record");
    expect(record!.status).toBe("fail");
    expect(record!.fix!.say).toContain("`tmb update`");
  });

  test("a host file that differs is found, with `tmb init --host`", () => {
    rmSync(host.roleFile(project));
    const [files] = notOk(of(runChecks(env()), "host files"));
    expect(files!.summary).toContain("Claude Code's files differ");
    expect(files!.details!.join("\n")).toContain("worker");
    expect(files!.fix!.say).toBe("`tmb init --host claude-code`");
  });

  test("a host file init leaves alone is settled by moving or deleting it before init, and a missing or outdated one by init", () => {
    // The adapters' own lines, which their tests pin (tests/unit/adapters/claude-code/role-files.test.ts and skill-files.test.ts).
    const missing = ".claude/skills/tmb-docs/SKILL.md is missing: the tmb-docs skill is not written";
    const outdated = ".claude/agents/worker.md is not this version's worker role";
    const notOurs = ".claude/skills/tmb-docs/SKILL.md is not tmb's, so the tmb-docs skill is not tmb's either; tmb leaves it alone";
    const edited = ".claude/agents/worker.md differs from what tmb wrote and is kept as yours; tmb leaves it alone";
    const fixOf = (...gaps: string[]) => {
      const [found] = notOk(of(runChecks(env({ adapters: [{ ...host, wiringGaps: () => gaps }] })), "host files"));
      expect(found!.status).toBe("warn");
      expect(found!.details).toEqual(gaps);
      return found!.fix!.say;
    };
    const init = "`tmb init --host claude-code`";
    expect(fixOf(missing, outdated)).toBe(init);
    expect(fixOf(notOurs, edited)).toBe(`to use tmb's version, move or delete the file, or for a skill its whole folder, then run ${init}; to keep yours, nothing to do`);
    const both = fixOf(notOurs, outdated);
    expect(both).toStartWith(`${init}, which changes no file a line says tmb leaves alone`);
    expect(both).toContain("move or delete it, or for a skill its whole folder, before you run that; to keep yours, nothing more to do");
  });

  test("git's push hook that is missing is found", () => {
    rmSync(path.join(project, ".git", "hooks", "pre-push"));
    const [gate] = notOk(of(runChecks(env()), "host files"));
    expect(gate!.summary).toContain("pre-push");
  });

  test("a project wired by another program is shown with what to run, with the version from the record's history", () => {
    host.setup(project, ["/opt/bin/tmb-rc"]);
    wireProject(healthy, { program: "tmb-rc", version: "1.3.0-rc.1", command: ["/opt/bin/tmb-rc"] });
    const [tie] = of(runChecks(env()), "program tie");
    expect(tie!.status).toBe("warn");
    expect(tie!.summary).toContain("tied to tmb-rc 1.3.0-rc.1");
    expect(tie!.fix!.say).toContain("`tmb-rc doctor`");
  });

  test("the program tie is read from the wiring: a record row naming another program leaves it ok", () => {
    wireProject(healthy, { program: "tmb-rc", version: "1.3.0-rc.1", command: ["/opt/bin/tmb-rc"] });
    const [tie] = of(runChecks(env()), "program tie");
    expect(tie!.status).toBe("ok");
    expect(tie!.summary).toBe("tied to tmb");
  });

  test("a project wired by this program shows the version that last wired it", () => {
    const [tie] = of(runChecks(env()), "program tie");
    expect(tie!.status).toBe("ok");
    expect(tie!.summary).toBe("tied to tmb 1.2.0");
  });

  test("a project with no wiring warns that no program is wired, with init", () => {
    host.remove(project);
    const [tie] = of(runChecks(env()), "program tie");
    expect(tie!.status).toBe("warn");
    expect(tie!.summary).toBe("no tmb program is wired in this project");
    expect(tie!.fix!.say).toBe("`tmb init`");
  });

  test("the host files are checked against the wired program's command when another program is wired", () => {
    host.setup(project, ["/opt/bin/tmb-rc"]);
    expect(of(runChecks(env()), "host files").find((finding) => finding.summary.includes("Claude Code"))!.status).toBe("ok");
  });

  test("a running session still on an older build is shown, with no task named as holding it", () => {
    mkdirSync(path.join(stateDir, "sessions"));
    writeFileSync(path.join(stateDir, "sessions", "77.json"), JSON.stringify({ pid: 77, project, startedAt: "x", build: "1.1.0", front: "1.1.0" }));
    const findings = of(runChecks(env({ isRunning: (pid) => pid === 77 })), "program tie");
    expect(findings.some((finding) => finding.summary === "a running session (process 77) is still on tmb 1.1.0: it moves to this build at its next tool call")).toBe(true);
  });

  test("a running session that records why it waits shows that reason", () => {
    mkdirSync(path.join(stateDir, "sessions"));
    const waitReason = "the installed build did not say its version";
    writeFileSync(path.join(stateDir, "sessions", "77.json"), JSON.stringify({ pid: 77, project, startedAt: "x", build: "1.1.0", front: "1.1.0", waitReason }));
    const findings = of(runChecks(env({ isRunning: (pid) => pid === 77 })), "program tie");
    expect(findings.some((finding) => finding.summary === `a running session (process 77) is still on tmb 1.1.0: ${waitReason}; it then moves to this build at its next tool call`)).toBe(true);
  });

  test("a running session that could not move shows why, and promises no move", () => {
    mkdirSync(path.join(stateDir, "sessions"));
    const moveError = "the host opened the connection with neither initialize nor server/discover, which a move needs; to move it, restart it";
    writeFileSync(path.join(stateDir, "sessions", "77.json"), JSON.stringify({ pid: 77, project, startedAt: "x", build: "1.1.0", moveError, waitReason: "the installed build did not say its version" }));
    const findings = of(runChecks(env({ isRunning: (pid) => pid === 77 })), "program tie");
    expect(findings.map((finding) => finding.summary)).toContain(`a running session (process 77) is still on tmb 1.1.0: it could not move: ${moveError}`);
  });

  /** The program tie's findings with one running session of these versions beside this build, 1.2.0. */
  const withSession = (entry: Record<string, unknown>) => {
    mkdirSync(path.join(stateDir, "sessions"));
    writeFileSync(path.join(stateDir, "sessions", "77.json"), JSON.stringify({ pid: 77, project, startedAt: "x", ...entry }));
    return of(runChecks(env({ isRunning: (pid) => pid === 77 })), "program tie").map((finding) => finding.summary).filter((summary) => summary.includes("process 77"));
  };

  test("a session whose front stays although its engine moved shows why, and asks for nothing", () => {
    const frontError = "this system cannot replace a running process";
    expect(withSession({ build: "1.2.0", front: "1.1.0", frontError })).toEqual([`a running session (process 77) runs this build, but its front stays on tmb 1.1.0: it could not move (${frontError}); the session keeps working, and gets the rest of the new build when the host is next restarted`]);
  });

  test("a front that has not found a quiet moment yet is shown to move by itself", () => {
    expect(withSession({ build: "1.2.0", front: "1.1.0", frontError: null })).toEqual(["a running session (process 77) runs this build, but its front stays on tmb 1.1.0: it moves once no call is running"]);
  });

  test("an entry that records no front names no version for it, and asks for nothing", () => {
    expect(withSession({ build: "1.1.0" })).toEqual(["a running session (process 77) is still on tmb 1.1.0: it moves to this build at its next tool call; its front stays on an older build even then: the session keeps working, and gets the rest of the new build when the host is next restarted"]);
    rmSync(path.join(stateDir, "sessions"), { recursive: true });
    expect(withSession({ build: "1.2.0" })).toEqual(["a running session (process 77) runs this build, but its front stays on an older build: the session keeps working, and gets the rest of the new build when the host is next restarted"]);
  });

  test("a session whose engine and front run this build is not named", () => {
    expect(withSession({ build: "1.2.0", front: "1.2.0" })).toEqual([]);
  });

  test("a hand-edited label list that fails the rules is named with the rule, and tmb reads its default", () => {
    const other = newRecord({ base_branch: "main", checks: ["bun test"] }).dir;
    git(other, "init", "-q");
    const config = path.join(other, ".tmb", "config.toml");
    // Before the file's tables: a key at its end would sit under the last table.
    writeFileSync(config, `labels.groups.theme.labels."theme/regression" = ""\n${readFileSync(config, "utf8")}`);
    const [settings] = notOk(of(runChecks(env({ cwd: other })), "settings"));
    expect(settings!.summary).toBe("the labels in the config file fail the rules, so tmb uses its default list: the label theme/regression has no description: every label has a description of what it means, got \"\"");
    expect(settings!.fix!.say).toBe(`fix labels in ${config}, or ask the user to`);

    // A repo's own list is named with its repo.
    writeFileSync(config, `${readFileSync(config, "utf8")}\n[repos.web]\nbase_branch = "main"\nlabels.groups.Bad.labels = {}\n`);
    const own = of(runChecks(env({ cwd: other })), "settings").find((finding) => finding.summary.includes("of the repo web"))!;
    expect(own.summary).toStartWith('the labels of the repo web in the config file fail the rules, so tmb uses its default list: the label group "Bad"');
    expect(own.fix!.say).toBe(`fix repos."web".labels in ${config}, or ask the user to`);
  });

  test("runs and tasks with a start and no end are shown for the planner to decide", () => {
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "never run", state: "in_progress" });
      store.appendRun(PLANNER, { role: "worker", startedAt: "2026-11-20T08:00:00.000Z" });
      store.appendRun(PLANNER, { role: "reviewer", startedAt: "2026-11-20T09:56:00.000Z" });
    });
    const [work] = of(runChecks(env()), "unfinished work");
    expect(work!.status).toBe("warn");
    expect(work!.details!.some((line) => line.includes('"never run" is in progress and no agent run is on it'))).toBe(true);
    expect(work!.details!.some((line) => line.includes("(worker) has run 2 h, past 15 min") && line.includes("unknown"))).toBe(true);
    // Under its threshold a run is running normally, so it is not named.
    expect(work!.details!.some((line) => line.includes("(reviewer)"))).toBe(false);
    expect(work!.fix!.apply).toBeUndefined();
  });

  test("doctor describes unfinished work by title and keeps record IDs in JSON", async () => {
    const { task, run } = withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "Report" });
      const task = store.appendTask(PLANNER, { issueId: issue, title: "Fix the report", state: "in_progress" });
      const run = store.appendRun(PLANNER, { taskId: task, role: "worker", startedAt: "2026-11-20T08:00:00.000Z" });
      return { task, run };
    });
    const plain = io(null);
    await runDoctorCommand([], env(), plain.io);
    expect(plain.out.join("\n")).toContain('worker run for "Fix the report" has run 2 h');
    expect(plain.out.join("\n")).not.toContain(task);
    expect(plain.out.join("\n")).not.toContain(run);

    const json = io(null);
    await runDoctorCommand(["--json"], env(), json.io);
    const unfinished = of(JSON.parse(json.out.join("\n")), "unfinished work");
    expect(unfinished[0]?.details?.join("\n")).toContain(`run ${run} (worker, task ${task})`);
  });

  test("a session with a start and no end is named by its host id, role, host and start; ended sessions add no line (trustmybot/tmb#63)", () => {
    const started = withStore(project, (store) => {
      store.openSession({ host: "claude-code", hostSessionId: "still-open", role: "planner" });
      store.openSession({ host: "claude-code", hostSessionId: "ended", role: "worker" });
      store.endSession("claude-code", "ended");
      return store.sessionOf("claude-code", "still-open")!.startedAt;
    });
    const [work] = of(runChecks(env()), "unfinished work");
    expect(work!.status).toBe("warn");
    expect(work!.summary).toBe("1 run, session or task has a start and no end: still running, or stuck");
    expect(work!.details).toEqual([`session still-open (planner, claude-code) started ${started} and has no end`]);
    withStore(project, (store) => store.endSession("claude-code", "still-open"));
    const [done] = of(runChecks(env()), "unfinished work");
    expect(done!.status).toBe("ok");
    expect(done!.summary).toBe("every open run is within its role's usual time, every session has an end or is active, and every open code task has a run");
  });

  test("a session its host shows active in the last 30 minutes is left out; one written to before that is named", () => {
    withStore(project, (store) => store.openSession({ host: "claude-code", hostSessionId: "in-use", role: "planner" }));
    const at = (time: string) => {
      host.active.set("in-use", new Date(time));
      return of(runChecks(env()), "unfinished work")[0]!;
    };
    expect(at("2026-11-20T09:31:00Z").status).toBe("ok");
    expect(at("2026-11-20T09:30:00Z").details![0]).toStartWith("session in-use ");
  });

  test("a slow run is named by doctor and not counted at the session start", () => {
    withStore(project, (store) => {
      const session = store.openSession({ host: "claude-code", hostSessionId: "s1", role: "planner" });
      const actor = { ...PLANNER, session };
      store.bindRunAgent(actor, store.appendRun(actor, { role: "worker", startedAt: "2026-11-20T08:00:00.000Z" }), "a1");
    });
    // The session is in use, so the run alone is named.
    host.active.set("s1", new Date("2026-11-20T09:59:00Z"));
    host.active.set("a1", new Date("2026-11-20T09:50:00Z"));
    expect(of(runChecks(env()), "unfinished work")[0]!.details).toEqual([expect.stringContaining("slow, last active 2026-11-20T09:50:00.000Z")]);
    const line = lineAfterChecks(env());
    host.active.set("a1", new Date("2026-11-20T09:00:00Z"));
    expect(lineAfterChecks(env())).not.toBe(line);
  });

  test("an open docs task with no run is not listed: the planner writes it (trustmybot/tmb#460)", () => {
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "docs by the planner", state: "in_progress", kind: "docs" });
      store.appendTask(PLANNER, { issueId: issue, title: "code nobody runs", state: "in_progress", kind: "code" });
    });
    const [work] = of(runChecks(env()), "unfinished work");
    expect(work!.details!.some((line) => line.includes("docs by the planner"))).toBe(false);
    expect(work!.details!.some((line) => line.includes('"code nobody runs" is in progress and no agent run is on it'))).toBe(true);
  });

  test("a check run with no end is named only while its task is open and no later check run of it ended", () => {
    const open = withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      const at = (minute: number) => `2026-11-20T09:${minute}:00.000Z`;
      const task = (state: "in_progress" | "done" | "abandoned") => store.appendTask(PLANNER, { issueId: issue, title: state, state });
      const checkRun = (taskId: string, startedAt: string, endedAt?: string) => store.appendCheckRun(PLANNER, { taskId, commitSha: "a".repeat(40), startedAt, ...(endedAt === undefined ? {} : { endedAt, result: "pass" }) });
      checkRun(task("done"), at(10));
      checkRun(task("abandoned"), at(10));
      const superseded = task("in_progress");
      checkRun(superseded, at(10));
      checkRun(superseded, at(20), at(21));
      const current = task("in_progress");
      checkRun(current, at(10), at(11));
      const first = checkRun(current, at(20));
      const second = checkRun(current, at(30));
      return [[first, at(20)], [second, at(30)]].map(([id, startedAt]) => `check run ${id} (task ${current}) started ${startedAt} and has no end`);
    });
    const lines = withStore(project, (store) => unfinishedWork(store)).filter((line) => line.startsWith("check run"));
    expect(lines).toEqual(open);
  });

  test("a gate decision still pending after 10 minutes is named, not before", () => {
    const gate = withStore(project, (store) => {
      store.askGateDecision(PLANNER, "before-agent-start");
      return store.unansweredGateDecisions("9999-01-01T00:00:00.000Z")[0]!;
    });
    const [before, at, after] = withStore(project, (opened) => [9, 10, 11].map((minutes) => unfinishedWork(opened, { now: new Date(Date.parse(gate.createdAt) + minutes * 60_000) }).filter((line) => line.startsWith("gate decision"))));
    expect(before).toEqual([]);
    expect(at).toEqual([]);
    expect(after).toEqual([`gate decision ${gate.id} for before-agent-start has been pending since ${gate.createdAt} and was never answered`]);
  });

  test("only open docs tasks leave the unfinished work check ok", () => {
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "docs by the planner", state: "in_progress", kind: "docs" });
    });
    const [work] = of(runChecks(env()), "unfinished work");
    expect(work!.status).toBe("ok");
  });

  test("a done task's worktree and branch are removed after a yes", async () => {
    const worktree = path.join(root, "wt");
    git(project, "worktree", "add", "-q", "-b", "task/1", worktree);
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "done", state: "done", branch: "task/1", worktree, commitSha: git(worktree, "rev-parse", "HEAD") });
    });
    const [kept] = of(runChecks(env()), "done tasks");
    expect(kept!.status).toBe("warn");
    expect(kept!.summary).toContain(`the worktree ${worktree} and the branch task/1 are still on disk`);
    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(worktree)).toBe(false);
    expect(git(project, "branch", "--list", "task/1")).toBe("");
  });

  test("a done task's worktree with uncommitted tracked changes is not offered by --fix and names blocker and settlement", async () => {
    const worktree = path.join(root, "wt-dirty");
    git(project, "worktree", "add", "-q", "-b", "task/dirty", worktree);
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "done", state: "done", branch: "task/dirty", worktree, commitSha: git(worktree, "rev-parse", "HEAD") });
    });
    writeFileSync(path.join(worktree, "a.ts"), "export function a(): number { return 2; }\n");

    const [kept] = of(runChecks(env()), "done tasks");
    expect(kept!.status).toBe("warn");
    expect(kept!.summary).toContain("changes that are not committed: a.ts");
    expect(kept!.fix!.apply).toBeUndefined();
    expect(kept!.fix!.ask).toBeUndefined();
    expect(kept!.fix!.say).toContain(`for good, with: git -C ${project} worktree remove --force ${worktree} && git -C ${project} branch -D task/dirty`);

    const asked = answering("y");
    await runDoctorCommand(["--fix"], env(), io(asked.ask).io);
    expect(asked.asked).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
    expect(git(project, "branch", "--list", "task/dirty")).toContain("task/dirty");
  });

  test("a done task's worktree with untracked non-ignored files is not offered by --fix", async () => {
    const worktree = path.join(root, "wt-untracked");
    git(project, "worktree", "add", "-q", "-b", "task/untracked", worktree);
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "done", state: "done", branch: "task/untracked", worktree, commitSha: git(worktree, "rev-parse", "HEAD") });
    });
    writeFileSync(path.join(worktree, "notes.txt"), "wip\n");

    const [kept] = of(runChecks(env()), "done tasks");
    expect(kept!.status).toBe("warn");
    expect(kept!.summary).toContain("files git does not ignore");
    expect(kept!.summary).toContain("notes.txt");
    expect(kept!.fix!.apply).toBeUndefined();
    expect(kept!.fix!.say).toContain(`for good, with: git -C ${project} worktree remove --force ${worktree} && git -C ${project} branch -D task/untracked`);

    const asked = answering("y");
    await runDoctorCommand(["--fix"], env(), io(asked.ask).io);
    expect(asked.asked).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
  });

  test("a locked done-task worktree is not offered by --fix and says how to unlock it", async () => {
    const worktree = path.join(root, "wt-locked");
    git(project, "worktree", "add", "-q", "-b", "task/locked", worktree);
    git(project, "worktree", "lock", worktree);
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "done", state: "done", branch: "task/locked", worktree, commitSha: git(worktree, "rev-parse", "HEAD") });
    });

    const [kept] = of(runChecks(env()), "done tasks");
    expect(kept!.status).toBe("warn");
    expect(kept!.summary).toContain("locked the worktree");
    expect(kept!.fix!.apply).toBeUndefined();
    expect(kept!.fix!.say).toContain(`git -C ${project} worktree unlock ${worktree}`);

    const asked = answering("y");
    await runDoctorCommand(["--fix"], env(), io(asked.ask).io);
    expect(asked.asked).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
  });

  test("a done task's branch with commits past its recorded commit is not offered by --fix", async () => {
    const worktree = path.join(root, "wt-ahead");
    git(project, "worktree", "add", "-q", "-b", "task/ahead", worktree);
    const recorded = git(worktree, "rev-parse", "HEAD");
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "done", state: "done", branch: "task/ahead", worktree, commitSha: recorded });
    });
    writeFileSync(path.join(worktree, "extra.ts"), "export const extra = 1;\n");
    git(worktree, "add", "extra.ts");
    git(worktree, "commit", "-q", "-m", "after close");

    const [kept] = of(runChecks(env()), "done tasks");
    expect(kept!.status).toBe("warn");
    expect(kept!.summary).toContain(`1 commit past the task's commit ${recorded}`);
    expect(kept!.fix!.apply).toBeUndefined();
    expect(kept!.fix!.say).toContain(`for good, with any uncommitted changes and files in the worktree: git -C ${project} worktree remove --force ${worktree} && git -C ${project} branch -D task/ahead`);

    const asked = answering("y");
    await runDoctorCommand(["--fix"], env(), io(asked.ask).io);
    expect(asked.asked).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
  });

  test("an abandoned task's worktree with uncommitted changes is not offered by --fix", async () => {
    const worktree = path.join(root, "wt-abandoned");
    git(project, "worktree", "add", "-q", "-b", "task/abandoned", worktree);
    const base = git(worktree, "rev-parse", "HEAD");
    withStore(project, (store) => {
      const issue = store.createIssue(PLANNER, { title: "x" });
      store.appendTask(PLANNER, { issueId: issue, title: "dropped", state: "abandoned", branch: "task/abandoned", worktree, baseCommit: base });
    });
    writeFileSync(path.join(worktree, "a.ts"), "export function a(): number { return 3; }\n");

    const [kept] = of(runChecks(env()), "done tasks");
    expect(kept!.status).toBe("warn");
    expect(kept!.summary).toContain("abandoned");
    expect(kept!.summary).toContain("changes that are not committed: a.ts");
    expect(kept!.fix!.apply).toBeUndefined();
    expect(kept!.fix!.say).toContain(`for good, with: git -C ${project} worktree remove --force ${worktree} && git -C ${project} branch -D task/abandoned`);

    const asked = answering("y");
    await runDoctorCommand(["--fix"], env(), io(asked.ask).io);
    expect(asked.asked).toEqual([]);
    expect(existsSync(worktree)).toBe(true);
  });

  test("another tool's pre-push hook gets tmb's line first after a yes, and an older line at its end is moved there (trustmybot/tmb#218)", async () => {
    const hook = path.join(project, ".git", "hooks", "pre-push");
    const other = '#!/bin/sh\ncat > /dev/null\n';
    // An older added line, at the end, after the other tool has read git's ref lines.
    const older = "if command -v 'tmb' >/dev/null 2>&1; then 'tmb' 'pre-push' '--project' '.' \"$@\" || exit 1; fi # tmb: added for the push gate; tmb remove takes this line out.";
    for (const before of [other, `${other}${older}\n`]) {
      writeFileSync(hook, before, { mode: 0o755 });
      const off = () => of(runChecks(env()), "host files").filter((finding) => finding.summary.includes("the push gate is off where git's pre-push hook is another tool's"));
      expect(off().map((finding) => finding.status)).toEqual(["warn"]);
      await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
      const [shebang, line, ...rest] = readFileSync(hook, "utf8").split("\n");
      expect(shebang).toBe("#!/bin/sh");
      expect(line).toContain("'tmb' 'pre-push' '--project' '.'");
      expect(line).toContain('exec < "$tmb_refs"');
      expect([shebang, ...rest].join("\n")).toBe(other);
      expect(off()).toEqual([]);
    }
  });

  test("a code graph behind its base branch names the next lookup", () => {
    writeFileSync(path.join(project, "b.ts"), "export const b = 2;\n");
    git(project, "add", "b.ts");
    git(project, "commit", "-q", "-m", "second");
    const [graph] = of(runChecks(env()), "code graph");
    expect(graph!.status).toBe("warn");
    expect(graph!.summary).toContain("behind main");
    expect(graph!.fix!.say).toBe("the next lookup of the code graph brings it up to date");
  });

  for (const [state, gh, step] of [
    ["not installed", { installed: false, signedIn: false }, "https://cli.github.com"],
    ["not signed in", { installed: true, signedIn: false }, "`gh auth login`"],
  ] as const) {
    test(`gh ${state} is a note that says when BoToB needs it`, () => {
      const dev = env({ platform: "darwin", installed: "/bin/tmb-dev", program: { name: "tmb-dev", channel: "dev" }, gh: () => gh });
      const needed = ghCheck(dev);
      expect(needed.status).toBe("ok");
      expect(needed.summary).toContain(state);
      expect(needed.summary).toContain("needed to download and update BoToB");
      expect(needed.summary).not.toContain("optional");
      expect(needed.summary).toContain("without it tmb syncs no issues and files no feedback");
      expect(needed.summary).toContain(step);

      for (const over of [{ platform: "linux" }, { program: { name: "tmb", channel: "stable" } }, { installed: null }] as const) {
        const optional = ghCheck({ ...dev, ...over });
        expect(optional.status).toBe("ok");
        expect(optional.summary).toContain(state);
        expect(optional.summary).toContain("optional");
        expect(optional.summary).toContain("without it tmb syncs no issues and files no feedback");
        expect(optional.summary).toContain("the workflow runs without it");
        expect(optional.summary).toContain(step);
      }
    });
  }

  test("another record above or below the project is shown", () => {
    mkdirSync(path.join(project, "sub", "deeper", ".tmb"), { recursive: true });
    writeFileSync(path.join(project, "sub", "deeper", ".tmb", "trajectory.db"), "");
    const [others] = of(runChecks(env()), "other records");
    expect(others!.status).toBe("warn");
    expect(others!.details).toEqual([`below: ${path.join(project, "sub", "deeper")}`]);
  });

  test("a folder with no record skips the project's checks", () => {
    const empty = path.join(root, "empty");
    mkdirSync(empty);
    const findings = runChecks(env({ cwd: empty }));
    expect(findings.filter((finding) => finding.scope === "project")).toHaveLength(1);
    expect(exitCode(findings)).toBe(0);
  });
});
