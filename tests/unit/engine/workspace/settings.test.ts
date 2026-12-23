// The project's settings: the config file holds the value in force, and each write is also a setting change in the record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueRemoteOf, issueSyncOf, prTestsOf, issueSyncOn, readSettings, registerHostModels, SettingError, settingLines, themeOf, validateSetting, writeSetting } from "../../../../src/engine/index.ts";
import { chooseBranchingStrategy, noBranchingStrategy, presetOf, branchingStrategyChosenVia, reviewModeOf, type Settings, WORKFLOW_PRESETS, writeRepos } from "../../../../src/engine/workspace/index.ts";
import { type Actor, openStore, type Store } from "../../../../src/engine/record/index.ts";
import { HandlerError, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { configFilePath, SETTING_NAMES } from "../../../../src/engine/workspace/index.ts";
import { copyEmptyRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-settings-"));
  copyEmptyRecord(path.join(dir, "tmb.db"));
  const opened = openStore(path.join(dir, "tmb.db"), { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("settings in the record", () => {
  test("start unset", () => {
    expect(readSettings(store)).toEqual({ account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: null, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null });
  });

  test("each set is one setting change by the actor, and the current value is the newest", () => {
    expect(writeSetting(store, HUMAN, "base_branch", "main")).toBe(true);
    expect(writeSetting(store, HUMAN, "checks", ["bun run lint", "bun test"])).toBe(true);
    expect(writeSetting(store, HUMAN, "base_branch", "develop")).toBe(true);

    expect(readSettings(store)).toEqual({ account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: null, base_branch: "develop", branching_strategy: null, checks: ["bun run lint", "bun test"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null });
    const audit = store.listSettingChanges();
    expect(audit).toHaveLength(3);
    expect(audit.every((entry) => entry.createdBy.kind === "human")).toBe(true);
    expect(audit.map((entry) => entry.newValue)).toEqual(['"main"', '["bun run lint","bun test"]', '"develop"']);
  });

  test("a value equal to the current one records nothing", () => {
    writeSetting(store, HUMAN, "host_roles", { ["host-a"]: "planner" });
    writeSetting(store, HUMAN, "checks", ["pytest"]);
    expect(writeSetting(store, HUMAN, "host_roles", { ["host-a"]: "planner" })).toBe(false);
    expect(writeSetting(store, HUMAN, "host_roles", { ["  host-a  "]: "planner" })).toBe(false);
    expect(writeSetting(store, HUMAN, "checks", ["pytest"])).toBe(false);
    expect(store.listSettingChanges()).toHaveLength(2);
  });

  test("an empty list of checks is a value, set back to after a non-empty one", () => {
    writeSetting(store, HUMAN, "checks", ["pytest"]);
    expect(writeSetting(store, HUMAN, "checks", [])).toBe(true);
    expect(readSettings(store).checks).toEqual([]);
  });

  test("the store keeps them across a rebuild of the projections", () => {
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    store.rebuildProjections();
    expect(readSettings(store).branching_strategy).toBe("feature-branch");
  });
});

describe("the config file and the record's setting rows", () => {
  const openSecond = (): Store => {
    const opened = openStore(path.join(dir, "tmb.db"), { create: false });
    if (!opened.ok) throw opened.error;
    return opened.store;
  };

  test("two writers of different settings on two connections both land in the file, though both were about to read before either wrote", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const other = openSecond();
    try {
      // The other connection's whole write lands in the window between this write's start and its
      // read; before the fix, this write read before that window and wrote over the other's value.
      const transaction = store.transaction.bind(store);
      let interleaved = false;
      store.transaction = <T>(work: () => T): T => {
        if (!interleaved) {
          interleaved = true;
          writeSetting(other, HUMAN, "checks", ["bun test"]);
        }
        return transaction(work);
      };
      const before = readSettings(store);
      expect(before.checks).toBeNull();
      writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" });
      expect(interleaved).toBe(true);
    } finally {
      other.close();
    }
    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).toContain('checks = ["bun test"]');
    expect(text).toContain('claude-code = "planner"');
    expect(text).not.toContain('host = ');
    expect(readSettings(store)).toMatchObject({ base_branch: "main", checks: ["bun test"], host_roles: { "claude-code": "planner" } });
  });

  test("once the file was written, deleting it makes every read return defaults and write no file", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    store.recordSettingChange(HUMAN, { key: "checks", oldValue: null, newValue: JSON.stringify(["bun test"]) });
    rmSync(configFilePath(dir));
    expect(readSettings(store)).toEqual(NO_SETTINGS_FOR_SYNC);
    expect(existsSync(configFilePath(dir))).toBe(false);
    // Another connection, as a later command opens the record, reads defaults too.
    const other = openSecond();
    try {
      expect(readSettings(other)).toEqual(NO_SETTINGS_FOR_SYNC);
    } finally {
      other.close();
    }
    expect(existsSync(configFilePath(dir))).toBe(false);
    // The next write starts from the defaults, not from the old rows.
    writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" });
    expect(readSettings(store)).toEqual({ ...NO_SETTINGS_FOR_SYNC, host_roles: { "claude-code": "planner" } });
  });

  test("a record that never had the file reads its rows and writes no file; its first write writes the rows' values plus the new one", () => {
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: JSON.stringify("develop") });
    store.recordSettingChange(HUMAN, { key: "checks", oldValue: null, newValue: JSON.stringify(["bun test"]) });
    expect(readSettings(store)).toMatchObject({ base_branch: "develop", checks: ["bun test"] });
    expect(existsSync(configFilePath(dir))).toBe(false);
    expect(writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" })).toBe(true);
    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).toContain('base_branch = "develop"');
    expect(text).toContain('checks = ["bun test"]');
    expect(text).toContain('claude-code = "planner"');
    expect(text).not.toContain('host = ');
  });

  test("a read that finds the file and no marker sets the marker and writes no file, so a file deleted later reads and writes as defaults", () => {
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: JSON.stringify("develop") });
    store.recordSettingChange(HUMAN, { key: "checks", oldValue: null, newValue: JSON.stringify(["bun test"]) });
    const text = 'base_branch = "main"\n';
    writeFileSync(configFilePath(dir), text);
    expect(store.configFileWritten()).toBe(false);
    expect(readSettings(store).base_branch).toBe("main");
    expect(store.configFileWritten()).toBe(true);
    expect(readFileSync(configFilePath(dir), "utf8")).toBe(text);
    rmSync(configFilePath(dir));
    expect(writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" })).toBe(true);
    const written = readFileSync(configFilePath(dir), "utf8");
    expect(written).not.toContain("develop");
    expect(written).not.toContain("bun test");
    expect(readSettings(store)).toEqual({ ...NO_SETTINGS_FOR_SYNC, host_roles: { "claude-code": "planner" } });
  });

  test("a read whose marker write fails, as on a busy record, still returns the file's settings and leaves the marker for later", () => {
    writeFileSync(configFilePath(dir), 'base_branch = "main"\n');
    const mark = store.markConfigFileWritten.bind(store);
    store.markConfigFileWritten = () => {
      throw new Error("database is locked");
    };
    expect(readSettings(store).base_branch).toBe("main");
    expect(store.configFileWritten()).toBe(false);
    store.markConfigFileWritten = mark;
    readSettings(store);
    expect(store.configFileWritten()).toBe(true);
  });

  test("a write that rolls back leaves the record as never having had the file", () => {
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: JSON.stringify("develop") });
    expect(() =>
      store.transaction(() => {
        writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" });
        throw new Error("undo");
      }),
    ).toThrow("undo");
    expect(existsSync(configFilePath(dir))).toBe(false);
    expect(readSettings(store).base_branch).toBe("develop");
  });
});

