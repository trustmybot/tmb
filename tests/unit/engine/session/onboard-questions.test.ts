// Onboard's questionnaire (trustmybot/tmb#535): built once in the engine from the project's state,
// the workflow card from the scan of each repo (2_ONBOARD.md, "The workflow card"), and the rules
// every card follows (trustmybot/tmb#441).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import {
  defaultAnswer,
  onboardAnswers,
  onboardPassedOver,
  onboardQuestionnaire,
  onboardRecommended,
  type Question,
  readSettings,
  type ScanRepo,
  sessionQuestions,
  SETTING_NAMES,
  type Settings,
  writeSetting,
} from "../../../../src/engine/index.ts";
import { recommendWorkflow, type WorkflowEvidence, WORKFLOW_PRESETS, type WorkflowPresetId } from "../../../../src/engine/workspace/index.ts";
import { claudeCodeModels } from "../../../../src/adapters/claude-code/models.ts";
import { byId, HUMAN, project, questions, setUpEachTest, shown, store } from "./onboard-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const PRESET_IDS = Object.keys(WORKFLOW_PRESETS) as WorkflowPresetId[];

function evidence(more: Partial<WorkflowEvidence>): WorkflowEvidence {
  return { hasHistory: true, baseBranch: "main", localBranches: ["main"], remoteBranches: [], remotes: [], tags: [], tagCount: 0, environmentBranches: [], github: null, unread: [], ...more };
}

/** A scan that reads nothing: every repo gives the evidence given for its folder's last name, or `fallback`. */
function fakeScan(byRepo: Record<string, WorkflowEvidence>, fallback: WorkflowEvidence = evidence({})): ScanRepo {
  return (dir) => {
    const found = byRepo[path.basename(dir)] ?? fallback;
    return { evidence: found, ...recommendWorkflow(found) };
  };
}

/** Two base branches: the scan points to GitFlow, which is not built. */
const GITFLOW = evidence({ localBranches: ["develop", "main", "feature/a", "feature/b", "feature/c", "feature/d", "feature/e"] });
/** A fork: Forking, not built either. */
const FORK = evidence({ remotes: ["origin", "upstream"], github: { repo: "me/app", isFork: true, mergedPullRequests: [] } });

const cards = (settings: Settings = readSettings(store), scan?: ScanRepo) => onboardQuestionnaire(project, settings, { scan, models: claudeCodeModels });
const card = (id: string, settings?: Settings, scan?: ScanRepo) => cards(settings, scan).questions.find((question) => question.id === id)!;
const workspace = (apiMode?: "truest"): Settings => ({ ...readSettings(store), repos: { api: { base_branch: "dev", ...(apiMode === undefined ? {} : { review_mode: apiMode }) }, web: { base_branch: "main" } } });

/** Every card a session shows: the workflow card, issue sync and each role's model, and in a workspace the repos card and each repo's workflow card. */
function sessionCards(): Question[] {
  return [...sessionQuestions(cards(undefined, fakeScan({}, GITFLOW))).questions, ...sessionQuestions(cards(workspace("truest"), fakeScan({ api: GITFLOW, web: FORK }))).questions];
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.?!])\s+/).filter((sentence) => sentence.trim() !== "");
}

