// settings_get and settings_set: the planner reads the project's settings with what tmb detects,
// and applies the ones it recommends; each change is an audit entry by the planner.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../../../../lib/git.ts";
import { OPERATIONS, settingsGet, settingsSet } from "../../../../../src/engine/tools/handlers/index.ts";
import { settingsSetSchema } from "../../../../../src/engine/tools/handlers/settings.ts";
import { configFilePath, keepBackfillAccount, readSettings, registerFamilyOrder, registerHostModels, type RepoPolicies, settingLines, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { refusal } from "../../../../lib/refusal.ts";
import { WRITTEN_DEFAULTS } from "../../../../lib/values.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-settings-"));
  writeFileSync(path.join(project, "Cargo.toml"), "");
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });

describe("settings_get", () => {
  test("names the empty settings and what tmb detects in the project", () => {
    const view = settingsGet(store, PLANNER, {}, context());
    expect(view.empty).toEqual(["base_branch", "checks"]);
    expect(view.detected.checks).toEqual(["cargo test"]);
  });

  test("shows the label list in force: tmb's default while unset, the project's once set", () => {
    const unset = settingsGet(store, PLANNER, {}, context());
    expect(unset.settings.labels).toBeNull();
    expect(unset.labels.default).toBe(true);
    expect(Object.keys(unset.labels.list.groups)).toEqual(["status", "decision", "theme", "area"]);
    const list = { groups: { area: { labels: { "area/cli": "The command line." } } } };
    const set = settingsSet(store, PLANNER, { labels: list }, context());
    expect(set.changed).toEqual(["labels"]);
    expect(settingsGet(store, PLANNER, {}, context()).labels).toEqual({ list, default: false, problem: null });
    expect(settingsGet(store, PLANNER, {}, context()).settings.labels).toEqual(list);
  });

  test("refuses a label list that breaks the rules, naming the entry and the rule", () => {
    const error = refusal(() => settingsSet(store, PLANNER, { labels: { groups: { area: { labels: { "area/cli": "" } } } } }, context()));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("the label area/cli has no description");
    expect(readSettings(store).labels).toBeNull();
  });
});

describe("settings_set", () => {
  test("applies the planner's settings, records each change by the planner, and records nothing for a value unchanged", () => {
    const set = settingsSet(store, PLANNER, { base_branch: "main", checks: ["cargo test"] }, context());
    expect(set.changed).toEqual(["base_branch", "checks"]);
    expect(set.empty).toEqual([]);
    expect(readSettings(store)).toMatchObject({ base_branch: "main", checks: ["cargo test"] });
    const audit = store.listSettingChanges();
    expect(audit.map((entry) => entry.createdBy)).toEqual(Array(2).fill(PLANNER));

    const again = settingsSet(store, PLANNER, { pr_merger: "planner", base_branch: "main" }, context());
    expect(again.changed).toEqual(["pr_merger"]);
    expect(settingsSet(store, PLANNER, { checks: [] }, context()).settings.checks).toEqual([]);
  });

  test("refuses another role, an empty request and a value tmb does not know, writing nothing", () => {
    expect(refusal(() => OPERATIONS.settings_set.run(store, WORKER, { base_branch: "main" }, context())).message).toBe("the worker may not set the project's settings (settings.set)");
    expect(refusal(() => settingsSet(store, PLANNER, {}, context())).message).toContain("needs at least one of base_branch, checks");
    expect(refusal(() => settingsSet(store, PLANNER, { base_branch: "main", branching_strategy: "github-flow" }, context())).code).toBe("invalid_input");
    expect(refusal(() => settingsSet(store, PLANNER, { checks: ["bun test", " "] }, context())).code).toBe("invalid_input");
    expect(readSettings(store).base_branch).toBeNull();
  });
});