describe("validation", () => {
  test("takes each built preset, and refuses a strategy that does not exist, recording nothing for it", () => {
    expect(writeSetting(store, HUMAN, "branching_strategy", "github-flow")).toBe(true);
    expect(readSettings(store).branching_strategy).toBe("github-flow");
    expect(writeSetting(store, HUMAN, "branching_strategy", "trunk-based")).toBe(true);
    expect(() => writeSetting(store, HUMAN, "branching_strategy", "strict")).toThrow(new SettingError('branching strategy must be feature-branch, github-flow, trunk-based, got "strict"'));
    expect(store.listSettingChanges()).toHaveLength(2);
  });

  test("refuses a preset not built yet, naming its nearest built one and the axis tmb does not build", () => {
    expect(() => validateSetting("branching_strategy", "gitflow")).toThrow(
      "the branching strategy gitflow (GitFlow) is not built yet: tmb does not build its release branches (release-and-hotfix); its nearest built one is feature-branch (Feature branch), so set branching_strategy to feature-branch",
    );
    expect(() => validateSetting("branching_strategy", "stacked")).toThrow(/when its pull request opens \(stacked\); its nearest built one is github-flow/);
    expect(() => validateSetting("branching_strategy", "gitlab-flow")).toThrow(/its base branches \(environments\) or release branches \(promotion\); its nearest built one is feature-branch/);
    expect(() => validateSetting("repos", { web: { base_branch: "main", branching_strategy: "forking" } })).toThrow(/its base branches \(upstream\); its nearest built one is feature-branch/);
  });

  test("refuses the old values as a branching strategy, naming the new ones", () => {
    expect(() => validateSetting("branching_strategy", "agile")).toThrow("review_mode is now branching_strategy, a preset's id: agile is feature-branch and truest is github-flow");
  });

  test("refuses an empty base branch, and trims the text it keeps", () => {
    expect(() => validateSetting("base_branch", "  ")).toThrow(SettingError);
    expect(() => validateSetting("base_branch", 3)).toThrow(SettingError);
    expect(validateSetting("base_branch", " main ")).toBe("main");
  });

  test("refuses checks that are not a list of non-empty commands", () => {
    expect(() => validateSetting("checks", "bun test")).toThrow(/checks must be a list/);
    expect(() => validateSetting("checks", ["bun test", " "])).toThrow(/each check must be a non-empty text/);
    expect(() => validateSetting("checks", [1])).toThrow(SettingError);
    expect(validateSetting("checks", [" bun test "])).toEqual(["bun test"]);
  });

  test("stores each host's role models as given, a role with a model alone, and a host's models apart from another's", () => {
    const models = { "host-a": { worker: { model: "Model-X", effort: "Mid" }, reviewer: { model: "model-y" } }, "host-b": { worker: { model: "model-z" } } };
    expect(writeSetting(store, HUMAN, "role_models", models)).toBe(true);
    expect(readSettings(store).role_models).toEqual(models);
    expect(writeSetting(store, HUMAN, "role_models", { "host-b": { worker: { model: "model-z" } }, "host-a": { reviewer: { model: "model-y" }, worker: { effort: "Mid", model: "Model-X" } } })).toBe(false);
    expect(writeSetting(store, HUMAN, "role_models", {})).toBe(true);
    expect(readSettings(store).role_models).toEqual({});
  });

  test("refuses role models of the wrong shape, recording nothing", () => {
    expect(() => validateSetting("role_models", [])).toThrow(/role models must map each host/);
    expect(() => validateSetting("role_models", { "Host A": {} })).toThrow(/a host is named in lowercase/);
    expect(() => validateSetting("role_models", { "host-a": "m" })).toThrow(/models of host-a must map each role/);
    expect(() => validateSetting("role_models", { "host-a": { Worker: { model: "m" } } })).toThrow(/a role is named in lowercase/);
    expect(() => validateSetting("role_models", { "host-a": { worker: "m" } })).toThrow(/must be an object with model and effort/);
    expect(() => validateSetting("role_models", { "host-a": { worker: { model: "m", speed: "fast" } } })).toThrow(/takes model and effort, not speed/);
    expect(() => validateSetting("role_models", { "host-a": { worker: { model: " " } } })).toThrow(SettingError);
    expect(() => validateSetting("role_models", { "host-a": { worker: { effort: "mid" } } })).toThrow(SettingError);
    expect(() => validateSetting("role_models", { "host-a": { worker: { model: "m", effort: "" } } })).toThrow(SettingError);
    expect(store.listSettingChanges()).toHaveLength(0);
  });

  test("refuses a model a host that lists its models does not know, naming the key, and keeps the session word and an unlisted host's names", () => {
    registerHostModels("host-listed", { knownModels: ["full-model-1"] });
    try {
      expect(validateSetting("role_models", { "host-listed": { worker: { model: "full-model-1", effort: "low" }, reviewer: { model: "Session" } }, "host-other": { worker: { model: "anything" } } })).toEqual({
        "host-listed": { reviewer: { model: "session" }, worker: { model: "full-model-1", effort: "low" } },
        "host-other": { worker: { model: "anything" } },
      });
      let refused: SettingError | null = null;
      try {
        validateSetting("role_models", { "host-listed": { worker: { model: "alias" } } });
      } catch (error) {
        refused = error as SettingError;
      }
      expect(refused?.message).toMatch(/host-listed does not know the model "alias" for the role worker; it knows full-model-1/);
      expect(refused?.keyPath).toEqual(["role_models", "host-listed", "worker", "model"]);
      expect(() => writeSetting(store, HUMAN, "role_models", { "host-listed": { worker: { model: "alias" } } })).toThrow(/does not know the model/);
      expect(store.listSettingChanges()).toHaveLength(0);
    } finally {
      registerHostModels("host-listed", {});
    }
  });

  test("takes a model for the worker, the reviewer and a role the project created, not the planner, the Human or an unknown role", () => {
    expect(() => writeSetting(store, HUMAN, "role_models", { "host-a": { planner: { model: "m" } } })).toThrow(/not planner/);
    expect(() => writeSetting(store, HUMAN, "role_models", { "host-a": { human: { model: "m" } } })).toThrow(/not human/);
    expect(() => writeSetting(store, HUMAN, "role_models", { "host-b": { designer: { model: "m" } } })).toThrow(/not designer/);
    expect(store.listSettingChanges()).toHaveLength(0);
    store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    expect(writeSetting(store, HUMAN, "role_models", { "host-a": { designer: { model: "m" }, worker: { model: "m", effort: "e" } } })).toBe(true);
  });

  test("drops a stored pair of a role that no longer exists, and still refuses one the caller names", () => {
    store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    writeSetting(store, HUMAN, "role_models", { "host-a": { designer: { model: "m1" } } });
    // A role deleted before team_role_delete took its pair away leaves the pair stored.
    store.deleteRole(HUMAN, store.listRoles().find((role) => role.name === "designer")!.id);
    expect(writeSetting(store, HUMAN, "role_models", { "host-a": { designer: { model: "m1" }, worker: { model: "m2" } } })).toBe(true);
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "m2" } } });
    // A pair for the deleted role that is not the stored one is the caller's, so it is refused.
    expect(() => writeSetting(store, HUMAN, "role_models", { "host-a": { designer: { model: "m3" }, worker: { model: "m2" } } })).toThrow(/not designer/);
    expect(() => writeSetting(store, HUMAN, "role_models", { "host-a": { painter: { model: "m1" } } })).toThrow(/not painter/);
    expect(readSettings(store).role_models).toEqual({ "host-a": { worker: { model: "m2" } } });
  });

  test("refuses host, retired as a setting, like any unknown setting", () => {
    expect(() => validateSetting("host" as never, "claude-code")).toThrow(/unknown setting "host"; the settings are host_roles, /);
    expect(SETTING_NAMES as readonly string[]).not.toContain("host");
  });

  test("refuses an unknown setting", () => {
    expect(() => validateSetting("colour" as never, "red")).toThrow(/unknown setting "colour"/);
  });
});

