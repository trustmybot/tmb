// A panel review: the Human's yes opens it, one reviewer per host reports on the same commit without seeing the
// others, each then answers what the others found, and the planner's ruling is the branch's verdict. Runs against a real git repository, with stand-in host commands.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { handleEvent, registerFamilyOrder, registerHostModels, registerRoleCommand, unsetSetting, writeSetting } from "../../../../../src/engine/index.ts";
import { reviewHolding } from "../../../../../src/engine/hooks/task-folder.ts";
import { type Actor, PANEL_REPORT } from "../../../../../src/engine/record/index.ts";
import { beginHostStart, coveredCommits, endedReviewWorktrees, featureBrief, featureDrop, featureWaive, history, hostStartPlan, reviewRecord, reviewWorktreePath, reviewWorktreesOf, runList, taskClose, taskDrop } from "../../../../../src/engine/tools/handlers/index.ts";
import { capAnswer, TOOL_ANSWER_CAP } from "../../../../../src/engine/tools/answer-cap.ts";
import { featureBriefSchema, type PanelRole, type PanelStatus } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { panelStartsOf, panelStateOf, panelStatusOf } from "../../../../../src/engine/tools/handlers/panel-review.ts";
import { ReviewBaseRule } from "../../../../../src/engine/tools/handlers/review-base.ts";
import { featureBriefOnGraph } from "../../../../../src/engine/tools/handlers/reviews.ts";
import { git } from "../../../../lib/git.ts";
import { allDone, doneMarks } from "../../../../lib/checklist.ts";
import { asyncRefusal, commitFile, context, FEATURE, featureWithWork, HUMAN, mergeInto, PLANNER, passFeature, preparedProject, project, refusal, scratch, startTask, store, tip, useFeatureProject, verdictItems, WORKER } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);
registerFamilyOrder(["m"]);

useFeatureProject();

const [A, B, C] = ["host-a", "host-b", "host-c"];
const YES = "Yes, run the panel";
const LINE = `feature=${FEATURE}`;
const ASK = { feature: FEATURE, review: "panel", approval: YES };
const TMB = ["tmb"];
for (const host of [A, B, C]) registerRoleCommand(host, (role, prompt, folder, projectDir) => ({ argv: ["run", role.name, folder, projectDir, prompt] }));

const setHosts = () => writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner", [C]: "planner", "host-no-adapter": "planner" });
beforeEach(setHosts);

const reviewer = (host: string): Actor & { kind: "agent" } => ({ kind: "agent", role: "reviewer", host });
const feature = () => store.findFeature(FEATURE)!;
const hostContext = () => ({ ...context(), tmbCommand: TMB, spawnName: (title: string, suffix = "") => title.toLowerCase() + suffix });
const planner = (input: Record<string, unknown> = { feature: FEATURE }) => featureBrief(store, PLANNER, input, hostContext());
/** The panel as the planner's brief shows it, asked of the functions the brief takes it from: a whole brief starts some forty git processes. */
const status = (): PanelStatus => {
  const state = panelStateOf(store, feature(), feature().panel!);
  return panelStatusOf(store, new ReviewBaseRule(store), project, state, panelStartsOf(store, PLANNER as Actor & { kind: "agent" }, hostContext(), state));
};
const read = (host: string) => featureBrief(store, reviewer(host), { feature: FEATURE }, hostContext());
const role = (host: string) => read(host).panel as PanelRole;
const start = (host: string, requestedModel = `${host}-model`) => store.appendRun(reviewer(host), { role: "reviewer", featureId: feature().id, requestedModel });
const stop = (host: string, id: string, outcome = "finished") => store.endRun(reviewer(host), id, { outcome });
const marksOf = (checklist: string[], note = "holds: a test shows it") => doneMarks(checklist).map((mark) => ({ ...mark, note }));
/** Every item done, a panel's finding as shown not to hold, so a pass can follow. */
const dismissing = (checklist: string[]) => marksOf(checklist, "does not hold: a test proves it");
type Given = { verdict?: "pass" | "fail"; blocking?: string[]; notes?: string[]; checklist?: { item: number; done: boolean; note?: string }[] };
const hand = (host: string, given: Given = {}) =>
  reviewRecord(store, reviewer(host), { feature: FEATURE, commit: tip(), verdict: given.blocking === undefined ? "pass" : "fail", checklist: given.checklist ?? marksOf(verdictItems(host)), ...given }, context());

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
  reviewRecord(store, PLANNER, { feature: FEATURE, commit: tip(), verdict: given.blocking === undefined ? "pass" : "fail", checklist: given.checklist ?? dismissing(verdictItems()), ...given }, context());
const ruleRefused = async (given: Given = {}) => (await asyncRefusal(() => rule(given))).message;