describe("onboard's questionnaire", () => {
  test("is one list of every question, each with a lead-in, a question, and options with the recommended one first and its reason", () => {
    const all = questions();
    expect(all.map((question) => question.id)).toEqual(["base_branch", "workflow", "checks", "shared_folders", "issue_sync"]);
    for (const question of all) {
      expect(question.leadIn.length).toBeGreaterThan(40);
      expect(question.question.endsWith("?")).toBe(true);
      for (const option of question.options) expect(option.detail.length).toBeGreaterThan(10);
    }
    const sync = byId("issue_sync");
    expect(sync.options.map((option) => option.value)).toEqual(["open", "all", "off"]);
    expect(sync.options[0]!.recommended).toBe(true);
    expect(sync.options[0]!.reason).toBeDefined();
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
    const workflow = byId("workflow");
    expect(workflow.options[0]).toMatchObject({ value: "one-per-task", stored: true });
    // The recommendation stays, on its own option.
    expect(workflow.options[1]).toMatchObject({ value: "one-per-topic", recommended: true });
    expect(defaultAnswer(workflow)).toBe("one-per-task");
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
    expect(byId("workflow").leadIn).toContain("what tmb calls the workflow");
    expect(byId("base_branch").leadIn).toContain("the base branch");
    expect(byId("checks").leadIn).toStartWith("Checks are the shell commands");
    expect(byId("shared_folders").leadIn).toContain("Shared folders are the folders");
    expect(questions().at(-1)!.leadIn).toStartWith("tmb's push gate stops a push");
  });

  test("a session asks the workflow and issue sync; tmb recommends values for the empty settings with no card", () => {
    const whole = onboardQuestionnaire(project, readSettings(store));
    expect(sessionQuestions(whole).questions.map((question) => question.id)).toEqual(["workflow", "issue_sync"]);
    expect(onboardRecommended(whole, readSettings(store))).toEqual({ base_branch: "trunk", checks: ["cargo test"] });
    writeSetting(store, HUMAN, "base_branch", "release");
    writeSetting(store, HUMAN, "checks", []);
    expect(onboardRecommended(onboardQuestionnaire(project, readSettings(store)), readSettings(store))).toEqual({});
  });

  test("scans each repo once per questionnaire", () => {
    const scanned: string[] = [];
    const counting: ScanRepo = (dir) => {
      scanned.push(path.basename(dir));
      return fakeScan({})(dir);
    };
    onboardQuestionnaire(project, workspace(), { scan: counting });
    expect(scanned).toEqual(["api", "web"]);
  });
});

describe("the workflow card", () => {
  test("has one option per preset with its meaning, a preset not built marked planned with the built one it maps to", () => {
    const workflow = card("workflow", undefined, fakeScan({}, GITFLOW));
    expect(workflow.kind).toBe("pick_one");
    expect(workflow.question).toBe("Which workflow should tmb follow?");
    expect(workflow.options.map((option) => option.value).sort()).toEqual([...PRESET_IDS].sort());
    for (const option of workflow.options) {
      const preset = WORKFLOW_PRESETS[option.value as WorkflowPresetId];
      expect(option.detail).toStartWith(preset.meaning);
      if (preset.built) {
        expect(option.label).toBe(preset.name);
      } else {
        expect(option.label).toBe(`${preset.name} (planned)`);
        const built = preset.id === "trunk-based" || preset.id === "stacked" ? "One per task" : "One per topic";
        expect(option.cost).toBe(`Planned: until it is built, tmb works as ${built}.`);
      }
    }
  });

  test("puts the scan's recommendation first, with the facts it cites; a planned preset is recommended as its built one", () => {
    const workflow = card("workflow", undefined, fakeScan({}, GITFLOW));
    expect(workflow.options.slice(0, 2).map((option) => option.value)).toEqual(["one-per-topic", "gitflow"]);
    expect(workflow.options[0]).toMatchObject({ recommended: true });
    expect(workflow.options[0]!.reason).toContain("two base branches: `develop` and `main` both exist");
    expect(workflow.options[0]!.reason).toContain("which points to GitFlow; GitFlow is planned, and One per topic is the built workflow nearest it");
    expect(workflow.found).toContain("two base branches: `develop` and `main` both exist");
    expect(defaultAnswer(workflow)).toBe("one-per-topic");
  });

  test("recommends a built preset the scan points to as it is", () => {
    const longLived = evidence({
      github: {
        repo: "me/app",
        isFork: false,
        mergedPullRequests: [1, 2, 3].map((number) => ({ number, baseBranch: "main", headBranch: `topic-${number}`, createdAt: "2026-01-01T00:00:00Z", mergedAt: "2026-02-01T00:00:00Z", additions: 900, deletions: 100, closesIssues: 4 })),
      },
    });
    const workflow = card("workflow", undefined, fakeScan({}, longLived));
    expect(workflow.options[0]).toMatchObject({ value: "one-per-topic", recommended: true });
    expect(workflow.options[0]!.reason).toContain("3 of the last 3 merged pull requests into `main` were open 14 days or more");
  });

  test("says so for a repo with no history, and names each source it could not read", () => {
    const workflow = byId("workflow");
    expect(workflow.found.join("\n")).toContain("no commit, branch or remote");
    expect(workflow.options[0]).toMatchObject({ value: "one-per-topic", recommended: true });
    const unread = card("workflow", undefined, fakeScan({}, evidence({ unread: [{ source: "github", why: "gh is not signed in" }] })));
    expect(unread.found).toContain("nothing read from GitHub, as gh is not signed in");
  });

  test("takes the planner's own recommendation with its reasons in place of the scan's", () => {
    const workflow = onboardQuestionnaire(project, readSettings(store), { scan: fakeScan({}, GITFLOW), overrides: { "": { preset: "one-per-task", why: "the team reviews every change on its own" } } }).questions.find(
      (question) => question.id === "workflow",
    )!;
    expect(workflow.options[0]).toMatchObject({ value: "one-per-task", recommended: true, reason: "the team reviews every change on its own; the scan of the branches pointed to GitFlow" });
    expect(workflow.options.filter((option) => option.recommended)).toHaveLength(1);
    // The scan's facts stay on the card, so the Human can check them.
    expect(workflow.found).toContain("two base branches: `develop` and `main` both exist");
  });

  test("its answer is a preset, stored as the review mode its built preset maps to", () => {
    expect(onboardAnswers({ workflow: "one-per-topic" }).review_mode).toBe("agile");
    expect(onboardAnswers({ workflow: "one-per-task" }).review_mode).toBe("truest");
    expect(onboardAnswers({ workflow: "gitflow" }).review_mode).toBe("agile");
    expect(onboardAnswers({ workflow: "stacked" }).review_mode).toBe("truest");
    expect(onboardAnswers({ "workflow:api": "trunk-based" }).repos).toEqual({ api: { review_mode: "truest" } });
    expect(onboardAnswers({ "workflow:api": "workspace" }).repos).toEqual({ api: { review_mode: "workspace" } });
  });
});