describe("settingLines", () => {
  test("shows one line per setting, quoting each check and naming what is unset", () => {
    expect(settingLines({ account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: { "host-a": "planner", "host-b": "reviewer" }, base_branch: "main", branching_strategy: "feature-branch", checks: ["bun run lint", "go test ./..."], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null })).toEqual([
        "host roles: host-a planner, host-b reviewer",
      "base branch: main",
      "branching strategy: Feature branch (feature-branch)",
      'checks: "bun run lint", "go test ./..."',
      "shared folders: (not set)",
      "graph resolution: (not set)",
      "issue sync: open (not set)",
      "role models: each role on its own default (not set)",
      "labels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)",
      "account: (not set; every issue is the user's)",
      "issue remote: origin (not set)",
      "pull request merger: human (not set)",
      "pull request tests: (not set; a pass or a waiver runs no tests)",
      "tmb files: private (not set)",
      "dashboard: each Theme setting on its default (not set)",
    ]);
    const none = { account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: null, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, labels: null, types: null, fields: null, required: null } as const;
    expect(settingLines({ ...none, role_models: { "host-a": { worker: { model: "m", effort: "e" }, reviewer: { model: "n" } }, "host-b": { worker: { model: "o" } }, "host-c": {} } }).at(-8)).toBe("role models: host-a: worker m:e, reviewer n; host-b: worker o");
    expect(settingLines({ ...none, role_models: {} }).at(-8)).toBe("role models: each role on its own default");
    expect(settingLines({ account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: null, base_branch: null, branching_strategy: null, checks: [], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null })).toEqual([
      "host roles: (not set)",
      "base branch: (not set)",
      "branching strategy: (not set)",
      "checks: (none)",
      "shared folders: (not set)",
      "graph resolution: (not set)",
      "issue sync: open (not set)",
      "role models: each role on its own default (not set)",
      "labels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)",
      "account: (not set; every issue is the user's)",
      "issue remote: origin (not set)",
      "pull request merger: human (not set)",
      "pull request tests: (not set; a pass or a waiver runs no tests)",
      "tmb files: private (not set)",
      "dashboard: each Theme setting on its default (not set)",
    ]);
  });
});

