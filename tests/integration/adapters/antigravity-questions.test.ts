// Every tool that asks the user something, on Antigravity: its questions laid out for agy's ask_question,
// and the tool's answers stored or applied (trustmybot/tmb#1135). No agy runs; gh is a stub.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AskQuestionLayout } from "../../../src/adapters/antigravity/ask-question.ts";
import { adapter } from "../../../src/adapters/antigravity/index.ts";
import { plannedDoctor } from "../../../src/cli/commands/doctor/index.ts";
import { completeConfigFile, onboardQuestionnaire, readSettings, type RoleModel, type TextLayout, unsetSetting, writeSetting } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { type CommandApplyResult, feedbackDraft, feedbackSend, type OperationContext, OPERATIONS, type ShownPlan } from "../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { LOGINS, olderSessionQuestions, severalLogins } from "../../lib/setup-questions.ts";
import * as feedback from "../../lib/feedback.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";
import { buildDir, endedSession, oldBuild, sessionFile } from "../../unit/cli/doctor-fixable.ts";
import * as doctor from "../../unit/cli/doctor-fixtures.ts";

setDefaultTimeout(30_000);

describe("onboarding's questions", () => {
  let project: string;
  let store: Store;
  let session: ToolSession;

  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-agy-questions-"));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    const none = undefined;
    session = new ToolSession(project, "antigravity", false, none, none, none, none, none, adapter.askHuman, adapter.recommendModels);
  });

  afterEach(() => {
    session.close();
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  async function called<T>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await session.call(tool, { ...args, role: "planner" });
    const { text } = result.content[0] as { text: string };
    if (result.isError) throw new Error(text);
    return JSON.parse(text) as T;
  }
  /** The cards an older session shows, which settings_questions no longer asks. */
  const olderCards = () => adapter.askHuman!.layOut(olderSessionQuestions(store, project, { models: adapter.recommendModels, host: "antigravity" })) as AskQuestionLayout;
  const about = ({ questions }: AskQuestionLayout, words: string) => questions.find(({ question }) => question.includes(words))!;

  test("are laid out for ask_question once picked, and stored by the option taken", async () => {
    expect((await called<{ ask?: unknown }>("settings_questions")).ask).toBeUndefined();
    severalLogins(store, project);
    const [{ show: ask }] = (await called<{ ask: [{ show: AskQuestionLayout }] }>("settings_questions", { ask: ["account"] })).ask;
    expect(ask.tool).toBe("ask_question");
    expect(ask.questions.map(({ question }) => question)).toEqual(["Which GitHub login is yours?"]);
    const pick = ask.questions[0]!.options.find((text) => text.includes(LOGINS[1]))!;
    await called("settings_answer", { answers: { [ask.questions[0]!.question]: pick } });
    expect(readSettings(store).account).toEqual([LOGINS[1]]);
    expect((await called<{ ask?: unknown }>("settings_questions")).ask).toBeUndefined();
  });

  test("on an older session's cards store the picks and a typed model", async () => {
    const layout = olderCards();
    expect(layout.tool).toBe("ask_question");
    const sync = about(layout, "GitHub repo");
    const worker = about(layout, "for the worker?");
    const reviewer = about(layout, "for the reviewer?");
    expect(worker.options[0]).toStartWith("(Recommended) ");
    const high = worker.options.find((text) => text.includes("Neon, high effort"))!;
    const ignore = sync.options.find((text) => text.includes("Ignore"))!;
    await called("settings_answer", { answers: { [sync.question]: ignore, [worker.question]: high, [reviewer.question]: "gemini-helium-high" } });
    expect(readSettings(store).sync).toMatchObject({ preset: "ignore" });
    expect(readSettings(store).role_models?.antigravity).toMatchObject({ worker: { model: "neon", effort: "high" }, reviewer: { model: "gemini-helium-high" } });
    expect(about(olderCards(), "for the worker?").options).toContain(`(stored now) ${high}`);
  });

  const storeWorker = (worker: RoleModel) => writeSetting(store, { kind: "human" }, "role_models", { antigravity: { worker } });

  test("a stored model whose effort repeats its id's is listed once, and picking it by its text, label or value changes nothing", async () => {
    const stored = { model: "gemini-4-neon-medium", effort: "medium" };
    storeWorker(stored);
    const worker = about(olderCards(), "for the worker?");
    expect(worker.options).toHaveLength(4);
    expect(worker.options.filter((text) => text.includes("neon-medium") || text.includes("Neon, medium"))).toEqual([worker.options[0]!]);
    expect(worker.options[0]).toStartWith("(Recommended) (stored now) Gemini 4 Neon, medium effort: ");
    for (const answer of [worker.options[0], "Gemini 4 Neon, medium effort", "gemini-4-neon-medium:medium"]) {
      expect(await called<{ stored: string[]; unchanged: string[] }>("settings_answer", { answers: { [worker.question]: answer } })).toMatchObject({ stored: [], unchanged: ["Worker model"] });
      expect(readSettings(store).role_models?.antigravity?.worker).toEqual(stored);
    }
  });

  test("a stored model that is not offered is offered as the model set now", () => {
    storeWorker({ model: "pro" });
    const { options } = about(olderCards(), "for the worker?");
    expect(options).toHaveLength(5);
    expect(options).toContain("(stored now) pro: The model set now");
  });

  test("a skipped question stores nothing, and an answer that fits none is refused and leaves the others stored", async () => {
    const layout = olderCards();
    const sync = about(layout, "GitHub repo");
    const worker = about(layout, "for the worker?");
    // The first setting stored also writes the defaults to config.toml: written now, they are no part of the comparison.
    completeConfigFile(store);
    const before = readSettings(store);
    for (const answers of [{ [sync.question]: "sometimes" }, { "Which colour?": "blue" }]) {
      await expect(called("settings_answer", { answers })).rejects.toThrow("Nothing was stored.");
      expect(readSettings(store)).toEqual(before);
      const kept = await called<{ stored: string[]; refused: unknown[] }>("settings_answer", { answers: { ...answers, [worker.question]: worker.options[1] } });
      expect(kept).toMatchObject({ stored: ["Worker model"], refused: [{ why: expect.any(String) }] });
      unsetSetting(store, { kind: "human" }, "role_models");
    }
    await called("settings_answer", { answers: { [worker.question]: worker.options[1] } });
    expect(readSettings(store).sync).toEqual(before.sync);
  });

  test("a check picked and one typed, joined in one text, are stored apart, beside numbers too, and one that cannot be read is refused by name", async () => {
    await called("settings_set", { checks: ["npm run lint", "npm test"] });
    const answered = (checks: unknown) => called<{ refused?: unknown[] }>("settings_answer", { answers: { checks, shared_folders: "vendor" } });
    await answered("(stored now) npm run lint: Runs today, make verify");
    expect(readSettings(store).checks).toEqual(["npm run lint", "make verify"]);
    expect(await answered("eslint a, make verify, b")).toMatchObject({ refused: [{ id: "checks", why: expect.stringContaining("cannot be told apart") }] });
    expect(readSettings(store)).toMatchObject({ checks: ["npm run lint", "make verify"], shared_folders: ["vendor"] });
    unsetSetting(store, { kind: "human" }, "shared_folders");
    await called("settings_set", { checks: ["a", "b", "c"] });
    const question = onboardQuestionnaire(project, readSettings(store)).questions.find(({ id }) => id === "checks")!;
    session.shownQuestions.set("onboard", { asText: true, questions: new Map([["checks", { question, asText: true }]]) });
    await answered("1, b, 3");
    expect(readSettings(store).checks).toEqual(["a", "b", "c"]);
  });

  test("as_text gives them as numbered text, stores nothing, and its numbers answer", async () => {
    severalLogins(store, project);
    const [{ show: ask }] = (await called<{ ask: [{ show: TextLayout }] }>("settings_questions", { ask: ["account"], as_text: true })).ask;
    expect(Object.values(ask.ids)).toEqual(["account"]);
    expect(readSettings(store).account).toBeNull();
    await called("settings_answer", { answers: { account: "2" } });
    expect(readSettings(store).account).toEqual([LOGINS[1]]);
  });
});

