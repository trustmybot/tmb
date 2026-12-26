// trustmybot/tmb#594: the planner's command_plan and command_apply on doctor's fixes: on Claude Code's cards,
// as numbered text, and in a run no one can answer.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { SESSION_FIXES_MAX } from "../../../src/cli/commands/doctor/fix-plan.ts";
import { plannedDoctor } from "../../../src/cli/commands/doctor/index.ts";
import { type CommandPlan, commandPlan, type QuestionUi, type TextLayout } from "../../../src/engine/index.ts";
import { type CommandApplyResult, type OperationContext, OPERATIONS, type ShownPlan } from "../../../src/engine/tools/handlers/index.ts";
import { buildDir, config, doneWorktree, endedSession, oldBuild, retiredKey, sessionFile } from "../../unit/cli/doctor-fixable.ts";
import { env, PLANNER, project, record, setUpEachTest } from "../../unit/cli/doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** The card option for "none of this part". */
const NOT_HERE = "None of these";

const optionsOf = (plan: CommandPlan) => plan.inputs[0]!.options.map((option) => option.value);

describe("the planner's command_plan and command_apply", () => {
  const context = (more: Partial<OperationContext> = {}): OperationContext => ({
    projectDir: project,
    questionUi: askUserQuestion,
    shownQuestions: new Map(),
    commandPlans: { "doctor --fix": () => plannedDoctor(env(), { inSession: true }) },
    ...more,
  });
  const plan = async (on: OperationContext, more: { as_text?: boolean } = {}) => (await OPERATIONS.command_plan.run(record.store, PLANNER, { command: "doctor --fix", ...more }, on)) as ShownPlan;
  const apply = async (on: OperationContext, answers: Record<string, unknown>, fingerprint: string) =>
    (await OPERATIONS.command_apply.run(record.store, PLANNER, { command: "doctor --fix", answers, fingerprint }, on)) as CommandApplyResult;
  const cardsOf = (shown: ShownPlan) => (shown.ask as AskUserQuestionLayout).cards.flatMap((card) => card.questions);

  /** Seven fixes that need a yes: more than one card question holds. */
  function sevenFixes(): string[] {
    endedSession();
    oldBuild();
    return ["a", "b", "c", "d", "e"].map((name) => doneWorktree(`wt-${name}`));
  }

  test("lays more than four fixes out for AskUserQuestion, and the cards' answers apply just the ones picked", async () => {
    const worktrees = sevenFixes();
    const on = context();
    const shown = await plan(on);
    const cards = cardsOf(shown);
    expect(cards.length).toBeGreaterThan(1);
    for (const card of cards) {
      expect(card.multiSelect).toBe(true);
      expect(card.options.length).toBeGreaterThanOrEqual(2);
      expect(card.options.length).toBeLessThanOrEqual(4);
      expect(card.options.at(-1)!.label).toBe(NOT_HERE);
    }
    const labels = cards.flatMap((card) => card.options.map((option) => option.label)).filter((label) => label !== NOT_HERE);
    expect(labels.toSorted()).toEqual(["1 ended session entry", "Old build 1.1.0", ...["a", "b", "c", "d", "e"].map((name) => `Worktree wt-${name}`)].toSorted());
    const picks = new Set(["Worktree wt-b", "Worktree wt-e", "Old build 1.1.0"]);
    const answers = Object.fromEntries(cards.map((card) => [card.question, card.options.map((option) => option.label).filter((label) => picks.has(label)).join(",") || NOT_HERE]));
    const answer = await apply(on, answers, shown.fingerprint);
    expect(answer).toMatchObject({ state: "applied", not_done: [] });
    expect(worktrees.map((worktree) => existsSync(worktree))).toEqual([true, false, true, true, false]);
    expect([existsSync(buildDir("1.1.0")), existsSync(sessionFile())]).toEqual([false, true]);
  });

  test("None of these on every card question applies no fix that needs a yes", async () => {
    const worktrees = sevenFixes();
    const on = context();
    const shown = await plan(on);
    expect(await apply(on, Object.fromEntries(cardsOf(shown).map((card) => [card.question, NOT_HERE])), shown.fingerprint)).toEqual({ state: "applied", changed: [], not_done: [] });
    expect(worktrees.every((worktree) => existsSync(worktree))).toBe(true);
  });

  test("gives one numbered text with no question UI and with as_text, and a number, a value and a label pick the same fix", async () => {
    for (const [more, asText] of [[{ questionUi: undefined }, {}], [{}, { as_text: true }]] as [{ questionUi?: QuestionUi }, { as_text?: boolean }][]) {
      const on = context(more);
      for (const by of ["number", "value", "label"] as const) {
        oldBuild();
        endedSession();
        const shown = await plan(on, asText);
        const { how, text } = shown.ask as TextLayout;
        expect(how).toBe("Show the user the text as it is.");
        expect(text).toContain("1. Old build 1.1.0: ");
        expect(text).toContain("Pick 3 alone.");
        const given = { number: 1, value: "old-builds:1.1.0", label: "Old build 1.1.0" }[by];
        expect(await apply(on, { fixes: given }, shown.fingerprint)).toMatchObject({ state: "applied", changed: [{ where: buildDir("1.1.0") }] });
        expect([existsSync(buildDir("1.1.0")), existsSync(sessionFile())]).toEqual([false, true]);
      }
      oldBuild();
      const shown = await plan(on, asText);
      expect(await apply(on, { fixes: "1, 2" }, shown.fingerprint)).toMatchObject({ state: "applied", changed: [{}, {}] });
    }
  });

  test("a number under any part of split cards, under the id or in a list applies nothing, in a session that last showed cards or is not known to have shown any", async () => {
    const worktrees = sevenFixes();
    const on = context();
    await plan(on, { as_text: true });
    const shown = await plan(on);
    const [first, second] = cardsOf(shown).map((card) => card.question);
    const label = cardsOf(shown)[0]!.options[0]!.label;
    const given: Record<string, unknown>[] = [{ [first!]: "4" }, { [first!]: `1,${label}` }, { [first!]: 1, [second!]: NOT_HERE }, { [second!]: "1" }, { [second!]: ["1", "2"] }, { fixes: 1 }, { fixes: `${label}, 2` }];
    for (const [session, all] of [[on, given], [context(), [{ [second!]: "1,2" }, { fixes: [1, label] }]]] as const) {
      for (const answers of all) {
        const answer = await apply(session, answers, shown.fingerprint);
        expect(answer, JSON.stringify(answers)).toMatchObject({ state: "refused", reason: expect.stringMatching(/option's label.*as_text.*Nothing was changed/) });
      }
    }
    expect([...worktrees, buildDir("1.1.0"), sessionFile()].every((file) => existsSync(file))).toBe(true);
  }, 90_000);

  test.each([
    ["in one text under the id", () => ({ fixes: "4, 1" })],
    ["in a list under the id", () => ({ fixes: ["4", 1] })],
    ["mixed with a label", () => ({ fixes: "4, Old build 1.1.0" })],
    ["under a card part's text", (part: string) => ({ [part]: ["1", 4] })],
  ])("numbers after as_text apply just the fixes that text numbers so: %s", async (_how, answersOf) => {
    const worktrees = sevenFixes();
    const on = context();
    const part = cardsOf(await plan(on))[1]!.question;
    const shown = await plan(on, { as_text: true });
    const { text } = shown.ask as TextLayout;
    expect(text).toContain("  1. Old build 1.1.0: ");
    const fourth = /^ {2}4\. Worktree (\S+): /m.exec(text)![1]!;
    expect(await apply(on, answersOf(part), shown.fingerprint)).toMatchObject({ state: "applied", changed: [{}, {}], not_done: [] });
    expect([existsSync(buildDir("1.1.0")), existsSync(sessionFile())]).toEqual([false, true]);
    expect(worktrees.filter((worktree) => !existsSync(worktree)).map((worktree) => path.basename(worktree))).toEqual([fourth]);
  });

  test("a stale apply lays the new plan out in the form the session last showed, and its numbers are read", async () => {
    oldBuild();
    const on = context();
    const shown = await plan(on);
    await plan(on, { as_text: true });
    endedSession();
    const stale = await apply(on, { fixes: 1 }, shown.fingerprint);
    if (stale.state !== "stale") throw new Error(stale.state);
    expect((stale.plan.ask as TextLayout).text).toContain("  2. 1 ended session entry");
    expect(await apply(on, { fixes: 2 }, stale.plan.fingerprint)).toMatchObject({ state: "applied", changed: [{}] });
    expect([existsSync(buildDir("1.1.0")), existsSync(sessionFile())]).toEqual([true, false]);
    endedSession();
    await plan(on);
    const cards = await apply(on, { fixes: 1 }, "sha256:old");
    if (cards.state !== "stale") throw new Error(cards.state);
    expect(cardsOf(cards.plan)).toHaveLength(1);
    expect(await apply(on, { fixes: 1 }, cards.plan.fingerprint)).toMatchObject({ state: "refused" });
  });

  test("a wrong answer changes nothing, and a moved state is stale with the new plan laid out", async () => {
    oldBuild();
    const on = context();
    const shown = await plan(on);
    expect(await apply(on, { fixes: "old-builds:9.9.9" }, shown.fingerprint)).toMatchObject({ state: "refused", reason: expect.stringContaining("old-builds:1.1.0, none") });
    endedSession();
    const stale = await apply(on, { fixes: "old-builds:1.1.0" }, shown.fingerprint);
    expect(stale).toEqual({ state: "stale", plan: await plan(on) });
    expect(existsSync(buildDir("1.1.0"))).toBe(true);
    await expect(OPERATIONS.command_apply.run(record.store, PLANNER, { command: "doctor --fix", answers: {} }, on)).rejects.toMatchObject({ code: "invalid_input" });
  });

  test("an unattended run reads the plan, and an apply that names a fix needing a yes is refused", async () => {
    oldBuild();
    const before = retiredKey();
    const on = context({ unattended: true });
    const shown = await plan(on);
    expect(shown.then).toContain("No one can answer in this run");
    expect(await apply(on, { fixes: "old-builds:1.1.0" }, shown.fingerprint)).toMatchObject({ state: "refused" });
    expect(readFileSync(config(), "utf8")).not.toBe(before);
    expect(await apply(on, {}, shown.fingerprint)).toMatchObject({ state: "applied", changed: [{ where: config() }] });
    expect(existsSync(buildDir("1.1.0"))).toBe(true);
  });

  test("a fix that rewrites the record is a note with the terminal's command, and an option on a terminal", () => {
    record.store.close();
    writeFileSync(path.join(project, ".tmb", "trajectory.db"), "not a database");
    const terminal = commandPlan(plannedDoctor(env()));
    expect(optionsOf(terminal)).toContain("record:move-aside");
    const session = commandPlan(plannedDoctor(env(), { inSession: true }));
    expect(session.inputs).toEqual([]);
    expect(session.notes.join(" ")).toContain("`tmb doctor --fix` on a terminal");
  });

  test("offers no more fixes than one answer holds, and a note counts the rest", () => {
    for (let at = 0; at < SESSION_FIXES_MAX + 2; at++) doneWorktree(`wt-${at}`);
    const session = commandPlan(plannedDoctor(env(), { inSession: true }));
    expect(session.inputs[0]!.options).toHaveLength(SESSION_FIXES_MAX + 1);
    expect(session.notes[0]).toStartWith("2 more fixes are not in this plan");
  });
});