describe("pr_merger (trustmybot/tmb#570)", () => {
  test("takes human or planner, refuses anything else naming the value, and shows the default when unset", () => {
    expect(validateSetting("pr_merger", "human")).toBe("human");
    expect(validateSetting("pr_merger", "planner")).toBe("planner");
    expect(() => validateSetting("pr_merger", "reviewer")).toThrow('pr_merger must be human or planner, got "reviewer"');
    const none = { account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: null, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;
    expect(settingLines(none)).toContain("pull request merger: human (not set)");
    expect(settingLines({ ...none, pr_merger: "planner" })).toContain("pull request merger: planner");
  });
});

describe("dashboard", () => {
  test("takes the Theme settings' own keys and values, any left out, and refuses the rest in words", () => {
    expect(validateSetting("dashboard", {})).toEqual({});
    const allowed = {
      color_mode: ["auto", "light", "dark"],
      background: ["static", "rain", "aurora", "stars"],
      font: ["jetbrains-mono", "geist", "system"],
      docks: ["hide", "shown"],
    };
    for (const [name, values] of Object.entries(allowed)) {
      for (const value of values) expect(validateSetting("dashboard", { [name]: value })).toEqual({ [name]: value });
      expect(() => validateSetting("dashboard", { [name]: "other" })).toThrow(`dashboard's ${name} must be`);
    }
    for (const bad of [null, "dark", ["dark"]]) expect(() => validateSetting("dashboard", bad)).toThrow("dashboard must be a table of color_mode, background, font and docks");
    expect(() => validateSetting("dashboard", { toString: "x" })).toThrow("dashboard takes color_mode, background, font and docks, not toString");
    expect(() => validateSetting("dashboard", { docks: 1 })).toThrow("dashboard's docks must be hide or shown, got 1");
  });

  test("a key left out reads as its default, and the line shows those set", () => {
    const defaults = { color_mode: "auto", background: "static", font: "jetbrains-mono", docks: "hide" } as const;
    expect(themeOf(readSettings(store))).toEqual(defaults);
    expect(settingLines(readSettings(store))).toContain("dashboard: each Theme setting on its default (not set)");
    writeSetting(store, HUMAN, "dashboard", { font: "system", color_mode: "dark" });
    expect(themeOf(readSettings(store))).toEqual({ ...defaults, color_mode: "dark", font: "system" });
    expect(settingLines(readSettings(store))).toContain("dashboard: color_mode dark, font system");
  });
});

describe("account and issue remote (trustmybot/tmb#411)", () => {
  test("account takes a GitHub login and refuses anything else, naming the value and the shape", () => {
    for (const login of ["octo", "octo-cat", "A1", "a".repeat(39)]) expect(validateSetting("account", login)).toBe(login);
    for (const bad of ["-octo", "octo_cat", "", "a".repeat(40), "octo cat", 7]) {
      expect(() => validateSetting("account", bad)).toThrow(`account must be a GitHub login`);
      expect(() => validateSetting("account", bad)).toThrow(JSON.stringify(bad));
    }
  });

  test("issue remote takes a remote's name or an owner/name, and refuses anything else, naming the value and the shape", () => {
    for (const value of ["upstream", "my.remote_1", "octo/shop", "octo-org/shop.js"]) expect(validateSetting("issue_remote", value)).toBe(value);
    for (const bad of ["a/b/c", "/shop", "octo/", "up stream", "", "octo:shop", null]) {
      expect(() => validateSetting("issue_remote", bad)).toThrow("issue remote must be a git remote's name, such as upstream, or an owner/name");
      expect(() => validateSetting("issue_remote", bad)).toThrow(JSON.stringify(bad));
    }
  });

  test("both start unset, are stored, and the lines show them", () => {
    expect(readSettings(store)).toMatchObject({ account: null, pr_merger: null, pr_tests: null, issue_remote: null });
    writeSetting(store, HUMAN, "account", "octo-cat");
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    expect(readSettings(store)).toMatchObject({ account: "octo-cat", issue_remote: "upstream" });
    const lines = settingLines(readSettings(store));
    expect(lines).toContain("account: octo-cat");
    expect(lines).toContain("issue remote: upstream");
  });

  test("a repo's policy takes its own issue remote, and refuses a bad one at its key", () => {
    expect(validateSetting("repos", { web: { base_branch: "main", issue_remote: "octo/shop" } })).toEqual({ web: { base_branch: "main", issue_remote: "octo/shop" } });
    let caught: unknown;
    try {
      validateSetting("repos", { web: { base_branch: "main", issue_remote: "a/b/c" } });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SettingError);
    expect((caught as SettingError).keyPath).toEqual(["repos", "web", "issue_remote"]);
    expect((caught as SettingError).message).toContain('"a/b/c"');
    expect(settingLines({ ...NO_SETTINGS_FOR_SYNC, repos: { web: { base_branch: "main", issue_remote: "upstream" } } })).toContain("repos: web on main, issues from upstream");
  });

  test("per-repo pr_tests: a repo's policy takes pr_tests, checked as the project-wide one is, refused at the repo's key", () => {
    const tests = { command: "bun test --reporter=junit", report: "out/report.xml" };
    expect(validateSetting("repos", { web: { base_branch: "main", pr_tests: tests } })).toEqual({ web: { base_branch: "main", pr_tests: tests } });
    for (const [given, keyPath, says] of [
      [{ command: "bun test" }, ["repos", "web", "pr_tests", "report"], "the repo web's pr_tests' report must be a non-empty text"],
      [{ ...tests, format: "junit" }, ["repos", "web", "pr_tests", "format"], "the repo web's pr_tests takes command and report, not format"],
      [{ ...tests, report: "../out.xml" }, ["repos", "web", "pr_tests", "report"], "relative to the checkout and inside it"],
      [{ ...tests, report: "/tmp/out.xml" }, ["repos", "web", "pr_tests", "report"], "relative to the checkout and inside it"],
      [{ ...tests, command: " " }, ["repos", "web", "pr_tests", "command"], "the repo web's pr_tests' command must be a non-empty text"],
      ["bun test", ["repos", "web", "pr_tests"], "the repo web's pr_tests must be a table of command and report"],
    ] as const) {
      let caught: unknown;
      try {
        validateSetting("repos", { web: { base_branch: "main", pr_tests: given } });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SettingError);
      expect((caught as SettingError).keyPath).toEqual(keyPath);
      expect((caught as SettingError).message).toContain(says);
    }
    // The project-wide key's refusals are as before.
    expect(() => validateSetting("pr_tests", { command: "bun test" })).toThrow("pr_tests' report must be a non-empty text");
    expect(settingLines({ ...NO_SETTINGS_FOR_SYNC, repos: { web: { base_branch: "main", pr_tests: tests } } })).toContain('repos: web on main, pull request tests "bun test --reporter=junit", report out/report.xml');
  });

  test("per-repo pr_tests: a repo's own wins, a repo with none uses the project-wide one, and with neither set it is null", () => {
    const own = { command: "bun run test:web", report: "web.xml" };
    const projectWide = { command: "bun test", report: "all.xml" };
    const repos = { web: { base_branch: "main", pr_tests: own }, api: { base_branch: "main" } };
    expect(prTestsOf({ ...NO_SETTINGS_FOR_SYNC, pr_tests: projectWide, repos }, "web")).toEqual(own);
    expect(prTestsOf({ ...NO_SETTINGS_FOR_SYNC, pr_tests: projectWide, repos }, "api")).toEqual(projectWide);
    expect(prTestsOf({ ...NO_SETTINGS_FOR_SYNC, pr_tests: projectWide }, null)).toEqual(projectWide);
    expect(prTestsOf({ ...NO_SETTINGS_FOR_SYNC, repos }, "api")).toBeNull();
    expect(prTestsOf(NO_SETTINGS_FOR_SYNC, null)).toBeNull();
  });

  test("a repo's own issue remote wins over the workspace's, a repo with none follows the workspace's, and none at all means origin", () => {
    const repos = { web: { base_branch: "main", issue_remote: "octo/shop" }, api: { base_branch: "main" } };
    const both = { ...NO_SETTINGS_FOR_SYNC, issue_remote: "upstream", repos };
    expect(issueRemoteOf(both, "web")).toBe("octo/shop");
    expect(issueRemoteOf(both, "api")).toBe("upstream");
    expect(issueRemoteOf(both, null)).toBe("upstream");
    const reposOnly = { ...NO_SETTINGS_FOR_SYNC, repos };
    expect(issueRemoteOf(reposOnly, "web")).toBe("octo/shop");
    expect(issueRemoteOf(reposOnly, "api")).toBeNull();
    expect(issueRemoteOf(NO_SETTINGS_FOR_SYNC, null)).toBeNull();
  });
});

describe("issue sync", () => {
  test("is open, all or off, and open while unset", () => {
    for (const mode of ["open", "all", "off"] as const) expect(validateSetting("issue_sync", mode)).toBe(mode);
    expect(() => validateSetting("issue_sync", "sometimes")).toThrow(SettingError);
    expect(() => validateSetting("issue_sync", "on")).toThrow(SettingError);
    expect(issueSyncOf({ ...NO_SETTINGS_FOR_SYNC, issue_sync: null })).toBe("open");
    expect(issueSyncOn({ ...NO_SETTINGS_FOR_SYNC, issue_sync: null })).toBe(true);
    expect(issueSyncOn({ ...NO_SETTINGS_FOR_SYNC, issue_sync: "off" })).toBe(false);
  });

  test("a record that says on reads as all, which is what on did, and the file its first write makes takes all", () => {
    store.recordSettingChange(HUMAN, { key: "issue_sync", oldValue: null, newValue: JSON.stringify("on"), how: null });
    expect(readSettings(store).issue_sync).toBe("all");
    writeSetting(store, HUMAN, "base_branch", "main");
    expect(readFileSync(configFilePath(dir), "utf8")).toContain('issue_sync = "all"');
    writeSetting(store, HUMAN, "issue_sync", "open");
    expect(readSettings(store).issue_sync).toBe("open");
  });

  test("a config file that says on reads as all", () => {
    writeFileSync(configFilePath(dir), 'issue_sync = "on"\n');
    expect(readSettings(store).issue_sync).toBe("all");
  });
});

const NO_SETTINGS_FOR_SYNC = { account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: null, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;

describe("shared folders (trustmybot/tmb#286)", () => {
  test("are folders inside the repo, cleaned and named once", () => {
    expect(validateSetting("shared_folders", ["node_modules/", "./apps/web/.venv", "node_modules", "a\\b"])).toEqual(["node_modules", "apps/web/.venv", "a/b"]);
    expect(validateSetting("shared_folders", [])).toEqual([]);
  });

  test("refuse a path outside the repo, git's own folder, or a value that is no list", () => {
    for (const bad of [["../up"], ["/abs"], ["a/../b"], [".git"], [" "], "node_modules"]) {
      expect(() => validateSetting("shared_folders", bad)).toThrow(SettingError);
    }
  });

  test("a repo's policy takes them", () => {
    expect(validateSetting("repos", { web: { base_branch: "main", shared_folders: ["node_modules"] } })).toEqual({ web: { base_branch: "main", shared_folders: ["node_modules"] } });
  });
});

// The resolution strategy's setting was stored as graph_links, with the values built-in and
// language-tool, before the industry's terms. A record written then keeps working.
describe("graph resolution under its old name", () => {
  const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };

  test("a record holding graph_links: built-in reads as graph_resolution: name-based, and the file its first write makes takes the new names", () => {
    store.recordSettingChange(HUMAN, { key: "graph_links", oldValue: null, newValue: '"built-in"' });
    expect(readSettings(store).graph_resolution).toBe("name-based");
    expect(settingLines(readSettings(store))).toContain("graph resolution: name-based");
    // The value in force is already the new name, so saving it again writes and records nothing.
    expect(writeSetting(store, HUMAN, "graph_resolution", "name-based")).toBe(false);
    expect(store.listSettingChanges()).toHaveLength(1);
    writeSetting(store, HUMAN, "base_branch", "main");
    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).toContain('[repo_defaults]\n# name-based | type-based\ngraph_resolution = "name-based"');
    expect(text).not.toContain("graph_links");
  });

  test("language-tool reads as type-based, and a graph_resolution set later wins over the old row", () => {
    store.recordSettingChange(HUMAN, { key: "graph_links", oldValue: null, newValue: '"language-tool"' });
    expect(readSettings(store).graph_resolution).toBe("type-based");
    writeSetting(store, HUMAN, "graph_resolution", "name-based");
    expect(readSettings(store).graph_resolution).toBe("name-based");
  });

  test("a repo's policy holding graph_links reads as graph_resolution, and the file its first write makes takes the new names", () => {
    store.recordSettingChange(HUMAN, { key: "repos", oldValue: null, newValue: JSON.stringify({ web: { base_branch: "main", graph_links: "language-tool" }, api: { base_branch: "main" } }) });
    const repos = readSettings(store).repos!;
    expect(repos).toEqual({ web: { base_branch: "main", graph_resolution: "type-based" }, api: { base_branch: "main" } });

    writeSetting(store, HUMAN, "base_branch", "main");
    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).not.toContain("graph_links");
    expect(text).toContain('[repos.web]\nbase_branch = "main"\ngraph_resolution = "type-based"');
    expect(writeSetting(store, HUMAN, "repos", repos)).toBe(false);
  });

  test("the old values and the old key are refused as new input, naming the new ones", () => {
    expect(validateSetting("graph_resolution", "name-based")).toBe("name-based");
    expect(() => validateSetting("graph_resolution", "built-in")).toThrow("graph resolution must be name-based or type-based");
    expect(() => validateSetting("repos", { web: { base_branch: "main", graph_links: "built-in" } })).toThrow("graph_links is now graph_resolution");
  });

  test("settings_set with graph_links is refused, and the refusal names graph_resolution", () => {
    let refused: unknown;
    try {
      settingsSet(store, PLANNER, { graph_links: "built-in" }, { projectDir: dir });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(HandlerError);
    expect((refused as HandlerError).code).toBe("invalid_input");
    expect((refused as HandlerError).message).toContain("graph_resolution");
    expect(store.listSettingChanges()).toEqual([]);
    expect(settingsSet(store, PLANNER, { graph_resolution: "name-based" }, { projectDir: dir }).changed).toEqual(["graph_resolution"]);
  });
});

