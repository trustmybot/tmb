// The project's settings in `.tmb/config.toml` (CONFIG.md, "Project settings live in a config file";
// trustmybot/tmb#305): the file is the value in force, each write through tmb also records a setting
// change as history, an existing record's settings move into the file once, and a file that does not
// parse is refused.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, type Store } from "../../../../src/engine/record/index.ts";
import { CONFIG_FILE_HEADER, configFilePath, openProjectStore, readProjectSettings, readSettings, SETTING_NAMES, SettingError, type Settings, writeSetting } from "../../../../src/engine/workspace/index.ts";
import { emitToml, type TomlTable } from "../../../../src/engine/workspace/toml.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };

let projectDir: string;
let tmbDir: string;
let store: Store;

beforeEach(() => {
  projectDir = mkdtempSync(path.join(tmpdir(), "tmb-config-file-"));
  tmbDir = path.join(projectDir, ".tmb");
  const opened = openProjectStore(projectDir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(projectDir, { recursive: true, force: true });
});

const configText = (): string => readFileSync(configFilePath(tmbDir), "utf8");

describe("the file is the value in force", () => {
  test("sits beside the record, as config.toml in the store's folder", () => {
    expect(store.folder).toBe(tmbDir);
    writeSetting(store, HUMAN, "base_branch", "main");
    expect(existsSync(path.join(tmbDir, "config.toml"))).toBe(true);
  });

  test("a value in the file is read, though the record holds another", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: '"main"', newValue: '"develop"' });
    expect(readSettings(store).base_branch).toBe("main");
  });

  test("a hand edit to the file is read, and a key the file leaves out is null", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\nchecks = ["make test"]\n`);
    const settings = readSettings(store);
    expect(settings.checks).toEqual(["make test"]);
    expect(settings.base_branch).toBeNull();
  });

  test("with no file and no settings in the record, every key is null and no file is made", () => {
    expect(SETTING_NAMES.every((name) => readSettings(store)[name] === null)).toBe(true);
    expect(existsSync(configFilePath(tmbDir))).toBe(false);
  });

  test("a reader with no store reads the base branch and checks while the record cannot be opened", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    store.close();
    writeFileSync(path.join(tmbDir, "trajectory.db"), "not a database");
    expect(openProjectStore(projectDir, { create: false }).ok).toBe(false);
    const settings = readProjectSettings(projectDir);
    expect(settings.base_branch).toBe("main");
    expect(settings.checks).toEqual(["bun test"]);
  });

  test("the store-free reader of a project with no file reads every key as null", () => {
    expect(readProjectSettings(projectDir).base_branch).toBeNull();
  });
});

describe("writes go through tmb", () => {
  test("a write updates the file and records the change, with who, from, to and how", () => {
    expect(writeSetting(store, HUMAN, "review_mode", "agile", "onboard")).toBe(true);
    expect(writeSetting(store, HUMAN, "review_mode", "truest", "planner")).toBe(true);
    expect(configText()).toContain('review_mode = "truest"');
    const changes = store.listSettingChanges("review_mode");
    expect(changes.map((change) => [change.oldValue, change.newValue, change.how, change.createdBy.kind])).toEqual([
      [null, '"agile"', "onboard", "human"],
      ['"agile"', '"truest"', "planner", "human"],
    ]);
  });

  test("a value equal to the one in force writes and records nothing", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const before = configText();
    writeFileSync(configFilePath(tmbDir), `${before}# the Human's note\n`);
    expect(writeSetting(store, HUMAN, "base_branch", "main")).toBe(false);
    expect(configText()).toBe(`${before}# the Human's note\n`);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("a refused value writes and records nothing", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const before = configText();
    expect(() => writeSetting(store, HUMAN, "review_mode", "strict")).toThrow(SettingError);
    expect(configText()).toBe(before);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("the file starts with the line on who edits it, then the set keys in SETTING_NAMES order", () => {
    writeSetting(store, HUMAN, "issue_sync", "all");
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
    writeSetting(store, HUMAN, "host", "claude-code");
    expect(configText()).toBe(`${CONFIG_FILE_HEADER}\nhost = "claude-code"\nhost_roles.claude-code = "planner"\nchecks = ["bun test"]\nissue_sync = "all"\n`);
    expect(CONFIG_FILE_HEADER).toMatch(/^# Only the Human edits this file, or an agent with the Human's approval/);
  });

  test("a transaction around writes that rolls back puts the file back with the rows", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const before = configText();
    expect(() =>
      store.transaction(() => {
        writeSetting(store, HUMAN, "base_branch", "release");
        writeSetting(store, HUMAN, "checks", ["bun test"]);
        throw new Error("a later answer is refused");
      }),
    ).toThrow("a later answer is refused");
    expect(configText()).toBe(before);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("a rolled-back first write removes the file it made", () => {
    expect(() =>
      store.transaction(() => {
        writeSetting(store, HUMAN, "base_branch", "main");
        throw new Error("refused");
      }),
    ).toThrow("refused");
    expect(existsSync(configFilePath(tmbDir))).toBe(false);
  });

  test("the write leaves no temp file behind", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "base_branch", "develop");
    expect(readdirSync(tmbDir).filter((name) => name.startsWith("config.toml"))).toEqual(["config.toml"]);
  });
});