describe("settings_set: account and issue_remote (trustmybot/tmb#411)", () => {
  test("account takes a list of logins, and refuses an empty one or a bad login in it", () => {
    expect(settingsSet(store, PLANNER, { account: ["octo", "ann"] }, context()).settings.account).toEqual(["octo", "ann"]);
    for (const bad of [[], ["octo", "-ann"], [7], 7]) {
      const refused = refusal(() => settingsSet(store, PLANNER, { account: bad }, context()));
      expect(refused.message).toContain("or a list of at least 1, each item text matching");
      expect(refused.message).toContain(JSON.stringify(bad));
    }
    expect(readSettings(store).account).toEqual(["octo", "ann"]);
  });

  test("settings_get names the login the sync signs in as under detected, null while none is known", () => {
    git(project, "init", "-q");
    git(project, "remote", "add", "origin", "https://github.com/octo/shop.git");
    expect(settingsGet(store, PLANNER, {}, context()).detected.account).toBeNull();
    keepBackfillAccount(store, "github.com/octo/shop", "Octo-Cat");
    expect(settingsGet(store, PLANNER, {}, context()).detected.account).toBe("Octo-Cat");
  });

  test("takes both, stores them, and settings_get shows them; unset they read as null", () => {
    expect(settingsGet(store, PLANNER, {}, context()).settings).toMatchObject({ account: null, issue_remote: null });
    const set = settingsSet(store, PLANNER, { account: "octo-cat", issue_remote: "upstream" }, context());
    expect(set.changed).toEqual(["account", "issue_remote"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings).toMatchObject({ account: ["octo-cat"], issue_remote: "upstream" });
    for (const account of ["octo-cat", ["octo-cat"]]) expect(settingsSet(store, PLANNER, { account }, context()).changed).toEqual([]);
    expect(settingsSet(store, PLANNER, { issue_remote: "octo/shop" }, context()).settings.issue_remote).toBe("octo/shop");
  });

  test("refuses a value outside each pattern as invalid_input, naming the value and the shape, writing nothing", () => {
    const account = refusal(() => settingsSet(store, PLANNER, { account: "-octo" }, context()));
    expect(account.code).toBe("invalid_input");
    expect(account.message).toContain('"-octo"');
    expect(account.message).toContain("account must be text matching");
    const remote = refusal(() => settingsSet(store, PLANNER, { issue_remote: "a/b/c" }, context()));
    expect(remote.code).toBe("invalid_input");
    expect(remote.message).toContain('"a/b/c"');
    expect(remote.message).toContain("issue_remote must be text matching");
    expect(readSettings(store)).toMatchObject({ account: null, issue_remote: null });
  });

  test("a repo of a workspace takes its own issue_remote through repos, and a bad one is refused naming the value", () => {
    writeSetting(store, PLANNER, "repos", { web: { base_branch: "main" } });
    const set = settingsSet(store, PLANNER, { repos: { web: { base_branch: "main", issue_remote: "upstream" } } }, context());
    expect(set.changed).toEqual(["repos"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.repos).toEqual({ web: { base_branch: "main", issue_remote: "upstream" } });
    const bad = refusal(() => settingsSet(store, PLANNER, { repos: { web: { base_branch: "main", issue_remote: "up stream" } } }, context()));
    expect(bad.code).toBe("invalid_input");
    expect(bad.message).toContain('"up stream"');
    expect(bad.message).toContain("issue remote must be a git remote's name");
    expect(readSettings(store).repos).toEqual({ web: { base_branch: "main", issue_remote: "upstream" } });
  });
});

describe("wake_from, which only the user sets, in the file (trustmybot/tmb#1198)", () => {
  const LINE = 'wake_from = ["octo", "Ann"] # logins whose comments may wake a session';
  const file = () => readFileSync(configFilePath(store.folder), "utf8");

  test("settings_get shows it, and a settings_set of another key leaves its line as it is", () => {
    expect(settingsGet(store, PLANNER, {}, context()).settings.wake_from).toBeNull();
    writeFileSync(configFilePath(store.folder), `${LINE}\n`);
    expect(settingsGet(store, PLANNER, {}, context()).settings.wake_from).toEqual(["octo", "Ann"]);
    expect(settingsSet(store, PLANNER, { base_branch: "main", account: "bob" }, context()).changed).toEqual(["base_branch", "account"]);
    expect(file().split("\n")).toContain(LINE);
  });

  test("settings_set refuses it, for the workspace and for a repo, and writes nothing", () => {
    writeSetting(store, PLANNER, "repos", { web: { base_branch: "main" } });
    writeFileSync(configFilePath(store.folder), file().replace(/^wake_from = .*$/m, LINE));
    const before = file();
    for (const input of [{ wake_from: ["eve"] }, { wake_from: [] }, { base_branch: "main", wake_from: ["eve"] }, { repos: { web: { base_branch: "main", wake_from: ["eve"] } } }]) {
      const error = refusal(() => settingsSet(store, PLANNER, input, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("wake_from");
    }
    expect(file()).toBe(before);
  });
});

describe("botob, which only the user sets, in the file", () => {
  const file = () => readFileSync(configFilePath(store.folder), "utf8");

  test("settings_get shows it, and a settings_set of another key keeps it", () => {
    expect(settingsGet(store, PLANNER, {}, context()).settings.botob).toBeNull();
    writeFileSync(configFilePath(store.folder), "[botob]\nenabled = true\ndeliver_requests = true\n");
    expect(settingsGet(store, PLANNER, {}, context()).settings.botob).toEqual({ enabled: true, deliver_requests: true });
    expect(settingsSet(store, PLANNER, { base_branch: "main" }, context()).changed).toEqual(["base_branch"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.botob).toEqual({ enabled: true, deliver_requests: true });
  });

  test("settings_set refuses it, for the workspace and for a repo, and writes nothing", () => {
    writeSetting(store, PLANNER, "repos", { web: { base_branch: "main" } });
    const before = file();
    for (const input of [{ botob: { enabled: true } }, { botob: { deliver_requests: true } }, { botob: {} }, { base_branch: "main", botob: { enabled: true } }, { repos: { web: { base_branch: "main", botob: { enabled: true } } } }]) {
      const error = refusal(() => settingsSet(store, PLANNER, input, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("botob");
    }
    expect(file()).toBe(before);
  });
});

describe("settings_set: pr_merger (trustmybot/tmb#570)", () => {
  test("unset, it reads as null; settings_set changes it and settings_get shows it", () => {
    expect(settingsGet(store, PLANNER, {}, context()).settings.pr_merger).toBeNull();
    const set = settingsSet(store, PLANNER, { pr_merger: "planner" }, context());
    expect(set.changed).toEqual(["pr_merger"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.pr_merger).toBe("planner");
    expect(settingsSet(store, PLANNER, { pr_merger: "human" }, context()).settings.pr_merger).toBe("human");
  });

  test("refuses a value that is neither human nor planner as invalid_input, writing nothing", () => {
    const error = refusal(() => settingsSet(store, PLANNER, { pr_merger: "reviewer" }, context()));
    expect(error.code).toBe("invalid_input");
    expect(readSettings(store).pr_merger).toBeNull();
  });
});

describe("settings_set: dashboard", () => {
  test("changes the Theme settings it names, keeps the others, and settings_get shows them", () => {
    expect(settingsGet(store, PLANNER, {}, context()).settings.dashboard).toBeNull();
    expect(settingsSet(store, PLANNER, { dashboard: { background: "rain" } }, context()).changed).toEqual(["dashboard"]);
    settingsSet(store, PLANNER, { dashboard: { font: "geist" } }, context());
    expect(settingsGet(store, PLANNER, {}, context()).settings.dashboard).toEqual({ ...WRITTEN_DEFAULTS.dashboard, background: "rain", font: "geist" });
  });

  test("refuses an unknown key or value as invalid_input, writing nothing", () => {
    for (const dashboard of [{ colour: "red" }, { background: "lava" }]) expect(refusal(() => settingsSet(store, PLANNER, { dashboard }, context())).code).toBe("invalid_input");
    expect(readSettings(store).dashboard).toBeNull();
  });
});

describe("settings_set: pr_tests", () => {
  const PR_TESTS = { command: "bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml", report: ".tmb-pr-tests.xml" };

  test("unset, it reads as null; settings_set writes it to config.toml and settings_get shows it", () => {
    expect(settingsGet(store, PLANNER, {}, context()).settings.pr_tests).toBeNull();
    const set = settingsSet(store, PLANNER, { pr_tests: PR_TESTS }, context());
    expect(set.changed).toEqual(["pr_tests"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.pr_tests).toEqual(PR_TESTS);
    expect(readFileSync(path.join(project, ".tmb", "config.toml"), "utf8")).toContain(`pr_tests.command = ${JSON.stringify(PR_TESTS.command)}`);
    expect(settingsSet(store, PLANNER, { pr_tests: PR_TESTS }, context()).changed).toEqual([]);
  });

  test("a deep and a panel part are written to config.toml under it, each with its comment, and read back", () => {
    const parts = { deep: { command: "bun run test:deep {base} {tip}", report: "deep.xml" }, panel: { command: "bun test", report: "panel.xml" } };
    settingsSet(store, PLANNER, { pr_tests: { ...PR_TESTS, ...parts } }, context());
    expect(settingsGet(store, PLANNER, {}, context()).settings.pr_tests).toEqual({ ...PR_TESTS, ...parts });
    const file = readFileSync(path.join(project, ".tmb", "config.toml"), "utf8");
    expect(file).toContain('# the command that runs the tests a deep review adds\npr_tests.deep.command = "bun run test:deep {base} {tip}"\npr_tests.deep.report = "deep.xml" # the path of the JUnit XML report it writes\n');
    expect(file).toContain('pr_tests.panel.command = "bun test"');
    settingsSet(store, PLANNER, { pr_tests: { panel: parts.panel } }, context());
    expect(readSettings(store).pr_tests).toEqual({ panel: parts.panel });
  });

  test("a retry is written with its comment beside the command and in a part, and one without {files} is refused with the reason", () => {
    const given = { ...PR_TESTS, retry: "bun test {files}", deep: { command: "deep", report: "deep.xml", retry: "deep {base} {files}" } };
    settingsSet(store, PLANNER, { pr_tests: given }, context());
    expect(readSettings(store).pr_tests).toEqual(given);
    const file = readFileSync(path.join(project, ".tmb", "config.toml"), "utf8");
    for (const line of ['pr_tests.retry = "bun test {files}"', 'pr_tests.deep.retry = "deep {base} {files}"', "the command that runs only the failed tests' files again"]) expect(file).toContain(line);
    const error = refusal(() => settingsSet(store, PLANNER, { pr_tests: { ...PR_TESTS, retry: "bun test" } }, context()));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("pr_tests' retry must hold {files}, where tmb puts the failed tests' files");
    expect(readSettings(store).pr_tests).toEqual(given);
  });

  test("the tool says that pr_tests is replaced whole, the project's and a repo's alike", () => {
    const { pr_tests, repos } = settingsSetSchema.properties as Record<string, { description: string }>;
    expect(pr_tests!.description).toContain("Replaces the whole setting: pass each part that stays");
    expect(JSON.stringify(repos)).toContain("as pr_tests, replaced whole too");
  });

  test("refuses a table without its report, with another key, or with a report outside the checkout, writing nothing", () => {
    for (const [given, says] of [
      [{ command: "bun test" }, "pr_tests' report must be a non-empty text"],
      [{ ...PR_TESTS, format: "junit" }, "pr_tests takes command, report, retry, deep and panel, not format"],
      [{ ...PR_TESTS, report: "../out.xml" }, "relative to the checkout and inside it"],
      [{ ...PR_TESTS, report: "/tmp/out.xml" }, "relative to the checkout and inside it"],
    ] as const) {
      const error = refusal(() => settingsSet(store, PLANNER, { pr_tests: given }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain(says);
    }
    expect(readSettings(store).pr_tests).toBeNull();
  });
});

describe("settings_set: per-repo pr_tests", () => {
  const PR_TESTS = { command: "bun run test:container", report: ".tmb-pr-tests.xml" };

  test("per-repo pr_tests: settings_set stores a repo's pr_tests, settings_get shows it, and config.toml holds it as dotted keys", () => {
    writeSetting(store, PLANNER, "repos", { tmb: { base_branch: "main" }, web: { base_branch: "main" } });
    const set = settingsSet(store, PLANNER, { repos: { tmb: { base_branch: "main", pr_tests: PR_TESTS } } }, context());
    expect(set.changed).toEqual(["repos"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.repos).toEqual({ tmb: { base_branch: "main", pr_tests: PR_TESTS }, web: { base_branch: "main" } });
    expect(settingsGet(store, PLANNER, {}, context()).settings.pr_tests).toBeNull();
    const file = readFileSync(path.join(project, ".tmb", "config.toml"), "utf8");
    expect(file).toContain(`pr_tests.command = ${JSON.stringify(PR_TESTS.command)}`);
    expect(file).toContain(`pr_tests.report = ${JSON.stringify(PR_TESTS.report)}`);
    expect(readSettings(store).repos!.tmb!.pr_tests).toEqual(PR_TESTS);
  });

  test("per-repo pr_tests: a report outside the checkout or an unknown field is refused naming the repo's key, writing nothing", () => {
    writeSetting(store, PLANNER, "repos", { tmb: { base_branch: "main" } });
    for (const [given, says] of [
      [{ ...PR_TESTS, report: "../out.xml" }, "the repo tmb's pr_tests' report is a path relative to the checkout and inside it"],
      [{ ...PR_TESTS, report: "/tmp/out.xml" }, "the repo tmb's pr_tests' report is a path relative to the checkout and inside it"],
      [{ ...PR_TESTS, format: "junit" }, "the repo tmb's pr_tests takes command, report, retry, deep and panel, not format"],
      [{ command: "bun test" }, "the repo tmb's pr_tests' report must be a non-empty text"],
    ] as const) {
      const error = refusal(() => settingsSet(store, PLANNER, { repos: { tmb: { base_branch: "main", pr_tests: given } } }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain(says);
    }
    expect(readSettings(store).repos).toEqual({ tmb: { base_branch: "main" } });
  });
});

describe("settings_set role_hosts", () => {
  test("sets the map whole, and settings_get lists it", () => {
    writeSetting(store, PLANNER, "host_roles", { "host-a": "planner", "host-b": "planner" });
    settingsSet(store, PLANNER, { role_hosts: { worker: "host-b", reviewer: "host-b" } }, context());
    const result = settingsSet(store, PLANNER, { role_hosts: { reviewer: "host-b" } }, context());
    expect(result.changed).toEqual(["role_hosts"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.role_hosts).toEqual({ reviewer: "host-b" });
  });

  test("refuses a role and a host it does not know", () => {
    writeSetting(store, PLANNER, "host_roles", { "host-a": "planner" });
    expect(refusal(() => settingsSet(store, PLANNER, { role_hosts: { planner: "host-a" } }, context())).message).toContain("a role the project created, not planner");
    expect(refusal(() => settingsSet(store, PLANNER, { role_hosts: { worker: "host-x" } }, context())).message).toContain('must be a host set up in the project, host-a, got "host-x"');
    expect(readSettings(store).role_hosts).toEqual({});
  });
});

describe("settings_set role_models", () => {
  test("round-trips a range between settings tools and TOML across hosts", () => {
    registerFamilyOrder(["haiku", "sonnet", "opus", "fable"]);
    registerHostModels("host-range-a", { knownModels: ["full-model-1"], takesApiKey: true });
    registerHostModels("host-range-b", { knownModels: ["another-model-2"] });
    try {
      const range = [{ model: "haiku" }, { model: "fable", effort: "high" }] as const;
      const worker = { model: "opus", effort: "high", range };
      const role_models = {
        "host-range-a": { worker: { ...worker, billing: "api" as const, max_usd: 2.5 } },
        "host-range-b": { worker },
      };
      const saved = settingsSet(store, PLANNER, { role_models }, context());
      expect(saved.changed).toEqual(["role_models"]);
      expect(saved.settings.role_models).toEqual(role_models);
      expect(settingsGet(store, PLANNER, {}, context()).settings.role_models).toEqual(role_models);
      const file = readFileSync(configFilePath(path.join(project, ".tmb")), "utf8");
      expect(file).toContain('range = [{ model = "haiku" }, { model = "fable", effort = "high" }]');
      expect(settingsSet(store, PLANNER, { role_models }, context()).changed).toEqual([]);

      const error = refusal(() => settingsSet(store, PLANNER, { role_models: { "host-range-b": { worker: { ...worker, model: "fable", effort: "max" } } } }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain("preferred pair, fable at max effort, is outside its range, haiku to fable:high");
      expect(refusal(() => settingsSet(store, PLANNER, { role_models: { "host-range-b": { worker: { ...worker, range: [range[0]] } } } }, context())).message).toContain("exactly two model and effort pairs");
      expect(settingsGet(store, PLANNER, {}, context()).settings.role_models).toEqual(role_models);
    } finally {
      registerHostModels("host-range-a", {});
      registerHostModels("host-range-b", {});
    }
  });

  test("replaces the maps of the hosts it names and leaves the others' models", () => {
    settingsSet(store, PLANNER, { role_models: { "host-a": { worker: { model: "m1", effort: "low" } }, "host-b": { worker: { model: "m2" } } } }, context());
    const result = settingsSet(store, PLANNER, { role_models: { "host-a": { reviewer: { model: "m3" } } } }, context());
    expect(result.changed).toEqual(["role_models"]);
    expect(readSettings(store).role_models).toEqual({ "host-a": { reviewer: { model: "m3" } }, "host-b": { worker: { model: "m2" } } });
    const file = readFileSync(path.join(project, ".tmb", "config.toml"), "utf8");
    expect(file).toContain('[role_models.host-a]\nreviewer = { model = "m3" }\n\n[role_models.host-b]\nworker = { model = "m2" }\n');
  });

  test("a map of roles straight to pairs is refused, writing nothing", () => {
    const error = refusal(() => settingsSet(store, PLANNER, { role_models: { worker: { model: "m1" } } }, context()));
    expect(error.code).toBe("invalid_input");
    expect(readSettings(store).role_models).toBeNull();
  });
});

describe("settings_set of what a new issue and pull request must carry", () => {
  test("stores types, fields and required, and settings_get shows them as stored", () => {
    const given = { types: { Bug: "Broken." }, fields: { "Start date": [] }, required: { type: true, labels: ["theme"] } };
    const set = settingsSet(store, PLANNER, given, context());
    expect(set.changed).toEqual(["types", "fields", "required"]);
    expect(set.settings).toMatchObject(given);
    expect(settingsGet(store, PLANNER, {}, context()).settings).toMatchObject(given);
  });

  test("a repo takes its own, and its labels list leaves settings_get's labels the default", () => {
    writeSetting(store, { kind: "human" }, "repos", { web: { base_branch: "main" } });
    const labels = { groups: { kind: { labels: { "kind/page": "A page." } } } };
    const policy = { base_branch: "main", labels, types: { Page: "A page." }, fields: { Priority: ["High"] }, required: { assignees: true } };
    const set = settingsSet(store, PLANNER, { repos: { web: policy } }, context());
    expect(set.settings.repos).toEqual({ web: policy });
    expect(settingsGet(store, PLANNER, {}, context()).labels.default).toBe(true);
  });

  test("a required value of another shape is refused as invalid input, naming the key", () => {
    const error = refusal(() => settingsSet(store, PLANNER, { required: { projects: ["x"] } }, context()));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("required.projects takes true or false");
    expect(readSettings(store).required).toBeNull();
  });
});

test("settings_set says when it leaves unchanged written lists out", () => {
  const list = { groups: { area: { labels: { "area/cli": "The command line." } } } };
  expect(settingsSet(store, PLANNER, { labels: list }, context()).lists_left_out).toBeUndefined();
  expect(settingsSet(store, PLANNER, { pr_merger: "planner" }, context()).lists_left_out).toBe("Written lists this call did not change are left out; settings_get has them.");
});

describe("settings_set sync", () => {
  test("replaces the table of each kind given and keeps the others", () => {
    settingsSet(store, PLANNER, { sync: { issues: { state: "all" }, labels: { enabled: false } } }, context());
    const set = settingsSet(store, PLANNER, { sync: { issues: { enabled: false } } }, context());
    expect(set.changed).toEqual(["sync"]);
    expect(readSettings(store).sync).toEqual({ issues: { enabled: false }, labels: { enabled: false } });
  });

  test("takes enabled, which changes no other key, and the tool's description names it", () => {
    settingsSet(store, PLANNER, { account: "octo", sync: { preset: "participating", issues: { state: "all" } } }, context());
    for (const enabled of [false, true]) {
      expect(settingsSet(store, PLANNER, { sync: { enabled } }, context()).changed).toEqual(["sync"]);
      expect(readSettings(store).sync).toEqual({ enabled, preset: "participating", issues: { state: "all" } });
    }
    expect(JSON.stringify(settingsSetSchema)).toContain("enabled: false turns all of sync off and keeps the rest");
    expect(refusal(() => settingsSet(store, PLANNER, { sync: { enabled: "off" } }, context())).message).toContain('sync.enabled must be true or false, got \"off\"');
  });

  test("takes bidirectional for the issues' direction", () => {
    expect(settingsSet(store, PLANNER, { sync: { issues: { direction: "bidirectional" } } }, context()).changed).toEqual(["sync"]);
    expect(readSettings(store).sync).toEqual({ issues: { direction: "bidirectional" } });
  });

  test("takes push with bidirectional, and the tool's description names it", () => {
    const issues = { direction: "bidirectional", push: ["fields"] };
    expect(settingsSet(store, PLANNER, { sync: { issues } }, context()).settings.sync).toEqual({ issues } as never);
    expect(JSON.stringify(settingsSetSchema)).toContain("issues also push (a list, empty by default, refused unless direction is bidirectional");
    expect(JSON.stringify(settingsSetSchema)).toContain("agents' words included, and an issue not queued, such as an older one, only when the user edits it, with its whole text, under the account gh is signed in as; taking a kind out drops what waits of it; a public repo shows all of it to anyone at once");
    // The table given replaces the stored one, so its direction is left out and reads pull.
    expect(refusal(() => settingsSet(store, PLANNER, { sync: { issues: { push: ["fields"] } } }, context())).message).toContain("sync.issues.push needs sync.issues.direction");
    expect(readSettings(store).sync).toEqual({ issues } as never);
  });

  test("refuses an unknown value or kind, naming what it takes, and writes nothing", () => {
    for (const [sync, message] of [
      [{ issues: { state: "some" } }, "open, closed or all"],
      [{ preset: "all" }, "sync.preset must be all-activity, participating, ignore or custom"],
      [{ mentions_from: "nobody" }, "sync.mentions_from must be anyone or members"],
      [{ preset: "participating" }, 'sync.preset = "participating" needs the account setting'],
      [{ comments: {} }, "issues, pull_requests, labels, milestones and releases"],
      [{ issues: { direction: "push" } }, "sync.issues.direction must be pull or bidirectional"],
      [{ issues: { push: ["fields"] } }, 'sync.issues.push needs sync.issues.direction = "bidirectional"'],
      [{ issues: { direction: "pull", push: ["fields"] } }, 'sync.issues.push needs sync.issues.direction = "bidirectional"'],
      [{ issues: { direction: "bidirectional", push: ["labels"] } }, "sync.issues.push takes a list of fields, issues, notes and decisions"],
      [{ pull_requests: { direction: "bidirectional" } }, "sync.pull_requests.direction must be pull"],
      [{ issues: { filter: ["assigned"] } }, "needs the account setting"],
    ] as const) {
      const error = refusal(() => settingsSet(store, PLANNER, { sync }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain(message);
    }
    expect(readSettings(store).sync).toBeNull();
  });

  const FILTERS = { issues: ["assigned", "authored", "commented", "mentioned", "team-mentioned"], pull_requests: ["assigned", "authored", "commented", "mentioned", "review-requested", "team-mentioned"] };
  const change = (sync: object) => settingsSet(store, PLANNER, { sync }, context()).settings.sync;

  test("choosing a named preset drops the covered keys written before and keeps the separate ones; the file holds its name alone", () => {
    for (const preset of ["participating", "all-activity", "ignore"] as const) {
      settingsSet(store, PLANNER, { account: "octo", sync: { preset: "custom", mentions_from: "members", issues: { enabled: false, state: "all", filter: ["assigned"] }, pull_requests: { filter: ["authored"] }, labels: { enabled: false }, releases: { enabled: true } } }, context());
      expect(change({ preset })).toEqual({ preset, mentions_from: "members", issues: { state: "all" }, releases: { enabled: true } });
      expect(readFileSync(path.join(project, ".tmb", "config.toml"), "utf8")).not.toMatch(/^[^#\n]*filter/m);
    }
  });

  test("one covered key changed under a named preset writes custom with every other value that was in force", () => {
    settingsSet(store, PLANNER, { account: "octo" }, context());
    const kept = { mentions_from: "members", releases: { enabled: true } };
    const all = (on: boolean) => ({ labels: { enabled: on }, milestones: { enabled: on } });
    const cases = [
      ["participating", { issues: { filter: ["authored", "assigned"] } }, { issues: { enabled: true, state: "all", filter: ["authored", "assigned"] }, pull_requests: { enabled: true, filter: FILTERS.pull_requests }, ...all(true) }],
      ["participating", { labels: { enabled: false } }, { issues: { enabled: true, state: "all", filter: FILTERS.issues }, pull_requests: { enabled: true, filter: FILTERS.pull_requests }, labels: { enabled: false }, milestones: { enabled: true } }],
      ["all-activity", { pull_requests: { filter: ["review-requested"] } }, { issues: { enabled: true, state: "all", filter: [] }, pull_requests: { enabled: true, filter: ["review-requested"] }, ...all(true) }],
      ["ignore", { pull_requests: { enabled: true } }, { issues: { enabled: false, state: "all", filter: [] }, pull_requests: { enabled: true, filter: ["authored"] }, ...all(false) }],
      ["ignore", { issues: { enabled: true, state: "all", filter: ["assigned"] } }, { issues: { enabled: true, state: "all", filter: ["assigned"] }, pull_requests: { enabled: true, filter: ["authored"] }, ...all(false) }],
    ] as const;
    for (const [preset, given, expected] of cases) {
      change({ preset, ...kept, issues: { state: "all" } });
      expect(change(given)).toEqual({ preset: "custom", ...kept, ...expected } as never);
      // The same when one call gives both.
      change({ preset: "all-activity", ...kept, issues: { state: "all" } });
      expect(change({ preset, ...given })).toEqual({ preset: "custom", ...kept, ...expected } as never);
    }
  });

  test("with no account, ignore becomes custom with the values nearest to it, and the file reads back so", () => {
    const nearest = { preset: "custom", issues: { enabled: false, filter: [] }, pull_requests: { enabled: true, filter: ["authored"] }, labels: { enabled: false }, milestones: { enabled: false }, releases: { enabled: true } };
    change({ preset: "ignore", releases: { enabled: true } });
    expect(change({ preset: "custom" })).toEqual(nearest as never);
    expect(readSettings(store).sync).toEqual(nearest as never);
    change({ preset: "ignore" });
    expect(change({ milestones: { enabled: true } })).toEqual({ ...nearest, milestones: { enabled: true } } as never);
    // Any other filter needs the account still.
    expect(refusal(() => change({ issues: { filter: ["authored"] } })).message).toContain("sync.issues.filter needs the account setting");
    expect(refusal(() => change({ pull_requests: { filter: ["authored", "assigned"] } })).message).toContain("sync.pull_requests.filter needs the account setting");
    expect(readSettings(store).account).toBeNull();
  });

  test("a change of only separate keys keeps the preset, and replaces the kind's table as ever", () => {
    settingsSet(store, PLANNER, { account: "octo" }, context());
    change({ preset: "participating", issues: { state: "all" } });
    expect(change({ mentions_from: "members", releases: { enabled: true }, issues: { direction: "bidirectional", push: ["fields"] }, pull_requests: { state: "open" } })).toEqual({
      preset: "participating",
      mentions_from: "members",
      issues: { direction: "bidirectional", push: ["fields"] },
      pull_requests: { state: "open" },
      releases: { enabled: true },
    } as never);
  });

  test("custom chosen after a named preset starts from its values, and a hand edit is dropped by choosing the preset again", () => {
    settingsSet(store, PLANNER, { account: "octo" }, context());
    change({ preset: "participating" });
    const custom = change({ preset: "custom" });
    expect(custom).toMatchObject({ preset: "custom", issues: { filter: FILTERS.issues }, pull_requests: { filter: FILTERS.pull_requests } } as never);
    // Under custom a kind given replaces its own table, as without a preset.
    expect(change({ issues: { filter: ["authored"] } })).toMatchObject({ preset: "custom", issues: { filter: ["authored"] }, pull_requests: { filter: FILTERS.pull_requests } } as never);
    expect(change({ preset: "participating" })).toEqual({ preset: "participating" });
  });

  test("takes account and a filter in one call, and no longer takes issue_sync", () => {
    expect(settingsSet(store, PLANNER, { sync: { issues: { filter: ["assigned"] } }, account: "octo" }, context()).changed).toEqual(["account", "sync"]);
    expect(refusal(() => settingsSet(store, PLANNER, { issue_sync: "all" }, context())).code).toBe("invalid_input");
  });
});

describe("settings_set: attribution (trustmybot/tmb#970)", () => {
  test("unset, it reads as null and is on; settings_set turns it off and settings_get shows it", () => {
    expect(settingsGet(store, PLANNER, {}, context()).settings.attribution).toBeNull();
    expect(settingsSet(store, PLANNER, { attribution: false }, context()).changed).toEqual(["attribution"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.attribution).toBe(false);
  });

  test("refuses a value that is not true or false as invalid_input, naming them, writing nothing", () => {
    const error = refusal(() => settingsSet(store, PLANNER, { attribution: "off" }, context()));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("attribution must be true or false");
    expect(readSettings(store).attribution).toBeNull();
  });
});

describe("a repo's own sync, account, attribution and pr_merger (trustmybot/tmb#1048)", () => {
  const HUMAN: Actor = { kind: "human" };
  beforeEach(() => {
    writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" }, api: { base_branch: "main" } });
  });

  test("settings_set takes them through repos, settings_get returns them and the settings text shows them", () => {
    const web = { base_branch: "main", account: ["bob"], attribution: false, pr_merger: "planner", sync: { preset: "participating", issues: { direction: "bidirectional", push: ["fields"] } } };
    expect(settingsSet(store, PLANNER, { repos: { web: { ...web, account: "bob" } } }, context()).changed).toEqual(["repos"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.repos).toEqual({ web, api: { base_branch: "main" } } as RepoPolicies);
    expect(settingLines(readSettings(store)).find((line) => line.startsWith("repos: "))).toBe(
      "repos: api on main; web on main, account bob, attribution false, pull request merger planner, sync preset participating, issues.direction bidirectional, issues.push [fields]",
    );
  });

  test("a repo's sync that goes with the account or sync given in the same call is taken", () => {
    const set = settingsSet(store, PLANNER, { repos: { web: { base_branch: "main", sync: { preset: "participating", issues: { push: ["fields"] } } } }, account: "ann", sync: { issues: { direction: "bidirectional" } } }, context());
    expect(set.changed.toSorted()).toEqual(["account", "repos", "sync"]);
  });

  test("a combination that is not allowed is refused with the repo's name from either side, and nothing of the call is stored", () => {
    const pushes = { web: { base_branch: "main", sync: { issues: { push: ["fields"] } } } };
    const own = refusal(() => settingsSet(store, PLANNER, { repos: pushes, pr_merger: "planner" }, context()));
    expect(own.code).toBe("invalid_input");
    expect(own.message).toContain("in the repo web, sync.issues.push needs");
    settingsSet(store, PLANNER, { sync: { issues: { direction: "bidirectional" } }, repos: pushes }, context());
    const before = readSettings(store);
    const workspace = refusal(() => settingsSet(store, PLANNER, { account: "ann", sync: { issues: { direction: "pull" } } }, context()));
    expect(workspace.message).toContain("in the repo web, sync.issues.push needs");
    expect(readSettings(store)).toEqual(before);
    expect(before).toMatchObject({ account: null, pr_merger: "human" });
  });

  test("sync and repos in one call are judged by what the call leaves behind", () => {
    const push = { base_branch: "main", sync: { issues: { push: ["fields"] } } };
    settingsSet(store, PLANNER, { sync: { issues: { direction: "bidirectional" } }, repos: { web: push } }, context());
    const both = settingsSet(store, PLANNER, { sync: { issues: { direction: "pull" } }, repos: { web: { base_branch: "main" } } }, context());
    expect(both.changed).toEqual(["sync", "repos"]);
    expect(readSettings(store)).toMatchObject({ sync: { issues: { direction: "pull" } }, repos: { web: { base_branch: "main" }, api: { base_branch: "main" } } });
    for (const key of ["sync", "repos"]) expect(store.newestSettingChange(key, null, true)).toMatchObject({ newValue: JSON.stringify(readSettings(store)[key as "sync" | "repos"]) });
  });

  test("a call whose result is not allowed leaves sync, repos and the file as they were", () => {
    const push = { base_branch: "main", sync: { issues: { push: ["fields"] } } };
    settingsSet(store, PLANNER, { sync: { issues: { direction: "bidirectional" } }, repos: { web: push } }, context());
    const file = path.join(project, ".tmb", "config.toml");
    const before = { settings: readSettings(store), text: readFileSync(file, "utf8"), sync: store.newestSettingChange("sync", null, true), repos: store.newestSettingChange("repos", null, true) };
    const moved = { web: { base_branch: "main" }, api: push };
    const refused = refusal(() => settingsSet(store, PLANNER, { attribution: false, sync: { issues: { direction: "pull" } }, repos: moved }, context()));
    expect(refused).toMatchObject({ code: "invalid_input", message: expect.stringContaining("in the repo api, sync.issues.push needs") });
    expect({ settings: readSettings(store), text: readFileSync(file, "utf8"), sync: store.newestSettingChange("sync", null, true), repos: store.newestSettingChange("repos", null, true) }).toEqual(before);
  });
});

describe("settings_set host_billing (trustmybot/tmb#838)", () => {
  const twoHosts = () => writeSetting(store, PLANNER, "host_roles", { "host-a": "planner", "host-b": "planner" });
  const PASTED = "sk-pasted-0123456789";

  test("sets the hosts it names and leaves the others' answers, and settings_get lists them", () => {
    twoHosts();
    settingsSet(store, PLANNER, { host_billing: { "host-a": "subscription" } }, context());
    expect(settingsSet(store, PLANNER, { host_billing: { "host-b": "api" } }, context()).changed).toEqual(["host_billing"]);
    expect(settingsGet(store, PLANNER, {}, context()).settings.host_billing).toEqual({ "host-a": "subscription", "host-b": "api" });
  });

  test("refuses a host that is not set up and a value that is no answer, and repeats neither value nor name that may be a key", () => {
    twoHosts();
    for (const host_billing of [{ "host-a": PASTED }, { [PASTED]: "api" }, { "host-a": { key: PASTED } }, PASTED, [PASTED], [{ "host-a": PASTED }], [[PASTED]]]) {
      const error = refusal(() => settingsSet(store, PLANNER, { host_billing }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).not.toContain(PASTED);
    }
    expect(readSettings(store).host_billing).toBeNull();
    expect(JSON.stringify(store.listSettingChanges())).not.toContain(PASTED);
  });

  test("a value that is no object is refused with the shape it takes", () => {
    for (const host_billing of [["api"], "api", 7, true, null]) {
      expect(refusal(() => settingsSet(store, PLANNER, { host_billing }, context())).message).toBe(
        "host_billing must be an object of each host's billing, {<host id>: subscription | api | unknown}; what was given is not repeated here, as it may be a key pasted by mistake, and tmb takes no key",
      );
    }
  });

  test("beside sync or repos, a refusal of either side stores nothing of the call and repeats no billing given (trustmybot/tmb#1048)", () => {
    twoHosts();
    writeSetting(store, PLANNER, "repos", { web: { base_branch: "main" }, api: { base_branch: "main" } });
    settingsSet(store, PLANNER, { host_billing: { "host-a": "subscription" } }, context());
    const file = path.join(project, ".tmb", "config.toml");
    const state = () => ({ settings: readSettings(store), text: readFileSync(file, "utf8"), changes: store.listSettingChanges() });
    const before = state();
    const sync = { issues: { direction: "bidirectional" } };
    const repos = { web: { base_branch: "main", sync: { issues: { push: ["fields"] } } } };
    const refused: [Record<string, unknown>, string][] = [
      [{ host_billing: { "host-b": PASTED }, sync }, "how a host is billed must be"],
      [{ host_billing: { [PASTED]: "api" }, repos, sync }, "host billing is set for a host set up in the project: host-a or host-b"],
      [{ host_billing: { "host-b": PASTED }, repos }, "how a host is billed must be"],
      [{ host_billing: PASTED, sync, repos }, "host_billing must be an object"],
      [{ host_billing: { "host-b": "api" }, repos }, "in the repo web, sync.issues.push needs"],
      [{ host_billing: { [PASTED]: "api" }, sync: { preset: "participating" } }, ""],
    ];
    for (const [input, why] of refused) {
      const error = refusal(() => settingsSet(store, PLANNER, input, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toContain(why);
      expect(error.message).not.toContain(PASTED);
      expect(state()).toEqual(before);
    }
    expect(settingsSet(store, PLANNER, { host_billing: { "host-b": "api" }, repos, sync }, context()).changed).toEqual(["sync", "repos", "host_billing"]);
    expect(readSettings(store).host_billing).toEqual({ "host-a": "subscription", "host-b": "api" });
  });

  test("under a repo is refused, as it is about a host, without its value (trustmybot/tmb#1048)", () => {
    twoHosts();
    writeSetting(store, PLANNER, "repos", { web: { base_branch: "main" } });
    const before = readSettings(store);
    for (const host_billing of [{ "host-a": "api" }, { "host-a": PASTED }, { [PASTED]: "api" }, PASTED]) {
      const error = refusal(() => settingsSet(store, PLANNER, { repos: { web: { base_branch: "main", host_billing } } }, context()));
      expect(error.code).toBe("invalid_input");
      expect(error.message).toMatch(/^the repo web's policy takes .*, not host_billing$/);
    }
    expect(readSettings(store)).toEqual(before);
  });

  test("in an unattended run is refused, as only the Human knows it", () => {
    twoHosts();
    expect(refusal(() => settingsSet(store, PLANNER, { host_billing: { "host-a": "api" } }, { ...context(), unattended: true })).code).toBe("refused");
    expect(readSettings(store).host_billing).toBeNull();
  });
});

describe("role_models with a local server through settings_set", () => {
  test("accepts server on a host with takesServer and stores it without a trailing slash", () => {
    registerHostModels("host-local-schema", { takesServer: true });
    try {
      const answer = settingsSet(
        store,
        PLANNER,
        { role_models: { "host-local-schema": { worker: { model: "qwen3:8b", effort: "low", server: "http://127.0.0.1:11434/" } } } },
        context(),
      );
      expect(answer.changed).toEqual(["role_models"]);
      expect(readSettings(store).role_models).toEqual({
        "host-local-schema": { worker: { model: "qwen3:8b", effort: "low", server: "http://127.0.0.1:11434" } },
      });
    } finally {
      registerHostModels("host-local-schema", {});
    }
  });
});
