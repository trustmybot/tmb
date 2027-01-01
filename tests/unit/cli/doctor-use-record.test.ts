// trustmybot/tmb#257: doctor says whether tmb is being used and its record is whole: work that went around it and runs and sessions with a measure missing. Each is broken once here and found.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { workAroundCheck } from "../../../src/cli/commands/doctor/use.ts";
import { costCheck, HOST_COST_DIFFERENCE, hostCostCheck } from "../../../src/cli/commands/doctor/whole-record-checks.ts";
import type { RunEnd } from "../../../src/engine/record/index.ts";
import { COMMAND, commit, env, git, HUMAN, LATER, lineAfterChecks, newRecord, PLANNER, repo, root, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";
import { testHost } from "./doctor-host.ts";
import { writeImport } from "../../lib/record-rows.ts";
import { PRICED_AT } from "../../lib/prices.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("work that went around tmb", () => {
  let project: string;
  beforeEach(() => {
    project = newRecord({ base_branch: "main" }).dir;
    repo(project, "main", "https://github.com/acme/app.git");
    withStore(project, (store) => {
      const issue = store.createIssue(HUMAN, { title: "An issue" });
      const task = store.appendTask(PLANNER, { issueId: issue, title: "A task" });
      store.updateTask(PLANNER, task, { prUrl: "https://github.com/acme/app/pull/5" });
    });
  });

  const workAround = (overrides: Parameters<typeof env>[1] = {}) => runChecks(env(project, overrides)).find((finding) => finding.check === "work around tmb")!;

  test("nothing on the base branch since the record was made: fine", () => {
    const finding = workAround();
    expect(finding.status).toBe("ok");
    expect(finding.summary).toContain("git alone: gh is not signed in");
  });

  test("over the record's whole life: count, share and newest date; a task's commit, a feature branch merged locally and a recorded pull request are the record's own", () => {
    commit(project, "by hand", LATER);
    commit(project, "the task's own (#5)", LATER);
    commit(project, "another by hand (#9)", LATER);
    commit(project, "a task's commit, no pull request", LATER);
    const taskCommit = git(project, ["rev-parse", "HEAD"]);
    const base = taskCommit;
    // A feature branch merged with no remote (trustmybot/tmb#183): only the record's feature proves it.
    git(project, ["checkout", "-q", "-b", "feat-x"]);
    commit(project, "on the feature branch", LATER);
    git(project, ["checkout", "-q", "main"]);
    git(project, ["merge", "-q", "--no-ff", "-m", "merge feat-x", "feat-x"], { GIT_AUTHOR_DATE: LATER, GIT_COMMITTER_DATE: LATER });
    withStore(project, (store) => {
      const issue = store.createIssue(HUMAN, { title: "More" });
      const task = store.appendTask(PLANNER, { issueId: issue, title: "Done" });
      store.updateTask(PLANNER, task, { commitSha: taskCommit });
      store.createFeature(PLANNER, { name: "feat-x", baseBranch: "main", baseCommit: base });
      // A task made after all of it does not hide what went around the record.
      store.appendTask(PLANNER, { issueId: issue, title: "Newest" });
    });
    const asked: string[] = [];
    const merged = (dir: string, since: string) => (asked.push(`${dir} ${since}`), { numbers: [5, 9, 11] });
    const finding = workAround({ mergedPulls: merged });
    const today = new Date().toISOString().slice(0, 10);
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe(`2 of 5 commits on base branches (40%) and 2 pull requests merged since the record was made (${today}) went around the record, with no task; the newest commit is from ${LATER.slice(0, 10)}`);
    expect(finding.details).toEqual([`${path.basename(project)}: 2 of 5 commits on main, 2 pull requests merged`]);
    expect(finding.fix!.say).toContain("a push typed by hand is still allowed");
    expect(asked).toHaveLength(1);
  });

  test("with no GitHub to ask, git alone counts, and says so", () => {
    commit(project, "by hand", LATER);
    const finding = workAround({ mergedPulls: () => ({ why: "GitHub could not be asked: no network" }) });
    expect(finding.status).toBe("warn");
    expect(finding.summary).toStartWith("1 of 1 commit on base branches (100%) since the record was made");
    expect(finding.summary).toEndWith("(git alone: GitHub could not be asked: no network)");
  });

  test("a local branch named origin/<base> does not stand in for the remote-tracking branch", () => {
    git(project, ["branch", "origin/main"]);
    commit(project, "by hand", LATER);
    git(project, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    const finding = workAround();
    expect(finding.status).toBe("warn");
    expect(finding.details).toEqual([`${path.basename(project)}: 1 of 1 commit on main`]);
  });

  test("the count of the planner's session start is one line, and does not ask GitHub", () => {
    commit(project, "by hand", LATER);
    testHost().setup(project, COMMAND);
    let asked = 0;
    const line = lineAfterChecks(env(project, { mergedPulls: () => (asked++, { numbers: [] }) }));
    expect(line).toMatch(/^\d+ things? needs? a look: `tmb doctor` \(checked \S+Z\)$/);
    expect(asked).toBe(0);
  });
});