// The branching strategy was stored as review_mode, agile or truest, before presets on six axes
// (3_WORKFLOW.md, "Branching strategies"). A config file or record written then keeps working.
describe("the branching strategy under its old name", () => {
  const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };

  test("a config file naming review_mode agile or truest reads as feature-branch or github-flow, workspace and per repo", () => {
    writeFileSync(configFilePath(dir), 'review_mode = "agile"\n');
    expect(readSettings(store).branching_strategy).toBe("feature-branch");
    writeFileSync(configFilePath(dir), 'review_mode = "truest"\n\n[repos.web]\nbase_branch = "main"\nreview_mode = "agile"\n\n[repos.api]\nbase_branch = "main"\nreview_mode = "truest"\n');
    const settings = readSettings(store);
    expect(settings.branching_strategy).toBe("github-flow");
    expect(settings.repos).toEqual({ web: { base_branch: "main", branching_strategy: "feature-branch" }, api: { base_branch: "main", branching_strategy: "github-flow" } });
  });

  test("a config file naming both keys takes branching_strategy", () => {
    writeFileSync(configFilePath(dir), 'review_mode = "agile"\nbranching_strategy = "trunk-based"\n');
    expect(readSettings(store).branching_strategy).toBe("trunk-based");
  });

  test("a config file whose review_mode is no mode is refused at its line, as a branching strategy", () => {
    writeFileSync(configFilePath(dir), 'base_branch = "main"\nreview_mode = "fast"\n');
    expect(() => readSettings(store)).toThrow(/config\.toml:2: branching strategy must be feature-branch, github-flow, trunk-based, got "fast"/);
  });

  test("a record holding review_mode rows reads as branching_strategy, workspace and per repo, and the file its first write makes takes the new names", () => {
    store.recordSettingChange(HUMAN, { key: "review_mode", oldValue: null, newValue: '"truest"', how: "planner" });
    store.recordSettingChange(HUMAN, { key: "repos", oldValue: null, newValue: JSON.stringify({ web: { base_branch: "main", review_mode: "agile" } }) });
    const settings = readSettings(store);
    expect(settings.branching_strategy).toBe("github-flow");
    expect(settings.repos).toEqual({ web: { base_branch: "main", branching_strategy: "feature-branch" } });
    writeSetting(store, HUMAN, "base_branch", "main");
    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).toContain('branching_strategy = "github-flow"');
    expect(text).not.toContain("review_mode");
    expect(writeSetting(store, HUMAN, "branching_strategy", "github-flow")).toBe(false);
  });

  test("a write of review_mode is refused, naming branching_strategy, recording nothing", () => {
    expect(() => writeSetting(store, HUMAN, "review_mode" as never, "agile")).toThrow(/review_mode is now branching_strategy.*set branching_strategy instead/);
    expect(() => validateSetting("repos", { web: { base_branch: "main", review_mode: "agile" } })).toThrow(/not review_mode; review_mode is now branching_strategy/);
    expect(store.listSettingChanges()).toEqual([]);
  });

  test("settings_set with review_mode is refused, and the refusal names branching_strategy", () => {
    let refused: unknown;
    try {
      settingsSet(store, PLANNER, { review_mode: "agile" }, { projectDir: dir });
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(HandlerError);
    expect((refused as HandlerError).code).toBe("invalid_input");
    expect((refused as HandlerError).message).toContain("settings_set does not take review_mode; review_mode is now branching_strategy");
    expect(store.listSettingChanges()).toEqual([]);
  });
});

