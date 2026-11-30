// Onboard's questionnaire: built once in the engine from the project's state, and the two tools
// the planner reads it and answers it with (trustmybot/tmb#535).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../../src/adapters/claude-code/ask-user-question.ts";
import { HandlerError, OPERATIONS, onboardAnswer, onboardQuestions } from "../../../../src/engine/tools/handlers/index.ts";
import {
  defaultAnswer,
  ISSUE_SYNC_COSTS,
  type ModelAdvice,
  onboardAnswers,
  onboardPassedOver,
  onboardQuestionnaire,
  onboardRecommended,
  openProjectStore,
  type Question,
  readSettings,
  REVIEW_MODE_COSTS,
  reviewModeChosenVia,
  sessionQuestions,
  SETTING_NAMES,
  type Settings,
  type SubagentRole,
  unansweredAnswer,
  writeSetting,
} from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };
const HUMAN: Actor = { kind: "human" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-onboard-questions-"));
  execFileSync("git", ["init", "-q", "-b", "trunk", project]);
  writeFileSync(path.join(project, "Cargo.toml"), "");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = (more: { unattended?: boolean; ui?: boolean } = {}) => ({ projectDir: project, unattended: more.unattended, questionUi: more.ui === false ? undefined : askUserQuestion });
const questions = (settings: Settings = readSettings(store)) => onboardQuestionnaire(project, settings).questions;
const byId = (id: string, settings?: Settings) => questions(settings).find((question) => question.id === id)!;

function refusal(run: () => unknown): HandlerError {
  try {
    run();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** Every piece of text a question shows the Human. */
function shown(question: Question): string[] {
  return [question.topic, question.leadIn, question.question, ...question.found, ...(question.other === null ? [] : [question.other]), ...question.options.flatMap((option) => [option.label, option.detail, option.reason ?? ""])];
}

describe("onboard's questionnaire", () => {
  test("is one list of every question, each with a lead-in, a question, and options with the recommended one first and its reason", () => {
    const all = questions();
    expect(all.map((question) => question.id)).toEqual(["base_branch", "review_mode", "checks", "shared_folders", "issue_sync"]);
    for (const question of all) {
      expect(question.leadIn.length).toBeGreaterThan(40);
      expect(question.question.endsWith("?")).toBe(true);
      for (const option of question.options) expect(option.detail.length).toBeGreaterThan(10);
    }
    const mode = byId("review_mode");
    expect(mode.kind).toBe("pick_one");
    expect(mode.options.map((option) => option.value)).toEqual(["agile", "truest"]);
    expect(mode.options[0]).toMatchObject({ recommended: true, reason: "the whole branch is still reviewed before it merges, for the fewer tokens" });
    // The costs are the ones tmb states everywhere, as a sentence.
    expect(mode.options.map((option) => option.detail.toLowerCase())).toEqual([`${REVIEW_MODE_COSTS.agile}.`, `${REVIEW_MODE_COSTS.truest}.`]);
    const sync = byId("issue_sync");
    expect(sync.options.map((option) => option.value)).toEqual(["open", "all", "off"]);
    expect(sync.options[0]!.recommended).toBe(true);
    expect(sync.options[0]!.reason).toBeDefined();
    expect(sync.options[1]!.detail.toLowerCase()).toBe(`${ISSUE_SYNC_COSTS.all}.`);
  });

  test("carries the actual values tmb found: the branch git points at and the commands the project's files name", () => {
    const base = byId("base_branch");
    expect(base.found).toEqual(["git points at the branch trunk (the current branch, as origin names no default branch)"]);
    expect(base.options[0]).toMatchObject({ value: "trunk", recommended: true });
    expect(base.other).toBe("another branch's name");
    const checks = byId("checks");
    expect(checks.kind).toBe("pick_several");
    expect(checks.found).toEqual(["the command `cargo test`"]);
    expect(checks.options.map((option) => option.value)).toEqual(["cargo test", "none"]);
    expect(checks.options[0]).toMatchObject({ recommended: true, reason: "the project already runs it" });
    expect(checks.options[1]!.clears).toBe(true);
    expect(defaultAnswer(checks)).toEqual(["cargo test"]);
  });

  test("on a second run puts the stored value first, marked, and Enter keeps it", () => {
    writeSetting(store, HUMAN, "review_mode", "truest", "onboard");
    writeSetting(store, HUMAN, "base_branch", "release");
    writeSetting(store, HUMAN, "checks", ["make check"]);
    writeSetting(store, HUMAN, "shared_folders", []);
    writeSetting(store, HUMAN, "issue_sync", "off");
    const mode = byId("review_mode");
    expect(mode.options.map((option) => option.value)).toEqual(["truest", "agile"]);
    expect(mode.options[0]!.stored).toBe(true);
    // The recommendation stays, on its own option.
    expect(mode.options[1]!.recommended).toBe(true);
    expect(byId("base_branch").options.map((option) => [option.value, option.stored ?? false])).toEqual([["release", true], ["trunk", false]]);
    expect(byId("issue_sync").options[0]).toMatchObject({ value: "off", stored: true });
    const checks = byId("checks");
    expect(checks.options.map((option) => option.value)).toEqual(["make check", "cargo test", "none"]);
    expect(defaultAnswer(checks)).toEqual(["make check"]);
    const folders = byId("shared_folders");
    expect(folders.options[0]).toMatchObject({ label: "No shared folders", stored: true });
    expect(defaultAnswer(folders)).toEqual([]);
  });

  test("a consent question recommends nothing and has no answer Enter takes", () => {
    const hook = path.join(project, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const consent = questions().at(-1)!;
    expect(consent.id).toBe(`push_gate:${project}`);
    expect(consent.kind).toBe("consent");
    expect(consent.options.map((option) => option.value)).toEqual(["yes", "no"]);
    expect(consent.options.some((option) => option.recommended)).toBe(false);
    expect(defaultAnswer(consent)).toBeNull();
    expect(consent.leadIn).toContain(hook);
  });

  test("words no question with a settings key or a term of tmb's it does not explain", () => {
    const hook = path.join(project, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    for (const question of questions()) {
      // The folder's own path is the Human's, not tmb's wording.
      const text = shown(question).join("\n").replaceAll(project, "");
      // A settings key is told from plain words by its underscore.
      for (const key of SETTING_NAMES.filter((name) => name.includes("_"))) expect(text).not.toContain(key);
      expect(text).not.toMatch(/\b(planner|worker|worktree|settings?|bro|onboard)\b/i);
    }
    // Each of tmb's own terms is said in the lead-in of the question that uses it.
    expect(byId("review_mode").leadIn).toContain("which tmb calls the review mode");
    expect(byId("review_mode").leadIn).toContain("splits a feature into tasks");
    expect(byId("base_branch").leadIn).toContain("the base branch");
    expect(byId("checks").leadIn).toStartWith("Checks are the shell commands");
    expect(byId("shared_folders").leadIn).toContain("Shared folders are the folders");
    expect(questions().at(-1)!.leadIn).toStartWith("tmb's push gate stops a push");
  });

  test("a session asks the review mode and issue sync; tmb recommends values for the empty settings with no card", () => {
    const whole = onboardQuestionnaire(project, readSettings(store));
    expect(sessionQuestions(whole).questions.map((question) => question.id)).toEqual(["review_mode", "issue_sync"]);
    expect(onboardRecommended(whole, readSettings(store))).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    writeSetting(store, HUMAN, "base_branch", "release");
    writeSetting(store, HUMAN, "checks", []);
    expect(onboardRecommended(onboardQuestionnaire(project, readSettings(store)), readSettings(store))).toEqual({});
  });

  test("in a workspace, each repo tmb works in has its own questions, named for it", () => {
    const settings: Settings = { ...readSettings(store), repos: { api: { base_branch: "dev", checks: ["make"], review_mode: "truest" }, web: { base_branch: "main" }, old: { exempt: true } } };
    const ids = questions(settings).map((question) => question.id);
    expect(ids).toEqual(["review_mode", "repo_modes", "base_branch:api", "checks:api", "shared_folders:api", "review_mode:api", "base_branch:web", "checks:web", "shared_folders:web", "review_mode:web", "issue_sync"]);
    const own = byId("review_mode:api", settings);
    expect(own.options.map((option) => option.value)).toEqual(["truest", "workspace", "agile"]);
    expect(own.question).toBe("How often should changes in api be reviewed?");
    expect(byId("base_branch:api", settings).options[0]).toMatchObject({ value: "dev", stored: true });
    // The session's cards are as before: the offer is the terminal's.
    expect(sessionQuestions(onboardQuestionnaire(project, settings)).questions.map((question) => question.id)).toEqual(["review_mode", "issue_sync"]);
    expect(onboardRecommended(onboardQuestionnaire(project, settings), settings)).toEqual({});
  });
});

describe("the offer of a review mode per repo", () => {
  const workspace = (apiMode?: "truest"): Settings => ({ ...readSettings(store), repos: { api: { base_branch: "dev", ...(apiMode === undefined ? {} : { review_mode: apiMode }) }, web: { base_branch: "main" } } });

  test("is one yes or no question in plain words, and Enter is yes only while a repo has a mode of its own", () => {
    const none = byId("repo_modes", workspace());
    expect(none.kind).toBe("pick_one");
    expect(none.question).toBe("Should any repo be reviewed more or less often than the rest of the workspace?");
    expect(none.options.map((option) => option.value)).toEqual(["no", "yes"]);
    expect(defaultAnswer(none)).toBe("no");
    expect(none.humanOnly).toBe(true);
    expect(none.asked).toBe("terminal");
    const own = byId("repo_modes", workspace("truest"));
    expect(own.options.map((option) => option.value)).toEqual(["yes", "no"]);
    expect(defaultAnswer(own)).toBe("yes");
    const text = shown(none).join("\n");
    for (const key of SETTING_NAMES.filter((name) => name.includes("_"))) expect(text).not.toContain(key);
    expect(text).not.toMatch(/\b(planner|worker|worktree|settings?|bro|onboard|claude|terminal|card)\b/i);
  });

  test("is not made in a single-repo project or a workspace of one repo tmb works in", () => {
    expect(questions().some((question) => question.id === "repo_modes")).toBe(false);
    const one: Settings = { ...readSettings(store), repos: { api: { base_branch: "dev" }, old: { exempt: true } } };
    expect(questions(one).some((question) => question.id === "repo_modes")).toBe(false);
  });

  test("a repo's own mode is passed over until the offer is answered yes, and a no is sorted as one", () => {
    const settings = workspace();
    const own = byId("review_mode:api", settings);
    expect(onboardPassedOver(own, {})).toBe(true);
    expect(onboardPassedOver(own, { repo_modes: "no" })).toBe(true);
    expect(onboardPassedOver(own, { repo_modes: "yes" })).toBe(false);
    expect(onboardPassedOver(byId("review_mode", settings), {})).toBe(false);
    expect(onboardPassedOver(byId("base_branch:api", settings), {})).toBe(false);
    expect(onboardAnswers({ repo_modes: "no" })).toEqual({ repo_modes: false, repos: {}, pushGates: [], role_models: {} });
    expect(onboardAnswers({ repo_modes: "yes", "review_mode:api": "truest" })).toEqual({ repo_modes: true, repos: { api: { review_mode: "truest" } }, pushGates: [], role_models: {} });
  });
});

describe("onboard_questions", () => {
  test("returns the whole questionnaire as one document, laid out for the host's question UI, with the recommended values", () => {
    const result = onboardQuestions(store, PLANNER, {}, context());
    const layout = result.ask as AskUserQuestionLayout;
    expect(layout.tool).toBe("AskUserQuestion");
    expect(layout.cards).toHaveLength(1);
    expect(layout.cards[0]!.questions.map((question) => question.header)).toEqual(["Review mode", "Issue sync"]);
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    expect(result.no_question).toContain("Apply `recommended` with settings_set");
    expect(result.then).toContain("onboard_answer in one call");
    // It is one JSON document: what the tool server sends is its text.
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });

  test("with no question UI, gives the questions as tmb words them, answered by id", () => {
    const result = onboardQuestions(store, PLANNER, {}, context({ ui: false }));
    expect((result.ask as Question[]).map((question) => question.id)).toEqual(["review_mode", "issue_sync"]);
    expect(result.then).toContain("each under its question's id");
  });

  test("in an unattended run, gives nothing to ask", () => {
    const result = onboardQuestions(store, PLANNER, {}, context({ unattended: true }));
    expect(result.ask).toEqual([]);
    expect(result.then).toContain("No one can answer in this run");
    expect(result.recommended).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
  });
});

describe("onboard_answer", () => {
  /** The Human's picks on the cards: each question's text with the label picked. */
  function picks(labels: Record<string, string>): Record<string, string> {
    const layout = onboardQuestions(store, PLANNER, {}, context()).ask as AskUserQuestionLayout;
    const answers: Record<string, string> = {};
    for (const question of layout.cards.flatMap((card) => card.questions)) {
      const label = labels[question.header];
      if (label !== undefined) answers[question.question] = question.options.find((option) => option.label.startsWith(label))!.label;
    }
    return answers;
  }

  test("stores every answer in one call, the review mode as the Human's through the planner", () => {
    const result = onboardAnswer(store, PLANNER, { answers: picks({ "Review mode": "Every task", "Issue sync": "All issues" }) }, context());
    expect(result).toEqual({ stored: ["Review mode", "Issue sync"], unchanged: [] });
    expect(readSettings(store)).toMatchObject({ review_mode: "truest", issue_sync: "all" });
    expect(reviewModeChosenVia(store)).toBe("planner");
    expect(store.listSettingChanges().map((change) => change.createdBy)).toEqual([PLANNER, PLANNER]);
    // The same answers again change nothing, and the stored ones are now the first options.
    expect(onboardAnswer(store, PLANNER, { answers: picks({ "Review mode": "Every task" }) }, context())).toEqual({ stored: [], unchanged: ["Review mode"] });
    const layout = onboardQuestions(store, PLANNER, {}, context()).ask as AskUserQuestionLayout;
    expect(layout.cards[0]!.questions[0]!.options[0]!.label).toBe("Every task (truest) (stored now)");
  });

  test("takes answers by question id and option value too", () => {
    onboardAnswer(store, PLANNER, { answers: { review_mode: "agile" } }, context());
    onboardAnswer(store, PLANNER, { answers: { issue_sync: "off" } }, context({ ui: false }));
    expect(readSettings(store)).toMatchObject({ review_mode: "agile", issue_sync: "off" });
  });

  test("with one bad answer, stores none of them", () => {
    const answers = { ...picks({ "Review mode": "Once per feature" }), issue_sync: "sometimes" };
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers }, context()));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain('"sometimes" is not an answer');
    expect(refused.message).toContain("Its answers are: Open issues, All issues, None.");
    expect(refused.message).toEndWith("Nothing was stored.");
    expect(readSettings(store)).toMatchObject({ review_mode: null, issue_sync: null });
    expect(store.listSettingChanges()).toEqual([]);
    // A question that is not on the cards, and a call with no answer, are refused the same way.
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { "Which colour?": "blue", review_mode: "agile" } }, context())).code).toBe("invalid_input");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: { base_branch: "main", review_mode: "agile" } }, context({ ui: false }))).message).toContain("is not one of the questions onboard_questions gave");
    expect(refusal(() => onboardAnswer(store, PLANNER, { answers: {} }, context())).message).toContain("needs at least one answer");
    expect(readSettings(store).review_mode).toBeNull();
  });

  test("in an unattended run, refuses the review mode and stores nothing", () => {
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { review_mode: "agile", issue_sync: "all" } }, context({ unattended: true })));
    expect(refused.code).toBe("refused");
    expect(refused.message).toBe(
      "the review mode is the Human's choice, and no one can answer in this run; the Human sets it with `tmb onboard` (`tmb onboard --review-mode <mode>`, once they type yes on their terminal)",
    );
    expect(readSettings(store)).toMatchObject({ review_mode: null, issue_sync: null });
  });

  test("is the planner's: another role is refused", () => {
    expect(refusal(() => OPERATIONS.onboard_answer.run(store, WORKER, { answers: { review_mode: "agile" } }, context())).message).toContain("the worker may not set the review mode");
    expect(readSettings(store).review_mode).toBeNull();
  });
});