describe("what each feature branch holds over its own base", () => {
  let held: ReturnType<typeof newRecord>;
  let project: string;
  beforeEach(() => {
    held = newRecord({ base_branch: "main" });
    project = held.dir;
    repo(project, "main");
  });
  const head = () => git(project, ["rev-parse", "HEAD"]);
  const feature = (name: string, baseCommit: string, state?: "abandoned") =>
    withStore(project, (store) => {
      const id = store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit });
      if (state !== undefined) store.updateFeature(PLANNER, id, { state });
    });
  /** Merges a new branch of one commit into main, recorded with the base it was cut from. */
  const merged = (name: string) => {
    const base = head();
    git(project, ["checkout", "-q", "-b", name]);
    commit(project, `work on ${name}`, LATER);
    git(project, ["checkout", "-q", "main"]);
    git(project, ["merge", "-q", "--no-ff", "-m", `merge ${name}`, name], { GIT_AUTHOR_DATE: LATER, GIT_COMMITTER_DATE: LATER });
    feature(name, base);
  };
  const summary = () => runChecks(env(project)).find((finding) => finding.check === "work around tmb")!.summary;

  test("a later branch's base that holds an earlier branch does not take that branch's commits away", () => {
    for (const name of ["feat-1", "feat-2", "feat-3"]) merged(name);
    expect(summary()).toStartWith("every commit on a base branch");
  });

  test("a commit below a branch's base is not the branch's, and one of another branch fast-forwarded over it is", () => {
    commit(project, "by hand", LATER);
    const base = head();
    git(project, ["checkout", "-q", "-b", "feat-ff"]);
    commit(project, "fast one", LATER);
    commit(project, "fast two", LATER);
    git(project, ["checkout", "-q", "main"]);
    git(project, ["merge", "-q", "--ff-only", "feat-ff"]);
    feature("feat-ff", base);
    // Neither parent of "by hand" nor itself is over the base.
    expect(summary()).toStartWith("1 of 3 commits on base branches (33%)");
  });

  test("a missing branch, a base git does not know and an abandoned branch count for nothing, and fail no other", () => {
    merged("feat-1");
    const base = head();
    git(project, ["checkout", "-q", "-b", "dropped"]);
    commit(project, "dropped work", LATER);
    git(project, ["checkout", "-q", "main"]);
    git(project, ["merge", "-q", "--ff-only", "dropped"]);
    feature("dropped", base, "abandoned");
    feature("gone", base);
    feature("feat-1b", "abc1234");
    git(project, ["branch", "feat-1b"]);
    expect(summary()).toStartWith("1 of 2 commits on base branches (50%)");
  });

  test("branches of unrelated histories are each read", () => {
    merged("feat-1");
    git(project, ["checkout", "-q", "--orphan", "other"]);
    commit(project, "other root", "2020-01-01T00:00:00Z");
    const base = head();
    git(project, ["checkout", "-q", "-b", "feat-other"]);
    commit(project, "on the other", LATER);
    git(project, ["checkout", "-q", "main"]);
    git(project, ["merge", "-q", "--no-ff", "--allow-unrelated-histories", "-m", "join", "feat-other"], { GIT_AUTHOR_DATE: LATER, GIT_COMMITTER_DATE: LATER });
    feature("feat-other", base);
    expect(summary()).toStartWith("every commit on a base branch");
  });

  test.skipIf(process.platform === "win32")("the git processes do not grow with the merged feature branches", () => {
    const log = path.join(root, "git.log");
    const bin = path.join(root, "counting-git");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$1" >> '${log}'\nexec '${Bun.which("git")}' "$@"\n`, { mode: 0o755 });
    /** The git processes of the check, by an env whose PATH finds the counting git first. */
    const processes = () => {
      const pathBefore = process.env.PATH;
      const settings = held.settings();
      writeFileSync(log, "");
      process.env.PATH = `${bin}${path.delimiter}${pathBefore}`;
      try {
        expect(withStore(project, (store) => workAroundCheck(env(project), project, store, settings)).status).toBe("ok");
      } finally {
        process.env.PATH = pathBefore;
      }
      return readFileSync(log, "utf8").trim().split("\n").length;
    };
    for (const name of ["a1", "a2"]) merged(name);
    const few = processes();
    for (let at = 0; at < 12; at++) merged(`b${at}`);
    expect(processes()).toBe(few);
    expect(few).toBeGreaterThan(0);
  });
});

