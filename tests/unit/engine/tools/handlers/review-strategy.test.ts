// The planner's review pick (standard or deep): task_start keeps it in the task's spec, task_brief and
// feature_brief show it, and feature_brief lists each check command's newest result without its output.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { ANSWER_CUT_FIELD, capAnswer, TOOL_ANSWER_CAP } from "../../../../../src/engine/tools/answer-cap.ts";
import { featureBriefSchema } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { taskBrief, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { git } from "../../../../lib/git.ts";
import { FEATURE, HUMAN, PLANNER, context, issueId, project, refusal, spec, store, useTaskProject, featureBriefNow as featureBrief } from "../../../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const start = (fields: Record<string, unknown> = {}) => taskStart(store, PLANNER, spec(fields), context());
const pick = (review: string, review_reason = `why ${review}`) => ({ review, review_reason });

/** A closed task of the branch at `commit`, recorded directly. */
function closedTask(commit: string, spec: Record<string, unknown> = {}): string {
  return store.appendTask(HUMAN, { issueId, title: "closed", spec: JSON.stringify(spec), state: "done", featureId: store.findFeature(FEATURE)!.id, commitSha: commit });
}

/** An ended run of the commands, `day` of January; a null result is a run that has not ended. */
function checkRun(taskId: string, commitSha: string, result: string | null, { commands = ["bun test"], day = 1 } = {}): void {
  const results = commands.map((command) => ({ command, status: result, exitCode: 0, outputTail: "secret output" }));
  const endedAt = `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z`;
  store.appendCheckRun(HUMAN, { taskId, commitSha, ...(result === null ? {} : { endedAt, result, commands: results }) });
}

describe("the review pick", () => {
  test("shows in task_brief with its reason, and is absent when none was picked", () => {
    const picked = start(pick("deep"));
    expect(picked.brief.spec.review).toEqual({ value: "deep", reason: "why deep" });
    const plain = start({ files: ["src/b"] });
    expect("review" in taskBrief(store, PLANNER, { id: plain.id }, context()).spec).toBe(false);
  });

  test("is refused without its other half, naming it, and with an unknown value or a blank reason", () => {
    expect(refusal(() => start({ review: "deep" })).message).toContain("needs review_reason");
    expect(refusal(() => start({ review_reason: "risky" })).message).toContain("review_reason needs review:");
    expect(refusal(() => start(pick("panel"))).code).toBe("invalid_input");
    expect(refusal(() => start(pick("deep", "  "))).code).toBe("invalid_input");
    const { id } = start();
    expect(refusal(() => taskStart(store, PLANNER, { reopen: id, note: "again", review: "deep" }, context())).message).toContain("needs review_reason");
  });

  test("is kept by a reopen that names none and replaced by one that names one", () => {
    const { id } = start(pick("deep"));
    const reopen = (fields: Record<string, unknown>) => taskStart(store, PLANNER, { reopen: id, note: "again", ...fields }, context()).brief.spec.review;
    expect(reopen({ intent: "Changed" })).toEqual({ value: "deep", reason: "why deep" });
    expect(reopen(pick("standard"))).toEqual({ value: "standard", reason: "why standard" });
  });

  test("gives feature_brief the strictest pick of the tasks not abandoned, one entry per pick", async () => {
    const standard = start(pick("standard"));
    start({ files: ["src/b"] });
    const abandoned = start({ files: ["src/c"], ...pick("deep") });
    store.updateTask(HUMAN, abandoned.id, { state: "abandoned", move: { cause: "abandoned", causeRef: abandoned.id, note: "dropped" } });
    expect((await featureBrief()).review).toEqual({ value: "standard", tasks: [{ task: standard.id, value: "standard", reason: "why standard" }] });
    const deep = start({ files: ["src/d"], ...pick("deep") });
    const { review } = await featureBrief();
    expect(review.value).toBe("deep");
    expect(review.tasks.map((task) => task.task)).toEqual([standard.id, deep.id]);
  });

  test("reads as standard with no entries on a branch of tasks from before", async () => {
    store.appendTask(HUMAN, { issueId, title: "old", spec: "plain text", state: "in_progress", featureId: store.findFeature(FEATURE)!.id });
    expect((await featureBrief()).review).toEqual({ value: "standard", tasks: [] });
  });
});

describe("feature_brief's checks", () => {
  test("lists one row per command, its newest run's, without output, rows at the tip first", async () => {
    const tip = (await featureBrief()).tip;
    const first = closedTask("a".repeat(40));
    checkRun(first, "a".repeat(40), "failed", { commands: ["bun test", "bun lint"], day: 1 });
    checkRun(closedTask(tip), tip, "passed", { commands: ["bun typecheck"], day: 2 });
    checkRun(closedTask("b".repeat(40)), "b".repeat(40), "passed", { day: 3 });
    checkRun(first, "d".repeat(40), null);
    const brief = await featureBrief();
    expect(brief.checks).toEqual([
      { command: "bun typecheck", result: "passed", commit: tip, atTip: true },
      { command: "bun test", result: "passed", commit: "b".repeat(40), atTip: false },
      { command: "bun lint", result: "failed", commit: "a".repeat(40), atTip: false },
    ]);
    expect("checksLeftOut" in brief).toBe(false);
    expect(brief.uncheckedTip).toBeUndefined();
    expect(JSON.stringify(brief)).not.toContain("secret output");
  });

  test("says the tip is not a checked commit when no run is at it, and skips open and abandoned tasks", async () => {
    checkRun(closedTask("c".repeat(40)), "c".repeat(40), "passed");
    const tip = (await featureBrief()).tip;
    checkRun(start().id, tip, "failed", { commands: ["open"] });
    const dropped = closedTask(tip);
    checkRun(dropped, tip, "failed", { commands: ["dropped"] });
    store.updateTask(HUMAN, dropped, { state: "abandoned", move: { cause: "abandoned", causeRef: dropped, note: "dropped" } });
    const brief = await featureBrief();
    expect(brief.checks.map((row) => [row.command, row.atTip])).toEqual([["bun test", false]]);
    expect(brief.uncheckedTip).toContain(`${tip}, is not a checked one`);
  });

  test("lists 30 commands at most, counts the older ones left out, and reads the tip from every run", async () => {
    const task = closedTask("c".repeat(40));
    const names = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `${prefix} ${i}`);
    checkRun(task, "c".repeat(40), "passed", { commands: names(30, "new"), day: 2 });
    expect("checksLeftOut" in (await featureBrief())).toBe(false);
    checkRun(task, "a".repeat(40), "passed", { commands: names(2, "old"), day: 1 });
    const brief = await featureBrief();
    expect(brief.checks).toHaveLength(30);
    expect(brief.checks.every((row) => row.command.startsWith("new"))).toBe(true);
    expect(brief.checksLeftOut).toBe(2);
    // A tip run that newer runs of the same command replaced leaves no row at the tip, yet the tip is checked.
    checkRun(task, brief.tip, "passed", { commands: ["new 0"], day: 1 });
    expect((await featureBrief()).uncheckedTip).toBeUndefined();
  });

  test("keeps the row at the tip in an answer cut to the tool's cap, on a branch of 25 closed tasks", async () => {
    const tip = (await featureBrief()).tip;
    for (let i = 0; i < 25; i++) {
      const commit = i === 24 ? tip : i.toString(16).padStart(40, "0");
      const task = closedTask(commit, { review: { value: "deep", reason: "a long reason ".repeat(80) } });
      checkRun(task, commit, "passed", { commands: ["bun run typecheck", "bun test tests/lint", `bun test tests/unit/${i}`], day: i + 1 });
    }
    const answer = capAnswer(JSON.stringify(await featureBrief()), ["feature"]);
    const cut = JSON.parse(answer) as FeatureBrief & { answer_cut?: string };
    expect(cut.answer_cut).toBeString();
    expect(cut.checks[0]).toEqual({ command: "bun test tests/unit/24", result: "passed", commit: tip, atTip: true });
    expect(cut.checks.filter((row) => row.atTip).map((row) => row.command).sort()).toEqual(["bun run typecheck", "bun test tests/lint", "bun test tests/unit/24"]);
  });
});