describe("an existing project's settings move into the file once", () => {
  test("the first read writes the file from the newest rows and records nothing", () => {
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: '"main"' });
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: '"main"', newValue: '"develop"' });
    store.recordSettingChange(HUMAN, { key: "repos", oldValue: null, newValue: JSON.stringify({ "apps/web": { base_branch: "main", checks: ["bun test"] } }) });
    expect(existsSync(configFilePath(tmbDir))).toBe(false);

    const settings = readSettings(store);
    expect(settings.base_branch).toBe("develop");
    expect(settings.repos).toEqual({ "apps/web": { base_branch: "main", checks: ["bun test"] } });
    expect(configText()).toBe(`${CONFIG_FILE_HEADER}\nbase_branch = "develop"\nrepos."apps/web".base_branch = "main"\nrepos."apps/web".checks = ["bun test"]\n`);
    expect(store.listSettingChanges()).toHaveLength(3);
  });

  test("after that, the rows are never read", () => {
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: '"main"' });
    readSettings(store);
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: '"main"', newValue: '"develop"' });
    expect(readSettings(store).base_branch).toBe("main");
  });
});

describe("a file that does not parse", () => {
  test("is refused, naming the file and the line, with no fallback to the record", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\nbase_branch = "main"\nchecks = = ["x"]\n`);
    let refused: unknown;
    try {
      readSettings(store);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(SettingError);
    expect((refused as Error).message).toContain(configFilePath(tmbDir));
    expect((refused as Error).message).toContain("line 3");
    expect(() => readProjectSettings(projectDir)).toThrow(/config\.toml does not parse as TOML at line 3/);
    expect(() => writeSetting(store, HUMAN, "base_branch", "develop")).toThrow(SettingError);
  });

  test("a later fix to the file is read again", () => {
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), "base_branch = \n");
    expect(() => readSettings(store)).toThrow(/line 1/);
    writeFileSync(configFilePath(tmbDir), 'base_branch = "main"\n');
    expect(readSettings(store).base_branch).toBe("main");
  });
});

describe("TOML", () => {
  const roundTrip = (table: TomlTable): unknown => Bun.TOML.parse(emitToml(table));

  test("every shape tmb's settings take round-trips through the emitter and Bun's parser", () => {
    const settings: Settings = {
      host: "claude-code",
      host_roles: { "claude-code": "planner", "other host": "reviewer" },
      base_branch: "release/1.0",
      review_mode: "truest",
      checks: ["bun run lint", 'echo "quoted" \\ back', "tab\there", "line\nbreak", "ünïcode", "del\x7f", ""],
      shared_folders: [],
      graph_resolution: "type-based",
      repos: {
        "apps/web": { base_branch: "main", checks: ["bun test"], shared_folders: ["node_modules"], review_mode: "agile", graph_resolution: "name-based" },
        api: { exempt: true },
        "docs folder": { git: false },
        "empty.policy": {},
      },
      issue_sync: "open",
      role_models: { worker: { model: "opus", effort: "high" }, "my-role": { model: "session" } },
      labels: {
        groups: {
          status: { at_most: 1, labels: { "status/triage": "Not triaged yet." } },
          area: { labels: {} },
          "big-group": { at_most: 12, labels: { "big-group/a.b_c": 'quoted "text" \\ and ünïcode' } },
        },
        mapping: { "Bug Report": "status/triage", "needs/triage": "status/triage" },
      },
    };
    const table = settings as unknown as TomlTable;
    expect(roundTrip(table)).toEqual(table);
    for (const name of SETTING_NAMES) expect(roundTrip({ [name]: table[name]! })).toEqual({ [name]: table[name]! });
  });

  test("empty tables round-trip", () => {
    expect(roundTrip({ host_roles: {}, repos: {}, role_models: {} })).toEqual({ host_roles: {}, repos: {}, role_models: {} });
  });

  test("keys are bare where they can be and quoted where they must be", () => {
    expect(emitToml({ repos: { "apps/web": { exempt: true }, api: { exempt: false } } })).toBe('repos."apps/web".exempt = true\nrepos.api.exempt = false\n');
  });

  test("a shape the settings never take is refused", () => {
    expect(() => emitToml({ n: Number.NaN })).toThrow(/n cannot be written as TOML/);
    expect(() => emitToml({ n: [1, 2] as unknown as string })).toThrow(/n cannot be written as TOML/);
    expect(() => emitToml({ n: null as unknown as string })).toThrow(/n cannot be written as TOML/);
  });

  test("an empty table is an empty file", () => {
    expect(emitToml({})).toBe("");
  });
});
