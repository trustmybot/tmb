// A panel review: the Human's yes opens it, one reviewer per host reports on the same commit without seeing the
// others, and a last, fresh run gives the verdict that alone counts. Runs against a real git repository, with stand-in host commands.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { registerRoleCommand, unsetSetting, writeSetting } from "../../../../../src/engine/index.ts";
import { reviewHolding } from "../../../../../src/engine/hooks/task-folder.ts";
import { type Actor, PANEL_REPORT } from "../../../../../src/engine/record/index.ts";
import { coveredCommits, endedReviewWorktrees, featureBrief, featureDrop, history, hostStartPlan, reviewRecord, reviewWorktreePath, reviewWorktreesOf, runList, taskClose } from "../../../../../src/engine/tools/handlers/index.ts";
import type { PanelRole, PanelStatus } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { git } from "../../../../lib/git.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { asyncRefusal, commitFile, context, FEATURE, featureWithWork, HUMAN, PLANNER, project, refusal, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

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
    expect(status()).toMatchObject({ starts: [], waitsFor: `the reviewer still running on ${C}`, missing: [{ host: C, why: expect.stringContaining(`${running} is still running`) }] });
    stop(C, running, "stopped");
    expect(status()).toMatchObject({ waitsFor: null, starts: [{ part: "report", startOn: { host: C } }, { part: "last", ...own }], missing: [{ host: C, why: expect.stringMatching(/ended, stopped, at .* with no report/u) }] });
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

describe("the last reviewer", () => {
  const found = (host: string, text: string) => `Reproduced by a scenario that ran, or shown not to happen (found by ${host}, ${host}-model): ${text}`;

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
    expect(result.review.findings).toEqual([{ text: expect.stringMatching(/reports from host-a \(host-a-model\), host-b \(host-b-model\); every host reported/u), blocking: false }]);
    expect(coveredCommits(store)).toEqual([tip()]);
    expect(reviewWorktreesOf(project, feature())).toEqual([]);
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