/** An earlier failed review of the branch at `commit`, with findings as long as a reviewer writes them. */
function failedReview(commitSha: string): void {
  const text = "src/engine/tools/answer-cap.ts: only the largest array is shortened, so an answer with two long lists is cut mid-JSON. ".repeat(12);
  const findings = [1, 2, 3].map((number) => ({ text: `${number}. ${text}`, blocking: true }));
  store.appendReview(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha, verdict: "fail", findings });
}

/** A closed task whose commit is on the feature branch, with a review reason and two checks that passed there. */
function landedTask(index: number, last: boolean): string {
  const title = `Keep the answer of the listing tool valid when its lists are long, part ${index}`;
  const tree = git(project, "rev-parse", `${FEATURE}^{tree}`);
  const commit = git(project, "commit-tree", tree, "-p", FEATURE, "-m", title);
  git(project, "update-ref", `refs/heads/${FEATURE}`, commit);
  const reason = `Part ${index} changes how a shared answer is cut, which every tool relies on, so its callers and their paging need a second look: a cut that drops the check results would send the reviewer to rerun every check, and a cut inside the JSON would leave it no brief at all.`;
  const task = store.appendTask(HUMAN, { issueId, title, kind: "code", spec: JSON.stringify({ review: { value: "deep", reason } }), state: "done", featureId: store.findFeature(FEATURE)!.id, commitSha: commit });
  checkRun(task, commit, "passed", { commands: ["bun run typecheck", "bun run lint:links", `bun test tests/unit/part-${index}.test.ts`], day: last ? 28 : 1 + (index % 27) });
  return commit;
}

