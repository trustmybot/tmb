// The project's settings: the config file holds the value in force, and each write is also a setting change in the record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueSyncOf, issueSyncOn, readSettings, SettingError, settingLines, validateSetting, writeSetting } from "../../../../src/engine/index.ts";
import { type Actor, openStore, type Store } from "../../../../src/engine/record/index.ts";
import { HandlerError, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { configFilePath } from "../../../../src/engine/workspace/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-settings-"));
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
    expect(readSettings(store)).toEqual({ host: null, host_roles: null, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
  });

  test("each set is one setting change by the actor, and the current value is the newest", () => {
    expect(writeSetting(store, HUMAN, "base_branch", "main")).toBe(true);
    expect(writeSetting(store, HUMAN, "checks", ["bun run lint", "bun test"])).toBe(true);
    expect(writeSetting(store, HUMAN, "base_branch", "develop")).toBe(true);

    expect(readSettings(store)).toEqual({ host: null, host_roles: null, base_branch: "develop", review_mode: null, checks: ["bun run lint", "bun test"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    const audit = store.listSettingChanges();
    expect(audit).toHaveLength(3);
    expect(audit.every((entry) => entry.createdBy.kind === "human")).toBe(true);
    expect(audit.map((entry) => entry.newValue)).toEqual(['"main"', '["bun run lint","bun test"]', '"develop"']);
  });

  test("a value equal to the current one records nothing", () => {
    writeSetting(store, HUMAN, "host", "host-a");
    writeSetting(store, HUMAN, "checks", ["pytest"]);
    expect(writeSetting(store, HUMAN, "host", "host-a")).toBe(false);
    expect(writeSetting(store, HUMAN, "host", "  host-a  ")).toBe(false);
    expect(writeSetting(store, HUMAN, "checks", ["pytest"])).toBe(false);
    expect(store.listSettingChanges()).toHaveLength(2);
  });

  test("an empty list of checks is a value, set back to after a non-empty one", () => {
    writeSetting(store, HUMAN, "checks", ["pytest"]);
    expect(writeSetting(store, HUMAN, "checks", [])).toBe(true);
    expect(readSettings(store).checks).toEqual([]);
  });

  test("the store keeps them across a rebuild of the projections", () => {
    writeSetting(store, HUMAN, "review_mode", "agile");
    store.rebuildProjections();
    expect(readSettings(store).review_mode).toBe("agile");
  });
});

describe("validation", () => {
  test("takes truest, and refuses a mode that does not exist, recording nothing for it", () => {
    expect(writeSetting(store, HUMAN, "review_mode", "truest")).toBe(true);
    expect(readSettings(store).review_mode).toBe("truest");
    expect(() => writeSetting(store, HUMAN, "review_mode", "strict")).toThrow(new SettingError('review mode must be agile or truest, got "strict"'));
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("refuses an unknown review mode", () => {
    expect(() => validateSetting("review_mode", "fast")).toThrow(/review mode must be agile or truest, got "fast"/);
  });

  test("refuses an empty base branch or host, and trims the text it keeps", () => {
    expect(() => validateSetting("base_branch", "  ")).toThrow(SettingError);
    expect(() => validateSetting("host", "")).toThrow(SettingError);
    expect(() => validateSetting("base_branch", 3)).toThrow(SettingError);
    expect(validateSetting("base_branch", " main ")).toBe("main");
  });

  test("refuses checks that are not a list of non-empty commands", () => {
    expect(() => validateSetting("checks", "bun test")).toThrow(/checks must be a list/);
    expect(() => validateSetting("checks", ["bun test", " "])).toThrow(/each check must be a non-empty text/);
    expect(() => validateSetting("checks", [1])).toThrow(SettingError);
    expect(validateSetting("checks", [" bun test "])).toEqual(["bun test"]);
  });

  test("stores each role's model and effort as given, and a role with a model alone", () => {
    const models = { worker: { model: "Model-X", effort: "Mid" }, reviewer: { model: "model-y" } };
    expect(writeSetting(store, HUMAN, "role_models", models)).toBe(true);
    expect(readSettings(store).role_models).toEqual(models);
    expect(writeSetting(store, HUMAN, "role_models", { reviewer: { model: "model-y" }, worker: { effort: "Mid", model: "Model-X" } })).toBe(false);
    expect(writeSetting(store, HUMAN, "role_models", {})).toBe(true);
    expect(readSettings(store).role_models).toEqual({});
  });

  test("refuses role models of the wrong shape, recording nothing", () => {
    expect(() => validateSetting("role_models", [])).toThrow(/role models must map each role/);
    expect(() => validateSetting("role_models", { Worker: { model: "m" } })).toThrow(/a role is named in lowercase/);
    expect(() => validateSetting("role_models", { worker: "m" })).toThrow(/must be an object with model and effort/);
    expect(() => validateSetting("role_models", { worker: { model: "m", speed: "fast" } })).toThrow(/takes model and effort, not speed/);
    expect(() => validateSetting("role_models", { worker: { model: " " } })).toThrow(SettingError);
    expect(() => validateSetting("role_models", { worker: { effort: "mid" } })).toThrow(SettingError);
    expect(() => validateSetting("role_models", { worker: { model: "m", effort: "" } })).toThrow(SettingError);
    expect(store.listSettingChanges()).toHaveLength(0);
  });

  test("takes a model for the worker, the reviewer and a role the project created, not the planner, the Human or an unknown role", () => {
    expect(() => writeSetting(store, HUMAN, "role_models", { planner: { model: "m" } })).toThrow(/not planner/);
    expect(() => writeSetting(store, HUMAN, "role_models", { human: { model: "m" } })).toThrow(/not human/);
    expect(() => writeSetting(store, HUMAN, "role_models", { designer: { model: "m" } })).toThrow(/not designer/);
    expect(store.listSettingChanges()).toHaveLength(0);
    store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    expect(writeSetting(store, HUMAN, "role_models", { designer: { model: "m" }, worker: { model: "m", effort: "e" } })).toBe(true);
  });

  test("drops a stored pair of a role that no longer exists, and still refuses one the caller names", () => {
    store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    writeSetting(store, HUMAN, "role_models", { designer: { model: "m1" } });
    // A role deleted before team_role_delete took its pair away leaves the pair stored.
    store.deleteRole(HUMAN, store.listRoles().find((role) => role.name === "designer")!.id);
    expect(writeSetting(store, HUMAN, "role_models", { designer: { model: "m1" }, worker: { model: "m2" } })).toBe(true);
    expect(readSettings(store).role_models).toEqual({ worker: { model: "m2" } });
    // A pair for the deleted role that is not the stored one is the caller's, so it is refused.
    expect(() => writeSetting(store, HUMAN, "role_models", { designer: { model: "m3" }, worker: { model: "m2" } })).toThrow(/not designer/);
    expect(() => writeSetting(store, HUMAN, "role_models", { painter: { model: "m1" } })).toThrow(/not painter/);
    expect(readSettings(store).role_models).toEqual({ worker: { model: "m2" } });
  });

  test("refuses an unknown setting", () => {
    expect(() => validateSetting("colour" as never, "red")).toThrow(/unknown setting "colour"/);
  });
});

describe("settingLines", () => {
  test("shows one line per setting, quoting each check and naming what is unset", () => {
    expect(settingLines({ host: "host-a", host_roles: { "host-a": "planner", "host-b": "reviewer" }, base_branch: "main", review_mode: "agile", checks: ["bun run lint", "go test ./..."], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null })).toEqual([
      "host: host-a",
      "host roles: host-a planner, host-b reviewer",
      "base branch: main",
      "review mode: agile",
      'checks: "bun run lint", "go test ./..."',
      "shared folders: (not set)",
      "graph resolution: (not set)",
      "issue sync: open (not set)",
      "role models: each role on its own default (not set)",
      "labels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)",
    ]);
    const none = { host: null, host_roles: null, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, labels: null } as const;
    expect(settingLines({ ...none, role_models: { worker: { model: "m", effort: "e" }, reviewer: { model: "n" } } }).at(-2)).toBe("role models: worker m:e, reviewer n");
    expect(settingLines({ ...none, role_models: {} }).at(-2)).toBe("role models: each role on its own default");
    expect(settingLines({ host: null, host_roles: null, base_branch: null, review_mode: null, checks: [], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null })).toEqual([
      "host: (not set)",
      "host roles: (not set)",
      "base branch: (not set)",
      "review mode: (not set)",
      "checks: (none)",
      "shared folders: (not set)",
      "graph resolution: (not set)",
      "issue sync: open (not set)",
      "role models: each role on its own default (not set)",
      "labels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)",
    ]);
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

  test("a record that says on reads as all, which is what on did, and the file takes all", () => {
    store.recordSettingChange(HUMAN, { key: "issue_sync", oldValue: null, newValue: JSON.stringify("on"), how: null });
    expect(readSettings(store).issue_sync).toBe("all");
    expect(readFileSync(configFilePath(dir), "utf8")).toContain('issue_sync = "all"');
    writeSetting(store, HUMAN, "issue_sync", "open");
    expect(readSettings(store).issue_sync).toBe("open");
  });

  test("a config file that says on reads as all", () => {
    writeFileSync(configFilePath(dir), 'issue_sync = "on"\n');
    expect(readSettings(store).issue_sync).toBe("all");
  });
});

const NO_SETTINGS_FOR_SYNC = { host: null, host_roles: null, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null } as const;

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

  test("a record holding graph_links: built-in reads as graph_resolution: name-based, and the file takes the new names", () => {
    store.recordSettingChange(HUMAN, { key: "graph_links", oldValue: null, newValue: '"built-in"' });
    expect(readSettings(store).graph_resolution).toBe("name-based");
    expect(settingLines(readSettings(store))).toContain("graph resolution: name-based");
    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).toContain('graph_resolution = "name-based"');
    expect(text).not.toContain("graph_links");
    // The value in force is already the new name, so saving it again writes and records nothing.
    expect(writeSetting(store, HUMAN, "graph_resolution", "name-based")).toBe(false);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("language-tool reads as type-based, and a graph_resolution set later wins over the old row", () => {
    store.recordSettingChange(HUMAN, { key: "graph_links", oldValue: null, newValue: '"language-tool"' });
    expect(readSettings(store).graph_resolution).toBe("type-based");
    writeSetting(store, HUMAN, "graph_resolution", "name-based");
    expect(readSettings(store).graph_resolution).toBe("name-based");
  });

  test("a repo's policy holding graph_links reads as graph_resolution, and the next save of repos writes the new names", () => {
    store.recordSettingChange(HUMAN, { key: "repos", oldValue: null, newValue: JSON.stringify({ web: { base_branch: "main", graph_links: "language-tool" }, api: { base_branch: "main" } }) });
    const repos = readSettings(store).repos!;
    expect(repos).toEqual({ web: { base_branch: "main", graph_resolution: "type-based" }, api: { base_branch: "main" } });

    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).not.toContain("graph_links");
    expect(text).toContain('repos.web.graph_resolution = "type-based"');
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
