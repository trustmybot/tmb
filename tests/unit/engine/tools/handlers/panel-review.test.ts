// A panel review: the Human's yes opens it, one reviewer per host reports on the same commit without seeing the
// others, and a last, fresh run gives the verdict that alone counts. Runs against a real git repository, with stand-in host commands.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { handleEvent, registerRoleCommand, unsetSetting, writeSetting } from "../../../../../src/engine/index.ts";
import { reviewHolding } from "../../../../../src/engine/hooks/task-folder.ts";
import { type Actor, PANEL_REPORT } from "../../../../../src/engine/record/index.ts";
import { beginHostStart, coveredCommits, endedReviewWorktrees, featureBrief, featureDrop, featureWaive, history, hostStartPlan, reviewRecord, reviewWorktreePath, reviewWorktreesOf, runList, taskClose, taskDrop } from "../../../../../src/engine/tools/handlers/index.ts";
import type { PanelRole, PanelStatus } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { git } from "../../../../lib/git.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { asyncRefusal, commitFile, context, FEATURE, featureWithWork, HUMAN, mergeInto, PLANNER, passFeature, project, refusal, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

const [A, B, C] = ["host-a", "host-b", "host-c"];
const YES = "Yes, run the panel";
const LINE = `feature=${FEATURE}`;
const ASK = { feature: FEATURE, review: "panel", approval: YES };
const TMB = ["tmb"];
for (const host of [A, B, C]) registerRoleCommand(host, (role, prompt, folder, projectDir) => ({ argv: ["run", role.name, folder, projectDir, prompt] }));

