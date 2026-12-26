// A panel review: the Human's yes opens it, one reviewer per host reports on the same commit without seeing the
// others, each then answers what the others found, and the planner's ruling is the branch's verdict. Runs against a real git repository, with stand-in host commands.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { handleEvent, registerHostModels, registerRoleCommand, unsetSetting, writeSetting } from "../../../../../src/engine/index.ts";
import { reviewHolding } from "../../../../../src/engine/hooks/task-folder.ts";
import { type Actor, PANEL_REPORT } from "../../../../../src/engine/record/index.ts";
import { beginHostStart, coveredCommits, endedReviewWorktrees, featureBrief, featureDrop, featureWaive, history, hostStartPlan, reviewRecord, reviewWorktreePath, reviewWorktreesOf, runList, taskClose, taskDrop } from "../../../../../src/engine/tools/handlers/index.ts";
import { capAnswer, TOOL_ANSWER_CAP } from "../../../../../src/engine/tools/answer-cap.ts";
import { featureBriefSchema, type PanelRole, type PanelStatus } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { requireTipHoldsBase } from "../../../../../src/engine/tools/handlers/review-brief.ts";
import { featureBriefOnGraph } from "../../../../../src/engine/tools/handlers/reviews.ts";
import { git } from "../../../../lib/git.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { asyncRefusal, commitFile, context, FEATURE, featureWithWork, HUMAN, mergeInto, PLANNER, passFeature, preparedProject, project, refusal, scratch, startTask, store, tip, useFeatureProject, WORKER } from "./feature-branch-fixtures.ts";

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
const marksOf = (checklist: string[], note = "holds: a test shows it") => doneMarks(checklist).map((mark) => ({ ...mark, note }));
/** Every item done, a panel's finding as shown not to hold, so a pass can follow. */
const dismissing = (checklist: string[]) => marksOf(checklist, "does not hold: a test proves it");
type Given = { verdict?: "pass" | "fail"; blocking?: string[]; notes?: string[]; checklist?: { item: number; done: boolean; note?: string }[] };
const hand = (host: string, given: Given = {}) =>
  reviewRecord(store, reviewer(host), { feature: FEATURE, commit: tip(), verdict: given.blocking === undefined ? "pass" : "fail", checklist: marksOf(read(host).checklist!), ...given }, context());

/** A whole report or answer of a host: its run started, its findings handed in and its run ended. */
async function report(host: string, given: Given = {}) {
  const run = start(host);
  const result = await hand(host, given);
  stop(host, run);
  return result;
}
const answer = report;
/** The planner's ruling, with every item of its checklist done and no finding shown to hold unless given. */
const rule = (given: Given = {}) =>
  reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: given.blocking === undefined ? "pass" : "fail", checklist: dismissing(planner().checklist!), ...given }, context());
const ruleRefused = async (given: Given = {}) => (await asyncRefusal(() => rule(given))).message;

async function opened(hosts = [A, B]): Promise<void> {
  await preparedProject("an opened panel", [hosts], async () => {
    writeSetting(store, HUMAN, "host_roles", Object.fromEntries(hosts.map((host) => [host, "planner"])));
    await featureWithWork();
    planner(ASK);
  });
}

const land = async (file: string): Promise<void> => {
  const task = startTask([file], { feature: FEATURE });
  commitFile(task.worktree, file);
  await taskClose(store, WORKER, allDone(store, task.id), context());
};