describe("runs and sessions with a measure missing", () => {
  const NOW = new Date();
  const ago = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60_000).toISOString();
  const COST = [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }];
  const USAGE = { usageSource: "transcript" } as const;
  let project: string;
  beforeEach(() => {
    project = newRecord().dir;
    repo(project);
  });

  const check = () => withStore(project, (store) => costCheck(store, NOW));
  /** A run that ended `days` days ago, an hour after its start unless `startedAt` says else. */
  function endedRun(days: number, end: RunEnd = {}, startedAt = ago(days + 1 / 24)): void {
    withStore(project, (store) => store.endRun(PLANNER, store.appendRun(PLANNER, { role: "worker", startedAt }), { endedAt: ago(days), ...end }));
  }

  test("quiet when nothing ended, and when every run is whole or its agent never started", () => {
    expect(check()).toMatchObject({ status: "ok", summary: "no run ended in the last 30 days" });
    endedRun(1, { cost: COST, usage: USAGE });
    endedRun(1, { outcome: "stopped", stopCause: "not_started" });
    withStore(project, (store) => store.appendRun(PLANNER, { role: "worker" }));
    const finding = check();
    expect(finding).toMatchObject({ status: "ok", summary: "every one of 1 run that ended in the last 30 days carries its cost and duration" });
    expect(finding.details).toBeUndefined();
  });

  test("the last 30 days are counted by reason, each run once in the summary", () => {
    endedRun(1, { cost: COST, usage: USAGE });
    endedRun(1);
    endedRun(1, { usage: { usageSource: "not_measured" } });
    endedRun(2, { usage: { usageSource: "not_measured" } }, ago(1));
    endedRun(2, { cost: COST, usage: USAGE }, ago(1));
    withStore(project, (store) => {
      for (const id of ["measured", "unmeasured", "open"]) store.openSession({ host: "claude-code", hostSessionId: id, role: "planner" });
      store.endSession("claude-code", "measured", COST);
      store.endSession("claude-code", "unmeasured");
    });
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe("4 of 5 runs and 1 main session that ended in the last 30 days lack a measure");
    expect(finding.details).toEqual([
      "1 run with no cost: no stop of the agent reached tmb",
      "2 runs with no cost: the agent's stop carried no usage",
      "2 runs with no duration: the end is before the start",
      "1 main session with no cost",
    ]);
  });

  test("older gaps never warn: they are one figure in the details", () => {
    endedRun(31);
    endedRun(90);
    expect(check()).toMatchObject({ status: "ok", details: ["before the last 30 days: 2 runs and 0 sessions with a measure missing"] });
    withStore(project, (store) => writeImport(store, HUMAN, { source: "plugin", detail: {} }));
    endedRun(29);
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.summary).toStartWith("1 of 1 run and 0 main sessions");
    expect(finding.details!.at(-1)).toBe("before the last 30 days: 2 runs and 0 sessions with a measure missing, runs migrated from the plugin included");
  });
});

describe("the host's own cost of a run", () => {
  const NOW = new Date("2026-12-22T12:00:00.000Z");
  const AMOUNT = 3;
  const tokens = { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const part = { firstUsedAt: "2026-12-21T10:00:00.000Z", tier: "standard", region: null, promptOver: null, promptUpTo: null, ...tokens };
  let project: string;
  beforeEach(() => {
    project = newRecord().dir;
  });

  /** A run of USD 3 at list prices, whose host says it cost `cost`; of `priced` false, one whose tokens have no day and so no price. */
  const runOf = (cost: number, { endedAt = "2026-12-21T11:00:00.000Z", priced = true } = {}): string =>
    withStore(project, (store) => {
      const id = store.appendRun(PLANNER, { role: "worker", startedAt: "2026-10-21T09:00:00.000Z" });
      store.endRun(PLANNER, id, { endedAt, cost: [{ model: "a", ...tokens, ...(priced ? { parts: [part] } : {}) }], usage: { usageSource: "transcript" } });
      store.setRunProvider(PLANNER, id, "anthropic");
      store.prices.addPrices({ prices: [{ vendor: "anthropic", model: "a", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: AMOUNT, currency: "USD", validFrom: PRICED_AT, validFromBasis: "first_seen", fetchedAt: PRICED_AT, source: "https://example.test/prices" }], days: [] }, store.modelRequests.modelsByProvider());
      const report = { hostSessionId: null, vendorReportedCost: { amount: cost, currency: "USD" }, isError: false, error: null };
      store.setHostReport(PLANNER, id, { model: null, provider: null, usage: null, tools: null, nestedTools: null, answer: null, report }, { exitCode: 0, signal: null });
      return id;
    });
  const check = () => withStore(project, (store) => hostCostCheck(store, NOW));
  const within = AMOUNT * (1 - HOST_COST_DIFFERENCE * 0.9);
  const over = AMOUNT * (1 - HOST_COST_DIFFERENCE * 1.1);

  test("is quiet while every run is within the part they may differ by, older or not to be compared", () => {
    expect(check()).toEqual([]);
    runOf(within);
    runOf(AMOUNT);
    runOf(AMOUNT * 2, { priced: false });
    runOf(AMOUNT * 2, { endedAt: "2026-11-01T10:00:00.000Z" });
    expect(check()).toEqual([]);
  });

  test("names each run off by more, in one line with their count and the largest", () => {
    runOf(within);
    const [near, far] = [runOf(over), runOf(AMOUNT * 2)];
    const [finding, ...others] = check();
    expect(others).toEqual([]);
    expect(finding).toMatchObject({
      status: "warn",
      summary: "2 of 3 runs that ended in the last 30 days have an amount more than 2% from the cost their hosts reported, the largest USD 3 where the host says USD 6 (50%)",
      details: [`runs, the largest difference first: ${far}, ${near}`],
    });
  });
});