describe("doctor's fixes", () => {
  doctor.setUpEachTest();

  const context = (): OperationContext => ({ projectDir: doctor.project, questionUi: adapter.askHuman, shownQuestions: new Map(), commandPlans: { "doctor --fix": () => plannedDoctor(doctor.env(), { inSession: true }) } });
  const plan = async (on: OperationContext) => (await OPERATIONS.command_plan.run(doctor.record.store, doctor.PLANNER, { command: "doctor --fix" }, on)) as ShownPlan;
  const apply = async (on: OperationContext, answers: Record<string, unknown>, fingerprint: string) =>
    (await OPERATIONS.command_apply.run(doctor.record.store, doctor.PLANNER, { command: "doctor --fix", answers, fingerprint }, on)) as CommandApplyResult;
  const left = () => [existsSync(buildDir("1.1.0")), existsSync(sessionFile())];

  test("are one question to pick several of, and just the picked ones are applied, as a list or joined", async () => {
    for (const joined of [false, true]) {
      oldBuild();
      endedSession();
      const on = context();
      const shown = await plan(on);
      const { questions } = shown.ask as AskQuestionLayout;
      expect(questions).toHaveLength(1);
      const [fixes] = questions;
      expect(fixes!.is_multi_select).toBe(true);
      expect(fixes!.options).toHaveLength(3);
      const picks = fixes!.options.slice(0, 2);
      expect(await apply(on, { [fixes!.question]: joined ? picks.join(", ") : picks }, shown.fingerprint)).toMatchObject({ state: "applied", changed: [{}, {}], not_done: [] });
      expect(left()).toEqual([false, false]);
    }
  });

  test("a skip, the question's own none, a number and an answer that fits none apply no fix", async () => {
    oldBuild();
    endedSession();
    const on = context();
    const shown = await plan(on);
    const [fixes] = (shown.ask as AskQuestionLayout).questions;
    for (const answers of [{ fixes: 1 }, { fixes: "quokka" }, { quokka: fixes!.options[0] }, { fixes: [fixes!.options[0], fixes!.options[2]] }]) {
      expect(await apply(on, answers, shown.fingerprint), JSON.stringify(answers)).toMatchObject({ state: "refused" });
    }
    for (const answers of [{}, { fixes: [] }, { fixes: fixes!.options[2] }]) expect(await apply(on, answers, shown.fingerprint)).toMatchObject({ state: "applied", changed: [] });
    expect(left()).toEqual([true, true]);
  });
});