beforeEach(() => writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner", [C]: "planner", "host-no-adapter": "planner" }));

const reviewer = (host: string): Actor & { kind: "agent" } => ({ kind: "agent", role: "reviewer", host });
const feature = () => store.findFeature(FEATURE)!;
const hostContext = () => ({ ...context(), tmbCommand: TMB, spawnName: (kind: string, id: string) => `${kind}_${id.toLowerCase()}` });
const planner = (input: Record<string, unknown> = { feature: FEATURE }) => featureBrief(store, PLANNER, input, hostContext());
const status = () => planner().panel as PanelStatus;
const read = (host: string) => featureBrief(store, reviewer(host), { feature: FEATURE }, hostContext());
const role = (host: string) => read(host).panel as PanelRole;
const start = (host: string, requestedModel = `${host}-model`) => store.appendRun(reviewer(host), { role: "reviewer", featureId: feature().id, requestedModel });
const stop = (host: string, id: string, outcome = "finished") => store.endRun(reviewer(host), id, { outcome });
type Given = { verdict?: "pass" | "fail"; blocking?: string[]; notes?: string[]; checklist?: { item: number; done: boolean; note?: string }[] };
const hand = (host: string, given: Given = {}) =>
  reviewRecord(store, reviewer(host), { feature: FEATURE, commit: tip(), verdict: given.blocking === undefined ? "pass" : "fail", checklist: doneMarks(read(host).checklist!), ...given }, context());

/** A whole report of a host: its run started, its findings handed in and its run ended. */
async function report(host: string, given: Given = {}) {
  const run = start(host);
  const result = await hand(host, given);
  stop(host, run);
  return result;
}

async function opened(hosts = [A, B]): Promise<void> {
  writeSetting(store, HUMAN, "host_roles", Object.fromEntries(hosts.map((host) => [host, "planner"])));
  await featureWithWork();
  planner(ASK);
}

const land = async (file: string): Promise<void> => {
  const task = startTask([file], { feature: FEATURE });
  commitFile(task.worktree, file);
  await taskClose(store, WORKER, allDone(store, task.id), context());
};

describe("opening a panel", () => {
  test("needs the Human's yes in words, and stores it with the tip and every host with an adapter", async () => {
    const { tip: commit } = await featureWithWork();
    expect(refusal(() => planner({ feature: FEATURE, review: "panel" })).message).toContain("ask the Human first");
    expect(refusal(() => planner({ ...ASK, approval: " " })).message).toContain("approval");
    expect(feature().panel).toBeNull();
    const brief = planner({ ...ASK, approval: " Yes,\n run it " });
    expect(feature().panel).toEqual({ commit, hosts: [A, B, C], approval: "Yes, run it", at: expect.any(String) });
    expect(brief.panel).toMatchObject({ hosts: [A, B, C], approval: "Yes, run it", reports: [], missing: [A, B, C].map((host) => ({ host, why: "no reviewer run of it is recorded at this tip" })) });
  });

  test("refuses fewer than two hosts with an adapter, naming those that are", async () => {
    await featureWithWork();
    writeSetting(store, HUMAN, "host_roles", { [B]: "planner", "host-no-adapter": "planner" });
    expect(refusal(() => planner(ASK)).message).toContain(`only ${B} is`);
    unsetSetting(store, HUMAN, "host_roles");
    expect(refusal(() => planner(ASK)).message).toContain("none is");
    expect(feature().panel).toBeNull();
  });

  test("is the planner's alone, approval goes only with it, and an ended branch takes none", async () => {
    await featureWithWork();
    expect(refusal(() => featureBrief(store, reviewer(A), ASK, context())).message).toContain("only the planner opens one");
    expect(refusal(() => planner({ feature: FEATURE, review: "deep", approval: YES })).message).toContain('goes with review "panel"');
    featureDrop(store, PLANNER, { feature: FEATURE, reason: "not needed" }, context());
    expect(refusal(() => planner(ASK)).message).toContain("it takes no review");
  });

  test("holds at its tip alone: a second ask keeps it, and a new tip needs a new yes", async () => {
    await opened();
    const first = feature().panel;
    planner({ ...ASK, approval: "again" });
    expect(feature().panel).toEqual(first);
    await land("b.txt");
    expect("panel" in planner()).toBe(false);
    expect(refusal(() => planner({ feature: FEATURE, review: "panel" })).message).toContain("ask the Human first");
  });

  test("ends when the planner names an ordinary review, never under a running reviewer nor on a reviewer's word", async () => {
    await opened();
    const run = start(B);
    const { worktree } = read(B);
    expect(refusal(() => planner({ feature: FEATURE, review: "deep" })).message).toContain(`run ${run} on ${B}`);
    stop(B, run, "stopped");
    featureBrief(store, reviewer(B), { feature: FEATURE, review: "standard" }, context());
    expect(feature().panel).not.toBeNull();
    const ordinary = planner({ feature: FEATURE, review: "deep" });
    expect("panel" in ordinary).toBe(false);
    expect(ordinary.spawnName).toBeDefined();
    expect(feature().panel).toBeNull();
    expect(existsSync(worktree!)).toBe(false);
  });
});

describe("the starts of a panel", () => {
  const command = (host: string) => ["tmb", "role", "start", "reviewer", LINE, "--review", "panel", "--host", host];

  test("are one per missing host with no run open, and then the last reviewer's", async () => {
    await opened([A, B, C]);
    const brief = planner();
    expect("startOn" in brief || "spawnName" in brief).toBe(false);
    const own = { host: A, startLine: LINE, spawnName: `feature_${feature().id.toLowerCase()}` };
    expect(status().starts).toEqual([
      { part: "report", ...own },
      ...[B, C].map((host) => ({ part: "report" as const, startOn: { host, argv: command(host), command: command(host).join(" "), folder: reviewWorktreePath(project, feature(), host) } })),
    ]);
    const running = start(C);
    await report(A);
    expect(status().starts.map((each) => ("startOn" in each ? each.startOn.host : each.host))).toEqual([B]);
    await report(B);
    expect(status()).toMatchObject({ starts: [], waitsFor: `the reviewer still running on ${C}`, missing: [{ host: C, why: expect.stringContaining(`${running} is still running`) }], replacements: [{ part: "report", startOn: { host: C }, runs: [running] }] });
    stop(C, running, "stopped");
    expect(status()).toMatchObject({ waitsFor: null, replacements: [], starts: [{ part: "report", startOn: { host: C } }, { part: "last", ...own }], missing: [{ host: C, why: expect.stringMatching(/ended, stopped, at .* with no report/u) }] });
  });

  test("give the last reviewer to role_hosts' host when it reported, else to a host that did", async () => {
    await opened([A, B, C]);
    await report(B);
    await report(C);
    const last = () => status().starts.find(({ part }) => part === "last")!;
    const folder = reviewWorktreePath(project, feature());
    expect(last()).toMatchObject({ startOn: { host: B, argv: command(B), folder } });
    writeSetting(store, HUMAN, "role_hosts", { reviewer: C });
    expect(last()).toMatchObject({ startOn: { host: C, argv: ["tmb", "role", "start", "reviewer", LINE, "--review", "standard"], folder } });
  });

  test("run on the host named, in its own folder for a report and the branch's for the last verdict", async () => {
    const plan = (request: { review?: "panel" | "deep"; host?: string }) => hostStartPlan(store, project, { role: "reviewer", prompt: LINE, ...request });
    const panelOn = (host: string) => plan({ review: "panel", host });
    await featureWithWork();
    expect(refusal(() => panelOn(B)).message).toContain("no panel review");
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" });
    planner(ASK);
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner", [C]: "planner" });
    const folder = reviewWorktreePath(project, feature(), B);
    // The host's command gets the project folder too: from it Codex finds the project's own config and hooks in a worktree.
    expect(panelOn(B)).toEqual({ host: B, argv: ["run", "reviewer", folder, project, `${LINE}\n\nReview: panel.`], folder });
    expect(refusal(() => panelOn(C)).message).toContain(`names the hosts ${A}, ${B}, not ${C}`);
    expect(refusal(() => panelOn("host-gone")).message).toContain("--host: ");
    expect(refusal(() => plan({ review: "panel" })).message).toContain("needs --host <id>");
    expect(refusal(() => plan({ review: "deep", host: B })).message).toContain("--host goes only with --review panel");
    await report(A);
    await report(B);
    planner();
    expect(panelOn(B).folder).toBe(reviewWorktreePath(project, feature()));
  });
});

describe("a panel reviewer's report", () => {
  test("comes from its own folder over the whole branch, and nothing tmb tells it shows another's", async () => {
    await opened([A, B, C]);
    const secret = "a.txt:1 drops a row";
    const first = start(A);
    await hand(A, { blocking: [secret], notes: ["a secret note"] });
    stop(A, first);
    start(B);
    start(C);
    const [b, c] = [read(B), read(C)];
    expect(b.worktree).toBe(reviewWorktreePath(project, feature(), B));
    expect(c.worktree).not.toBe(b.worktree);
    for (const brief of [b, c]) {
      expect(git(brief.worktree!, "rev-parse", "HEAD")).toBe(tip());
      expect(brief.reviewRange).toMatchObject({ from: brief.mergeBase, to: tip(), round: "first" });
      expect(brief.panel).toEqual({ part: "report", means: expect.any(String) });
      expect(JSON.stringify(brief)).not.toMatch(/secret|drops a row|host-a/u);
    }
    expect(runList(store, reviewer(B), {}).runs.map(({ host }) => host)).not.toContain(A);
    expect(runList(store, reviewer(B), {}).total).toBe(1 + store.pageRuns({ role: "worker", limit: 1, offset: 0 }).total);
    expect(runList(store, PLANNER, {}).runs.map(({ host }) => host)).toContain(A);
    const [written] = store.listPanelReports(feature().id);
    for (const id of [first, written!.id]) expect(refusal(() => history(store, reviewer(B), { id })).message).toContain("another reviewer's work");
    expect(history(store, reviewer(A), { id: written!.id })).toHaveLength(1);
  });

  test("shows nothing of an earlier round, whose verdict names who found what", async () => {
    await featureWithWork();
    store.appendReview(reviewer(A), { featureId: feature().id, commitSha: tip(), verdict: "fail", findings: [{ text: "left over", blocking: false, undone: true }] });
    await land("b.txt");
    planner(ASK);
    start(B);
    const brief = read(B);
    expect(brief.reviews).toEqual([]);
    expect(brief.checklist).toHaveLength(8);
    expect(brief.checklist!.join("\n")).not.toMatch(/last fail|left over/u);
    expect(brief.reviewRange.from).toBe(brief.mergeBase);
  });

  test("is stored whatever its verdict and settles nothing: no test run, no mark, no cover, and its own folder alone goes", async () => {
    await opened();
    // The suite would leave this file behind, and refuse a pass for want of a report.
    const ran = path.join(scratch, "suite-ran");
    writeSetting(store, HUMAN, "pr_tests", { command: `touch '${ran}'`, report: "report.xml" });
    start(A);
    start(B);
    const other = read(B).worktree!;
    const own = read(A).worktree!;
    const checklist = doneMarks(read(A).checklist!).map((mark) => (mark.item === 2 ? { item: 2, done: false, note: "no graph here" } : mark));
    const result = await hand(A, { verdict: "pass", checklist });
    expect(result).toMatchObject({ covered: false, review: { verdict: PANEL_REPORT }, next: expect.stringContaining("last reviewer decides"), localMerge: null, mark: { skipped: expect.any(String) } });
    expect(result.review.findings).toEqual([{ text: expect.stringContaining("no graph here"), blocking: false, undone: true }]);
    expect([existsSync(own), existsSync(other)]).toEqual([false, true]);
    await hand(B, { blocking: ["a.txt:1 wrong"] });
    expect(existsSync(ran)).toBe(false);
    expect(store.listReviewMarks()).toEqual([]);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    expect(coveredCommits(store)).toEqual([]);
    expect(feature().state).toBe("open");
  });

  test("is refused with its folder changed, and from a host the panel does not name or that reported already", async () => {
    await opened();
    start(A);
    const worktree = read(A).worktree!;
    writeFileSync(path.join(worktree, "a.txt"), "edited\n");
    expect((await asyncRefusal(() => reviewRecord(store, reviewer(A), { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toContain(`the folder under review at ${worktree}`);
    await hand(A);
    expect(refusal(() => read(A)).message).toContain(`has handed in its report, so another one there has no part`);
    expect(refusal(() => read(A)).message).toContain(`no report yet from ${B}`);
    expect(refusal(() => read(C)).message).toContain(`names the hosts ${A}, ${B}, not ${C}`);
    start(C);
    expect((await asyncRefusal(() => reviewRecord(store, reviewer(C), { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toContain("has no part in it");
  });

  test("of a host set up as the reviewer counts as running once its brief is read, and its session gives no last verdict", async () => {
    await opened();
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "reviewer" });
    const session = store.openSession({ host: B, hostSessionId: "s1", role: "reviewer" });
    const by = { ...reviewer(B), session };
    const brief = featureBrief(store, by, { feature: FEATURE }, context());
    expect(status().missing).toContainEqual({ host: B, why: expect.stringContaining("is still running") });
    await reviewRecord(store, by, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: doneMarks(brief.checklist!) }, context());
    await report(A);
    expect(refusal(() => featureBrief(store, by, { feature: FEATURE }, context())).message).toContain("a fresh run");
    expect(role(B).part).toBe("last");
  });
});

/** The checklist item a panel's blocking finding becomes. */
const found = (host: string, text: string) =>
  `Shown to hold, by a scenario that ran or, for a contradiction in text, by the quoted lines, or shown not to hold; the note says what you ran (found by ${host}, ${host}-model): ${text}`;

describe("the last reviewer", () => {
  test("reads every report, with one checklist item per blocking finding, and its verdict is refused while one is unmarked", async () => {
    await opened();
    await report(A, { blocking: ["one", "two"], notes: ["a nit"] });
    await report(B, { blocking: ["three"] });
    start(A);
    const brief = read(A);
    expect(brief.worktree).toBe(reviewWorktreePath(project, feature()));
    expect(brief.panel).toEqual({ part: "last", means: expect.any(String), reports: [{ host: A, model: "host-a-model", blocking: 2, notes: ["a nit"] }, { host: B, model: "host-b-model", blocking: 1, notes: [] }], missing: [] });
    expect(brief.checklist!.slice(0, 3)).toEqual([`1. ${found(A, "one")}`, `2. ${found(A, "two")}`, `3. ${found(B, "three")}`]);
    expect(brief.checklist).toHaveLength(6);
    expect((await asyncRefusal(() => hand(A, { verdict: "pass", checklist: doneMarks(brief.checklist!).slice(1) }))).message).toContain(found(A, "one"));
    const result = await hand(A);
    expect(result).toMatchObject({ covered: true, review: { verdict: "pass" } });
    expect(result.review.findings).toEqual([
      { text: "Found by host-a, host-a-model: one. What this review ran: a test proves it", blocking: false },
      { text: "Found by host-a, host-a-model: two. What this review ran: a test proves it", blocking: false },
      { text: "Found by host-b, host-b-model: three. What this review ran: a test proves it", blocking: false },
      { text: expect.stringMatching(/reports from host-a \(host-a-model, 2 blocking\), host-b \(host-b-model, 1 blocking\); every host reported/u), blocking: false },
    ]);
    expect(coveredCommits(store)).toEqual([tip()]);
    expect(reviewWorktreesOf(project, feature())).toEqual([]);
  });

  test("is told by its brief and its part to judge the checklist and not the range again, which a report's brief gives it to judge", async () => {
    await opened();
    start(A);
    const whole = "so this review reads from where the branch leaves its base branch to the tip";
    expect(read(A).reviewRange.why).toContain(whole);
    expect(planner().reviewRange.why).toContain(whole);
    stop(A, store.openRuns("reviewer")[0]!.id);
    await report(A);
    await report(B);
    start(A);
    const last = read(A);
    expect(last.reviewRange).toMatchObject({ from: last.mergeBase, to: tip(), why: expect.stringMatching(/reports judged this range.*look things up.*judges its checklist, not the range again/u) });
    expect(planner().reviewRange).toEqual(last.reviewRange);
    expect((last.panel as PanelRole).means).toContain("Judge the checklist, not the whole range again");
  });

  test("goes on without a host whose run ended with no report, and the verdict names it and why", async () => {
    await opened([A, B, C]);
    const lost = start(C);
    await report(A);
    await report(B);
    expect(refusal(() => read(A)).message).toContain(`it waits for the reviewer still running on ${C}`);
    stop(C, lost, "stopped");
    start(B);
    expect(role(B)).toMatchObject({ part: "last", missing: [{ host: C, why: expect.stringContaining(lost) }] });
    const { review } = await hand(B, { blocking: ["a.txt:1 wrong (found by host-a)"] });
    expect(review.verdict).toBe("fail");
    expect(review.findings.at(-1)!.text).toContain(`no report from ${C}: its last reviewer run ${lost} ended, stopped`);
  });

  test("is a fresh run: neither one that reported nor one started before every report was in", async () => {
    await opened();
    const reporter = start(A);
    const early = start(A);
    const checklist = doneMarks(read(A).checklist!);
    await hand(A);
    await report(B);
    const pass = () => reviewRecord(store, reviewer(A), { feature: FEATURE, commit: tip(), verdict: "pass", checklist }, context());
    expect(refusal(() => read(A)).message).toContain("a fresh run");
    expect((await asyncRefusal(pass)).message).toContain("a fresh run");
    for (const run of [reporter, early]) stop(A, run);
    const fresh = start(A);
    await hand(A);
    expect(store.listFeatureReviews(feature().id).map(({ runId }) => runId)).toEqual([fresh]);
  });
});

describe("a panel reviewer's folder", () => {
  test("is known as a review's, and goes with the branch", async () => {
    await opened();
    const folder = read(B).worktree!;
    expect(reviewHolding(store, project, folder)?.name).toBe(FEATURE);
    store.updateFeature(HUMAN, feature().id, { state: "merged" });
    expect(endedReviewWorktrees(store, project).map(({ worktree }) => worktree)).toContain(folder);
    store.updateFeature(HUMAN, feature().id, { state: "open" });
    featureDrop(store, PLANNER, { feature: FEATURE, reason: "not needed" }, context());
    expect(reviewWorktreesOf(project, feature())).toEqual([]);
  });
});

/** Starts a session of `host` that opens with the branch's start line, as `tmb role start` does; returns its open run. */
function claim(host: string, hostSessionId = `${host}-session`) {
  const event = { projectDir: project, host, hostSessionId, folder: project };
  handleEvent({ type: "session-start", unattended: false, ...event });
  handleEvent({ type: "planner-turn", prompt: LINE, ...event });
  const run = store.openRuns("reviewer").find((each) => each.featureId === feature().id && each.host === host);
  return run === undefined ? null : run.id;
}
const earlier = {
  pass: () => passFeature(tip()),
  fail: () => store.appendReview(reviewer(A), { featureId: feature().id, commitSha: tip(), verdict: "fail", findings: [{ text: "x", blocking: true }] }),
  waiver: () => featureWaive(store, HUMAN, { feature: FEATURE, reason: "a typo" }, context()),
};

describe("a panel at a tip that has a verdict already", () => {
  for (const [name, before] of Object.entries(earlier)) {
    test(`a ${name}: each other host's session claims its run and reports, and the last verdict settles the panel`, async () => {
      await featureWithWork();
      await before();
      for (const run of store.openRuns("reviewer")) stop(A, run.id);
      const covered = planner().covered;
      expect(claim(B, "too-early")).toBeNull();
      planner(ASK);
      expect(planner().covered).toBe(covered);
      for (const host of [B, C]) {
        const run = claim(host);
        expect(run).not.toBeNull();
        await hand(host, { blocking: [`${host} saw it`] });
        stop(host, run!);
      }
      expect(planner().covered).toBe(covered);
      expect(status()).toMatchObject({ settled: null, waitsFor: null });
      const last = claim(B, "last");
      const { review } = await hand(B, { blocking: ["it is wrong (found by host-b)"] });
      stop(B, last!);
      expect(planner().reviews.at(-1)!.id).toBe(review.id);
      expect(status()).toMatchObject({ settled: expect.stringContaining(`the fail ${review.id}`), waitsFor: null, starts: [], replacements: [] });
      expect(claim(C, "too-late")).toBeNull();
    });
  }

  test("a pass: a host set up as the reviewer is told that the branch waits for a review", async () => {
    await featureWithWork();
    await earlier.pass();
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "reviewer" });
    const told = (hostSessionId: string) => handleEvent({ type: "session-start", unattended: false, projectDir: project, host: B, hostSessionId, folder: project }).context;
    expect(told("s1")).not.toContain(`- ${LINE} at`);
    planner(ASK);
    expect(told("s2")).toContain(`- ${LINE} at`);
  });

  test("a pass there before the panel stands until the last verdict, which replaces it", async () => {
    await featureWithWork();
    await earlier.pass();
    for (const run of store.openRuns("reviewer")) stop(A, run.id);
    planner(ASK);
    await report(B, { blocking: ["b"] });
    await report(C);
    expect(coveredCommits(store)).toEqual([tip()]);
    start(B);
    await hand(B, { blocking: ["b"] });
    expect(coveredCommits(store)).toEqual([]);
  });
});

describe("a settled panel", () => {
  test("has no part for anyone, however it is asked, until the planner ends it", async () => {
    await opened();
    await report(A);
    await report(B);
    await report(A);
    const brief = planner();
    expect(brief).toMatchObject({ checklist: [], worktree: null, panel: { starts: [], replacements: [], waitsFor: null } });
    expect(reviewWorktreesOf(project, feature())).toEqual([]);
    for (const host of [A, B, C]) expect(refusal(() => read(host)).message).toContain("takes no more reviewers: its last verdict, the pass");
    start(B);
    expect((await asyncRefusal(() => reviewRecord(store, reviewer(B), { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toContain('review "standard" or "deep"');
    expect(refusal(() => hostStartPlan(store, project, { role: "reviewer", prompt: LINE, review: "panel", host: B })).message).toContain("is settled");
    stop(B, store.openRuns("reviewer")[0]!.id);
    planner({ feature: FEATURE, review: "standard" });
    start(B);
    await hand(B);
    expect(store.listFeatureReviews(feature().id)).toHaveLength(2);
  });
});

describe("a panel, its base and the branch's open tasks", () => {
  const moveBase = () => commitFile(project, "base.txt");

  test("does not open behind its base or with an open task, and says what an ordinary verdict would", async () => {
    await featureWithWork();
    const task = startTask(["b.txt"], { feature: FEATURE });
    expect(refusal(() => planner(ASK)).message).toContain(`1 task(s) on ${FEATURE} are not done or abandoned (${task.id} in_progress), so no panel review of it opens`);
    commitFile(task.worktree, "b.txt");
    await taskClose(store, WORKER, allDone(store, task.id), context());
    moveBase();
    expect(refusal(() => planner(ASK)).message).toMatch(/does not hold the tip of its base branch main .*, so no panel review of it opens\. Merge main/u);
    expect(feature().panel).toBeNull();
  });

  test("does not open at a tip tmb did not make, where every report would be refused, and does once the branch is back", async () => {
    const { tip: made } = await featureWithWork();
    const stray = git(project, "commit-tree", `${made}^{tree}`, "-p", made, "-m", "stray");
    git(project, "update-ref", `refs/heads/${FEATURE}`, stray);
    const { message } = refusal(() => planner(ASK));
    expect(message).toContain(`is at ${stray}, but the last tip tmb made is ${made}`);
    expect(message).toContain("so no panel review of it opens. The planner settles the commit");
    expect(feature().panel).toBeNull();
    git(project, "update-ref", `refs/heads/${FEATURE}`, made);
    expect(planner(ASK).panel).toMatchObject({ reports: [] });
  });

  test("takes a report with either, and refuses the last verdict for each", async () => {
    await opened();
    const task = startTask(["b.txt"], { feature: FEATURE });
    await report(A);
    moveBase();
    await report(B);
    expect(store.listPanelReports(feature().id)).toHaveLength(2);
    start(A);
    expect((await asyncRefusal(() => hand(A))).message).toContain(`(${task.id} in_progress), so the verdict was not recorded`);
    taskDrop(store, PLANNER, { id: task.id, reason: "not needed" }, context());
    expect((await asyncRefusal(() => hand(A))).message).toContain("does not hold the tip of its base branch main");
  });

  test("offers no last reviewer once the base moved after the reports, and an ordinary review gets the findings after the merge", async () => {
    await opened([A, B, C]);
    await report(A, { blocking: ["drops a row"] });
    moveBase();
    expect(status().waitsFor).toContain("reports from at least 2 hosts");
    await report(B);
    const brief = planner();
    const panel = brief.panel as PanelStatus;
    expect(panel.starts.map(({ part }) => part)).toEqual(["report"]);
    expect(panel.waitsFor).toMatch(/the base moved since the panel opened and its last verdict would be refused\. Merge main into feat\/goal.*an ordinary review gets their blocking findings, or a new panel does, with a new yes/u);
    expect(brief.worktree).toBeNull();
    mergeInto(project, path.join(scratch, "holder"), FEATURE);
    const merged = planner();
    expect("panel" in merged).toBe(false);
    expect(merged.checklist![0]).toContain("drops a row");
  });
});

describe("a panel reviewer's run left open for good", () => {
  const restart = (host: string) => beginHostStart(store, project, { role: "reviewer", prompt: LINE, review: "panel", host });

  test("has a start that replaces it, only for a dead one, which ends it though the new session claims nothing", async () => {
    await opened([A, B, C]);
    const [own, dead] = [start(A), start(B)];
    const elsewhere = start(C);
    const kept = read(B).worktree!;
    writeFileSync(path.join(kept, "probe.txt"), "a run at work wrote this\n");
    expect(status().starts).toEqual([]);
    const [onA, onB] = status().replacements;
    expect(onA).toMatchObject({ part: "report", host: A, startLine: LINE, runs: [own], when: expect.stringMatching(new RegExp(`Only when run ${own} is dead: .* may have its report taken as the new run's, or refused$`, "u")) });
    expect(onB).toMatchObject({ part: "report", startOn: { host: B, folder: kept, argv: ["tmb", "role", "start", "reviewer", LINE, "--review", "panel", "--host", B] }, runs: [dead] });
    expect(existsSync(path.join(kept, "probe.txt"))).toBe(true);

    expect(restart(B).folder).toBe(kept);
    expect(store.getRun(dead)).toMatchObject({ outcome: "stopped", endedAt: expect.any(String) });
    for (const run of [own, elsewhere]) expect(store.getRun(run)!.endedAt).toBeNull();
    expect(status().starts).toMatchObject([{ part: "report", startOn: { host: B } }]);
    expect(status().missing).toContainEqual({ host: B, why: expect.stringContaining(`its last reviewer run ${dead} ended, stopped`) });
  });

  test("once replaced lets the panel go on to its last reviewer, or end", async () => {
    await opened([A, B, C]);
    start(C);
    await report(A);
    await report(B);
    expect(refusal(() => planner({ feature: FEATURE, review: "deep" })).message).toContain("start that host's reviewer again");
    restart(C);
    expect(status()).toMatchObject({ waitsFor: null });
    planner({ feature: FEATURE, review: "deep" });
    expect(feature().panel).toBeNull();
  });

  test("on a host taken out of the project holds neither the last reviewer nor the panel's end", async () => {
    await opened([A, B, C]);
    const gone = start(C);
    await report(A);
    await report(B);
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" });
    expect(status()).toMatchObject({ waitsFor: null, replacements: [], missing: [{ host: C, why: "it is no longer set up in the project" }] });
    expect(role(A).part).toBe("last");
    planner({ feature: FEATURE, review: "deep" });
    expect(feature().panel).toBeNull();
    expect(store.getRun(gone)!.endedAt).toBeNull();
  });

  test("whose report is in holds no end of the panel, and an ordinary start ends no run", async () => {
    await opened();
    const done = start(A);
    await hand(A);
    planner({ feature: FEATURE, review: "deep" });
    expect(feature().panel).toBeNull();
    const ordinary = start(B);
    writeSetting(store, HUMAN, "role_hosts", { reviewer: B });
    beginHostStart(store, project, { role: "reviewer", prompt: LINE });
    for (const run of [done, ordinary]) expect(store.getRun(run)!.endedAt).toBeNull();
  });
});

describe("a finding a panel reported", () => {
  const items = (brief: { checklist?: string[] }) => brief.checklist!.filter((item) => item.includes("found by")).map((item) => item.replace(/^\d+\. /u, ""));

  test("of an earlier panel at the tip is no report of the one opened again, whose reporters never see it, and its last reviewer does", async () => {
    await opened();
    await report(A, { blocking: ["old one"] });
    planner({ feature: FEATURE, review: "deep" });
    planner(ASK);
    expect(status()).toMatchObject({ reports: [], missing: [{ host: A }, { host: B }] });
    start(A);
    expect(JSON.stringify(read(A))).not.toContain("old one");
    stop(A, store.openRuns("reviewer")[0]!.id);
    await report(A);
    await report(B, { blocking: ["new one"] });
    start(A);
    expect(items(read(A))).toEqual([found(A, "old one"), found(B, "new one")]);
  });

  test("stays for the next ordinary verdict at a later tip, which says what became of it, and then is gone", async () => {
    await opened();
    await report(B, { blocking: ["drops a row"], notes: ["a nit"] });
    await land("b.txt");
    start(A);
    expect(items(read(A))).toEqual([found(B, "drops a row")]);
    expect(items(planner())).toEqual([found(B, "drops a row")]);
    const { review } = await hand(A);
    expect(review.findings).toEqual([{ text: "Found by host-b, host-b-model: drops a row. What this review ran: a test proves it", blocking: false }]);
    await land("c.txt");
    expect(items(planner())).toEqual([]);
  });

  test("stays for the last reviewer of a panel at a later tip, and no reporter there sees it, nor what an earlier verdict said of one", async () => {
    await opened();
    await report(A, { blocking: ["settled one"] });
    await report(B);
    await report(A);
    await land("b.txt");
    planner(ASK);
    await report(B, { blocking: ["drops a row"] });
    await land("c.txt");
    planner(ASK);
    start(A);
    expect(JSON.stringify(read(A))).not.toMatch(/drops a row|settled one/u);
    stop(A, store.openRuns("reviewer")[0]!.id);
    await report(A);
    await report(B);
    start(A);
    expect(items(read(A))).toEqual([found(B, "drops a row")]);
  });

  test("needs a note on a done mark, in a pass and a fail, and refuses a pass when it was shown neither way", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    start(A);
    const marks = doneMarks(read(A).checklist!);
    const first = (mark: { done: boolean; note?: string }) => [{ item: 1, ...mark }, ...marks.slice(1)];
    for (const given of [{ verdict: "pass" as const }, { blocking: ["y"] }]) {
      const { message } = await asyncRefusal(() => hand(A, { ...given, checklist: first({ done: true }) }));
      expect(message).toContain(`done, with no note saying what you ran to show that the finding holds or does not:\n  1. ${found(A, "one")}`);
    }
    expect((await asyncRefusal(() => hand(A, { verdict: "pass", checklist: first({ done: false, note: "needs a network" }) }))).message).toContain("not done: needs a network");
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
  });

  test("that a fail could show neither way is kept on it, and comes back as the same item", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    start(A);
    const checklist = doneMarks(read(A).checklist!).map((mark) => (mark.item === 1 ? { item: 1, done: false, note: "needs a network" } : mark));
    const { review } = await hand(A, { blocking: ["y"], checklist });
    expect(review.findings[1]).toEqual({ text: "Found by host-a, host-a-model: one. Shown neither to hold nor not to hold: needs a network", blocking: false, undone: true, reported: { by: "host-a, host-a-model", text: "one" } });
    await land("b.txt");
    expect(items(planner())).toEqual([found(A, "one")]);
    expect(planner().checklist!.filter((item) => item.includes("one") && item.includes("Left undone"))).toEqual([]);
  });

  for (const covered of ["pass", "waiver"] as const) {
    test(`keeps a tip an earlier ${covered} covers waiting after the panel ends, until another host's reviewer settles it`, async () => {
      await featureWithWork();
      await earlier[covered]();
      for (const run of store.openRuns("reviewer")) stop(A, run.id);
      const end = () => planner({ feature: FEATURE, review: "standard" });
      planner(ASK);
      await report(B);
      end();
      expect(claim(C, "none-reported")).toBeNull();
      planner(ASK);
      await report(B, { blocking: ["drops a row"] });
      expect(end()).toMatchObject({ covered: true });
      const run = claim(C);
      expect(run).not.toBeNull();
      expect(items(read(C))).toEqual([found(B, "drops a row")]);
      await hand(C);
      stop(C, run!);
      expect(items(planner())).toEqual([]);
      expect(claim(B, "settled")).toBeNull();
    });
  }

  test("that a fail at the tip left undone starts no review there, since the branch waits for rework", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    planner({ feature: FEATURE, review: "standard" });
    const run = start(A);
    const checklist = doneMarks(read(A).checklist!).map((mark) => (mark.item === 1 ? { item: 1, done: false, note: "needs a network" } : mark));
    await hand(A, { blocking: ["y"], checklist });
    stop(A, run);
    expect(claim(B)).toBeNull();
  });
});
