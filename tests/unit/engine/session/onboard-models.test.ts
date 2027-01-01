// Onboard's questions on each role's model (trustmybot/tmb#535), worded from whatever model advice
// the host adapter offers.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { onboardAnswer } from "../../../../src/engine/tools/handlers/index.ts";
import { type ModelAdvice, onboardQuestionnaire, readSettings, registerFamilyOrder, registerHostModels, type Settings, type SubagentRole, subagentRolesOf, writeSetting } from "../../../../src/engine/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { ADVICE, context, HUMAN, PLANNER, project, questions, refusal, setUpEachTest, store } from "../../../lib/onboard-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("the questions on each role's model", () => {
  const withAdvice = (settings: Settings = readSettings(store)) => onboardQuestionnaire(project, settings, { models: ADVICE, host: "host-a" }).questions;
  const modelQuestion = (role: string, settings?: Settings) => withAdvice(settings).find((question) => question.id === `role_model:${role}`)!;

  test("follow issue sync, one per role the host offers models for, with none stored the recommended pair first, then the others, then the session's", () => {
    expect(withAdvice().map((question) => question.id)).toEqual(["base_branch", "checks", "shared_folders", "issue_sync", "role_model:worker", "role_model:reviewer"]);
    expect(onboardQuestionnaire(project, readSettings(store), { models: ADVICE, host: "host-a" }).questions.map((question) => question.id)).toEqual([
      "base_branch",
      "checks",
      "shared_folders",
      "issue_sync",
      "role_model:worker",
      "role_model:reviewer",
    ]);
    const worker = modelQuestion("worker");
    expect(worker.kind).toBe("pick_one");
    expect(worker.options.map((option) => option.value)).toEqual(["model-a:mid", "model-b", "session"]);
    expect(worker.options[0]).toMatchObject({ label: "Model A, mid effort", recommended: true, reason: "it suits this work" });
    expect(worker.options[2]!.label).toBe("Same as this session");
    expect(worker.leadIn).toBe("");
    expect(worker.question).toBe("Model and effort for the worker?");
    expect(worker.other).toBe("a model, or model:effort");
    expect(modelQuestion("reviewer").question).toBe("Model and effort for the reviewer?");
    // Only the Human takes this step.
    expect(worker.humanOnly).toBe(true);
  });

  test("are not asked without the host's advice, nor for a role it offers nothing for", () => {
    expect(questions().some((question) => question.id.startsWith("role_model"))).toBe(false);
    const workerOnly: ModelAdvice = { choices: (role) => (role === "worker" ? ADVICE.choices(role) : []), startOn: "" };
    expect(onboardQuestionnaire(project, readSettings(store), { models: workerOnly }).questions.filter((question) => question.id.startsWith("role_model")).map((question) => question.id)).toEqual(["role_model:worker"]);
  });

  test("on a second run put the stored pair first, marked, and the recommended one after it, one not offered too, and the session's when it is stored; a role with none marks nothing", () => {
    writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "model-b" } }, "host-b": { worker: { model: "model-z" } } });
    expect(modelQuestion("worker").options.map((option) => [option.value, option.stored ?? false])).toEqual([
      ["model-b", true],
      ["model-a:mid", false],
      ["session", false],
    ]);
    // The reviewer has nothing stored, so it runs on its header's pair and no option is the stored one.
    expect(modelQuestion("reviewer").options.some((option) => option.stored)).toBe(false);
    expect(modelQuestion("reviewer").options[0]).toMatchObject({ value: "model-a:mid", recommended: true });
    writeSetting(store, HUMAN, "role_models", { "host-a": { reviewer: { model: "session" } } });
    expect(modelQuestion("reviewer").options.slice(0, 2)).toMatchObject([{ value: "session", label: "Same as this session", stored: true }, { value: "model-a:mid", recommended: true }]);
    expect(modelQuestion("reviewer").options.filter((option) => option.stored)).toHaveLength(1);
    writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "own-model", effort: "deep" } } });
    expect(modelQuestion("worker").options[0]).toMatchObject({ value: "own-model:deep", label: "own-model, deep effort", detail: "The model set now", stored: true });
  });

  test("a stored pair the host runs as an offered one is that option, which keeps the stored pair when picked; without the host's word it is one of its own", () => {
    const stored = { "host-a": { worker: { model: "model-b", effort: "deep" } } };
    writeSetting(store, HUMAN, "role_models", stored);
    expect(modelQuestion("worker").options.map((option) => option.value)).toEqual(["model-b:deep", "model-a:mid", "model-b", "session"]);

    const models: ModelAdvice = { ...ADVICE, plainPair: (pair) => (pair.model === "model-b" ? { model: pair.model } : pair) };
    const { options } = onboardQuestionnaire(project, readSettings(store), { models, host: "host-a" }).questions.find((question) => question.id === "role_model:worker")!;
    expect(options.map((option) => [option.value, option.stored ?? false])).toEqual([["model-b:deep", true], ["model-a:mid", false], ["session", false]]);
    expect(options[0]).toMatchObject({ label: "Model B", detail: "A cheaper model for light work." });

    const ui = { ...context({ ui: false }), modelAdvice: models };
    for (const answer of [options[0]!.label, options[0]!.value]) {
      expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": answer } }, ui)).toEqual({ stored: [], unchanged: ["Worker model"] });
      expect(readSettings(store).role_models).toEqual(stored);
    }
  });

  test("settings_answer stores the pairs, a typed one, and the session's word as the role's own", () => {
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
    const result = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid", "role_model:reviewer": "own-model:deep" } }, ui);
    expect(result).toEqual({ stored: ["Worker model", "Review model"], unchanged: [] });
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "model-a", effort: "mid" }, reviewer: { model: "own-model", effort: "deep" } } });
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid", "role_model:reviewer": "session" } }, ui)).toEqual({ stored: ["Review model"], unchanged: ["Worker model"] });
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "model-a", effort: "mid" }, reviewer: { model: "session" } } });
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:reviewer": "session" } }, ui)).toEqual({ stored: [], unchanged: ["Review model"] });
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:reviewer": "model-b" } }, ui).stored).toEqual(["Review model"]);
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "model-a", effort: "mid" }, reviewer: { model: "model-b" } } });
  });

  test("a model picked for a role the user's API key pays for keeps its billing and limit, and its stored pair is offered once", () => {
    registerHostModels("host-a", { takesApiKey: true });
    try {
      writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "model-b", billing: "api", max_usd: 3 } } });
      expect(modelQuestion("worker").options.map((option) => [option.value, option.stored ?? false])).toEqual([["model-b", true], ["model-a:mid", false], ["session", false]]);
      const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
      expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-b" } }, ui).unchanged).toEqual(["Worker model"]);
      onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid" } }, ui);
      expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "model-a", effort: "mid", billing: "api", max_usd: 3 } } });
      onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "session" } }, ui);
      expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "session" } } });
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("onboarding changes the preferred pair within its range and keeps billing and its cap", () => {
    registerHostModels("host-a", { takesApiKey: true });
    try {
      registerFamilyOrder(["model-small", "model-b", "model-large"]);
      const range = [{ model: "model-small" }, { model: "model-large", effort: "high" }] as const;
      const preference = { model: "model-large", effort: "low", range, billing: "api" as const, max_usd: 3 };
      writeSetting(store, HUMAN, "role_models", { "host-a": { worker: preference } });
      expect(modelQuestion("worker").options.map(({ value }) => value)).toEqual(["model-large:low", "model-b"]);
      expect(modelQuestion("worker")).toMatchObject({ other: "a model, or model:effort, within the role's range, model-small to model-large:high" });
      const answer = (value: string) => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": value } }, { ...context({ ui: false }), modelAdvice: ADVICE });
      expect(answer("model-large:low").unchanged).toEqual(["Worker model"]);
      expect(answer("model-small:max").stored).toEqual(["Worker model"]);
      for (const outside of ["model-a:mid", "model-large:max", "session", "host-default", "qwen3:8b at http://127.0.0.1:11434"]) expect(() => answer(outside)).toThrow();
      expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { ...preference, model: "model-small", effort: "max" } } });
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("settings_answer stores the pairs when the setting holds a pair of a role deleted since", () => {
    store.createRole(HUMAN, { name: "docs-writer", purpose: "Writes docs.", prompt: "You write docs." });
    writeSetting(store, HUMAN, "role_models", { "host-a": { "docs-writer": { model: "m1" } } });
    store.deleteRole(HUMAN, store.listRoles().find((role) => role.name === "docs-writer")!.id);
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid" } }, ui)).toEqual({ stored: ["Worker model"], unchanged: [] });
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "model-a", effort: "mid" } } });
  });

  test("settings_answer records the pair under the host that offered it and leaves another host's models, which the question does not show", () => {
    writeSetting(store, HUMAN, "role_models", { "host-b": { worker: { model: "model-z" } } });
    expect(modelQuestion("worker").options.some((option) => option.stored)).toBe(false);
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
    onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid" } }, ui);
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "model-a", effort: "mid" } }, "host-b": { worker: { model: "model-z" } } });
  });

  test("settings_answer refuses a model answer when the call names no host, storing nothing", () => {
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE, host: undefined };
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid" } }, ui));
    expect(refused.message).toContain("names no host");
    expect(readSettings(store).role_models).toBeNull();
  });

  test("settings_answer with one bad model stores the others and says how to ask for it again", () => {
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
    const result = onboardAnswer(store, PLANNER, { answers: { issue_sync: "ignore", "role_model:worker": "model-a:", "role_model:reviewer": "model-b" } }, ui);
    expect(result).toMatchObject({ stored: ["Issue sync", "Review model"], refused: [{ id: "role_model:worker", why: expect.stringContaining("Its answers are: Model A, mid effort") }] });
    expect(result.next).toBe('Ask the user again only what was refused: call settings_questions with ask ["role_model:worker"]. Ask no other question again.');
    expect(readSettings(store)).toMatchObject({ sync: { preset: "ignore" }, role_models: { "host-a": { reviewer: { model: "model-b" } } } });
  });

  test("choosing the stored option for a pair with a local server keeps its model, effort and server", () => {
    registerHostModels("host-a", { takesServer: true });
    try {
      const server = "http://127.0.0.1:11434";
      const stored = {
        worker: { model: "gpt-oss:20b", server },
        reviewer: { model: "gpt-oss:20b", effort: "medium", server },
      };
      writeSetting(store, HUMAN, "role_models", { "host-a": stored });

      const workerOption = modelQuestion("worker").options[0]!;
      const reviewerOption = modelQuestion("reviewer").options[0]!;
      expect(workerOption).toMatchObject({ value: `gpt-oss:20b at ${server}`, stored: true });
      expect(reviewerOption).toMatchObject({ value: `gpt-oss:20b, medium effort at ${server}`, stored: true });

      const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
      const result = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": workerOption.value, "role_model:reviewer": reviewerOption.value } }, ui);
      expect(result).toEqual({ stored: [], unchanged: ["Worker model", "Review model"] });
      expect(readSettings(store).role_models).toEqual({ "host-a": stored });
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("the tool server tells the host's adapter the roles when settings_set or settings_answer changes a role's model", async () => {
    const told: SubagentRole[][] = [];
    const session = new ToolSession(project, "host-a", false, undefined, undefined, (_dir, record) => (told.push(subagentRolesOf(record, "host-a")), []), undefined, undefined, undefined, ADVICE);
    try {
      await session.call("settings_set", { role_models: { "host-a": { worker: { model: "model-b" } } } });
      expect(told).toHaveLength(1);
      expect(told[0]!.find((role) => role.name === "worker")).toMatchObject({ model: "model-b" });
      await session.call("settings_set", { role_models: { "host-a": { worker: { model: "model-b" } } } });
      await session.call("settings_answer", { answers: { issue_sync: "ignore" } });
      expect(told).toHaveLength(1);
      await session.call("settings_answer", { answers: { "role_model:reviewer": "model-a:mid" } });
      expect(told).toHaveLength(2);
      expect(told[1]!.find((role) => role.name === "reviewer")).toMatchObject({ model: "model-a", effort: "mid" });
    } finally {
      session.close();
    }
  });
});