describe("the question on a drafted report", () => {
  feedback.setUpEachTest();

  const issues = [1, 2, 3, 4].map((at) => ({ url: `https://github.com/trustmybot/tmb/issues/${at}`, title: "The same title", login: "mia", role: "MEMBER" }));
  const FAILING = { ...feedback.DRAFT_INPUT, command: "task_close", error: "Error: boom" };

  test("holds every option in one question, and each picked text does what it says", async () => {
    for (const [at, outcome] of [[0, [1, []]], [3, [0, [issues[2]!.url]]], [5, [0, []]]] as const) {
      const env = feedback.fakeEnv({ github: feedback.fakeGithub(true, issues) });
      const context = { projectDir: feedback.project, feedback: env, questionUi: adapter.askHuman, shownQuestions: new Map() };
      await feedback.withStore(async (store) => {
        const { draft_id, ask } = await feedbackDraft(store, feedback.PLANNER, { ...FAILING, error: `Error: ${at}` }, context);
        const [send, ...rest] = (ask as AskQuestionLayout).questions;
        expect(rest).toEqual([]);
        expect(send!.options).toHaveLength(6);
        for (const answer of [{}, "quokka", "1", { [send!.question]: [send!.options[0], send!.options[5]] }]) {
          expect((await feedback.refusal(() => feedbackSend(store, feedback.PLANNER, { draft_id, answer }, context))).code).toBe("invalid_input");
        }
        expect([env.github.issues.length, env.github.comments.length]).toEqual([0, 0]);
        feedbackSend(store, feedback.PLANNER, { draft_id, answer: { [send!.question]: send!.options[at]! } }, context);
        expect([env.github.issues.length, env.github.comments.map(({ url }) => url)]).toEqual(outcome as unknown as [number, string[]]);
      });
    }
  });
});