describe("the preset and the review unit a repo follows", () => {
  const NONE: Settings = { account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, issue_remote: null, host_roles: null, base_branch: null, branching_strategy: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null, types: null, fields: null, required: null };

  test("reviewModeOf is truest when one branch holds a task, agile when it holds an issue or a topic", () => {
    expect(reviewModeOf({ ...NONE, branching_strategy: "feature-branch" }, null)).toBe("agile");
    expect(reviewModeOf({ ...NONE, branching_strategy: "github-flow" }, null)).toBe("truest");
    expect(reviewModeOf({ ...NONE, branching_strategy: "trunk-based" }, null)).toBe("truest");
    expect(reviewModeOf(NONE, null)).toBeNull();
  });

  test("reviewModeOf reads the branchHolds axis, never the preset's id", () => {
    const original = WORKFLOW_PRESETS["feature-branch"].branchHolds;
    const preset = WORKFLOW_PRESETS["feature-branch"] as { branchHolds: string };
    try {
      preset.branchHolds = "task";
      expect(reviewModeOf({ ...NONE, branching_strategy: "feature-branch" }, null)).toBe("truest");
      preset.branchHolds = "issue";
      expect(reviewModeOf({ ...NONE, branching_strategy: "feature-branch" }, null)).toBe("agile");
    } finally {
      preset.branchHolds = original;
    }
  });

  test("presetOf takes the repo's own, else the workspace's", () => {
    const settings: Settings = { ...NONE, branching_strategy: "feature-branch", repos: { web: { base_branch: "main", branching_strategy: "trunk-based" }, api: { base_branch: "main" } } };
    expect(presetOf(settings, "web")!.id).toBe("trunk-based");
    expect(presetOf(settings, "api")!.id).toBe("feature-branch");
    expect(presetOf(settings, null)!.id).toBe("feature-branch");
    expect(reviewModeOf(settings, "web")).toBe("truest");
    expect(reviewModeOf(settings, "api")).toBe("agile");
    expect(presetOf(NONE, "web")).toBeNull();
  });
});

