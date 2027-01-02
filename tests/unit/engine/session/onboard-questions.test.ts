// Onboard's questionnaire (trustmybot/tmb#535): built once in the engine from the project's state,
// with no workflow card, as the planner applies the workflow (2_ONBOARD.md, "The planner recommends
// the workflow"), and the rules every card follows (trustmybot/tmb#441).
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  onboardAnswers,
  onboardQuestionnaire,
  type ModelAdvice,
  onboardRecommended,
  type Question,
  readSettings,
  SETTING_NAMES,
  SETUP_LIMITS,
  setupGroups,
  type Settings,
  writeSetting,
} from "../../../../src/engine/index.ts";
import { byId, HUMAN, project, questions, setUpEachTest, shown, store } from "../../../lib/onboard-fixtures.ts";
import { SYNC_PRESETS } from "../../../../src/engine/workspace/index.ts";
import { SYNC_OFF } from "../../../lib/values.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** A PATH that starts with Rust's tools, so the suggestions are the same on every machine. */
const machinePath = process.env.PATH;
let tools: string;
beforeAll(() => {
  tools = mkdtempSync(path.join(tmpdir(), "tmb-question-tools-"));
  for (const tool of ["cargo", "cargo-clippy", "cargo-fmt"]) writeFileSync(path.join(tools, tool), "#!/bin/sh\n", { mode: 0o755 });
  process.env.PATH = `${tools}${path.delimiter}${machinePath}`;
});
afterAll(() => {
  process.env.PATH = machinePath;
  rmSync(tools, { recursive: true, force: true });
});

/** A host's offers of models for the roles, as an adapter gives them. */
const MODELS: ModelAdvice = {
  choices: (role) =>
    role === "worker" || role === "reviewer"
      ? [
          { model: "model-a", effort: "mid", label: "Model A, mid effort", detail: "Careful work for a fair number of tokens", reason: "it suits this work" },
          { model: "model-b", label: "Model B", detail: "Fewest tokens, may miss more on hard work" },
        ]
      : [],
  startOn: "Name the model on that one start.",
};

const cards = (settings: Settings = readSettings(store)) => onboardQuestionnaire(project, settings, { models: MODELS, answering: true });
const card = (id: string, settings?: Settings) => cards(settings).questions.find((question) => question.id === id)!;
const workspace = (): Settings => ({ ...readSettings(store), repos: { api: { base_branch: "dev" }, web: { base_branch: "main" } } });

/** The project's settings with `sync` as given, and an account, which `participating` needs. */
const synced = (sync: Settings["sync"]): Settings => ({ ...readSettings(store), account: ["octo"], sync });

/** Every card a session showed, those only an older one did included: issue sync, whose mentions count, each role's model and how each host is billed, in a project of one repo and in a workspace, under each preset. */
function sessionCards(): Question[] {
  const states = [readSettings(store), workspace(), ...SYNC_PRESETS.map((preset) => synced({ preset })), synced({ issues: { state: "all" } }), synced({ issues: { state: "closed" } }), { ...readSettings(store), host_roles: { "claude-code": "planner", antigravity: "planner" } } as Settings];
  const belongs = [true, false, null].map((accountBelongs) => onboardQuestionnaire(project, synced({ preset: "participating" }), { accountBelongs }));
  const logins = [["octo"], ["octo", "octo-work"]].map((known) => onboardQuestionnaire(project, readSettings(store), { logins: known }));
  return [...states.map((settings) => cards(settings)), ...belongs, ...logins].flatMap((whole) => whole.questions);
}

function sentences(text: string): string[] {
  return text.split(/(?<=[.?!])\s+/).filter((sentence) => sentence.trim() !== "");
}