describe("feature_brief's cut answer", () => {
  for (const count of [31, 60, 101]) {
    test(`preserves review state, task coverage and all checks on a branch of ${count} closed tasks`, async () => {
      const commits = Array.from({ length: count }, (_, index) => landedTask(index, index === count - 1));
      for (const commit of commits.slice(0, 2)) failedReview(commit);
      const brief = await featureBrief();
      expect(brief.groups).toHaveLength(count);
      expect(brief.review.tasks).toHaveLength(count);
      expect(brief.reviews).toHaveLength(2);
      const impacts = brief.groups.filter(({ impactEvidence }) => impactEvidence !== undefined);
      expect(impacts.length).toBeGreaterThan(0);

      const text = capAnswer(JSON.stringify(brief), Object.keys(featureBriefSchema.properties ?? {}), TOOL_ANSWER_CAP, { feature: FEATURE });
      expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
      const cut = JSON.parse(text) as FeatureBrief & { [ANSWER_CUT_FIELD]: string };
      for (const field of ["tip", "state", "reviews", "covered", "coveredBy", "reviewLine", "reviewRange", "checks", "checksLeftOut"] as const) {
        expect(cut[field]).toEqual(brief[field]);
      }
      expect(cut.review.value).toBe(brief.review.value);
      expect(cut.checks.filter((row) => row.atTip)).toHaveLength(3);
      expect(cut.groups.length).toBeGreaterThan(0);
      expect(cut.groups).toEqual(brief.groups.slice(0, cut.groups.length).map(({ impactEvidence: _, ...group }) => group));
      expect(cut.review.tasks).toEqual(brief.review.tasks.slice(0, cut.review.tasks.length));
      const notice = cut[ANSWER_CUT_FIELD];
      expect(notice).toContain(`Left out optional impact evidence for ${impacts.length} tasks.`);
      for (const [field, kept] of [["groups", cut.groups.length], ["review.tasks", cut.review.tasks.length]] as const) {
        if (kept < count) {
          expect(notice).toContain(`the last ${count - kept} of ${count} items of "${field}"`);
        } else {
          expect(notice).not.toContain(`items of "${field}"`);
        }
      }
    });
  }
});