describe("which way the branching strategy was chosen", () => {
  test("a choice is recorded under branching_strategy, workspace and per repo", () => {
    expect(chooseBranchingStrategy(store, HUMAN, "github-flow", "init")).toBe(true);
    expect(store.newestSettingChange("branching_strategy")).toMatchObject({ newValue: '"github-flow"', how: "init" });
    expect(writeRepos(store, HUMAN, { web: { base_branch: "main", branching_strategy: "trunk-based" } }, "planner")).toBe(true);
    expect(store.newestSettingChange("branching_strategy", "web")).toMatchObject({ oldValue: null, newValue: '"trunk-based"', how: "planner" });
  });

  test("reads the newest of branching_strategy and the older review_mode key", () => {
    expect(branchingStrategyChosenVia(store)).toBeNull();
    store.recordSettingChange(HUMAN, { key: "review_mode", oldValue: null, newValue: '"agile"', how: "onboard" });
    expect(branchingStrategyChosenVia(store)).toBe("onboard");
    chooseBranchingStrategy(store, HUMAN, "github-flow", "planner");
    expect(branchingStrategyChosenVia(store)).toBe("planner");
    store.recordSettingChange(HUMAN, { key: "review_mode", oldValue: null, newValue: null, how: "init" });
    expect(branchingStrategyChosenVia(store)).toBe("init");
  });

  test("the refusal while none is set names the scan, settings_set and the config key", () => {
    expect(noBranchingStrategy()).toBe("no branching strategy is set; the planner applies the preset branching_strategy_scan recommends with settings_set, or set branching_strategy in .tmb/config.toml");
  });
});

describe("the tmb_files setting", () => {
  test("a wrong value is refused as pr_merger's is, and the right ones are kept", () => {
    expect(() => validateSetting("tmb_files", "public")).toThrow(new SettingError('tmb_files must be private or shared, got "public"'));
    expect(validateSetting("tmb_files", "shared")).toBe("shared");
    expect(validateSetting("tmb_files", "private")).toBe("private");
  });

  test("config.toml shows the key with its two values above it", () => {
    writeSetting(store, HUMAN, "tmb_files", "shared");
    expect(readFileSync(path.join(dir, "config.toml"), "utf8")).toContain('# private | shared\ntmb_files = "shared"');
  });
});