describe("in a workspace", () => {
  test("each repo tmb works in has its own questions, named for it, and its own workflow card from its own scan", () => {
    const settings: Settings = { ...readSettings(store), repos: { api: { base_branch: "dev", checks: ["make"], review_mode: "truest" }, web: { base_branch: "main" }, old: { exempt: true } } };
    const scan = fakeScan({ api: GITFLOW, web: FORK });
    const ids = cards(settings, scan).questions.map((question) => question.id);
    expect(ids).toEqual([
      "workflow",
      "repo_modes",
      "base_branch:api",
      "checks:api",
      "shared_folders:api",
      "workflow:api",
      "base_branch:web",
      "checks:web",
      "shared_folders:web",
      "workflow:web",
      "issue_sync",
      "role_model:worker",
      "role_model:reviewer",
    ]);
    const api = card("workflow:api", settings, scan);
    expect(api.question).toBe("Which workflow should tmb follow in api?");
    expect(api.options[0]).toMatchObject({ value: "one-per-task", stored: true });
    expect(api.options.find((option) => option.recommended)!.reason).toContain("points to GitFlow");
    const web = card("workflow:web", settings, scan);
    expect(web.options[0]).toMatchObject({ value: "workspace", label: "Same as the workspace", stored: true });
    expect(web.options.find((option) => option.recommended)!.reason).toContain("points to Forking");
    expect(web.found).toContain("in web, an `upstream` remote");
    // The workspace's card weighs every repo's scan.
    expect(card("workflow", settings, scan).found).toContain("in api, two base branches: `develop` and `main` both exist");
    expect(byId("base_branch:api", settings).options[0]).toMatchObject({ value: "dev", stored: true });
    expect(sessionQuestions(cards(settings, scan)).questions.map((question) => question.id)).toEqual(["workflow", "repo_modes", "workflow:api", "workflow:web", "issue_sync", "role_model:worker", "role_model:reviewer"]);
    expect(onboardRecommended(onboardQuestionnaire(project, settings, { scan }), settings)).toEqual({});
  });

  test("the repos card names each repo, and Enter keeps the repos that have their own", () => {
    const none = byId("repo_modes", workspace());
    expect(none.kind).toBe("pick_several");
    expect(none.question).toBe("Which repos should have a workflow of their own?");
    expect(none.options.map((option) => option.value)).toEqual(["none", "api", "web"]);
    expect(defaultAnswer(none)).toEqual([]);
    expect(none.humanOnly).toBe(true);
    expect(none.asked).toBe("everywhere");
    const own = byId("repo_modes", workspace("truest"));
    expect(own.options[0]).toMatchObject({ value: "api", stored: true });
    expect(defaultAnswer(own)).toEqual(["api"]);
  });

  test("is not made in a single-repo project or a workspace of one repo tmb works in", () => {
    expect(questions().some((question) => question.id === "repo_modes")).toBe(false);
    const one: Settings = { ...readSettings(store), repos: { api: { base_branch: "dev" }, old: { exempt: true } } };
    expect(questions(one).some((question) => question.id === "repo_modes" || question.id === "workflow:api")).toBe(false);
  });

  test("a repo's own card is passed over until the repos card names it, and the repos named are sorted", () => {
    const settings = workspace();
    const own = byId("workflow:api", settings);
    expect(onboardPassedOver(own, {})).toBe(true);
    expect(onboardPassedOver(own, { repo_modes: [] })).toBe(true);
    expect(onboardPassedOver(own, { repo_modes: ["web"] })).toBe(true);
    expect(onboardPassedOver(own, { repo_modes: ["api"] })).toBe(false);
    expect(onboardPassedOver(byId("workflow", settings), {})).toBe(false);
    expect(onboardPassedOver(byId("base_branch:api", settings), {})).toBe(false);
    expect(onboardAnswers({ repo_modes: [] })).toEqual({ repo_modes: [], repos: {}, pushGates: [], role_models: {} });
    expect(onboardAnswers({ repo_modes: ["api"], "workflow:api": "one-per-task" })).toEqual({ repo_modes: ["api"], repos: { api: { review_mode: "truest" } }, pushGates: [], role_models: {} });
  });
});