/** An opened panel of `hosts` with each of `handed` handed in, in order: a host's first is its report, its next its answer. */
async function opened(hosts = [A, B], ...handed: [host: string, given?: Given][]): Promise<void> {
  await preparedProject("an opened panel", [hosts, handed], async () => {
    const last = handed.at(-1);
    if (last !== undefined) {
      await opened(hosts, ...handed.slice(0, -1));
      await report(...last);
      return;
    }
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
  test("needs two hosts, the planner, a tip tmb made and the Human's yes in words, stores that yes with the tip and every host, and an ended branch takes none", async () => {
    const { tip: made } = await featureWithWork();
    writeSetting(store, HUMAN, "host_roles", { [B]: "planner", "host-no-adapter": "planner" });
    expect(refusal(() => planner(ASK)).message).toContain(`only ${B} is`);
    unsetSetting(store, HUMAN, "host_roles");
    expect(refusal(() => planner(ASK)).message).toContain("none is");
    expect(feature().panel).toBeNull();
    setHosts();

    expect(refusal(() => featureBrief(store, reviewer(A), ASK, context())).message).toContain("only the planner opens one");

    // At a tip tmb did not make every report would be refused.
    const stray = git(project, "commit-tree", `${made}^{tree}`, "-p", made, "-m", "stray");
    git(project, "update-ref", `refs/heads/${FEATURE}`, stray);
    const { message } = refusal(() => planner(ASK));
    expect(message).toContain(`is at ${stray}, but the last tip tmb made is ${made}`);
    expect(message).toContain("so no panel review of it opens. The planner settles the commit");
    expect(feature().panel).toBeNull();
    git(project, "update-ref", `refs/heads/${FEATURE}`, made);

    expect(refusal(() => planner({ feature: FEATURE, review: "panel" })).message).toContain("ask the user first");
    expect(refusal(() => planner({ ...ASK, approval: " " })).message).toContain("approval");
    expect(feature().panel).toBeNull();
    const brief = planner({ ...ASK, approval: " Yes,\n run it " });
    expect(feature().panel).toEqual({ commit: made, hosts: [A, B, C], approval: "Yes, run it", at: expect.any(String), base: git(project, "rev-parse", "main") });
    expect(brief.panel).toMatchObject({ hosts: [A, B, C], approval: "Yes, run it", reports: [], missing: [A, B, C].map((host) => ({ host, why: "no reviewer run of it is recorded at this tip" })) });

    featureDrop(store, PLANNER, { feature: FEATURE, reason: "not needed" }, context());
    expect(refusal(() => planner(ASK)).message).toContain("it takes no review");
  });

  test("holds at its tip alone: a second ask keeps it, a new tip needs a new yes, and its folders are a review's and go with the branch", async () => {
    await opened();
    const folder = read(B).worktree!;
    expect(reviewHolding(store, project, folder)?.name).toBe(FEATURE);
    store.updateFeature(HUMAN, feature().id, { state: "merged" });
    expect(endedReviewWorktrees(store, project).map(({ worktree }) => worktree)).toContain(folder);
    store.updateFeature(HUMAN, feature().id, { state: "open" });

    const first = feature().panel;
    planner({ ...ASK, approval: "again" });
    expect(feature().panel).toEqual(first);
    await land("b.txt");
    expect("panel" in planner()).toBe(false);
    expect(refusal(() => planner({ feature: FEATURE, review: "panel" })).message).toContain("ask the user first");

    expect(reviewWorktreesOf(project, feature())).toContain(folder);
    featureDrop(store, PLANNER, { feature: FEATURE, reason: "not needed" }, context());
    expect(reviewWorktreesOf(project, feature())).toEqual([]);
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

  test("are one per missing host with no run open, by command too on the planner's own host when the user's API key pays, and once the reports are in one per host that owes an answer", async () => {
    await opened([A, B, C]);
    const brief = planner();
    expect("startOn" in brief || "spawnName" in brief).toBe(false);
    const own = { host: A, startLine: LINE, spawnName: feature().name };
    const on = (part: "report" | "answer", host: string) => ({ part, startOn: { host, argv: command(host), command: command(host).join(" "), folder: reviewWorktreePath(project, feature(), host) } });
    expect((brief.panel as PanelStatus).starts).toEqual([{ part: "report", ...own }, on("report", B), on("report", C)]);
    // The user's API key pays for the reviewer of the planner's own host, so that one starts by command too.
    registerHostModels(A, { takesApiKey: true });
    try {
      writeSetting(store, HUMAN, "role_models", { [A]: { reviewer: { model: "m", billing: "api" } } });
      expect(status().starts).toEqual([on("report", A), on("report", B), on("report", C)]);
    } finally {
      unsetSetting(store, HUMAN, "role_models");
      registerHostModels(A, {});
    }
    const choice = { model: "m", effort: "medium" };
    writeSetting(store, HUMAN, "role_models", { [B]: { reviewer: { ...choice, range: [choice, choice] } } });
    expect(status().starts).toEqual([
      { part: "report", ...own },
      {
        part: "report",
        startOn: {
          ...on("report", B).startOn,
          modelRange: { preferred: choice, minimum: choice, maximum: choice, between: [] },
          instructions: expect.stringContaining("--model <model> and --effort <effort>"),
        },
      },
      on("report", C),
    ]);
    unsetSetting(store, HUMAN, "role_models");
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
    await opened([A, B, C], [A, { blocking: ["a.ts:1 drops a row"], notes: ["a secret note"] }]);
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
    for (const id of [written!.runId!, written!.id]) expect(refusal(() => history(store, reviewer(B), { id })).message).toContain("another reviewer's work");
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
    const [mine, their] = [read(A), read(B)];
    const [own, other] = [mine.worktree!, their.worktree!];
    const checklist = marksOf(mine.checklist!).map((mark) => (mark.item === 2 ? { item: 2, done: false, note: "no graph here" } : mark));
    const theirs = marksOf(their.checklist!);
    // The suite would leave this file behind, and refuse a pass for want of a report. It is set once both have their briefs.
    writeSetting(store, HUMAN, "pr_tests", { command: `touch '${ran}'`, report: "report.xml" });
    const result = await hand(A, { verdict: "pass", checklist });
    expect(result).toMatchObject({ covered: false, review: { verdict: PANEL_REPORT }, next: expect.stringContaining("the planner rules once each host answered the others"), localMerge: null, mark: { skipped: expect.any(String) } });
    expect(result.review.findings).toEqual([{ text: expect.stringContaining("no graph here"), blocking: false, undone: true }]);
    expect([existsSync(own), existsSync(other)]).toEqual([false, true]);
    await hand(B, { blocking: ["a.ts:1 wrong"], checklist: theirs });
    expect(existsSync(ran)).toBe(false);
    expect(store.listReviewMarks()).toEqual([]);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    expect(coveredCommits(store)).toEqual([]);
    expect(feature().state).toBe("open");
  });

  test("is refused with its folder changed, from a host the panel does not name or that reported already, and from a run that wrote one", async () => {
    await opened();
    const reporter = start(A);
    const worktree = read(A).worktree!;
    writeFileSync(path.join(worktree, "a.ts"), "edited\n");
    expect((await asyncRefusal(() => reviewRecord(store, reviewer(A), { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toContain(`the folder under review at ${worktree}`);
    // A new brief makes the folder anew.
    await hand(A, { checklist: marksOf(read(A).checklist!) });
    const handedIn = refusal(() => read(A)).message;
    expect(handedIn).toContain(`has handed in its report, so another one there has no part`);
    expect(handedIn).toContain(`no report yet from ${B}`);
    expect(refusal(() => read(C)).message).toContain(`names the hosts ${A}, ${B}, not ${C}`);
    start(C);
    expect((await asyncRefusal(() => reviewRecord(store, reviewer(C), { feature: FEATURE, commit: tip(), verdict: "pass" }, context()))).message).toContain("has no part in it");

    await report(B, { blocking: ["two"] });
    const checklist = marksOf(read(A).checklist!);
    expect((await asyncRefusal(() => hand(A, { checklist }))).message).toContain("each part of a panel takes a new run");
    const next = start(A);
    await hand(A, { checklist });
    expect(store.listPanelReports(feature().id).map(({ runId }) => runId)).toEqual([reporter, expect.any(String), next]);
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
    await opened([A, B, C], [A, { blocking: ["one"], notes: ["a nit"] }], [B, { blocking: ["two"] }], [C]);
    const asked = ({ checklist }: { checklist?: string[] }) => checklist!.map((item) => item.replace(/^(\d+)\. Tried to refute; .* lines \(/u, "$1. ("));
    const [one, nit, two] = [`(a blocking finding, found by ${A}, ${A}-model): one`, `(a note, found by ${A}, ${A}-model): a nit`, `(a blocking finding, found by ${B}, ${B}-model): two`];
    const brief = read(C);
    expect(asked(read(A))).toEqual([`1. ${two}`]);
    expect(asked(read(B))).toEqual([`1. ${one}`, `2. ${nit}`]);
    expect(asked(brief)).toEqual([`1. ${one}`, `2. ${two}`, `3. ${nit}`]);
    expect(brief.panel).toEqual({ part: "answer", means: expect.stringContaining("A finding that holds changes neither your verdict nor blocking") });
    expect((brief.panel as PanelRole).means).toContain('"Holds" means against this branch');
    expect(brief).toMatchObject({ reviews: [], worktree: reviewWorktreePath(project, feature(), C), reviewRange: { from: brief.mergeBase, to: tip(), why: expect.stringContaining("judge their checklist, not the range again") } });
    // What one host answered is no other's to see before the ruling.
    await answer(A, { notes: ["a secret of host-a"] });
    expect(JSON.stringify(read(C))).not.toContain("a secret of host-a");
  });

  test("opens each note with what became of the finding, is stored as the host's second panel review, and covers and marks nothing", async () => {
    await opened([A, B], [A, { blocking: ["one"], notes: ["a nit"] }], [B]);
    const ran = path.join(scratch, "suite-ran");
    start(B);
    writeSetting(store, HUMAN, "pr_tests", { command: `touch '${ran}'`, report: "report.xml" });
    const { message } = await asyncRefusal(() => hand(B, { checklist: [{ item: 1, done: true, note: "I ran it" }, { item: 2, done: true, note: "Holds: a.ts:1" }] }));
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
    await opened([A, B, C], [A, { blocking: ["one"] }], [B]);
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
    const unshown = { checklist: [{ item: 1, done: true, note: "not shown: needs a network" }] };
    await opened([A, B], [A, { blocking: ["one"], notes: ["a nit"] }], [B, { blocking: ["three"] }], [A, unshown], [B, { blocking: ["wider"] }]);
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
    const result = await rule({ checklist: dismissing(brief.checklist!) });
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
    await opened([A, B], [A, { blocking: ["one"] }], [B], [B]);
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
    await opened([A, B, C], [A, { blocking: ["one"] }], [B], [C]);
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
    await opened([A, B], [A, { blocking: ["one"], notes: ["a nit"] }], [B, { blocking: ["two"] }]);
    const brief = planner();
    expect(brief.checklist!.slice(0, 2)).toEqual([expect.stringContaining(`The answer of ${A} is missing`), expect.stringContaining(`The answer of ${B} is missing`)]);
    expect((brief.panel as PanelStatus).notes).toMatchObject([{ text: "a nit", answers: [] }]);
    const { review } = await rule({ checklist: dismissing(brief.checklist!).map((mark) => (mark.item <= 2 ? { ...mark, note: `reason ${mark.item}` } : mark)) });
    expect(review.findings.at(-1)!.text).toMatch(/no answer from host-a: .*reason: reason 1; no answer from host-b: .*reason: reason 2\.$/u);
  });

  describe("keeps each mark on its own item when a host hands in late", () => {
    const SUITE = { command: `echo '<testsuites><testsuite name="s"><testcase name="t" classname="s"/></testsuite></testsuites>' > report.xml`, report: "report.xml" };
    const texts = () => verdictItems().map((item) => item.replace(/^\d+\. /u, ""));
    /** The place, from 1, of the one of `items` that names `text`. */
    const placeOf = (text: string, items = texts()) => items.findIndex((item) => item.includes(text)) + 1;

    /** Hosts A, B and C reported, A one blocking finding, and B answered: C's answer never started. */
    async function lateHost() {
      await opened([A, B, C], [A, { blocking: ["one"] }], [B], [C], [B]);
      return dismissing(verdictItems());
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

    test("with two answers never started, one of which then comes, each reason stays with its own host", async () => {
      await opened([A, B, C], [A, { blocking: ["one"] }], [B], [C]);
      const before = texts();
      const marks = dismissing(before).map((mark) => {
        const host = before[mark.item - 1]!.match(/^The answer of (\S+)/u)?.[1];
        return host === undefined ? mark : { ...mark, note: `reason of ${host}` };
      });
      await answer(B);
      const now = texts();
      expect([now[placeOf(`The answer of ${B}`, now) - 1], now[placeOf(`The answer of ${C}`, now) - 1]]).toEqual([expect.stringContaining("is in: read"), expect.stringContaining("is missing and no run")]);
      const { review } = await rule({ checklist: marks });
      expect(review.findings.at(-1)!.text).toContain(`no answer from ${C}: no reviewer run of it started since the reports came in; the planner's reason: reason of ${C}`);
      expect(JSON.stringify(review.findings)).not.toContain(`reason of ${B}`);
    });

    test("a report handed in late adds its items, and those of the hosts it gives something to answer, after all the others", async () => {
      await opened([A, B, C], [B, { blocking: ["two"] }], [C]);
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
      const before = texts();
      const place = placeOf(`The answer of ${C}`, before);
      stop(C, start(C), "stopped");
      const ended = texts();
      expect(ended[place - 1]).toMatch(/^The answer of host-c is missing, .*ended, stopped/u);
      expect(ended).toHaveLength(before.length);
      writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" });
      const left = texts();
      expect(left[place - 1]).toContain("it is no longer set up in the project");
      expect(left).toHaveLength(before.length);
      const { review } = await rule({ checklist: dismissing(left).map(({ item, done }) => (item === place ? { item, done } : { item, done, note: "does not hold: ran it" })) });
      expect(review.verdict).toBe("pass");
    });
  });

  test("is not barred by a task on the branch that was written in its session", async () => {
    await opened([A, B], [A], [B]);
    // Not opened as the planner's: a session that is the planner's is let through before this rule.
    const session = store.openSession({ host: A, hostSessionId: "shared-session", role: "worker" });
    const [task] = store.listFeatureTasks(feature().id);
    store.appendRun({ ...PLANNER, session } as Actor, { role: "planner", taskId: task!.id });
    const { review } = await reviewRecord(store, { ...PLANNER, session } as Actor, { feature: FEATURE, commit: tip(), verdict: "pass", checklist: dismissing(planner().checklist!) }, context());
    expect(review.verdict).toBe("pass");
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
/** The verdicts and the waiver a tip can have before its panel. */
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
      expect(planner(ASK).covered).toBe(covered);
      for (const part of ["report", "answer"] as const) {
        for (const host of [B, C]) {
          const run = claim(host, `${host}-${part}`);
          expect(run).not.toBeNull();
          // Its brief is read whole after a pass; hand asks for the host's part, and is refused with none.
          if (name === "pass") expect(role(host).part).toBe(part);
          await hand(host, part === "report" ? { blocking: [`${host} saw it`] } : {});
          stop(host, run!);
        }
      }
      const ready = planner();
      expect(ready.covered).toBe(covered);
      expect(coveredCommits(store)).toEqual(name === "fail" ? [] : [tip()]);
      expect(ready.panel).toMatchObject({ settled: null, waitsFor: null });
      expect(claim(B, "ruling-open")).toBeNull();
      const { review } = await rule({ blocking: ["it is wrong (found by host-b)"], checklist: dismissing(ready.checklist!) });
      // The fail replaces an earlier pass, and never a waiver, which is the Human's.
      expect(coveredCommits(store)).toEqual(name === "waiver" ? [tip()] : []);
      const settled = planner();
      expect(settled.reviews.at(-1)!.id).toBe(review.id);
      expect(settled.panel).toMatchObject({ settled: expect.stringContaining(`the fail ${review.id}`), waitsFor: null, starts: [], replacements: [] });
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
});

describe("a settled panel", () => {
  test("has no part for anyone, however it is asked, until the planner ends it", async () => {
    await opened([A, B], [A], [B]);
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
    expect(refusal(() => planner(ASK)).message).toMatch(/does not hold the tip of its base branch main .*, so no panel review of it opens\. Merge the local base branch main/u);
    expect(feature().panel).toBeNull();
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
      await opened([A, B], [A, { blocking: ["drops a row"] }], [B]);
      const judged = git(project, "rev-parse", "main");
      expect("baseMoved" in status()).toBe(false);
      moveBase();
      const moved = git(project, "rev-parse", "main");
      expect(planner().panel).toMatchObject({ missingAnswers: [{ host: B }], starts: [{ part: "answer", startOn: { host: B } }], baseMoved: expect.stringMatching(new RegExp(`does not hold the tip of the base branch main \\(${moved}\\): merge the local base branch main into feat/goal, and review the new tip\\. Do so once you ruled`, "u")) });
      await answer(B);
      const { panel, checklist } = planner();
      expect((panel as PanelStatus).waitsFor).toBeNull();
      const ruled = tip();
      const result = await rule({ checklist: dismissing(checklist!), ...(verdict === "pass" ? {} : { blocking: ["it is wrong"] }) });
      expect(result).toMatchObject({ covered: verdict === "pass", review: { verdict, commit: ruled }, localMerge: null, next: expect.stringContaining(`(${moved}): merge the local base branch main into ${FEATURE}, and review the new tip`) });
      expect(result.review.findings.at(-1)!.text).toStartWith(`Panel review at ${ruled.slice(0, 12)} against main at ${judged.slice(0, 12)}: `);
      expect(feature().state).toBe("open");
      expect(status()).toMatchObject({ settled: expect.stringContaining("ruling"), baseMoved: expect.stringMatching(/and review the new tip$/u) });

      mergeInto(project, path.join(scratch, "holder"), FEATURE);
      const merged = planner();
      expect(merged).toMatchObject({ covered: false, holdsBase: true, reviewRange: { from: ruled, to: tip(), round: "later" } });
      expect("panel" in merged).toBe(false);
      expect(merged.checklist!.join("\n")).not.toContain("drops a row");
    });
  }

  test("a suite that fails refuses the ruling's pass, a base that moves while it runs does not, and the suite compared with the base the panel judged", async () => {
    await opened([A, B], [A], [B]);
    const judged = git(project, "rev-parse", "main");
    // The planner's pass waits for the suite as any pass does.
    writeSetting(store, HUMAN, "pr_tests", { command: "echo no report here", report: "report.xml" });
    expect(await ruleRefused()).toContain("the pass was not recorded: tmb cannot compare the tests");
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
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

  describe("keeps the base it opened against once the base branch took in the branch's own commit by a merge commit", () => {
    // The one test fails wherever the branch's first file is, so it passes on the base the panel judged.
    const FAILS_ON_BRANCH = `[ -e a.ts ] && failed='<failure/>'; echo "<testsuites><testsuite name='s'><testcase name='t' classname='s'>$failed</testcase></testsuite></testsuites>" > report.xml; [ -z "$failed" ]`;
    const PASSES = `echo '<testsuites><testsuite name="s"><testcase name="t" classname="s"/></testsuite></testsuites>' > report.xml`;
    const suite = (command: string) => writeSetting(store, HUMAN, "pr_tests", { command, report: "report.xml" });

    /** A panel with both reports in, whose base then took in the branch's earlier or last commit; gives the base it opened against and the commit merged. */
    async function mergedInto(which: "earlier" | "last"): Promise<{ judged: string; merged: string }> {
      return await preparedProject("a panel whose base took in its branch", [which], async () => {
        writeSetting(store, HUMAN, "host_roles", { [A]: "planner", [B]: "planner" });
        await featureWithWork();
        const earlier = tip();
        await land("b.txt");
        planner(ASK);
        const judged = git(project, "rev-parse", "main");
        await report(A);
        await report(B);
        const merged = which === "earlier" ? earlier : tip();
        git(project, "merge", "-q", "--no-ff", "-m", "Merge the branch", merged);
        expect(git(project, "merge-base", "main", tip())).toBe(merged);
        return { judged, merged };
      });
    }

    for (const which of ["earlier", "last"] as const) {
      test(`its ${which} one: a test that newly fails refuses the pass, and the ruling's note, the brief's mergeBase and its range name that base`, async () => {
        const { judged } = await mergedInto(which);
        suite(FAILS_ON_BRANCH);
        expect(await ruleRefused()).toContain("1 test fails on the tip");
        expect(store.listFeatureReviews(feature().id)).toEqual([]);
        expect(planner()).toMatchObject({ mergeBase: judged, reviewRange: { from: judged, to: tip(), files: ["a.ts", "b.txt"] } });
        suite(PASSES);
        const { review } = await rule();
        expect(review.verdict).toBe("pass");
        expect(review.findings.at(-1)!.text).toStartWith(`Panel review at ${tip().slice(0, 12)} against main at ${judged.slice(0, 12)}: `);
      });
    }

    test("its last one, with a merge queue: lacksBase names the same base as mergeBase", async () => {
      const { judged } = await mergedInto("last");
      const url = "https://github.com/octo/shop.git";
      git(scratch, "init", "-q", "--bare", path.join(scratch, "origin.git"));
      git(project, "config", `url.${path.join(scratch, "origin.git")}.insteadOf`, url);
      git(project, "remote", "add", "origin", url);
      git(project, "push", "-q", "origin", "main");
      const githubApi = () => ({ ok: true as const, stdout: JSON.stringify([{ type: "merge_queue", parameters: { merge_method: "MERGE" } }]) });
      const brief = await featureBriefOnGraph(store, PLANNER, { feature: FEATURE }, { ...hostContext(), githubApi });
      expect(brief).toMatchObject({ mergeBase: judged, reviewRange: { from: judged }, lacksBase: { reviewHolds: true, why: expect.stringContaining(`reviewed against ${judged}, `) } });
    });

    test("and lets it go when it ends, as one recorded with no base never had it", async () => {
      const { judged, merged } = await mergedInto("earlier");
      const { base, ...unbased } = feature().panel!;
      expect(base).toBe(judged);
      store.updateFeature(HUMAN, feature().id, { panel: unbased });
      expect(planner().mergeBase).toBe(merged);
      store.updateFeature(HUMAN, feature().id, { panel: { ...unbased, base } });
      expect(planner().mergeBase).toBe(judged);
      const ended = planner({ feature: FEATURE, review: "standard" });
      expect("panel" in ended).toBe(false);
      expect(ended).toMatchObject({ mergeBase: merged, reviewRange: { from: merged } });
    });
  });

  test("a ruling is refused with git's reason when the base cannot be read, and the brief does not say that the base moved", async () => {
    await opened([A, B], [A], [B]);
    git(project, "branch", "-m", "main", "trunk");
    const brief = planner();
    expect(brief.base).toBeNull();
    expect(brief.mergeBase).toBe(feature().panel!.base!);
    expect("baseMoved" in brief.panel!).toBe(false);
    const why = refusal(() => new ReviewBaseRule(store).require(project, feature(), tip(), "")).message;
    expect(why).toContain("main");
    for (const given of [{}, { blocking: ["it is wrong"] }]) expect(await ruleRefused({ checklist: dismissing(brief.checklist!), ...given })).toBe(why);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    git(project, "branch", "-m", "trunk", "main");
    expect((await rule()).covered).toBe(true);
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

  test("reaches an answering reviewer whole, shows a reporting one nothing of another host, and is refused past its end, with none and with another ask", async () => {
    await opened([A, B, C]);
    const why = async (who: string, input: Record<string, unknown>) => (await asyncRefusal(() => called(who, input))).message;
    expect(await why("planner", { from: 1 })).toContain("holds no list now");
    expect(await why("planner", { from: 1, review: "standard" })).toContain("it goes with feature alone");
    expect(feature().panel).not.toBeNull();
    await report(A, given(A));
    start(C);
    const own = (await readOn(C, 1)).flatMap((page) => page.list);
    expect(own).toEqual(read(C).checklist!);
    expect(own.join("\n")).not.toContain(A);
    expect(await why(C, { from: 9 })).toContain("ends at 8");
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
    const [onA, onB] = (planner().panel as PanelStatus).replacements;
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
});

describe("a finding a panel reported", () => {
  const items = (brief: { checklist?: string[] }) => brief.checklist!.filter((item) => item.includes("found by")).map((item) => item.replace(/^\d+\. /u, ""));

  test("of an earlier panel, whose end a handed-in report does not hold and after which an ordinary start ends no run, is no report of the one opened again, whose reporters never see it, and its ruling settles it", async () => {
    await opened();
    const done = start(A);
    await hand(A, { blocking: ["old one"] });
    planner({ feature: FEATURE, review: "deep" });
    expect(feature().panel).toBeNull();
    const ordinary = start(B);
    writeSetting(store, HUMAN, "role_hosts", { reviewer: B });
    beginHostStart(store, project, { role: "reviewer", prompt: LINE });
    for (const run of [done, ordinary]) expect(store.getRun(run)!.endedAt).toBeNull();
    stop(A, done);
    stop(B, ordinary);
    unsetSetting(store, HUMAN, "role_hosts");

    planner(ASK);
    expect(status()).toMatchObject({ reports: [], missing: [{ host: A }, { host: B }] });
    const again = start(A);
    expect(JSON.stringify(read(A))).not.toContain("old one");
    stop(A, again);
    await report(A);
    await report(B, { blocking: ["new one"] });
    start(A);
    expect(read(A).checklist).toEqual([expect.stringContaining("new one")]);
    await hand(A);
    expect(items(planner())).toEqual([found(A, "old one"), `${found(B, "new one")} (answered by ${A}, ${A}-model: holds: a test shows it)`]);
  });

  test("stays for the next ordinary verdict at a later tip, which says what became of it, and then is gone", async () => {
    await opened([A, B], [B, { blocking: ["drops a row"], notes: ["a nit"] }]);
    await land("b.txt");
    start(A);
    const brief = read(A);
    expect(items(brief)).toEqual([found(B, "drops a row")]);
    expect(items(planner())).toEqual([found(B, "drops a row")]);
    const { review } = await hand(A, { checklist: dismissing(brief.checklist!) });
    expect(review.findings).toEqual([{ text: "Found by host-b, host-b-model: drops a row. What this review ran: does not hold: a test proves it", blocking: false }]);
    await land("c.txt");
    expect(items({ checklist: verdictItems() })).toEqual([]);
  });

  test("stays for the ruling on a panel at a later tip, and no reporter there sees it, nor what an earlier verdict said of one", async () => {
    await opened([A, B], [A, { blocking: ["settled one"] }], [B], [B]);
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
    const probed = { blocking: ["wider"], checklist: [{ item: 1, done: true, note: "does not hold: a secret probe" }] };
    await opened([A, B], [A, { blocking: ["one"] }], [B], [B, probed]);
    planner({ feature: FEATURE, review: "standard" });
    start(A);
    const brief = read(A);
    expect(items(brief)).toEqual([found(A, "one"), found(B, "wider")]);
    expect(JSON.stringify(brief)).not.toContain("a secret probe");
  });

  test("shown to hold refuses the ruling's pass, and a fail keeps it as blocking, with who found it, what the others answered and what was run", async () => {
    const noted = (note: string) => ({ checklist: [{ item: 1, done: true, note }] });
    await opened([A, B], [A, { blocking: ["one"] }], [B, { blocking: ["two"] }], [A, noted("holds: it crashed")], [B, noted("does not hold: it ran")]);
    const dismissed = dismissing(planner().checklist!);
    const checklist = dismissed.map((mark) => (mark.item === 6 ? { ...mark, note: "Holds: I ran it and it crashes" } : mark));
    const why = await ruleRefused({ verdict: "pass", checklist });
    expect(why).toContain(`6. ${found(A, "one")}`);
    expect(why).toContain("Holds: I ran it and it crashes");
    expect(why).not.toContain(found(B, "two"));
    expect(await ruleRefused({ verdict: "fail", checklist: dismissed })).toContain("a fail names at least one blocking finding");
    // The rules of a mark, which review-checklist-rules.test.ts holds one by one, hold for the planner's ruling too.
    const marked = (mark: { done: boolean; note?: string }) => checklist.map((each) => (each.item === 6 ? { item: 6, ...mark } : each));
    for (const given of [{ verdict: "pass" as const }, { blocking: ["y"] }]) {
      expect(await ruleRefused({ ...given, checklist: marked({ done: true }) })).toContain("done, with no note saying what you ran");
      expect(await ruleRefused({ ...given, checklist: marked({ done: true, note: "I ran it: holds" }) })).toContain('a note that does not open with "holds" or "does not hold"');
    }
    expect(await ruleRefused({ verdict: "pass", checklist: marked({ done: false, note: "needs a network" }) })).toContain("not done: needs a network");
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
    await opened([A, B], [B, { blocking: ["drops a row"] }]);
    await land("b.txt");
    start(A);
    const checklist = marksOf(read(A).checklist!);
    const why = (await asyncRefusal(() => hand(A, { checklist }))).message;
    expect(why).toContain(`1. ${found(B, "drops a row")}`);
    expect(store.listFeatureReviews(feature().id)).toEqual([]);
    const { review } = await hand(A, { verdict: "fail", checklist });
    expect(review.findings).toEqual([{ text: "Found by host-b, host-b-model: drops a row. What this review ran: holds: a test shows it", blocking: true }]);
    await land("c.txt");
    const brief = planner();
    expect(items(brief)).toEqual([]);
    expect(brief.checklist!.join()).toContain("Each blocking finding of the last fail checked as fixed");
  });

  test("said to hold in an answer alone is no blocking finding of that answer", async () => {
    await opened([A, B], [A, { blocking: ["one"] }], [B]);
    start(B);
    expect((await asyncRefusal(() => hand(B, { verdict: "fail" }))).message).toContain("a fail names at least one blocking finding; in a panel's answer a finding of another host that holds is none");
    const { review } = await hand(B, { verdict: "pass" });
    expect(review.findings).toEqual([expect.objectContaining({ text: expect.stringContaining("Answer: holds: a test shows it"), blocking: false })]);
  });

  test("marked as holding counts in GitHub's mark for a fail that names no other blocking finding", async () => {
    await opened([A, B], [A, { blocking: ["one"] }], [B], [B]);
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
    await opened([A, B], [A, { blocking: ["one"] }], [B], [B]);
    const checklist = dismissing(planner().checklist!).map((mark) => (mark.item === 5 ? { item: 5, done: false, note: "needs a network" } : mark));
    const { review } = await rule({ blocking: ["y"], checklist });
    expect(review.findings[1]).toEqual({ text: "Found by host-a, host-a-model: one (answered by host-b, host-b-model: holds: a test shows it). Shown neither to hold nor not to hold: needs a network", blocking: false, undone: true, reported: { by: "host-a, host-a-model", text: "one" } });
    await land("b.txt");
    const brief = planner();
    expect(items(brief)).toEqual([found(A, "one")]);
    expect(brief.checklist!.filter((item) => item.includes("one") && item.includes("Left undone"))).toEqual([]);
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
      const brief = read(C);
      expect(items(brief)).toEqual([found(B, "drops a row")]);
      await hand(C, { checklist: dismissing(brief.checklist!) });
      stop(C, run!);
      expect(items({ checklist: verdictItems() })).toEqual([]);
      expect(claim(B, "settled")).toBeNull();
    });
  }

  test("that a fail at the tip left undone starts no review there, since the branch waits for rework", async () => {
    await opened([A, B], [A, { blocking: ["one"] }]);
    planner({ feature: FEATURE, review: "standard" });
    const run = start(A);
    const checklist = dismissing(read(A).checklist!).map((mark) => (mark.item === 1 ? { item: 1, done: false, note: "needs a network" } : mark));
    await hand(A, { blocking: ["y"], checklist });
    stop(A, run);
    expect(claim(B)).toBeNull();
  });
});

test("balanced same-host panel commands prepare the worktree and keep live replacements", async () => {
  await featureWithWork();
  writeSetting(store, HUMAN, "quota_balancer", { enabled: true });
  const brief = planner(ASK);
  const folder = reviewWorktreePath(project, feature(), A);
  expect(brief.panel).toMatchObject({ starts: expect.arrayContaining([expect.objectContaining({ startOn: expect.objectContaining({ host: A, folder }) })]) });
  expect(existsSync(path.join(folder, ".git"))).toBe(true);
  const run = start(A);
  const tracked = path.join(folder, git(folder, "ls-files").split("\n")[0]!);
  writeFileSync(tracked, "live edits");
  expect(planner().panel).toMatchObject({ replacements: [{ runs: [run], startOn: { host: A, folder } }] });
  expect(readFileSync(tracked, "utf8")).toBe("live edits");
});

test("a panel host whose pair the billing policy refuses gets the reason in place of its start", async () => {
  registerHostModels(A, { takesApiKey: true });
  await featureWithWork();
  writeSetting(store, HUMAN, "role_models", { [A]: { reviewer: { model: "m", billing: "api" } } });
  writeSetting(store, HUMAN, "quota_balancer", { enabled: true });
  const { starts } = planner(ASK).panel as PanelStatus;
  const ofA = starts.find((each) => "host" in each && each.host === A)!;
  expect(ofA).toEqual({ part: "report", host: A, startRefused: expect.stringMatching(/host-a: .*billed by API.*quota_balancer/u) });
  expect(starts.filter((each) => "startOn" in each).map((each) => "startOn" in each && each.startOn.host)).toEqual([B, C]);
  unsetSetting(store, HUMAN, "quota_balancer");
  expect(status().starts).toContainEqual({ part: "report", startOn: expect.objectContaining({ host: A }) });
});

test("with balancing off, a panel's hosts other than the planner's get the reason in place of a start", async () => {
  await featureWithWork();
  writeSetting(store, HUMAN, "quota_balancer", { enabled: false });
  registerHostModels(C, { takesApiKey: true });
  writeSetting(store, HUMAN, "role_models", { [C]: { reviewer: { model: "m", billing: "api" } } });
  const { starts } = planner(ASK).panel as PanelStatus;
  const of = (host: string) => starts.find((each) => ("host" in each ? each.host : "startOn" in each && each.startOn.host) === host);
  expect(of(A)).toEqual({ part: "report", startOn: expect.objectContaining({ host: A }) });
  expect(of(B)).toEqual({ part: "report", host: B, startRefused: expect.stringMatching(/host-b: .*only on the planner's host, host-a.*Ask the user.*enabled = true.*its limits/u) });
  expect(of(C)).toEqual({ part: "report", host: C, startRefused: expect.stringMatching(/host-c: .*billed by API.*only on the planner's host, host-a/u) });
  const run = start(B);
  expect(status().replacements).toEqual([expect.objectContaining({ runs: [run], host: B, startRefused: expect.any(String) })]);
});