describe("opening a panel", () => {
  test("needs the Human's yes in words, and stores it with the tip and every host with an adapter", async () => {
    const { tip: commit } = await featureWithWork();
    expect(refusal(() => planner({ feature: FEATURE, review: "panel" })).message).toContain("ask the user first");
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

  test("is the planner's alone, and an ended branch takes none", async () => {
    await featureWithWork();
    expect(refusal(() => featureBrief(store, reviewer(A), ASK, context())).message).toContain("only the planner opens one");
    featureDrop(store, PLANNER, { feature: FEATURE, reason: "not needed" }, context());
    expect(refusal(() => planner(ASK)).message).toContain("it takes no review");
  });

  test("ignores approval with a standard, a deep or no review, blank included, and records none", async () => {
    await featureWithWork();
    for (const review of ["standard", "deep", undefined]) {
      const ask = review === undefined ? { feature: FEATURE } : { feature: FEATURE, review };
      const without = planner(ask);
      for (const approval of ["none", YES, "", " "]) {
        expect(planner({ ...ask, approval })).toEqual(without);
        expect(feature().panel).toBeNull();
      }
    }
  });

  test("refuses a panel with no approval, or a blank one, opening none and asking the user first", async () => {
    await featureWithWork();
    for (const ask of [{ feature: FEATURE, review: "panel" }, { ...ASK, approval: "" }, { ...ASK, approval: " " }]) {
      expect(refusal(() => planner(ask)).message).toContain("ask the user first");
      expect(feature().panel).toBeNull();
    }
  });

  test("holds at its tip alone: a second ask keeps it, and a new tip needs a new yes", async () => {
    await opened();
    const first = feature().panel;
    planner({ ...ASK, approval: "again" });
    expect(feature().panel).toEqual(first);
    await land("b.txt");
    expect("panel" in planner()).toBe(false);
    expect(refusal(() => planner({ feature: FEATURE, review: "panel" })).message).toContain("ask the user first");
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

  test("run the planner's own host by command too when the user's API key pays for its reviewer", async () => {
    registerHostModels(A, { takesApiKey: true });
    try {
      writeSetting(store, HUMAN, "role_models", { [A]: { reviewer: { model: "m", billing: "api" } } });
      await opened([A, B]);
      expect(status().starts.map((each) => ("startOn" in each ? each.startOn.argv : each))).toEqual([command(A), command(B)]);
    } finally {
      registerHostModels(A, {});
    }
  });

  test("are one per missing host with no run open, and once the reports are in one per host that owes an answer", async () => {
    await opened([A, B, C]);
    const brief = planner();
    expect("startOn" in brief || "spawnName" in brief).toBe(false);
    const own = { host: A, startLine: LINE, spawnName: `feature_${feature().id.toLowerCase()}` };
    const on = (part: "report" | "answer", host: string) => ({ part, startOn: { host, argv: command(host), command: command(host).join(" "), folder: reviewWorktreePath(project, feature(), host) } });
    expect(status().starts).toEqual([{ part: "report", ...own }, on("report", B), on("report", C)]);
    const running = start(C);
    await report(A, { blocking: ["one"] });
    expect(status().starts.map((each) => ("startOn" in each ? each.startOn.host : each.host))).toEqual([B]);
    await report(B, { notes: ["a nit"] });
    expect(status()).toMatchObject({ starts: [], waitsFor: `the reviewer still running on ${C}`, missing: [{ host: C, why: expect.stringContaining(`${running} is still running`) }], missingAnswers: [], replacements: [{ part: "report", startOn: { host: C }, runs: [running] }] });
    stop(C, running, "stopped");
    expect(status()).toMatchObject({ waitsFor: expect.stringContaining(`the answer of ${A} (`), replacements: [], missing: [{ host: C, why: expect.stringMatching(/ended, stopped, at .* with no report/u) }] });
    expect(status().starts).toEqual([{ part: "answer", ...own }, on("answer", B), on("report", C)]);
    const answering = start(B);
    expect(status()).toMatchObject({ starts: [{ part: "answer", host: A }], replacements: [{ part: "answer", startOn: { host: B }, runs: [answering] }] });
    expect(existsSync(reviewWorktreePath(project, feature(), B))).toBe(true);
  });

  test("run on the host named, in its own folder for a report and for an answer", async () => {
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
    expect(plan({ review: "deep", host: B }).host).toBe(B);
    await report(A, { blocking: ["one"] });
    await report(B);
    planner();
    expect(panelOn(B).folder).toBe(folder);
    expect(refusal(() => panelOn(A)).message).toContain("has no finding of another host to answer");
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
    const ran = path.join(scratch, "suite-ran");
    start(A);
    start(B);
    const other = read(B).worktree!;
    const own = read(A).worktree!;
    const checklist = marksOf(read(A).checklist!).map((mark) => (mark.item === 2 ? { item: 2, done: false, note: "no graph here" } : mark));
    const theirs = marksOf(read(B).checklist!);
    // The suite would leave this file behind, and refuse a pass for want of a report. It is set once both have their briefs.
    writeSetting(store, HUMAN, "pr_tests", { command: `touch '${ran}'`, report: "report.xml" });
    const result = await hand(A, { verdict: "pass", checklist });
    expect(result).toMatchObject({ covered: false, review: { verdict: PANEL_REPORT }, next: expect.stringContaining("the planner rules once each host answered the others"), localMerge: null, mark: { skipped: expect.any(String) } });
    expect(result.review.findings).toEqual([{ text: expect.stringContaining("no graph here"), blocking: false, undone: true }]);
    expect([existsSync(own), existsSync(other)]).toEqual([false, true]);
    await hand(B, { blocking: ["a.txt:1 wrong"], checklist: theirs });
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

  test("of a host set up as the reviewer counts as running once its brief is read, and so does its answer", async () => {
    await opened();
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "reviewer" });
    const session = store.openSession({ host: B, hostSessionId: "s1", role: "reviewer" });
    const by = { ...reviewer(B), session };
    const handIn = async () => {
      const brief = featureBrief(store, by, { feature: FEATURE }, context());
      const { missing, missingAnswers } = status();
      expect([...missing, ...missingAnswers]).toContainEqual({ host: B, why: expect.stringContaining("is still running") });
      return reviewRecord(store, by, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: marksOf(brief.checklist!) }, context());
    };
    await handIn();
    await report(A, { blocking: ["one"] });
    await handIn();
    expect(new Set(store.listPanelReports(feature().id).map(({ runId }) => runId)).size).toBe(3);
    expect(status().waitsFor).toBeNull();
  });
});

/** The checklist item a panel's blocking finding becomes. */
const found = (host: string, text: string) =>
  `Shown to hold against this branch, by a scenario that ran or, for a contradiction in text, by the quoted lines, or shown not to hold, as when the base had it already and the branch neither widens nor newly reaches it, or it is fixed since; the note opens with "holds" or "does not hold", then says why and what you ran (found by ${host}, ${host}-model): ${text}`;

describe("an answer", () => {
  test("is asked of each host about the others' findings and never its own, blocking first, and nothing else is shown", async () => {
    await opened([A, B, C]);
    await report(A, { blocking: ["one"], notes: ["a nit"] });
    await report(B, { blocking: ["two"] });
    await report(C);
    const asked = (host: string) => read(host).checklist!.map((item) => item.replace(/^(\d+)\. Tried to refute; .* lines \(/u, "$1. ("));
    const [one, nit, two] = [`(a blocking finding, found by ${A}, ${A}-model): one`, `(a note, found by ${A}, ${A}-model): a nit`, `(a blocking finding, found by ${B}, ${B}-model): two`];
    expect(asked(A)).toEqual([`1. ${two}`]);
    expect(asked(B)).toEqual([`1. ${one}`, `2. ${nit}`]);
    expect(asked(C)).toEqual([`1. ${one}`, `2. ${two}`, `3. ${nit}`]);
    const brief = read(C);
    expect(brief.panel).toEqual({ part: "answer", means: expect.stringContaining("A finding that holds changes neither your verdict nor blocking") });
    expect((brief.panel as PanelRole).means).toContain('"Holds" means against this branch');
    expect(brief).toMatchObject({ reviews: [], worktree: reviewWorktreePath(project, feature(), C), reviewRange: { from: brief.mergeBase, to: tip(), why: expect.stringContaining("judge their checklist, not the range again") } });
    // What one host answered is no other's to see before the ruling.
    await answer(A, { notes: ["a secret of host-a"] });
    expect(JSON.stringify(read(C))).not.toContain("a secret of host-a");
  });

  test("opens each note with what became of the finding, is stored as the host's second panel review, and covers and marks nothing", async () => {
    await opened();
    const ran = path.join(scratch, "suite-ran");
    await report(A, { blocking: ["one"], notes: ["a nit"] });
    await report(B);
    start(B);
    writeSetting(store, HUMAN, "pr_tests", { command: `touch '${ran}'`, report: "report.xml" });
    const { message } = await asyncRefusal(() => hand(B, { checklist: [{ item: 1, done: true, note: "I ran it" }, { item: 2, done: true, note: "Holds: a.txt:1" }] }));
    expect(message).toContain('done, with a note that does not open with "holds", "does not hold" or "not shown":\n  1. ');
    expect(message).not.toContain("a nit");
    const result = await hand(B, { blocking: ["wider"], checklist: [{ item: 1, done: true, note: "does not hold: the test passes" }, { item: 2, done: false, note: "no time" }] });
    expect(result).toMatchObject({ covered: false, review: { verdict: PANEL_REPORT }, next: expect.stringContaining("the planner rules on the panel"), mark: { skipped: "a panel answer marks no commit" } });
    const [first] = store.listPanelReports(feature().id);
    const reported = (text: string) => ({ by: `${A}, ${A}-model`, text });
    expect(result.review.findings).toEqual([
      { text: "wider", blocking: true },
      { text: "Found by host-a, host-a-model: one. Answer: does not hold: the test passes", blocking: false, reported: reported("one"), answers: { review: first!.id, note: "does not hold: the test passes" } },
      { text: "Found by host-a, host-a-model: a nit. Answer: not answered: no time", blocking: false, undone: true, reported: reported("a nit"), answers: { review: first!.id, note: "not answered: no time" } },
    ]);
    expect([existsSync(ran), store.listReviewMarks(), store.listFeatureReviews(feature().id), coveredCommits(store)]).toEqual([false, [], [], []]);
    expect(refusal(() => read(B)).message).toContain("has handed in its report and its answer, so another one there has no part");
    expect((await asyncRefusal(() => reviewRecord(store, reviewer(B), { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toContain("no part");
    expect(store.listPanelReports(feature().id)).toHaveLength(3);
  });

  test("takes a run that wrote no report", async () => {
    await opened();
    const reporter = start(A);
    await hand(A);
    await report(B, { blocking: ["two"] });
    const checklist = marksOf(read(A).checklist!);
    expect((await asyncRefusal(() => hand(A, { checklist }))).message).toContain("each part of a panel takes a new run");
    const next = start(A);
    await hand(A, { checklist });
    expect(store.listPanelReports(feature().id).map(({ runId }) => runId)).toEqual([reporter, expect.any(String), next]);
  });

  test("is owed by no host with nothing to answer, a checklist item a report left undone included", async () => {
    await opened();
    start(A);
    const checklist = marksOf(read(A).checklist!).map((mark) => (mark.item === 2 ? { item: 2, done: false, note: "no graph here" } : mark));
    await hand(A, { checklist });
    await report(B);
    expect(status()).toMatchObject({ waitsFor: null, answers: [], missingAnswers: [], starts: [], notes: [{ by: `${A}, ${A}-model`, text: expect.stringContaining("no graph here"), answers: [] }] });
    const { review } = await rule();
    expect(review.findings.at(-1)!.text).toContain("every host reported; no finding to answer.");
  });

  test("once begun closes the panel to a late report, which nobody would answer, and one at work before it is waited for", async () => {
    await opened([A, B, C]);
    await report(A, { blocking: ["one"] });
    await report(B);
    expect(role(C).part).toBe("report");
    const late = start(C);
    start(B);
    expect(refusal(() => read(B)).message).toContain(`it waits for the reviewer still running on ${C}`);
    expect(role(C).part).toBe("report");
    stop(C, late, "stopped");
    expect(role(B).part).toBe("answer");
    expect(refusal(() => read(C)).message).toContain(`takes no report from ${C} any more`);
    start(C);
    expect(status().starts).toEqual([]);
    await hand(B);
    expect(status()).toMatchObject({ waitsFor: null, missing: [{ host: C }] });
  });
});

describe("the planner's ruling", () => {
  test("settles each blocking finding of the reports and the answers, read with what the others answered, and is the branch's verdict", async () => {
    await opened();
    await report(A, { blocking: ["one"], notes: ["a nit"] });
    await report(B, { blocking: ["three"] });
    await answer(A, { checklist: [{ item: 1, done: true, note: "not shown: needs a network" }] });
    await answer(B, { blocking: ["wider"] });
    const brief = planner();
    expect(brief.panel).toMatchObject({
      reports: [{ host: A, model: "host-a-model", blocking: 1 }, { host: B, model: "host-b-model", blocking: 1 }],
      answers: [{ host: A, model: "host-a-model", blocking: 0 }, { host: B, model: "host-b-model", blocking: 1 }],
      notes: [{ by: "host-a, host-a-model", text: "a nit", answers: ["host-b, host-b-model: holds: a test shows it"] }],
      missing: [], missingAnswers: [], waitsFor: null, starts: [], replacements: [],
    });
    expect(brief.worktree).toBe(reviewWorktreePath(project, feature()));
    expect(brief.reviewRange.why).toContain("the planner's ruling, judge their checklist, not the range again");
    expect(brief.checklist).toEqual([
      expect.stringContaining(`1. The answer of ${A} is in: read`),
      expect.stringContaining(`2. The answer of ${B} is in: read`),
      expect.stringContaining("3. The notes in the brief's panel.notes, "),
      expect.stringContaining("4. Findings named in blocking that say the same merged"),
      expect.stringContaining("5. Each finding named in blocking names"),
      `6. ${found(A, "one")} (answered by host-b, host-b-model: holds: a test shows it)`,
      `7. ${found(B, "three")} (answered by host-a, host-a-model: not shown: needs a network)`,
      `8. ${found(B, "wider")}`,
    ]);
    expect(await ruleRefused({ verdict: "pass", checklist: dismissing(brief.checklist!).filter(({ item }) => item !== 6) })).toContain(found(A, "one"));
    const result = await rule();
    expect(result).toMatchObject({ covered: true, review: { verdict: "pass", by: { role: "planner" } } });
    expect(result.review.findings).toEqual([
      { text: "Found by host-a, host-a-model: one (answered by host-b, host-b-model: holds: a test shows it). What this review ran: does not hold: a test proves it", blocking: false },
      { text: "Found by host-b, host-b-model: three (answered by host-a, host-a-model: not shown: needs a network). What this review ran: does not hold: a test proves it", blocking: false },
      { text: "Found by host-b, host-b-model: wider. What this review ran: does not hold: a test proves it", blocking: false },
      { text: expect.stringMatching(/reports from host-a \(host-a-model, 1 blocking\), host-b \(host-b-model, 1 blocking\); every host reported; answers from host-a \(host-a-model, 0 blocking\), host-b \(host-b-model, 1 blocking\)\.$/u), blocking: false },
    ]);
    expect(store.listFeatureReviews(feature().id)).toMatchObject([{ runId: null, createdBy: PLANNER }]);
    expect(coveredCommits(store)).toEqual([tip()]);
    expect(reviewWorktreesOf(project, feature())).toEqual([]);
  });

  test("is refused with no panel, before the reports and the answers are in, and once it is given, naming the reviewer", async () => {
    await featureWithWork();
    const pass = async () => (await asyncRefusal(() => reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message;
    start(A);
    expect(await pass()).toMatch(/no panel review of feat\/goal is open at its tip.*any other review is recorded by the reviewer/u);
    stop(A, store.openRuns("reviewer")[0]!.id);
    planner(ASK);
    expect(await pass()).toMatch(/it waits for reports from at least 2 hosts.*recorded by the reviewer/u);
    await report(A, { blocking: ["one"] });
    await report(B);
    expect(await pass()).toContain(`The answer of ${B} is missing and no run of it started`);
    await answer(B);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    await rule({ blocking: ["one (host-a)"] });
    expect(await pass()).toContain("the planner's ruling, the fail");
  });

  test("is the planner's alone once open: a reviewer's brief and verdict are refused, naming the planner", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    await answer(B);
    expect(claim(B, "too-late")).toBeNull();
    for (const host of [A, B]) {
      start(host);
      expect(refusal(() => read(host)).message).toContain("it waits for the planner, who rules on it with feature_review");
      expect((await asyncRefusal(() => reviewRecord(store, reviewer(host), { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toContain("the planner, who rules on it");
    }
    expect((await rule()).covered).toBe(true);
  });

  test("goes on without a host whose report run or answer run ended with nothing, and names each with why", async () => {
    await opened([A, B, C]);
    const lost = start(C);
    await report(A, { blocking: ["one"] });
    await report(B, { blocking: ["two"] });
    stop(C, lost, "stopped");
    await answer(A);
    const mute = start(B);
    expect(status()).toMatchObject({ waitsFor: expect.stringContaining(`${mute} is still running`) });
    stop(B, mute, "stopped");
    const why = `its newest reviewer run ${mute} ended, stopped`;
    // It may still answer, in a new run, until the ruling.
    expect(status()).toMatchObject({ waitsFor: null, missing: [{ host: C }], missingAnswers: [{ host: B, why: expect.stringContaining(why) }], starts: [{ part: "answer", startOn: { host: B } }] });
    const { review } = await rule({ blocking: ["one (host-a)"] });
    expect(review.verdict).toBe("fail");
    expect(review.findings.at(-1)!.text).toContain(`no report from ${C}: its newest reviewer run ${lost} ended, stopped`);
    expect(review.findings.at(-1)!.text).toContain(`no answer from ${B}: ${why}`);
  });

  test("goes on without a host whose answer never started, once the planner says why, and keeps the reason", async () => {
    await opened([A, B, C]);
    await report(A, { blocking: ["one"] });
    await report(B);
    await report(C);
    const running = start(B);
    // A run at work holds the ruling, whatever is said of the host that never started.
    expect(planner()).toMatchObject({ checklist: [], panel: { waitsFor: expect.stringContaining(`${running} is still running`) } });
    expect((await asyncRefusal(() => reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toMatch(new RegExp(`${running} is still running.*read feature_brief again`, "u"));
    await hand(B);
    stop(B, running);

    const brief = planner();
    expect(brief.panel).toMatchObject({ waitsFor: expect.stringMatching(/the answer of host-c \(no reviewer run of it started.*which the planner starts, or the reason/u), starts: [{ part: "answer", startOn: { host: C } }] });
    expect(brief.worktree).toBe(reviewWorktreePath(project, feature()));
    // The third report came after the first two, and its host's item after theirs.
    expect(brief.checklist![5]).toMatch(/^6\. The answer of host-c is missing and no run of it started: start it, or mark this done with why host-c cannot answer$/u);
    expect(brief.checklist![4]).toContain("host-a-model): one");
    const marks = (first: { done: boolean; note?: string }) => dismissing(brief.checklist!).map((mark) => (mark.item === 6 ? { item: 6, ...first } : mark));
    for (const verdict of [{ verdict: "pass" as const }, { blocking: ["one (host-a)"] }]) {
      for (const first of [{ done: false, note: "not sure" }, { done: false }, { done: true }]) {
        const why = await ruleRefused({ ...verdict, checklist: marks(first) });
        expect(why).toContain("why the host cannot answer");
        expect(why).toContain(`The answer of ${C} is missing`);
      }
      expect(await ruleRefused({ ...verdict, checklist: marks({ done: true }).slice(0, -1) })).toContain(`The answer of ${C} is missing`);
    }
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    const { review } = await rule({ checklist: marks({ done: true, note: "its quota is gone" }) });
    expect(review.verdict).toBe("pass");
    expect(review.findings.at(-1)!.text).toContain(`no answer from ${C}: no reviewer run of it started since the reports came in; the planner's reason: its quota is gone`);
  });

  test("asks a reason for each host when no answer was ever started, and shows the notes to judge", async () => {
    await opened();
    await report(A, { blocking: ["one"], notes: ["a nit"] });
    await report(B, { blocking: ["two"] });
    const brief = planner();
    expect(brief.checklist!.slice(0, 2)).toEqual([expect.stringContaining(`The answer of ${A} is missing`), expect.stringContaining(`The answer of ${B} is missing`)]);
    expect((brief.panel as PanelStatus).notes).toMatchObject([{ text: "a nit", answers: [] }]);
    const { review } = await rule({ checklist: dismissing(brief.checklist!).map((mark) => (mark.item <= 2 ? { ...mark, note: `reason ${mark.item}` } : mark)) });
    expect(review.findings.at(-1)!.text).toMatch(/no answer from host-a: .*reason: reason 1; no answer from host-b: .*reason: reason 2\.$/u);
  });

  describe("keeps each mark on its own item when a host hands in late", () => {
    const SUITE = { command: `echo '<testsuites><testsuite name="s"><testcase name="t" classname="s"/></testsuite></testsuites>' > report.xml`, report: "report.xml" };
    const texts = () => planner().checklist!.map((item) => item.replace(/^\d+\. /u, ""));
    /** The place, from 1, of the one item that names `text`. */
    const placeOf = (text: string) => texts().findIndex((item) => item.includes(text)) + 1;

    /** Hosts A, B and C reported, A one blocking finding, and B answered: C's answer never started. */
    async function lateHost() {
      await opened([A, B, C]);
      await report(A, { blocking: ["one"] });
      await report(B);
      await report(C);
      await answer(B);
      return dismissing(planner().checklist!);
    }

    test("an answer with one new finding before the call refuses the old marks, and a fresh brief lists it to judge", async () => {
      const old = await lateHost();
      await answer(C, { blocking: ["late"] });
      for (const verdict of [{ verdict: "pass" as const }, { blocking: ["one (host-a)"] }]) {
        const why = await ruleRefused({ ...verdict, checklist: old });
        expect(why).toContain(found(C, "late"));
        expect(why).toContain("read feature_brief again");
      }
      expect(store.listFeatureReviews(feature().id)).toEqual([]);
      expect(placeOf(": late")).toBe(old.length + 1);
      const { review } = await rule();
      expect(review.findings).toContainEqual({ text: "Found by host-c, host-c-model: late. What this review ran: does not hold: a test proves it", blocking: false });
    });

    test("whatever is handed in while pr_tests runs refuses the pass, naming the host, and a fresh brief takes it", async () => {
      const old = await lateHost();
      const checklist = marksOf(read(C).checklist!);
      writeSetting(store, HUMAN, "pr_tests", SUITE);
      const ruling = ruleRefused({ checklist: old });
      // No finding of its own: the list keeps its length, and still nobody read what it said of the others'.
      await answer(C, { checklist });
      const why = await ruling;
      expect(why).toContain(`the answer of ${C} came in while its tests ran, so the pass was not recorded`);
      expect(why).toContain("Read feature_brief again");
      expect(store.listFeatureReviews(feature().id)).toEqual([]);
      expect((await rule()).covered).toBe(true);
    });

    test("one new finding handed in while pr_tests runs is not settled by another's mark", async () => {
      const old = await lateHost();
      const checklist = marksOf(read(C).checklist!);
      writeSetting(store, HUMAN, "pr_tests", SUITE);
      const ruling = ruleRefused({ checklist: old });
      await answer(C, { blocking: ["late"], checklist });
      expect(await ruling).toContain(`the answer of ${C} came in`);
      expect(store.listFeatureReviews(feature().id)).toEqual([]);
      expect(placeOf(": late")).toBe(old.length + 1);
    });

    test("with two answers never started, one of which then comes, each reason stays with its own host", async () => {
      await opened([A, B, C]);
      await report(A, { blocking: ["one"] });
      await report(B);
      await report(C);
      const before = texts();
      const marks = dismissing(before).map((mark) => {
        const host = before[mark.item - 1]!.match(/^The answer of (\S+)/u)?.[1];
        return host === undefined ? mark : { ...mark, note: `reason of ${host}` };
      });
      await answer(B);
      expect([texts()[placeOf(`The answer of ${B}`) - 1], texts()[placeOf(`The answer of ${C}`) - 1]]).toEqual([expect.stringContaining("is in: read"), expect.stringContaining("is missing and no run")]);
      const { review } = await rule({ checklist: marks });
      expect(review.findings.at(-1)!.text).toContain(`no answer from ${C}: no reviewer run of it started since the reports came in; the planner's reason: reason of ${C}`);
      expect(JSON.stringify(review.findings)).not.toContain(`reason of ${B}`);
    });

    test("a report handed in late adds its items, and those of the hosts it gives something to answer, after all the others", async () => {
      await opened([A, B, C]);
      await report(B, { blocking: ["two"] });
      await report(C);
      const old = texts();
      expect(old).toHaveLength(5);
      const marks = dismissing(old);
      await report(A, { blocking: ["one"] });
      // B had nothing to answer before; host-a comes first in the panel, and its item still comes after what was there.
      const now = texts();
      expect(now.slice(0, old.length)).toEqual(old);
      expect(now.slice(old.length)).toEqual([expect.stringContaining(`The answer of ${A} is missing`), expect.stringContaining(`The answer of ${B} is missing`), found(A, "one")]);
      expect(await ruleRefused({ checklist: marks })).toContain(`The answer of ${A} is missing`);
    });

    test("a host's item stays when its run ends without an answer and when it leaves the project, and then asks no reason", async () => {
      await lateHost();
      const length = texts().length;
      const place = placeOf(`The answer of ${C}`);
      stop(C, start(C), "stopped");
      expect(texts()[place - 1]).toMatch(/^The answer of host-c is missing, .*ended, stopped/u);
      expect(texts()).toHaveLength(length);
      writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" });
      expect(texts()[place - 1]).toContain("it is no longer set up in the project");
      expect(texts()).toHaveLength(length);
      const { review } = await rule({ checklist: dismissing(texts()).map(({ item, done }) => (item === place ? { item, done } : { item, done, note: "does not hold: ran it" })) });
      expect(review.verdict).toBe("pass");
    });
  });

  test("is not barred by a docs task the planner wrote in its session", async () => {
    await opened();
    const session = store.openSession({ host: A, hostSessionId: "planner-session", role: "planner" });
    const [task] = store.listFeatureTasks(feature().id);
    store.appendRun({ ...PLANNER, session } as Actor, { role: "planner", taskId: task!.id });
    await report(A);
    await report(B);
    const { review } = await reviewRecord(store, { ...PLANNER, session } as Actor, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: dismissing(planner().checklist!) }, context());
    expect(review.verdict).toBe("pass");
  });

  test("runs pr_tests before a pass is recorded, as any pass does", async () => {
    await opened();
    await report(A);
    await report(B);
    const ran = path.join(scratch, "ruling-suite-ran");
    writeSetting(store, HUMAN, "pr_tests", { command: `touch '${ran}'`, report: "report.xml" });
    expect(await ruleRefused()).toContain("the pass was not recorded");
    expect(existsSync(ran)).toBe(true);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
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
    test(`a ${name}: each other host's session claims its runs, reports and answers, and the ruling settles the panel`, async () => {
      await featureWithWork();
      await before();
      for (const run of store.openRuns("reviewer")) stop(A, run.id);
      const covered = planner().covered;
      expect(claim(B, "too-early")).toBeNull();
      planner(ASK);
      expect(planner().covered).toBe(covered);
      for (const part of ["report", "answer"] as const) {
        for (const host of [B, C]) {
          const run = claim(host, `${host}-${part}`);
          expect(run).not.toBeNull();
          expect(role(host).part).toBe(part);
          await hand(host, part === "report" ? { blocking: [`${host} saw it`] } : {});
          stop(host, run!);
        }
      }
      expect(planner().covered).toBe(covered);
      expect(status()).toMatchObject({ settled: null, waitsFor: null });
      expect(claim(B, "ruling-open")).toBeNull();
      const { review } = await rule({ blocking: ["it is wrong (found by host-b)"] });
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

  test("a pass there before the panel stands until the ruling, which replaces it", async () => {
    await featureWithWork();
    await earlier.pass();
    for (const run of store.openRuns("reviewer")) stop(A, run.id);
    planner(ASK);
    await report(B, { blocking: ["b"] });
    await report(C);
    await answer(C);
    expect(coveredCommits(store)).toEqual([tip()]);
    await rule({ blocking: ["b"] });
    expect(coveredCommits(store)).toEqual([]);
  });
});

describe("a settled panel", () => {
  test("has no part for anyone, however it is asked, until the planner ends it", async () => {
    await opened();
    await report(A);
    await report(B);
    await rule();
    const brief = planner();
    expect(brief).toMatchObject({ checklist: [], worktree: null, panel: { starts: [], replacements: [], waitsFor: null } });
    expect(reviewWorktreesOf(project, feature())).toEqual([]);
    for (const host of [A, B, C]) expect(refusal(() => read(host)).message).toContain("takes no more reviewers: the planner's ruling, the pass");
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

  test("takes a report with either, and an answer, and refuses the ruling for the open task alone", async () => {
    await opened();
    const task = startTask(["b.txt"], { feature: FEATURE });
    await report(A);
    await report(B, { blocking: ["two"] });
    start(A);
    moveBase();
    await hand(A);
    expect(store.listPanelReports(feature().id)).toHaveLength(3);
    expect(await ruleRefused()).toContain(`(${task.id} in_progress), so the verdict was not recorded`);
    taskDrop(store, PLANNER, { id: task.id, reason: "not needed" }, context());
    expect((await rule()).covered).toBe(true);
  });

  for (const verdict of ["pass", "fail"] as const) {
    test(`goes on to the answers and a ${verdict} once the base moved, which say so, and the next review reads from the ruling`, async () => {
      await opened();
      const judged = git(project, "rev-parse", "main");
      await report(A, { blocking: ["drops a row"] });
      await report(B);
      expect("baseMoved" in status()).toBe(false);
      moveBase();
      const moved = git(project, "rev-parse", "main");
      expect(status()).toMatchObject({ starts: [{ part: "answer", startOn: { host: B } }], baseMoved: expect.stringMatching(new RegExp(`does not hold the tip of the base branch main \\(${moved}\\): fetch main, merge it into feat/goal, and open the pull request only once the new tip is reviewed\\. Do so once you ruled`, "u")) });
      await answer(B);
      expect(status().waitsFor).toBeNull();
      const ruled = tip();
      const result = await rule(verdict === "pass" ? {} : { blocking: ["it is wrong"] });
      expect(result).toMatchObject({ covered: verdict === "pass", review: { verdict, commit: ruled }, localMerge: null, next: expect.stringContaining(`(${moved}): fetch main, merge it into ${FEATURE}, and open the pull request only once the new tip is reviewed`) });
      expect(result.review.findings.at(-1)!.text).toStartWith(`Panel review at ${ruled.slice(0, 12)} against main at ${judged.slice(0, 12)}: `);
      expect(feature().state).toBe("open");
      expect(status()).toMatchObject({ settled: expect.stringContaining("ruling"), baseMoved: expect.stringMatching(/only once the new tip is reviewed$/u) });

      mergeInto(project, path.join(scratch, "holder"), FEATURE);
      const merged = planner();
      expect(merged).toMatchObject({ covered: false, holdsBase: true, reviewRange: { from: ruled, to: tip(), round: "later" } });
      expect("panel" in merged).toBe(false);
      expect(merged.checklist!.join("\n")).not.toContain("drops a row");
    });
  }

  test("a base that moves while pr_tests runs refuses no ruling, and the suite compared with the base the panel judged", async () => {
    await opened();
    const judged = git(project, "rev-parse", "main");
    await report(A);
    await report(B);
    const ran = path.join(scratch, "suite-at");
    // It exits non-zero, so the tip's run is not clean on its own and the base runs too.
    writeSetting(store, HUMAN, "pr_tests", { command: `git rev-parse HEAD >> '${ran}'; echo '<testsuites><testsuite name="s"><testcase name="t" classname="s"/></testsuite></testsuites>' > report.xml; exit 1`, report: "report.xml" });
    const ruling = rule();
    moveBase();
    const { review } = await ruling;
    expect(review.verdict).toBe("pass");
    expect(review.findings.at(-1)!.text).toContain(`against main at ${judged.slice(0, 12)}: `);
    expect(readFileSync(ran, "utf8").trim().split("\n").sort()).toEqual([tip(), judged].sort());
  });

  test("a ruling is refused with git's reason when the base cannot be read, and the brief does not say that the base moved", async () => {
    await opened();
    await report(A);
    await report(B);
    git(project, "branch", "-m", "main", "trunk");
    const brief = planner();
    expect(brief.base).toBeNull();
    expect("baseMoved" in brief.panel!).toBe(false);
    for (const given of [{}, { blocking: ["it is wrong"] }]) expect(await ruleRefused(given)).toBe(refusal(() => requireTipHoldsBase(store, project, feature(), tip(), "")).message);
    expect(await ruleRefused()).toContain("main");
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    git(project, "branch", "-m", "trunk", "main");
    expect((await rule()).covered).toBe(true);
  });

  test("an ordinary verdict at the panel's tip is refused once the base moved, as before", async () => {
    await opened();
    moveBase();
    planner({ feature: FEATURE, review: "standard" });
    start(A);
    expect((await asyncRefusal(() => hand(A))).message).toMatch(/does not hold the tip of its base branch main .*so the verdict was not recorded/u);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
  });
});

describe("a list too long for one answer", () => {
  type Listed = { feature: string; commit: string; list: string[]; next?: number };
  const as = { planner: PLANNER, [A]: reviewer(A), [B]: reviewer(B), [C]: reviewer(C) } as Record<string, Actor>;
  /** What the agent gets of a call, its answer cut at the cap as the tool server cuts it. */
  const called = async (who: string, input: Record<string, unknown> = {}) => {
    const text = capAnswer(JSON.stringify(await featureBriefOnGraph(store, as[who]!, { feature: FEATURE, ...input }, hostContext())), Object.keys(featureBriefSchema.properties));
    expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    return JSON.parse(text);
  };
  /** Every entry from `from` on, page by page. */
  const readOn = async (who: string, from: number) => {
    const pages: Listed[] = [];
    for (let next: number | undefined = from; next !== undefined; next = pages.at(-1)!.next) {
      pages.push(await called(who, { from: next }));
      expect(Object.keys(pages.at(-1)!).filter((key) => key !== "next")).toEqual(["feature", "commit", "list"]);
      expect(pages.at(-1)!.list.length).toBeGreaterThan(0);
    }
    return pages;
  };
  const long = (host: string, kind: string, count: number) => Array.from({ length: count }, (_, index) => `${host} ${kind} ${index}: ${"the \"row\" is lost ".repeat(30)}end of ${host} ${kind} ${index}`);
  const given = (host: string) => ({ blocking: long(host, "blocking", 4), notes: long(host, "note", 10) });

  test("reaches the planner whole through from, numbered as the brief numbers it", async () => {
    await opened();
    await report(A, given(A));
    await report(B, given(B));
    const answering = async (host: string) => answer(host, { checklist: marksOf(read(host).checklist!, `holds: ${"ran it ".repeat(20)}`) });
    await answering(A);
    await answering(B);
    const brief = await called("planner");
    const full = planner();
    const notes = (full.panel as PanelStatus).notes;
    expect(notes).toHaveLength(20);
    expect(full.checklist!.filter((item) => item.includes("panel.notes, 20 in all, read to the last"))).toHaveLength(1);
    const from = Number(brief.answer_cut.match(/Call feature_brief with feature and from (\d+) to read on/u)![1]);
    const shown = [...brief.checklist, ...brief.panel.notes];
    expect(shown.slice(0, from - 1)).toEqual([...full.checklist!, ...notes].slice(0, from - 1));
    expect(brief.answer_cut).not.toContain("Narrow the query");
    const pages = await readOn("planner", 1);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]).toMatchObject({ feature: FEATURE, commit: tip() });
    const list = pages.flatMap((page) => page.list);
    expect(list.slice(0, full.checklist!.length)).toEqual(full.checklist!);
    expect(list.slice(full.checklist!.length)).toEqual(notes.map(({ by, text, answers }, index) => `${full.checklist!.length + index + 1}. A note, which takes no mark (found by ${by}): ${text} (answered by ${answers[0]})`));
    expect((await readOn("planner", from)).flatMap((page) => page.list)).toEqual(list.slice(from - 1));
  });

  test("reaches an answering reviewer whole, and a reporting one is shown nothing of another host", async () => {
    await opened([A, B, C]);
    await report(A, given(A));
    start(C);
    const own = (await readOn(C, 1)).flatMap((page) => page.list);
    expect(own).toEqual(read(C).checklist!);
    expect(own.join("\n")).not.toContain(A);
    await hand(C);
    stop(C, store.openRuns("reviewer").find(({ host }) => host === C)!.id);
    await report(B, given(B));
    start(C);
    const brief = await called(C);
    expect(brief.answer_cut).toMatch(/from \d+ to read on/u);
    const list = (await readOn(C, 1)).flatMap((page) => page.list);
    expect(list).toEqual(read(C).checklist!);
    expect(list).toHaveLength(28);
    for (const text of [A, B].flatMap((host) => [...given(host).blocking, ...given(host).notes])) expect(list.filter((entry) => entry.endsWith(text))).toHaveLength(1);
  });

  test("says of an entry too long for an answer of its own how much is cut, and goes on to the next", async () => {
    await opened();
    const huge = `huge ${"\"x\" ".repeat(9_000)}`;
    await report(A, { blocking: ["one", huge, "three"] });
    await report(B);
    start(B);
    expect((await called(B)).answer_cut).toMatch(/from 2 to read on/u);
    const pages = await readOn(B, 1);
    expect(pages.map(({ next }) => next)).toEqual([2, 3, undefined]);
    const entry = read(B).checklist![1]!;
    const [, kept, whole] = pages[1]!.list[0]!.match(/ \[entry 2 is too long for one answer: cut after (\d+) of its (\d+) characters\]$/u)!;
    expect(Number(whole)).toBe(entry.length);
    expect(pages[1]!.list[0]).toStartWith(entry.slice(0, Number(kept)));
    expect(pages[2]!.list[0]).toContain("three");
  });

  test("from past the end, with no list, or with another ask is refused", async () => {
    await opened();
    const why = async (input: Record<string, unknown>) => (await asyncRefusal(() => called("planner", input))).message;
    expect(await why({ from: 1 })).toContain("holds no list now");
    expect(await why({ from: 1, review: "standard" })).toContain("it goes with feature alone");
    expect(feature().panel).not.toBeNull();
    start(A);
    expect((await asyncRefusal(() => called(A, { from: 9 }))).message).toContain("ends at 8");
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
    expect(status().missing).toContainEqual({ host: B, why: expect.stringContaining(`its newest reviewer run ${dead} ended, stopped`) });
  });

  test("once replaced lets the panel go on to the answers and the ruling, or end", async () => {
    await opened([A, B, C]);
    start(C);
    await report(A, { blocking: ["one"] });
    await report(B);
    expect(refusal(() => planner({ feature: FEATURE, review: "deep" })).message).toContain("start that host's reviewer again");
    restart(C);
    expect(status()).toMatchObject({ waitsFor: expect.stringContaining(`the answer of ${B}`) });
    const dead = start(B);
    expect(status()).toMatchObject({ waitsFor: expect.stringContaining(dead), replacements: [{ part: "answer", runs: [dead] }] });
    restart(B);
    expect(status()).toMatchObject({ waitsFor: null, missingAnswers: [{ host: B, why: expect.stringContaining(`${dead} ended, stopped`) }] });
    planner({ feature: FEATURE, review: "deep" });
    expect(feature().panel).toBeNull();
  });

  test("on a host taken out of the project holds neither the ruling, for a report or an answer, nor the panel's end", async () => {
    await opened([A, B, C]);
    const gone = start(C);
    await report(A);
    await report(B);
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" });
    expect(status()).toMatchObject({ waitsFor: null, replacements: [], missing: [{ host: C, why: "it is no longer set up in the project" }] });
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner", [C]: "planner" });
    stop(C, gone);
    await report(C, { blocking: ["three"] });
    await answer(A);
    start(B);
    writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [C]: "planner" });
    expect(status()).toMatchObject({ waitsFor: null, starts: [], replacements: [], missingAnswers: [{ host: B, why: "it is no longer set up in the project" }] });
    planner({ feature: FEATURE, review: "deep" });
    expect(feature().panel).toBeNull();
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

  test("of an earlier panel at the tip is no report of the one opened again, whose reporters never see it, and its ruling settles it", async () => {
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
    expect(read(A).checklist).toEqual([expect.stringContaining("new one")]);
    await hand(A);
    expect(items(planner())).toEqual([found(A, "old one"), `${found(B, "new one")} (answered by ${A}, ${A}-model: holds: a test shows it)`]);
  });

  test("stays for the next ordinary verdict at a later tip, which says what became of it, and then is gone", async () => {
    await opened();
    await report(B, { blocking: ["drops a row"], notes: ["a nit"] });
    await land("b.txt");
    start(A);
    expect(items(read(A))).toEqual([found(B, "drops a row")]);
    expect(items(planner())).toEqual([found(B, "drops a row")]);
    const { review } = await hand(A, { checklist: dismissing(read(A).checklist!) });
    expect(review.findings).toEqual([{ text: "Found by host-b, host-b-model: drops a row. What this review ran: does not hold: a test proves it", blocking: false }]);
    await land("c.txt");
    expect(items(planner())).toEqual([]);
  });

  test("stays for the ruling on a panel at a later tip, and no reporter there sees it, nor what an earlier verdict said of one", async () => {
    await opened();
    await report(A, { blocking: ["settled one"] });
    await report(B);
    await answer(B);
    await rule();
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
    expect(items(planner())).toEqual([found(B, "drops a row")]);
  });

  test("an ordinary reviewer gets without what the panel's answers said of it, and with the blocking findings they added", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    await answer(B, { blocking: ["wider"], checklist: [{ item: 1, done: true, note: "does not hold: a secret probe" }] });
    planner({ feature: FEATURE, review: "standard" });
    start(A);
    expect(items(read(A))).toEqual([found(A, "one"), found(B, "wider")]);
    expect(JSON.stringify(read(A))).not.toContain("a secret probe");
  });

  test("needs a note on a done mark, in a pass and a fail, and refuses a pass when it was shown neither way", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    await answer(B);
    const marks = dismissing(planner().checklist!);
    const finding = (mark: { done: boolean; note?: string }) => marks.map((each) => (each.item === 5 ? { item: 5, ...mark } : each));
    for (const given of [{ verdict: "pass" as const }, { blocking: ["y"] }]) {
      const { message } = await asyncRefusal(() => rule({ ...given, checklist: finding({ done: true }) }));
      expect(message).toContain(`done, with no note saying what you ran to show that the finding holds or does not:\n  5. ${found(A, "one")}`);
    }
    expect(await ruleRefused({ verdict: "pass", checklist: finding({ done: false, note: "needs a network" }) })).toContain("not done: needs a network");
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
  });

  test("shown to hold refuses the ruling's pass, and a fail keeps it as blocking, with who found it, what the others answered and what was run", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B, { blocking: ["two"] });
    await answer(A, { checklist: [{ item: 1, done: true, note: "holds: it crashed" }] });
    await answer(B, { checklist: [{ item: 1, done: true, note: "does not hold: it ran" }] });
    const checklist = dismissing(planner().checklist!).map((mark) => (mark.item === 6 ? { ...mark, note: "Holds: I ran it and it crashes" } : mark));
    const why = await ruleRefused({ verdict: "pass", checklist });
    expect(why).toContain(`6. ${found(A, "one")}`);
    expect(why).toContain("Holds: I ran it and it crashes");
    expect(why).not.toContain(found(B, "two"));
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    const { review, covered } = await rule({ verdict: "fail", checklist });
    expect(covered).toBe(false);
    expect(review.findings.slice(0, 2)).toEqual([
      { text: "Found by host-a, host-a-model: one (answered by host-b, host-b-model: does not hold: it ran). What this review ran: Holds: I ran it and it crashes", blocking: true },
      { text: "Found by host-b, host-b-model: two (answered by host-a, host-a-model: holds: it crashed). What this review ran: does not hold: a test proves it", blocking: false },
    ]);
    expect(planner().checklist!.filter((item) => item.includes("found by"))).toEqual([]);
  });

  test("shown to hold refuses a later ordinary review's pass, and its fail keeps it as blocking and settled", async () => {
    await opened();
    await report(B, { blocking: ["drops a row"] });
    await land("b.txt");
    start(A);
    const why = (await asyncRefusal(() => hand(A))).message;
    expect(why).toContain(`1. ${found(B, "drops a row")}`);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    const { review } = await hand(A, { verdict: "fail" });
    expect(review.findings).toEqual([{ text: "Found by host-b, host-b-model: drops a row. What this review ran: holds: a test shows it", blocking: true }]);
    await land("c.txt");
    expect(items(planner())).toEqual([]);
    expect(planner().checklist!.join()).toContain("Each blocking finding of the last fail checked as fixed");
  });

  test("needs a done mark's note to open with whether it holds, and a fail with none that holds still names a blocking finding", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    await answer(B);
    const noting = (note: string) => dismissing(planner().checklist!).map((mark) => (mark.item === 5 ? { ...mark, note } : mark));
    for (const note of ["not shown: needs a network", "I ran it: holds", "it does not hold", "holdsworth"]) {
      for (const given of [{ verdict: "pass" as const }, { blocking: ["y"] }]) {
        expect(await ruleRefused({ ...given, checklist: noting(note) })).toContain(`done, with a note that does not open with "holds" or "does not hold":\n  5. ${found(A, "one")}`);
      }
    }
    expect(await ruleRefused({ verdict: "fail" })).toContain("a fail names at least one blocking finding");
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
  });

  test("said to hold in an answer alone is no blocking finding of that answer", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    start(B);
    expect((await asyncRefusal(() => hand(B, { verdict: "fail" }))).message).toContain("a fail names at least one blocking finding; in a panel's answer a finding of another host that holds is none");
    const { review } = await hand(B, { verdict: "pass" });
    expect(review.findings).toEqual([expect.objectContaining({ text: expect.stringContaining("Answer: holds: a test shows it"), blocking: false })]);
  });

  test("marked as holding counts in GitHub's mark for a fail that names no other blocking finding", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    await answer(B);
    const checklist = dismissing(planner().checklist!).map((mark) => (mark.item === 5 ? { ...mark, note: "holds: it crashed" } : mark));
    // An origin with a GitHub address that git rewrites to a local repository, and a gh that only logs its call.
    const origin = path.join(scratch, "origin.git");
    const address = "https://github.com/example/project.git";
    git(scratch, "clone", "-q", "--bare", project, origin);
    git(project, "config", `url.${origin}.insteadOf`, address);
    git(project, "remote", "add", "origin", address);
    const bin = path.join(scratch, "bin");
    const called = path.join(scratch, "gh-called");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "gh"), `#!/bin/sh\necho "$@" >> '${called}'\n`);
    chmodSync(path.join(bin, "gh"), 0o755);
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    try {
      const { mark } = await rule({ verdict: "fail", checklist });
      expect(mark).toEqual({ commit: tip(), state: "failure", description: "Failed tmb's review: 1 blocking finding", sent: true });
    } finally {
      process.env.PATH = savedPath;
    }
    expect(readFileSync(called, "utf8")).toContain("description=Failed tmb's review: 1 blocking finding");
  });

  test("that a fail could show neither way is kept on it, and comes back as the same item", async () => {
    await opened();
    await report(A, { blocking: ["one"] });
    await report(B);
    await answer(B);
    const checklist = dismissing(planner().checklist!).map((mark) => (mark.item === 5 ? { item: 5, done: false, note: "needs a network" } : mark));
    const { review } = await rule({ blocking: ["y"], checklist });
    expect(review.findings[1]).toEqual({ text: "Found by host-a, host-a-model: one (answered by host-b, host-b-model: holds: a test shows it). Shown neither to hold nor not to hold: needs a network", blocking: false, undone: true, reported: { by: "host-a, host-a-model", text: "one" } });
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
      await hand(C, { checklist: dismissing(read(C).checklist!) });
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
    const checklist = dismissing(read(A).checklist!).map((mark) => (mark.item === 1 ? { item: 1, done: false, note: "needs a network" } : mark));
    await hand(A, { blocking: ["y"], checklist });
    stop(A, run);
    expect(claim(B)).toBeNull();
  });
});
