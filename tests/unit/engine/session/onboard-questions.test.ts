// Onboard's questionnaire (trustmybot/tmb#535): built once in the engine from the project's state,
// and its offer of a review mode per repo.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { defaultAnswer, ISSUE_SYNC_COSTS, onboardAnswers, onboardPassedOver, onboardQuestionnaire, onboardRecommended, readSettings, REVIEW_MODE_COSTS, sessionQuestions, SETTING_NAMES, type Settings, writeSetting } from "../../../../src/engine/index.ts";
import { byId, HUMAN, project, questions, setUpEachTest, shown, store } from "./onboard-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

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
