// Every tool that asks the user something, on Antigravity: its questions laid out for agy's ask_question,
// and the tool's answers stored or applied (trustmybot/tmb#1135). No agy runs; gh is a stub.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AskQuestionLayout } from "../../../src/adapters/antigravity/ask-question.ts";
import { adapter } from "../../../src/adapters/antigravity/index.ts";
import { plannedDoctor } from "../../../src/cli/commands/doctor/index.ts";
import { readSettings, type RoleModel, type TextLayout, writeSetting } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { type CommandApplyResult, feedbackDraft, feedbackSend, type OperationContext, OPERATIONS, type ShownPlan } from "../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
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
  const asked = async () => (await called<{ ask: AskQuestionLayout }>("settings_questions")).ask;
  const about = ({ questions }: AskQuestionLayout, words: string) => questions.find(({ question }) => question.includes(words))!;

  test("are laid out for ask_question, and the picks and a typed model are stored", async () => {
    const layout = await asked();
    expect(layout.tool).toBe("ask_question");
    const sync = about(layout, "GitHub repo");
    const worker = about(layout, "for the worker?");
    const reviewer = about(layout, "for the reviewer?");
    expect(worker.options[0]).toStartWith("(Recommended) ");
    const high = worker.options.find((text) => text.includes("Neon, high effort"))!;
    const ignore = sync.options.find((text) => text.includes("Ignore"))!;
    await called("settings_answer", { answers: { [sync.question]: ignore, [worker.question]: high, [reviewer.question]: "gemini-helium-high" } });
    expect(readSettings(store).sync).toMatchObject({ preset: "ignore" });
    expect(readSettings(store).role_models?.antigravity).toMatchObject({ worker: { model: "gemini-4-neon-high" }, reviewer: { model: "gemini-helium-high" } });
    expect(about(await asked(), "for the worker?").options).toContain(`(stored now) ${high}`);
  });

  const storeWorker = (worker: RoleModel) => writeSetting(store, { kind: "human" }, "role_models", { antigravity: { worker } });

  test("a stored model whose effort repeats its id's is listed once, and picking it by its text, label or value changes nothing", async () => {
    const stored = { model: "gemini-4-neon-medium", effort: "medium" };
    storeWorker(stored);
    const worker = about(await asked(), "for the worker?");
    expect(worker.options).toHaveLength(4);
    expect(worker.options.filter((text) => text.includes("neon-medium") || text.includes("Neon, medium"))).toEqual([worker.options[0]!]);
    expect(worker.options[0]).toStartWith("(Recommended) (stored now) Gemini 4 Neon, medium effort: ");
    for (const answer of [worker.options[0], "Gemini 4 Neon, medium effort", "gemini-4-neon-medium:medium"]) {
      expect(await called<{ stored: string[]; unchanged: string[] }>("settings_answer", { answers: { [worker.question]: answer } })).toMatchObject({ stored: [], unchanged: ["Worker model"] });
      expect(readSettings(store).role_models?.antigravity?.worker).toEqual(stored);
    }
  });

  test("a stored model that is not offered is offered as the model set now", async () => {
    storeWorker({ model: "pro" });
    const { options } = about(await asked(), "for the worker?");
    expect(options).toHaveLength(5);
    expect(options).toContain("(stored now) pro: The model set now");
  });

  test("a skipped question stores nothing and is asked again, and an answer that fits none stores none of them", async () => {
    const layout = await asked();
    const sync = about(layout, "GitHub repo");
    const worker = about(layout, "for the worker?");
    const before = readSettings(store);
    for (const answers of [{ [sync.question]: "sometimes", [worker.question]: worker.options[1] }, { "Which colour?": "blue", [worker.question]: worker.options[1] }]) {
      await expect(called("settings_answer", { answers })).rejects.toThrow("Nothing was stored.");
      expect(readSettings(store)).toEqual(before);
    }
    await called("settings_answer", { answers: { [worker.question]: worker.options[1] } });
    expect(readSettings(store).sync).toEqual(before.sync);
    expect((await asked()).questions).toContainEqual(sync);
  });

  test("as_text gives every one of them as numbered text, stores nothing, and its numbers answer", async () => {
    const layout = await asked();
    const before = readSettings(store);
    const { ask } = await called<{ ask: TextLayout }>("settings_questions", { as_text: true });
    expect(Object.values(ask.ids).toSorted()).toEqual(Object.values(layout.ids).toSorted());
    expect(readSettings(store)).toEqual(before);
    await called("settings_answer", { answers: { "role_model:worker": "2" } });
    expect(readSettings(store).role_models?.antigravity?.worker).toEqual({ model: "gemini-4-neon-high" });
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