describe("onboard's questionnaire", () => {
  test("is one list of every question, each a question with options, the recommended one first and its reason", () => {
    const all = questions();
    expect(all.map((question) => question.id)).toEqual(["base_branch", "checks", "shared_folders", "issue_sync"]);
    for (const question of all) {
      expect(question.question.endsWith("?")).toBe(true);
      for (const option of question.options) expect(option.detail).not.toBe("");
    }
    const sync = byId("issue_sync");
    expect(sync.options.map((option) => option.value)).toEqual(["all-activity", "participating", "ignore"]);
    expect(sync.options[0]!.recommended).toBe(true);
    expect(sync.options[0]!.reason).toBeDefined();
    expect(sync.options.some((option) => option.stored)).toBe(false);
  });

  test("carries the actual values tmb found: the branch git points at and the commands the project's files name", () => {
    const base = byId("base_branch");
    expect(base.options[0]).toMatchObject({ value: "trunk", recommended: true, reason: "it is the current branch, as origin names no default branch" });
    expect(base.other).toBe("another branch's name");
    const checks = byId("checks");
    expect(checks.kind).toBe("pick_several");
    expect(checks.options.map((option) => option.value)).toEqual(["cargo test", "cargo fmt --check", "cargo clippy", "none"]);
    expect(checks.options[0]).toMatchObject({ detail: "Usual for Rust", recommended: true, reason: "it is usual for Rust, and not tried here yet" });
    expect(checks.options.at(-1)!.clears).toBe(true);
  });

  test("a command the repo names says which file does, and one whose tool is missing is offered with how to install it, never preselected", () => {
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { lint: "x" } }));
    const withTools = process.env.PATH;
    const few = mkdtempSync(path.join(tmpdir(), "tmb-question-few-"));
    // Only git and npm are on this machine.
    for (const tool of ["git", "npm"]) symlinkSync(Bun.which(tool) ?? process.execPath, path.join(few, tool));
    process.env.PATH = few;
    try {
      const checks = byId("checks");
      expect(checks.options.map(({ value, recommended, reason }) => [value, recommended ?? false, reason])).toEqual([
        ["npm run lint", true, "package.json names it"],
        ["cargo test", false, undefined],
        ["cargo fmt --check", false, undefined],
        ["cargo clippy", false, undefined],
        ["none", false, undefined],
      ]);
      expect(checks.options[1]!.detail).toBe("It needs cargo, which is not on this machine");
      expect(checks.found).toEqual(["cargo is not on this machine: install Rust from https://rustup.rs (for cargo test, cargo fmt --check, cargo clippy)"]);
      expect(onboardRecommended(onboardQuestionnaire(project, readSettings(store)), readSettings(store)).checks).toEqual(["npm run lint"]);
    } finally {
      process.env.PATH = withTools;
      rmSync(few, { recursive: true, force: true });
    }
  });

  test("on a second run puts the stored value first, marked", () => {
    writeSetting(store, HUMAN, "base_branch", "release");
    writeSetting(store, HUMAN, "checks", ["make check"]);
    writeSetting(store, HUMAN, "shared_folders", []);
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    expect(byId("base_branch").options.map((option) => [option.value, option.stored ?? false])).toEqual([["release", true], ["trunk", false]]);
    expect(byId("issue_sync").options[0]).toMatchObject({ value: "custom", stored: true });
    const checks = byId("checks");
    expect(checks.options.map((option) => option.value)).toEqual(["make check", "cargo test", "cargo fmt --check", "cargo clippy", "none"]);
    expect(checks.options.filter((option) => option.stored).map((option) => option.value)).toEqual(["make check"]);
    const folders = byId("shared_folders");
    expect(folders.options[0]).toMatchObject({ label: "No shared folders", stored: true });
    expect(folders.options[0]!.clears).toBe(true);
  });

  test("a consent question recommends nothing", () => {
    const hook = path.join(project, ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const consent = questions().at(-1)!;
    expect(consent.id).toBe("push_gate");
    expect(consent.kind).toBe("consent");
    expect(consent.options.map((option) => option.value)).toEqual(["yes", "no"]);
    expect(consent.options.some((option) => option.recommended)).toBe(false);
    expect(consent.found).toEqual([expect.stringContaining(hook)]);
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
  });

  test("a session takes an answer on each of them and on no workflow; tmb recommends values for the empty settings", () => {
    const whole = onboardQuestionnaire(project, readSettings(store));
    expect(whole.questions.map((question) => question.id)).toEqual(["base_branch", "checks", "shared_folders", "issue_sync"]);
    expect(onboardRecommended(whole, readSettings(store))).toEqual({ base_branch: "trunk", checks: ["cargo test", "cargo fmt --check", "cargo clippy"] });
    writeSetting(store, HUMAN, "base_branch", "release");
    writeSetting(store, HUMAN, "checks", []);
    expect(onboardRecommended(onboardQuestionnaire(project, readSettings(store)), readSettings(store))).toEqual({});
  });

  test("its answers hold no review mode: a workflow or review_mode id is no question of onboard's", () => {
    expect(() => onboardAnswers({ workflow: "one-per-topic" })).toThrow("an answer is under an id that is not one of onboard's questions");
    expect(() => onboardAnswers({ "workflow:api": "one-per-task" })).toThrow("an answer is under an id that is not one of onboard's questions");
    expect(() => onboardAnswers({ review_mode: "agile" })).toThrow("an answer is under an id that is not one of onboard's questions");
    expect(() => onboardAnswers({ repo_modes: ["api"] })).toThrow("an answer is under an id that is not one of onboard's questions");
  });
});