// trustmybot/tmb#441: one test per rule, over every card a session shows.
describe("every card", () => {
  test("opens with what tmb does here, in one or two sentences", () => {
    for (const question of sessionCards()) {
      expect(question.leadIn).toStartWith("tmb ");
      expect(sentences(question.leadIn).length).toBeLessThanOrEqual(2);
    }
  });

  test("says once what each of tmb's own names on it means", () => {
    const cardsShown = sessionCards();
    const once = (text: string, phrase: string) => expect(text.split(phrase).length - 1).toBe(1);
    for (const question of cardsShown) {
      const text = shown(question).join("\n");
      if (question.id === "workflow") once(text, "what tmb calls the workflow");
      if (question.id === "issue_sync") once(text, "what tmb calls issue sync");
      if (question.id === "repo_modes") once(text, "its way of grouping tasks into branches and pull requests");
      if (question.id.startsWith("workflow:")) once(text, "how it groups that repo's tasks into branches and pull requests");
      if (question.id === "role_model:worker") once(text, "the worker, a separate agent");
      if (question.id === "role_model:reviewer") once(text, "the reviewer, a separate agent");
    }
    expect(cardsShown.some((question) => question.id.startsWith("role_model:"))).toBe(true);
  });

  test("gives each option one short line of its benefit and one of its risk or cost", () => {
    for (const question of sessionCards()) {
      for (const option of question.options) {
        for (const line of [option.benefit, option.cost]) {
          expect(line).toBeDefined();
          expect(sentences(line!)).toHaveLength(1);
          expect(line!.length).toBeLessThanOrEqual(100);
          expect(option.detail).toContain(line!);
        }
      }
    }
  });

  test("shows the actual values, shortened with a count when the list is long", () => {
    const workflow = card("workflow", undefined, fakeScan({}, GITFLOW));
    // Seven branches: five shown, the rest counted.
    expect(workflow.found).toContain("the branches develop, feature/a, feature/b, feature/c, feature/d and 2 more");
    const short = card("workflow", undefined, fakeScan({}, evidence({ localBranches: ["main", "next"] })));
    expect(short.found).toContain("the branches main and next");
    expect(card("issue_sync", undefined, fakeScan({}, FORK)).found).toEqual(["the GitHub repo me/app"]);
    expect(byId("repo_modes", workspace()).found).toEqual(["the repos api and web"]);
  });

  test("is in plain short sentences, with no setting name or file format", () => {
    for (const question of sessionCards()) {
      const text = shown(question).join("\n");
      for (const key of SETTING_NAMES.filter((name) => name.includes("_"))) expect(text).not.toContain(key);
      expect(text).not.toMatch(/\b(toml|json|yaml|config)\b|\.tmb\b/i);
      for (const piece of [question.leadIn, question.question, ...question.options.flatMap((option) => [option.benefit!, option.cost!])]) {
        for (const sentence of sentences(piece)) expect(sentence.split(/\s+/).length).toBeLessThanOrEqual(30);
      }
    }
  });
});