/** A host's advice with made-up names: the engine words the questions from whatever the adapter offers. */
const ADVICE: ModelAdvice = {
  choices: (role) =>
    role === "worker" || role === "reviewer"
      ? [
          { model: "model-a", effort: "mid", label: "Model A, mid effort", detail: "A fair pair for most work.", reason: "it suits this work" },
          { model: "model-b", label: "Model B", detail: "A cheaper model for light work." },
        ]
      : [],
  startOn: "Name the model on that one start.",
};

describe("the questions on each role's model", () => {
  const withAdvice = (settings: Settings = readSettings(store)) => onboardQuestionnaire(project, settings, ADVICE).questions;
  const modelQuestion = (role: string, settings?: Settings) => withAdvice(settings).find((question) => question.id === `role_model:${role}`)!;

  test("follow issue sync, one per role the host offers models for, the recommended pair first, then the others, then the session's", () => {
    expect(withAdvice().map((question) => question.id)).toEqual(["base_branch", "review_mode", "checks", "shared_folders", "issue_sync", "role_model:worker", "role_model:reviewer"]);
    expect(sessionQuestions(onboardQuestionnaire(project, readSettings(store), ADVICE)).questions.map((question) => question.id)).toEqual([
      "review_mode",
      "issue_sync",
      "role_model:worker",
      "role_model:reviewer",
    ]);
    const worker = modelQuestion("worker");
    expect(worker.kind).toBe("pick_one");
    expect(worker.options.map((option) => option.value)).toEqual(["model-a:mid", "model-b", "session"]);
    expect(worker.options[0]).toMatchObject({ label: "Model A, mid effort", recommended: true, reason: "it suits this work" });
    expect(worker.options[2]!.label).toBe("Same as this session");
    expect(worker.leadIn).toContain("the worker, a separate agent");
    expect(worker.question).toBe("Which model and effort should the worker run on?");
    expect(worker.other).toContain("a colon and an effort");
    expect(modelQuestion("reviewer").leadIn).toContain("the reviewer, a separate agent");
    // Enter takes the recommended pair; no one to ask leaves the setting as it is.
    expect(defaultAnswer(worker)).toBe("model-a:mid");
    expect(worker.humanOnly).toBe(true);
    expect(unansweredAnswer(worker)).toBeNull();
  });

  test("are not asked without the host's advice, nor for a role it offers nothing for", () => {
    expect(questions().some((question) => question.id.startsWith("role_model"))).toBe(false);
    const workerOnly: ModelAdvice = { choices: (role) => (role === "worker" ? ADVICE.choices(role) : []), startOn: "" };
    expect(onboardQuestionnaire(project, readSettings(store), workerOnly).questions.filter((question) => question.id.startsWith("role_model")).map((question) => question.id)).toEqual(["role_model:worker"]);
  });

  test("on a second run put the stored pair first, a typed pair too, and the session's when it is stored; a role with none stores nothing", () => {
    writeSetting(store, HUMAN, "role_models", { worker: { model: "model-b" } });
    expect(modelQuestion("worker").options.map((option) => [option.value, option.stored ?? false])).toEqual([
      ["model-b", true],
      ["model-a:mid", false],
      ["session", false],
    ]);
    expect(defaultAnswer(modelQuestion("worker"))).toBe("model-b");
    // The reviewer has nothing stored, so it runs on its header's pair and no option is the stored one.
    expect(modelQuestion("reviewer").options.some((option) => option.stored)).toBe(false);
    expect(defaultAnswer(modelQuestion("reviewer"))).toBe("model-a:mid");
    writeSetting(store, HUMAN, "role_models", { reviewer: { model: "session" } });
    expect(modelQuestion("reviewer").options[0]).toMatchObject({ value: "session", label: "Same as this session", stored: true });
    expect(modelQuestion("reviewer").options.filter((option) => option.stored)).toHaveLength(1);
    writeSetting(store, HUMAN, "role_models", { worker: { model: "own-model", effort: "deep" } });
    expect(modelQuestion("worker").options[0]).toMatchObject({ value: "own-model:deep", label: "own-model, deep effort", stored: true });
    expect(defaultAnswer(modelQuestion("worker"))).toBe("own-model:deep");
  });

  test("onboard_answer stores the pairs, a typed one, and the session's word as the role's own", () => {
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
    const result = onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid", "role_model:reviewer": "own-model:deep" } }, ui);
    expect(result).toEqual({ stored: ["Worker model", "Review model"], unchanged: [] });
    expect(readSettings(store).role_models).toEqual({ worker: { model: "model-a", effort: "mid" }, reviewer: { model: "own-model", effort: "deep" } });
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid", "role_model:reviewer": "session" } }, ui)).toEqual({ stored: ["Review model"], unchanged: ["Worker model"] });
    expect(readSettings(store).role_models).toEqual({ worker: { model: "model-a", effort: "mid" }, reviewer: { model: "session" } });
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:reviewer": "session" } }, ui)).toEqual({ stored: [], unchanged: ["Review model"] });
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:reviewer": "model-b" } }, ui).stored).toEqual(["Review model"]);
    expect(readSettings(store).role_models).toEqual({ worker: { model: "model-a", effort: "mid" }, reviewer: { model: "model-b" } });
  });

  test("onboard_answer stores the pairs when the setting holds a pair of a role deleted since", () => {
    store.createRole(HUMAN, { name: "docs-writer", purpose: "Writes docs.", prompt: "You write docs." });
    writeSetting(store, HUMAN, "role_models", { "docs-writer": { model: "m1" } });
    store.deleteRole(HUMAN, store.listRoles().find((role) => role.name === "docs-writer")!.id);
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
    expect(onboardAnswer(store, PLANNER, { answers: { "role_model:worker": "model-a:mid" } }, ui)).toEqual({ stored: ["Worker model"], unchanged: [] });
    expect(readSettings(store).role_models).toEqual({ worker: { model: "model-a", effort: "mid" } });
  });

  test("onboard_answer with one bad answer stores none of them", () => {
    const ui = { ...context({ ui: false }), modelAdvice: ADVICE };
    const refused = refusal(() => onboardAnswer(store, PLANNER, { answers: { issue_sync: "all", "role_model:worker": "model-a:" } }, ui));
    expect(refused.code).toBe("invalid_input");
    expect(readSettings(store)).toMatchObject({ issue_sync: null, role_models: null });
    expect(store.listSettingChanges()).toEqual([]);
  });

  test("the tool server tells the host's adapter the roles when settings_set or onboard_answer changes a role's model", async () => {
    const told: SubagentRole[][] = [];
    const session = new ToolSession(project, "host-a", false, undefined, undefined, (_dir, roles) => told.push([...roles]), undefined, undefined, undefined, ADVICE);
    try {
      await session.call("settings_set", { role_models: { worker: { model: "model-b" } } });
      expect(told).toHaveLength(1);
      expect(told[0]!.find((role) => role.name === "worker")).toMatchObject({ model: "model-b" });
      await session.call("settings_set", { role_models: { worker: { model: "model-b" } } });
      await session.call("onboard_answer", { answers: { issue_sync: "all" } });
      expect(told).toHaveLength(1);
      await session.call("onboard_answer", { answers: { "role_model:reviewer": "model-a:mid" } });
      expect(told).toHaveLength(2);
      expect(told[1]!.find((role) => role.name === "reviewer")).toMatchObject({ model: "model-a", effort: "mid" });
    } finally {
      session.close();
    }
  });
});