describe("what setup may ask", () => {
  const ranked = (whole = onboardQuestionnaire(project, readSettings(store), { models: MODELS, logins: ["octo", "octo-work"] }), settings = readSettings(store)) =>
    setupGroups(whole, project, settings).map(({ group, questions }) => [group, questions.map(({ id }) => id)]);

  test("is two groups of at most four questions, ranked, with no model or billing question", () => {
    expect(SETUP_LIMITS).toEqual({ groups: 2, questions: 4, options: 4 });
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/me/app.git"]);
    writeFileSync(path.join(project, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    expect(ranked()).toEqual([["remote", ["base_branch", "account", "issue_sync"]], ["workspace", ["push_gate", "checks", "shared_folders"]]]);
    const settings = synced({ preset: "participating" });
    expect(ranked(onboardQuestionnaire(project, settings), settings)[0]).toEqual(["remote", ["base_branch", "mentions_from"]]);
  });

  test("leaves out what is stored, and a repo with no remote's base branch", () => {
    writeSetting(store, HUMAN, "checks", []);
    writeSetting(store, HUMAN, "sync", { enabled: false });
    expect(ranked()).toEqual([["workspace", ["shared_folders"]]]);
    execFileSync("git", ["-C", project, "remote", "add", "origin", "/srv/app.git"]);
    expect(ranked()).toEqual([["remote", ["base_branch"]], ["workspace", ["shared_folders"]]]);
  });
});

describe("the issue sync question", () => {
  const options = (sync: Settings["sync"]) => card("issue_sync", synced(sync)).options.map((option) => [option.value, option.stored ?? false]);

  test("marks the preset in force as stored once it is answered, by a preset or by the card before it", () => {
    expect(options({ preset: "participating" })).toEqual([["participating", true], ["all-activity", false], ["ignore", false]]);
    expect(options({ preset: "ignore" })[0]).toEqual(["ignore", true]);
    expect(options({ issues: { state: "all" } })[0]).toEqual(["all-activity", true]);
    // Neither key answers the question.
    for (const sync of [{}, { mentions_from: "members" }, { releases: { enabled: true } }] as const) expect(options(sync)).toEqual([["all-activity", false], ["participating", false], ["ignore", false]]);
  });

  test("while sync is off, marks no answer as stored: each turns it on", () => {
    expect(options({ enabled: false })).toEqual([["all-activity", false], ["participating", false], ["ignore", false]]);
    expect(options({ enabled: false, preset: "participating" })).toEqual([["all-activity", false], ["participating", false], ["ignore", false]]);
    expect(options({ enabled: false, preset: "custom" })).toEqual([["all-activity", false], ["participating", false], ["ignore", false], ["custom", false]]);
    expect(options({ enabled: false, preset: "ignore" })).toEqual([["all-activity", false], ["participating", false], ["ignore", false]]);
    expect(options({ enabled: true, preset: "participating" })[0]).toEqual(["participating", true]);
  });

  test("offers custom only while it is the preset in force, marked as stored", () => {
    for (const sync of [{ preset: "custom" }, { issues: { filter: ["assigned"] } }, { pull_requests: { enabled: false } }] as const) {
      expect(options(sync as Settings["sync"])).toEqual([["custom", true], ["all-activity", false], ["participating", false], ["ignore", false]]);
    }
  });

  test("says of ignore what it brings in, not that it brings in nothing", () => {
    expect(card("issue_sync").options.find((option) => option.value === "ignore")!.detail).toBe("Your pull requests, and the issues tmb works on");
    expect(card("issue_sync").options.find((option) => option.value === "participating")!.detail).toBe("What you opened, joined, or were asked or named in");
  });

  test("says of all activity whether closed issues come in, by the state in force", () => {
    const detail = (sync: Settings["sync"]) => card("issue_sync", synced(sync)).options.find((option) => option.value === "all-activity")!.detail;
    expect(detail(null)).toBe("Everyone's work, closed issues only if you ask");
    expect(detail({ issues: { state: "all" } })).toBe("Everyone's work, closed issues too");
    expect(detail({ issues: { state: "closed" } })).toBe("Everyone's work, but only closed issues");
  });
});

describe("the question on whose mentions count", () => {
  const asked = (sync: Settings["sync"], accountBelongs: boolean | null = null) => onboardQuestionnaire(project, synced(sync), { accountBelongs }).questions.find((question) => question.id === "mentions_from");

  test("is asked only while participating is in force", () => {
    for (const sync of [null, { preset: "all-activity" }, { preset: "ignore" }, { preset: "custom" }, { preset: "participating", issues: { filter: [] } }] as const) expect(asked(sync as Settings["sync"])).toBeUndefined();
    expect(asked({ preset: "participating" })).toMatchObject({ topic: "Mentions", kind: "pick_one", humanOnly: true, asked: "everywhere" });
  });

  test("recommends members to an account of the project, and anyone to one outside it or whose role is not known, with the reason", () => {
    const first = (belongs: boolean | null) => asked({ preset: "participating" }, belongs)!.options[0]!;
    expect(first(true)).toMatchObject({ value: "members", recommended: true, reason: "the account belongs to the project" });
    expect(first(false)).toMatchObject({ value: "anyone", recommended: true, reason: "the account does not belong to the project" });
    expect(first(null)).toMatchObject({ value: "anyone", recommended: true, reason: "the account's role in the project is not known" });
  });

  test("puts the stored answer first", () => {
    expect(asked({ preset: "participating", mentions_from: "members" })!.options.map((option) => [option.value, option.stored ?? false])).toEqual([["members", true], ["anyone", false]]);
  });
});

describe("in a workspace", () => {
  test("each repo tmb works in has its own questions, named for it, and no workflow or repos card", () => {
    const settings: Settings = { ...readSettings(store), repos: { api: { base_branch: "dev", checks: ["make"] }, web: { base_branch: "main" }, old: { exempt: true } } };
    const ids = cards(settings).questions.map((question) => question.id);
    expect(ids).toEqual(["base_branch:api", "checks:api", "shared_folders:api", "base_branch:web", "checks:web", "shared_folders:web", "issue_sync", "role_model:worker", "role_model:reviewer"]);
    expect(byId("base_branch:api", settings).options[0]).toMatchObject({ value: "dev", stored: true });
    expect(onboardRecommended(onboardQuestionnaire(project, settings), settings)).toEqual({});
  });
});

// trustmybot/tmb#441, as the Human's decision of 2026-12-18 shortens it: one test per rule, over every card a session showed.
describe("every card", () => {
  test("asks in one line, with no lead-in and no list of what tmb found", () => {
    for (const question of sessionCards()) {
      expect(question.leadIn).toBe("");
      expect(question.found).toEqual([]);
      expect(sentences(question.question)).toHaveLength(1);
      expect(question.question).not.toContain("\n");
      expect(question.question.length).toBeLessThanOrEqual(60);
    }
  });

  test("the push gate's keeps to those limits, and names each hook in what tmb found", () => {
    writeFileSync(path.join(project, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const question = byId("push_gate");
    expect(question.leadIn).toBe("");
    expect(sentences(question.question)).toHaveLength(1);
    expect(question.question.length).toBeLessThanOrEqual(60);
    for (const { detail } of question.options) {
      expect(detail.length).toBeLessThanOrEqual(50);
      expect(detail).not.toMatch(/[.;:]/);
    }
  });

  test("names no GitHub repo, even when origin names one", () => {
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/me/app.git"]);
    expect(card("issue_sync").found).toEqual([]);
    expect(shown(card("issue_sync")).join("\n")).not.toContain("me/app");
  });

  test("gives each option one short clause, with no reason for the recommended one in it", () => {
    for (const question of sessionCards()) {
      for (const option of question.options) {
        expect(option.detail.length).toBeLessThanOrEqual(50);
        expect(option.detail).not.toMatch(/[.;:]/);
        expect(option.detail).not.toContain("Recommended because");
      }
    }
  });

  test("keeps the worker's and the reviewer's model as two separate questions", () => {
    const models = cards().questions.filter((question) => question.id.startsWith("role_model:"));
    expect(models.map((question) => [question.id, question.question])).toEqual([
      ["role_model:worker", "Model and effort for the worker?"],
      ["role_model:reviewer", "Model and effort for the reviewer?"],
    ]);
  });

  test("is in plain short words, with no setting name or file format", () => {
    for (const question of sessionCards()) {
      const text = shown(question).join("\n");
      for (const key of SETTING_NAMES.filter((name) => name.includes("_"))) expect(text).not.toContain(key);
      expect(text).not.toMatch(/\b(toml|json|yaml|config)\b|\.tmb\b/i);
    }
  });
});
