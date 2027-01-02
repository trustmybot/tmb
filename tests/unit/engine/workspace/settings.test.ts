// The project's settings: the config file holds the value in force, and each write is also a setting change in the record.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueRemoteOf, settingsOf, loginsOf, syncOf, prTestsOf, syncerRuns, syncTakesMore, registerSubscriptionHost, readSettings, roleModelText, SettingError, settingLines, themeOf, unsetSetting, validateSetting, writeSetting } from "../../../../src/engine/index.ts";
import { type Actor, openStore, type Store } from "../../../../src/engine/record/index.ts";
import { HandlerError, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { registerFamilyOrder, registerRoleModelFamily, configFilePath, configFileText, SETTING_NAMES, SYNC_DEFAULTS, SYNC_KINDS, SYNC_PRESETS, syncAnswered, syncPresetOf, type SyncSettings, changedSync } from "../../../../src/engine/workspace/index.ts";
import type { PrTests, SettingValues, TestSuite } from "../../../../src/engine/workspace/setting-types.ts";
import { setHostModelRulesForTest } from "../../../lib/host-model-rules.ts";
import { copyEmptyRecord } from "../../../lib/record.ts";
import { WRITTEN_DEFAULTS } from "../../../lib/values.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
registerFamilyOrder(["haiku", "sonnet", "opus", "fable"]);
registerFamilyOrder(["luna", "sol", "astra"]);

let dir: string;
/** The lines of the config file that set a key of sync. */
const syncKeysSet = (): string[] => readFileSync(configFilePath(dir), "utf8").split("\n").filter((line) => line.startsWith("sync."));
let store: Store;

registerSubscriptionHost("codex");
registerSubscriptionHost("claude-code");
registerSubscriptionHost("antigravity");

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
    expect(readSettings(store)).toEqual(NO_SETTINGS);
  });

  test("each set is one setting change by the actor, and the current value is the newest", () => {
    expect(writeSetting(store, HUMAN, "base_branch", "main")).toBe(true);
    expect(writeSetting(store, HUMAN, "checks", ["bun run lint", "bun test"])).toBe(true);
    expect(writeSetting(store, HUMAN, "base_branch", "develop")).toBe(true);

    expect(readSettings(store)).toEqual({ ...NO_SETTINGS, ...WRITTEN_DEFAULTS, base_branch: "develop", checks: ["bun run lint", "bun test"] });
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

  test("removing one takes it out of the file and records a change with no new value; one not set records nothing", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "types", { Bug: "It is broken." });
    expect(unsetSetting(store, HUMAN, "types")).toBe(true);
    expect(readSettings(store)).toMatchObject({ base_branch: "main", types: null });
    expect(readFileSync(configFilePath(dir), "utf8")).not.toContain("Bug");
    expect(store.listSettingChanges().at(-1)).toMatchObject({ key: "types", createdBy: HUMAN, oldValue: '{"Bug":"It is broken."}', newValue: null });
    expect(unsetSetting(store, HUMAN, "types")).toBe(false);
    expect(store.listSettingChanges()).toHaveLength(3);
  });

  test("a removal rolled back leaves the file as it was", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const before = readFileSync(configFilePath(dir), "utf8");
    expect(() =>
      store.transaction(() => {
        unsetSetting(store, HUMAN, "base_branch");
        throw new Error("undone");
      }),
    ).toThrow("undone");
    expect(readFileSync(configFilePath(dir), "utf8")).toBe(before);
    expect(readSettings(store).base_branch).toBe("main");
  });

  test("an empty list of checks is a value, set back to after a non-empty one", () => {
    writeSetting(store, HUMAN, "checks", ["pytest"]);
    expect(writeSetting(store, HUMAN, "checks", [])).toBe(true);
    expect(readSettings(store).checks).toEqual([]);
  });

  test("the store keeps them across a rebuild of the projections", () => {
    writeSetting(store, HUMAN, "base_branch", "develop");
    store.rebuildProjections();
    expect(readSettings(store).base_branch).toBe("develop");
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
    expect(readSettings(store)).toEqual(NO_SETTINGS);
    expect(existsSync(configFilePath(dir))).toBe(false);
    // Another connection, as a later command opens the record, reads defaults too.
    const other = openSecond();
    try {
      expect(readSettings(other)).toEqual(NO_SETTINGS);
    } finally {
      other.close();
    }
    expect(existsSync(configFilePath(dir))).toBe(false);
    // The next write starts from the defaults, not from the old rows.
    writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" });
    expect(readSettings(store)).toEqual({ ...NO_SETTINGS, ...WRITTEN_DEFAULTS, host_roles: { "claude-code": "planner" } });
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
    expect(readSettings(store)).toEqual({ ...NO_SETTINGS, ...WRITTEN_DEFAULTS, host_roles: { "claude-code": "planner" } });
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
    expect(() => validateSetting("role_models", { "host-a": { worker: { model: "m", speed: "fast" } } })).toThrow(/takes model, effort, server, billing, max_usd, provider, served_by, quantization and range, not speed/);
    expect(() => validateSetting("role_models", { "host-a": { worker: { model: " " } } })).toThrow(SettingError);
    expect(() => validateSetting("role_models", { "host-a": { worker: { effort: "mid" } } })).toThrow(SettingError);
    expect(() => validateSetting("role_models", { "host-a": { worker: { model: "m", effort: "" } } })).toThrow(SettingError);
    expect(store.listSettingChanges()).toHaveLength(0);
  });

  test("stores existing IDs and family preferences independently of the host's recommendations", () => {
    setHostModelRulesForTest("host-listed", { knownModels: ["gpt-6.2-sol"] });
    const models = { "host-listed": { worker: { model: "gpt-6.3-astra", effort: "low" }, reviewer: { model: "session" } }, "host-other": { worker: { model: "opus" } } };
    expect(writeSetting(store, HUMAN, "role_models", models)).toBe(true);
    expect(readSettings(store).role_models).toEqual(models);
  });

  test("keeps a range as given, with the preferred pair at an end, between them or named by its ID", () => {
    registerRoleModelFamily((model) => /^maker-([a-z]+)-\d/.exec(model)?.[1]);
    setHostModelRulesForTest("host-a", { modelVariantEffort: (model) => /-(low|high)$/.exec(model)?.[1] });
    const range = [{ model: "haiku", effort: "medium" }, { model: "fable", effort: "high" }] as const;
    for (const preferred of [range[0]!, range[1]!, { model: "opus" }, { model: "opus", effort: "max" }, { model: "maker-fable-5-high" }]) {
      const models = { "host-a": { worker: { ...preferred, range } } };
      expect(validateSetting("role_models", models)).toEqual(models);
    }
    expect(() => validateSetting("role_models", { "host-a": { worker: { model: "maker-haiku-5-low", range } } })).toThrow(/maker-haiku-5-low at low effort, is outside its range/);
    for (const ends of [[{ model: "opus" }, { model: "opus" }], [{ model: "opus", effort: "high" }, { model: "opus", effort: "high" }]] as const) {
      const models = { "host-a": { worker: { ...ends[0]!, range: ends } } };
      expect(validateSetting("role_models", models)).toEqual(models);
    }
  });

  const [LOW, HIGH] = [{ model: "haiku", effort: "medium" }, { model: "fable", effort: "high" }];
  test.each([
    ["no end", { range: [] }, /range must be a list of exactly two model and effort pairs, the minimum and then the maximum/],
    ["one end", { range: [LOW] }, /exactly two/],
    ["three pairs", { range: [LOW, { model: "opus" }, HIGH] }, /exactly two/],
    ["no list", { range: { minimum: LOW, maximum: HIGH } }, /exactly two/],
    ["an end that is no pair", { range: [LOW, "fable"] }, /range's maximum must be an object with a model and optional effort/],
    ["an end with billing", { range: [LOW, { model: "fable", billing: "api" }] }, /range's maximum must be an object/],
    ["a blank effort", { range: [LOW, { model: "fable", effort: "" }] }, /range's maximum's effort/],
    ["an effort of no known level", { range: [{ model: "haiku", effort: "deep" }, HIGH] }, /range's minimum's effort must be one of none, minimal, low, medium, high, xhigh, max, or left out; got "deep"/],
    ...["opus-5.5", "opus-5-5", "opus-v5", "provider/opus", "provider:opus", "session", "mystery"].map((model) => [`the model ${model}`, { range: [{ model }, HIGH] }, /range's minimum's model must be a family keyword with no version, one of (.*, )?haiku, sonnet, opus, fable(, .*)?; got/] as const),
    ["ends of two vendors", { range: [LOW, { model: "astra" }] }, /must name two models of one vendor; haiku goes with haiku, sonnet, opus, fable, not with astra/],
    ["the minimum above the maximum", { range: [HIGH, LOW] }, /minimum above its maximum, fable:high to haiku:medium; put the lesser first, in the order haiku, sonnet, opus, fable/],
    ["one family with its efforts swapped", { range: [{ model: "opus", effort: "high" }, { model: "opus", effort: "low" }] }, /minimum above its maximum, opus:high to opus:low/],
    ["a preferred model outside", { model: "sonnet", range: [{ model: "opus" }, HIGH] }, /preferred pair, sonnet at high effort, is outside its range, opus to fable:high; change the pair or the range/],
    ["a preferred effort below the minimum's", { model: "haiku", effort: "low", range: [LOW, HIGH] }, /preferred pair, haiku at low effort, is outside/],
    ["a preferred effort above the maximum's", { model: "fable", effort: "max", range: [LOW, HIGH] }, /preferred pair, fable at max effort, is outside/],
    ["a preferred end without the effort it needs", { model: "haiku", effort: undefined, range: [LOW, HIGH] }, /preferred pair, haiku at no set effort, is outside/],
    ["the session's word", { model: "session", effort: undefined, range: [LOW, HIGH] }, /preferred pair, session at no set effort, is outside/],
    ["a local server", { server: "http://127.0.0.1:11434", range: [LOW, HIGH] }, /range cannot be set beside a server: a local server's models have no order; leave one of them out/],
    ["the list of choices it replaced", { choices: [LOW, HIGH] }, /takes model, effort, server, billing, max_usd, provider, served_by, quantization and range, not choices/],
  ] as const)("refuses a range with %s, recording nothing", (_what, settings, says) => {
    setHostModelRulesForTest("host-a", { takesServer: true });
    expect(() => writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "opus", effort: "high", ...settings } } })).toThrow(says);
    expect(store.listSettingChanges()).toHaveLength(0);
  });

  test("takes the API's billing and a limit on a host that takes a key, writes both to the file, and refuses them elsewhere with the reason", () => {
    setHostModelRulesForTest("host-paid", { takesApiKey: true, takesServer: true });
    const models = { "host-paid": { worker: { model: "m", effort: "low", billing: "api" as const, max_usd: 2.5 }, reviewer: { model: "m", billing: "api" as const } } };
    expect(writeSetting(store, HUMAN, "role_models", models)).toBe(true);
    expect(readFileSync(configFilePath(store.folder), "utf8")).toContain('worker = { model = "m", effort = "low", billing = "api", max_usd = 2.5 }');
    expect(readSettings(store).role_models).toEqual(models);
    const refusalOf = (pair: Record<string, unknown>, host = "host-paid"): SettingError => {
      try {
        validateSetting("role_models", { [host]: { worker: { model: "m", ...pair } } });
      } catch (error) {
        return error as SettingError;
      }
      throw new Error(`${JSON.stringify(pair)} was taken`);
    };
    expect(refusalOf({ billing: "api", server: "http://127.0.0.1:11434" }).message).toContain("a local server takes no key");
    expect(refusalOf({ billing: "api", model: "session" }).message).toContain("a session keeps its own billing");
    expect(refusalOf({ billing: "api" }, "host-a").message).toContain("cannot be set on host-a: tmb starts no role there on an API key yet");
    expect(refusalOf({ billing: "subscription" }).message).toContain('must be "api", or left out');
    expect(refusalOf({ max_usd: 2 }).message).toContain('needs billing = "api" beside it');
    for (const max_usd of [0, -1, "5", Number.NaN]) expect(refusalOf({ billing: "api", max_usd })).toMatchObject({ message: expect.stringContaining("must be a positive number"), keyPath: ["role_models", "host-paid", "worker", "max_usd"] });
  });

  test("takes OpenRouter with a full model ID, adds the API's billing, keeps a pin, and refuses what does not go with it where it stands", () => {
    setHostModelRulesForTest("host-paid", { takesApiKey: true, takesServer: true });
    setHostModelRulesForTest("host-unpinned", { takesApiKey: true, noOpenRouterPin: "it cannot send one" });
    const pair = { model: "z-ai/glm-5", provider: "openrouter" as const };
    const pin = { served_by: "coreweave", quantization: "fp8" };
    const models = { "host-paid": { worker: { ...pair, ...pin, max_usd: 2 }, reviewer: { ...pair, billing: "api" as const } } };
    expect(writeSetting(store, HUMAN, "role_models", models)).toBe(true);
    expect(readSettings(store).role_models).toEqual({ "host-paid": { worker: { ...models["host-paid"].worker, billing: "api" }, reviewer: models["host-paid"].reviewer } });
    const refuses = (key: string, why: string, over: Record<string, unknown>, host = "host-paid") => {
      const refusal = (() => {
        try {
          validateSetting("role_models", { [host]: { worker: { ...pair, ...over } } });
        } catch (error) {
          return error as SettingError;
        }
      })();
      expect(refusal).toMatchObject({ message: expect.stringContaining(why), keyPath: ["role_models", host, "worker", key] });
    };
    refuses("provider", 'must be "openrouter", or left out', { provider: "elsewhere" });
    refuses("provider", "cannot be set beside a server", { server: "http://127.0.0.1:11434" });
    refuses("provider", "cannot be set beside a range", { range: [{ model: "haiku" }, { model: "opus" }] });
    refuses("provider", "cannot be set beside the session model", { model: "session" });
    refuses("provider", "cannot be set on host-a: tmb starts no role there on an API key yet", {}, "host-a");
    for (const model of ["opus", "z-ai/", "a/b/c", "z-ai/glm 5"]) refuses("model", "by its own full ID, maker/model", { model });
    refuses("served_by", 'needs provider = "openrouter" beside it', { provider: undefined, served_by: "coreweave" });
    refuses("quantization", "by OpenRouter's own word", { quantization: "fp 8" });
    refuses("served_by", "it cannot send one", pin, "host-unpinned");
    refuses("billing", 'must be "api"', { billing: "subscription" });
  });

  test("accepts a local server on a host that takes one, strips trailing slash, skips knownModels, and refuses bad URLs, session or hosts without takesServer", () => {
    setHostModelRulesForTest("host-local", { knownModels: ["known-1"], takesServer: true });
    setHostModelRulesForTest("host-no-local", { knownModels: ["known-1"] });
    expect(
      validateSetting("role_models", {
        "host-local": {
          worker: { model: "qwen3:8b", effort: "low", server: "http://127.0.0.1:11434/" },
          reviewer: { model: "llama3", server: "https://localhost:8443/v0///" },
        },
      }),
    ).toEqual({
      "host-local": {
        reviewer: { model: "llama3", server: "https://localhost:8443/v0" },
        worker: { model: "qwen3:8b", effort: "low", server: "http://127.0.0.1:11434" },
      },
    });
    expect(roleModelText({ model: "qwen3:8b", effort: "low", server: "http://127.0.0.1:11434" })).toBe("qwen3:8b, low effort at http://127.0.0.1:11434");
    expect(roleModelText({ model: "qwen3:8b", server: "http://127.0.0.1:11434" })).toBe("qwen3:8b at http://127.0.0.1:11434");

    expect(() => validateSetting("role_models", { "host-local": { worker: { model: "qwen3:8b", server: "ftp://127.0.0.1:11434" } } })).toThrow(/must be an http or https address/);
    expect(() => validateSetting("role_models", { "host-local": { worker: { model: "qwen3:8b", server: "not-a-url" } } })).toThrow(/must be an http or https address/);
    expect(() => validateSetting("role_models", { "host-local": { worker: { model: "qwen3:8b", server: "http://user:pass@127.0.0.1:11434" } } })).toThrow(/must not hold a user or password/);
    expect(() => validateSetting("role_models", { "host-local": { worker: { model: "qwen3:8b", server: "http://127.0.0.1:11434?a=1" } } })).toThrow(/no query or hash/);
    expect(() => validateSetting("role_models", { "host-local": { worker: { model: "qwen3:8b", server: "http://127.0.0.1:11434?" } } })).toThrow(/no query or hash/);
    expect(() => validateSetting("role_models", { "host-local": { worker: { model: "qwen3:8b", server: "http://127.0.0.1:11434#frag" } } })).toThrow(/no query or hash/);
    expect(() => validateSetting("role_models", { "host-local": { worker: { model: "Session", server: "http://127.0.0.1:11434" } } })).toThrow(/cannot be set beside the session model/);
    expect(() => validateSetting("role_models", { "host-no-local": { worker: { model: "qwen3:8b", server: "http://127.0.0.1:11434" } } })).toThrow(/host-no-local takes no local server/);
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
    expect(settingLines({ account: null, wake_from: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host_roles: { "host-a": "planner", "host-b": "reviewer" }, base_branch: "main", checks: ["bun run lint", "go test ./..."], shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, types: null, fields: null, required: null })).toEqual([
        "host roles: host-a planner, host-b reviewer",
      "role hosts: each role a subagent of the planner's own host (not set)",
      "base branch: main",
      'checks: "bun run lint", "go test ./..."',
      "shared folders: (not set)",
      "graph resolution: (not set)",
      "sync: issues open, pull requests all, labels on, milestones on, releases off (not set)",
      "role models: each role on its own default (not set)",
      "labels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)",
      "account: (not set; every issue is the user's)",
      "wake from: nobody (not set)",
      "attribution: true (not set)",
      "issue remote: origin (not set)",
      "pull request merger: human (not set)",
      "pull request tests: (not set; a review's opening, a pass or a waiver runs no tests)",
      "tmb files: private (not set)",
      "dashboard: each Theme setting on its default (not set)",
    ]);
    const none = { account: null, wake_from: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host_roles: null, base_branch: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, sync: null, labels: null, types: null, fields: null, required: null } as const;
    expect(settingLines({ ...none, role_models: { "host-a": { worker: { model: "m", effort: "e" }, reviewer: { model: "n" } }, "host-b": { worker: { model: "o" } }, "host-c": {} } }).at(-10)).toBe("role models: host-a: worker m:e, reviewer n; host-b: worker o");
    const range = [{ model: "haiku" }, { model: "fable", effort: "high" }] as const;
    expect(settingLines({ ...none, role_models: { "host-a": { worker: { model: "opus", effort: "medium", range }, reviewer: { model: "qwen", effort: "low", server: "http://127.0.0.1:11434" } } } }).at(-10))
      .toBe("role models: host-a: worker opus:medium (range haiku to fable:high), reviewer qwen, low effort at http://127.0.0.1:11434");
    expect(settingLines({ ...none, role_models: {} }).at(-10)).toBe("role models: each role on its own default");
    expect(settingLines({ account: null, wake_from: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host_roles: null, base_branch: null, checks: [], shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, types: null, fields: null, required: null })).toEqual([
      "host roles: (not set)",
      "role hosts: each role a subagent of the planner's own host (not set)",
      "base branch: (not set)",
      "checks: (none)",
      "shared folders: (not set)",
      "graph resolution: (not set)",
      "sync: issues open, pull requests all, labels on, milestones on, releases off (not set)",
      "role models: each role on its own default (not set)",
      "labels: status (at most 1): status/triage; decision (at most 1): decision/needs-human, decision/reviewed; theme: theme/design-gap, theme/docs-drift, theme/regression, theme/tech-debt; area: (none) (tmb's default, not set)",
      "account: (not set; every issue is the user's)",
      "wake from: nobody (not set)",
      "attribution: true (not set)",
      "issue remote: origin (not set)",
      "pull request merger: human (not set)",
      "pull request tests: (not set; a review's opening, a pass or a waiver runs no tests)",
      "tmb files: private (not set)",
      "dashboard: each Theme setting on its default (not set)",
    ]);
  });
});

describe("quota_balancer", () => {
  test("accepts optional windows, empty limits and inclusive percentages", () => {
    const cases: NonNullable<SettingValues["quota_balancer"]["limits"]>[] = [
      {}, { codex: {} }, { codex: { five_hour: 0, weekly: 100 }, "claude-code": { weekly: 72.5 } },
      { antigravity: { five_hour: 75, weekly: 90 } },
    ];
    for (const limits of cases) {
      const value = { enabled: true, limits };
      expect(validateSetting("quota_balancer", value)).toEqual(value);
    }
    expect(settingLines(readSettings(store)).some((line) => line.startsWith("Quota Balancer"))).toBe(false);
    writeSetting(store, HUMAN, "quota_balancer", { enabled: false, limits: { codex: { weekly: 0 } } });
    expect(settingLines(readSettings(store))).toContain("Quota Balancer: disabled, codex weekly 0%");
  });

  test("refuses malformed tables and unknown keys even when disabled", () => {
    for (const bad of [null, false, [], {}, { enabled: "false" }, { enabled: true, limit: {} }]) {
      expect(() => validateSetting("quota_balancer", bad)).toThrow("quota_balancer");
    }
    for (const limits of [null, [], "codex", { other: {} }, { codex: null }, { codex: [] }, { codex: { daily: 50 } }]) {
      expect(() => validateSetting("quota_balancer", { enabled: false, limits })).toThrow("quota_balancer.limits");
    }
    for (const weekly of [-0.1, 100.1, NaN, Infinity, "50", null, false, {}]) {
      expect(() => validateSetting("quota_balancer", { enabled: true, limits: { codex: { weekly } } })).toThrow("quota_balancer.limits.codex.weekly must be a used percentage from 0 to 100");
    }
  });
});

describe("role_hosts", () => {
  const setUp = () => writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", "host-b": "planner" });

  test("stores the host of each role in the file, reads it back and lists it", () => {
    setUp();
    expect(writeSetting(store, HUMAN, "role_hosts", { worker: " host-b " })).toBe(true);
    expect(readSettings(store).role_hosts).toEqual({ worker: "host-b" });
    expect(configFileText(store.folder)).toContain('role_hosts.worker = "host-b" # each role: the id of the host that runs it\n');
    expect(settingLines(readSettings(store))).toContain("role hosts: worker host-b");
    expect(writeSetting(store, HUMAN, "role_hosts", {})).toBe(true);
    expect(settingLines(readSettings(store))).toContain("role hosts: each role a subagent of the planner's own host");
  });

  test("refuses a shape, a role or a blank host it does not know, naming the key", () => {
    expect(() => validateSetting("role_hosts", ["worker"])).toThrow('role hosts must map each role to its host, got ["worker"]');
    expect(() => validateSetting("role_hosts", { "The Worker": "host-b" })).toThrow('a role is named in lowercase letters, digits and -, got "The Worker"');
    expect(() => validateSetting("role_hosts", { worker: " " })).toThrow(SettingError);
  });

  test("takes a role the project created, and refuses the planner and a role that does not exist", () => {
    setUp();
    expect(() => writeSetting(store, HUMAN, "role_hosts", { planner: "host-b" })).toThrow("a host is set for the worker, the reviewer or a role the project created, not planner");
    expect(() => writeSetting(store, HUMAN, "role_hosts", { designer: "host-b" })).toThrow(/not designer/);
    store.createRole(HUMAN, { name: "designer", purpose: "Designs.", prompt: "Design." });
    expect(writeSetting(store, HUMAN, "role_hosts", { designer: "host-b" })).toBe(true);
  });

  test("refuses a host that is not set up, and writes nothing", () => {
    expect(() => writeSetting(store, HUMAN, "role_hosts", { worker: "host-b" })).toThrow('must be a host set up in the project, and none is, got "host-b"');
    setUp();
    expect(() => writeSetting(store, HUMAN, "role_hosts", { reviewer: "host-c" })).toThrow('the role reviewer\'s host must be a host set up in the project, host-a or host-b, got "host-c"');
    expect(readSettings(store).role_hosts).toEqual({});
  });
});

describe("the settings of the role curator, which tmb no longer has", () => {
  const MODELS = { "host-a": { curator: { model: "m1", effort: "low" }, worker: { model: "m2" } } };
  const FILE = `[host_roles]
host-a = "planner"

[role_hosts]
curator = "host-a"
worker = "host-a"

[role_models.host-a]
curator = { model = "m1", effort = "low" }
worker = { model = "m2" }
`;
  beforeEach(() => {
    writeFileSync(path.join(store.folder, "config.toml"), FILE);
  });

  test("are read; a write of another setting drops the pair and the host", () => {
    const read = () => (({ role_hosts, role_models }) => ({ role_hosts, role_models }))(readSettings(store));
    const stored = { role_hosts: { curator: "host-a", worker: "host-a" }, role_models: MODELS };
    expect(read()).toEqual(stored);
    expect(writeSetting(store, HUMAN, "base_branch", "main")).toBe(true);
    expect(read()).toEqual({ role_hosts: { worker: "host-a" }, role_models: { "host-a": { worker: { model: "m2" } } } });
  });

  test("go with the next write of their own setting, which carries them as a merge does", () => {
    expect(writeSetting(store, HUMAN, "role_models", { "host-a": { ...MODELS["host-a"], worker: { model: "m3" } } })).toBe(true);
    expect(readSettings(store)).toMatchObject({ role_models: { "host-a": { worker: { model: "m3" } } } });
    expect(configFileText(store.folder)).not.toContain("curator");
    writeFileSync(path.join(store.folder, "config.toml"), FILE);
    expect(writeSetting(store, HUMAN, "role_hosts", { curator: "host-a", worker: "host-a", reviewer: "host-a" })).toBe(true);
    expect(readSettings(store)).toMatchObject({ role_hosts: { reviewer: "host-a", worker: "host-a" } });
    expect(configFileText(store.folder)).not.toContain("curator");
  });

  test("are refused as an unknown role's when a caller names them anew, or changed", () => {
    expect(() => writeSetting(store, HUMAN, "role_models", { "host-a": { curator: { model: "m9" } } })).toThrow(/not curator/);
    writeSetting(store, HUMAN, "role_hosts", {});
    writeSetting(store, HUMAN, "role_models", {});
    expect(() => writeSetting(store, HUMAN, "role_hosts", { curator: "host-a" })).toThrow(/not curator/);
    expect(() => writeSetting(store, HUMAN, "role_models", MODELS)).toThrow(/not curator/);
  });
});

describe("pr_merger (trustmybot/tmb#570)", () => {
  test("takes human or planner, refuses anything else naming the value, and shows the default when unset", () => {
    expect(validateSetting("pr_merger", "human")).toBe("human");
    expect(validateSetting("pr_merger", "planner")).toBe("planner");
    expect(() => validateSetting("pr_merger", "reviewer")).toThrow('pr_merger must be human or planner, got "reviewer"');
    const none = { account: null, wake_from: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host_roles: null, base_branch: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;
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
      identity: ["shown", "hidden"],
    };
    for (const [name, values] of Object.entries(allowed)) {
      for (const value of values) expect(validateSetting("dashboard", { [name]: value })).toEqual({ [name]: value });
      expect(() => validateSetting("dashboard", { [name]: "other" })).toThrow(`dashboard's ${name} must be`);
    }
    for (const bad of [null, "dark", ["dark"]]) expect(() => validateSetting("dashboard", bad)).toThrow("dashboard must be a table of color_mode, background, font, docks and identity");
    expect(() => validateSetting("dashboard", { toString: "x" })).toThrow("dashboard takes color_mode, background, font, docks and identity, not toString");
    expect(() => validateSetting("dashboard", { docks: 1 })).toThrow("dashboard's docks must be hide or shown, got 1");
  });

  test("a key left out reads as its default, and the line shows those set", () => {
    const defaults = { color_mode: "auto", background: "static", font: "jetbrains-mono", docks: "shown", identity: "shown" } as const;
    expect(themeOf(readSettings(store))).toEqual(defaults);
    expect(settingLines(readSettings(store))).toContain("dashboard: each Theme setting on its default (not set)");
    writeSetting(store, HUMAN, "dashboard", { font: "system", color_mode: "dark" });
    expect(themeOf(readSettings(store))).toEqual({ ...defaults, color_mode: "dark", font: "system" });
    expect(settingLines(readSettings(store))).toContain("dashboard: color_mode dark, background static, font system, docks shown, identity shown");
  });
});

describe("wake_from (trustmybot/tmb#1198)", () => {
  const edit = (line: string) => writeFileSync(configFilePath(dir), `${line}\n`);

  test("is read from the file as a list of logins, each once whatever its case; unset and empty both mean nobody", () => {
    edit('base_branch = "main"');
    expect(readSettings(store).wake_from).toBeNull();
    expect(settingLines(readSettings(store))).toContain("wake from: nobody (not set)");
    edit("wake_from = []");
    expect(readSettings(store).wake_from).toEqual([]);
    expect(settingLines(readSettings(store))).toContain("wake from: nobody");
    edit('wake_from = ["octo", "Ann"]');
    expect(readSettings(store).wake_from).toEqual(["octo", "Ann"]);
    expect(settingLines(readSettings(store))).toContain("wake from: octo, Ann");
    expect(validateSetting("wake_from", ["octo", "Ann", "OCTO"])).toEqual(["octo", "Ann"]);
  });

  test("refuses a wildcard, a team, an empty string and any other value that is no login, naming the key", () => {
    for (const bad of ["*", "octo*", "octo/core", "@octo", "", " ", "octo\n", 7]) {
      edit(`wake_from = ["octo", ${JSON.stringify(bad)}]`);
      expect(() => readSettings(store)).toThrow(`:1: wake_from must be a GitHub login`);
    }
    for (const bad of ["octo", "", "*", true]) {
      edit(`wake_from = ${JSON.stringify(bad)}`);
      expect(() => readSettings(store)).toThrow(`:1: wake_from must be a list of GitHub logins, got ${JSON.stringify(bad)}`);
    }
  });

  test("a repo's policy does not take it", () => {
    edit('repos.web = { base_branch = "main", wake_from = ["octo"] }');
    expect(() => readSettings(store)).toThrow("not wake_from");
  });
});

describe("account and issue remote (trustmybot/tmb#411)", () => {
  test("account takes a GitHub login and refuses anything else, naming the value and the shape", () => {
    for (const login of ["octo", "octo-cat", "A1", "a".repeat(39)]) expect(validateSetting("account", login)).toEqual([login]);
    for (const bad of ["-octo", "octo_cat", "", "a".repeat(40), "octo cat", 7]) {
      expect(() => validateSetting("account", bad)).toThrow(`account must be a GitHub login`);
      expect(() => validateSetting("account", bad)).toThrow(JSON.stringify(bad));
    }
  });

  test("account also takes a list of logins, each once whatever its case, and refuses an empty list or a bad login in it", () => {
    expect(validateSetting("account", ["octo", "Ann", "OCTO"])).toEqual(["octo", "Ann"]);
    expect(() => validateSetting("account", [])).toThrow("a list of at least one");
    expect(() => validateSetting("account", ["octo", "octo_cat"])).toThrow('got "octo_cat"');
    writeSetting(store, HUMAN, "account", ["octo", "Ann"]);
    expect(readSettings(store).account).toEqual(["octo", "Ann"]);
    expect(settingLines(readSettings(store))).toContain("account: octo, Ann");
    expect(loginsOf(readSettings(store).account)).toEqual(new Set(["octo", "ann"]));
  });

  test("one login is written as a list, and the login in force set again, as a string or a list, writes and records nothing", () => {
    const file = () => readFileSync(configFilePath(dir), "utf8");
    writeSetting(store, HUMAN, "account", "octo");
    expect(file()).toContain('\naccount = ["octo"] # your logins on the remote\n');
    writeFileSync(configFilePath(dir), 'account = "octo"\n');
    const changes = store.listSettingChanges().length;
    for (const text of ['account = "octo"\n', 'account = ["octo"]\n']) {
      writeFileSync(configFilePath(dir), text);
      for (const same of ["octo", ["octo"]]) expect(writeSetting(store, HUMAN, "account", same)).toBe(false);
      expect(file()).toBe(text);
    }
    expect(store.listSettingChanges()).toHaveLength(changes);
    writeFileSync(configFilePath(dir), 'account = "octo"\n');
    writeSetting(store, HUMAN, "base_branch", "main");
    expect(file()).toContain('\naccount = ["octo"] # your logins on the remote\n');
    expect(store.newestSettingChange("account", null)!.newValue).toBe('["octo"]');
  });

  test("a record with no file whose account row holds a string reads as a list of one, and setting it again records nothing", () => {
    store.recordSettingChange(HUMAN, { key: "account", oldValue: null, newValue: '"octo"' });
    expect(readSettings(store).account).toEqual(["octo"]);
    expect(writeSetting(store, HUMAN, "account", "octo")).toBe(false);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("a config file with one login as a string reads as a list of one, and one with a list reads as the list", () => {
    writeSetting(store, HUMAN, "account", "octo");
    writeFileSync(configFilePath(dir), 'account = "Octo-Cat"\n');
    expect(readSettings(store).account).toEqual(["Octo-Cat"]);
    expect(loginsOf(readSettings(store).account)).toEqual(new Set(["octo-cat"]));
    writeFileSync(configFilePath(dir), 'account = ["octo", "ann"]\n[sync.pull_requests]\nfilter = ["authored"]\n');
    expect(readSettings(store).account).toEqual(["octo", "ann"]);
    expect(loginsOf(null)).toBeNull();
  });

  test("issue remote takes a remote's name or an owner/name, and refuses anything else, naming the value and the shape", () => {
    for (const value of ["upstream", "my.remote_1", "octo/shop", "octo-org/shop.js"]) expect(validateSetting("issue_remote", value)).toBe(value);
    for (const bad of ["a/b/c", "/shop", "octo/", "up stream", "", "octo:shop", null]) {
      expect(() => validateSetting("issue_remote", bad)).toThrow("issue remote must be a git remote's name, such as upstream, or an owner/name");
      expect(() => validateSetting("issue_remote", bad)).toThrow(JSON.stringify(bad));
    }
  });

  test("both start unset, are stored, and the lines show them", () => {
    expect(readSettings(store)).toMatchObject({ account: null, pr_merger: null, pr_tests: null, issue_remote: null, attribution: null });
    writeSetting(store, HUMAN, "account", "octo-cat");
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    expect(readSettings(store)).toMatchObject({ account: ["octo-cat"], issue_remote: "upstream" });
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
    expect(settingLines({ ...NO_SETTINGS, repos: { web: { base_branch: "main", issue_remote: "upstream" } } })).toContain("repos: web on main, issues from upstream");
  });

  test("per-repo pr_tests: a repo's policy takes pr_tests, checked as the project-wide one is, refused at the repo's key", () => {
    const tests = { command: "bun test --reporter=junit", report: "out/report.xml" };
    expect(validateSetting("repos", { web: { base_branch: "main", pr_tests: tests } })).toEqual({ web: { base_branch: "main", pr_tests: tests } });
    for (const [given, keyPath, says] of [
      [{ command: "bun test" }, ["repos", "web", "pr_tests", "report"], "the repo web's pr_tests' report must be a non-empty text"],
      [{ ...tests, format: "junit" }, ["repos", "web", "pr_tests", "format"], "the repo web's pr_tests takes command, report, retry, deep and panel, not format"],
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
    expect(settingLines({ ...NO_SETTINGS, repos: { web: { base_branch: "main", pr_tests: tests } } })).toContain('repos: web on main, pull request tests "bun test --reporter=junit", report out/report.xml');
  });

  test("pr_tests takes a deep and a panel part, with its own command and report or with a part alone", () => {
    const [own, deep, panel] = ["own", "deep", "panel"].map((name) => ({ command: `test:${name}`, report: `${name}.xml` })) as [TestSuite, TestSuite, TestSuite];
    for (const given of [{ ...own, deep }, { ...own, deep, panel }, { panel }] as PrTests[]) expect(validateSetting("pr_tests", given)).toEqual(given);
    for (const [given, keyPath, says] of [
      [{}, ["pr_tests", "command"], "pr_tests' command must be a non-empty text"],
      [{ command: "x", deep }, ["pr_tests", "report"], "pr_tests' report must be a non-empty text"],
      [{ report: "x.xml", deep }, ["pr_tests", "command"], "pr_tests' command must be a non-empty text"],
      [{ ...own, deep: {} }, ["pr_tests", "deep", "command"], "pr_tests.deep's command must be a non-empty text"],
      [{ ...own, deep: "x" }, ["pr_tests", "deep"], "pr_tests.deep must be a table of command and report"],
      [{ ...own, panel: { ...panel, deep } }, ["pr_tests", "panel", "deep"], "pr_tests.panel takes command, report and retry, not deep"],
      [{ retry: "r {files}", deep }, ["pr_tests", "command"], "pr_tests' command must be a non-empty text"],
      [{ ...own, retry: " " }, ["pr_tests", "retry"], "pr_tests' retry must be a non-empty text"],
      [{ ...own, retry: "r ${files}" }, ["pr_tests", "retry"], "pr_tests' retry must hold {files}"],
      [{ ...own, deep: { ...deep, retry: "r" } }, ["pr_tests", "deep", "retry"], "pr_tests.deep's retry must hold {files}"],
      [{ ...own, panel: { ...panel, report: "../x.xml" } }, ["pr_tests", "panel", "report"], "pr_tests.panel's report is a path relative to the checkout"],
    ] as const) {
      let caught: unknown;
      try {
        validateSetting("pr_tests", given);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SettingError);
      expect((caught as SettingError).message).toContain(says);
      expect((caught as SettingError).keyPath).toEqual([...keyPath]);
    }
    expect(() => validateSetting("repos", { web: { base_branch: "main", pr_tests: { deep: { command: "x" } } } })).toThrow("the repo web's pr_tests.deep's report must be a non-empty text");
    expect(settingLines({ ...NO_SETTINGS, pr_tests: { ...own, deep, panel } })).toContain('pull request tests: "test:own", report own.xml, deep "test:deep", report deep.xml, panel "test:panel", report panel.xml');
    expect(settingLines({ ...NO_SETTINGS, repos: { web: { base_branch: "main", pr_tests: { panel } } } })).toContain('repos: web on main, pull request tests panel "test:panel", report panel.xml');
    expect(settingLines({ ...NO_SETTINGS, pr_tests: { ...own, retry: "r {files}", deep } })).toContain('pull request tests: "test:own", report own.xml, retry "r {files}", deep "test:deep", report deep.xml');
    // A repo's own wins whole.
    expect(prTestsOf({ ...NO_SETTINGS, pr_tests: { ...own, deep }, repos: { web: { base_branch: "main", pr_tests: { panel } } } }, "web")).toEqual({ panel });
  });

  test("per-repo pr_tests: a repo's own wins, a repo with none uses the project-wide one, and with neither set it is null", () => {
    const own = { command: "bun run test:web", report: "web.xml" };
    const projectWide = { command: "bun test", report: "all.xml" };
    const repos = { web: { base_branch: "main", pr_tests: own }, api: { base_branch: "main" } };
    expect(prTestsOf({ ...NO_SETTINGS, pr_tests: projectWide, repos }, "web")).toEqual(own);
    expect(prTestsOf({ ...NO_SETTINGS, pr_tests: projectWide, repos }, "api")).toEqual(projectWide);
    expect(prTestsOf({ ...NO_SETTINGS, pr_tests: projectWide }, null)).toEqual(projectWide);
    expect(prTestsOf({ ...NO_SETTINGS, repos }, "api")).toBeNull();
    expect(prTestsOf(NO_SETTINGS, null)).toBeNull();
  });

  test("a repo's own issue remote wins over the workspace's, a repo with none follows the workspace's, and none at all means origin", () => {
    const repos = { web: { base_branch: "main", issue_remote: "octo/shop" }, api: { base_branch: "main" } };
    const both = { ...NO_SETTINGS, issue_remote: "upstream", repos };
    expect(issueRemoteOf(both, "web")).toBe("octo/shop");
    expect(issueRemoteOf(both, "api")).toBe("upstream");
    expect(issueRemoteOf(both, null)).toBe("upstream");
    const reposOnly = { ...NO_SETTINGS, repos };
    expect(issueRemoteOf(reposOnly, "web")).toBe("octo/shop");
    expect(issueRemoteOf(reposOnly, "api")).toBeNull();
    expect(issueRemoteOf(NO_SETTINGS, null)).toBeNull();
  });
});

describe("sync", () => {
  const account = () => writeSetting(store, HUMAN, "account", "octo");

  test("every kind takes its defaults for the keys left out", () => {
    expect(syncOf(readSettings(store))).toEqual({
      mentions_from: "anyone",
      issues: { enabled: true, direction: "pull", push: [], state: "open", filter: [] },
      pull_requests: { enabled: true, direction: "pull", state: "all", filter: [] },
      labels: { enabled: true, direction: "pull" },
      milestones: { enabled: true, direction: "pull" },
      releases: { enabled: false, direction: "pull" },
    });
    writeSetting(store, HUMAN, "sync", { issues: { state: "closed" } });
    expect(syncOf(readSettings(store)).issues).toEqual({ enabled: true, direction: "pull", push: [], state: "closed", filter: [] });
    expect(syncerRuns(readSettings(store))).toBe(true);
    writeSetting(store, HUMAN, "sync", { issues: { enabled: false } });
    expect(syncerRuns(readSettings(store))).toBe(true);
    writeSetting(store, HUMAN, "sync", { issues: { enabled: false }, pull_requests: { enabled: false } });
    expect(syncerRuns(readSettings(store))).toBe(true);
    writeSetting(store, HUMAN, "sync", { issues: { enabled: false }, pull_requests: { enabled: false }, labels: { enabled: false }, milestones: { enabled: false } });
    expect(syncerRuns(readSettings(store))).toBe(false);
  });

  const refused: [unknown, string][] = [
    ["all", "sync must be a table"],
    [{ tags: {} }, "sync takes enabled, preset, mentions_from, issues, pull_requests, labels, milestones and releases, not tags"],
    [{ issues: true }, "sync.issues must be a table"],
    [{ labels: { state: "all" } }, "sync.labels takes enabled and direction, not state"],
    [{ issues: { enabled: "yes" } }, "sync.issues.enabled must be true or false"],
    [{ milestones: { direction: "push" } }, "sync.milestones.direction must be pull"],
    [{ issues: { state: "merged" } }, "sync.issues.state must be open, closed or all"],
    [{ pull_requests: { state: "off" } }, "sync.pull_requests.state must be open, closed or all"],
    [{ issues: { filter: "assigned" } }, "sync.issues.filter takes a list of assigned, authored, commented, mentioned and team-mentioned"],
    [{ issues: { filter: ["review-requested"] } }, "sync.issues.filter takes a list of assigned, authored, commented, mentioned and team-mentioned"],
    [{ pull_requests: { filter: ["written"] } }, "sync.pull_requests.filter takes a list of assigned, authored, commented, mentioned, review-requested and team-mentioned"],
    [{ issues: { direction: "push" } }, 'sync.issues.direction must be pull or bidirectional, got "push"'],
    [{ issues: { direction: "bidirectional", push: "fields" } }, 'sync.issues.push takes a list of fields, issues, notes and decisions, got "fields"'],
    [{ issues: { direction: "bidirectional", push: ["fields", "labels"] } }, 'sync.issues.push takes a list of fields, issues, notes and decisions, got "labels"'],
    [{ pull_requests: { push: ["fields"] } }, "sync.pull_requests takes enabled, filter, state and direction, not push"],
    ...(["pull_requests", "labels", "milestones", "releases"] as const).map((kind) => [{ [kind]: { direction: "bidirectional" } }, `sync.${kind}.direction must be pull, got "bidirectional"`] as [unknown, string]),
  ];
  refused.push(
    [{ preset: "watching" }, 'sync.preset must be all-activity, participating, ignore or custom, got "watching"'],
    [{ preset: {} }, "sync.preset must be all-activity, participating, ignore or custom, got {}"],
    [{ enabled: "no" }, 'sync.enabled must be true or false, got "no"'],
    [{ enabled: 0 }, "sync.enabled must be true or false, got 0"],
    [{ mentions_from: "strangers" }, 'sync.mentions_from must be anyone or members, got "strangers"'],
  );
  for (const [value, message] of refused) {
    test(`refuses ${JSON.stringify(value)}, naming what it takes`, () => {
      expect(() => validateSetting("sync", value)).toThrow(SettingError);
      expect(() => validateSetting("sync", value)).toThrow(message);
    });
  }

  test.each(["commented", "mentioned", "team-mentioned"] as const)("%s is a filter value of issues and of pull requests, and needs account as any other", (value) => {
    expect(validateSetting("sync", { issues: { filter: [value] }, pull_requests: { filter: [value, "review-requested"] } })).toMatchObject({ issues: { filter: [value] }, pull_requests: { filter: [value, "review-requested"] } });
    expect(() => writeSetting(store, HUMAN, "sync", { issues: { filter: [value] } })).toThrow("sync.issues.filter needs the account setting");
    expect(() => writeSetting(store, HUMAN, "sync", { pull_requests: { filter: [value] } })).toThrow("sync.pull_requests.filter needs the account setting");
  });

  test("a filter that is not empty needs account, on a write and in the file", () => {
    const filtered = { pull_requests: { filter: ["review-requested"] } };
    expect(() => writeSetting(store, HUMAN, "sync", filtered)).toThrow("sync.pull_requests.filter needs the account setting");
    writeSetting(store, HUMAN, "sync", { issues: { filter: [] } });
    writeFileSync(configFilePath(dir), '[sync.issues]\nfilter = ["assigned"]\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:2: sync.issues.filter needs the account setting`);
    writeFileSync(configFilePath(dir), 'account = "octo"\n[sync.issues]\nfilter = ["assigned"]\n');
    expect(readSettings(store).sync).toEqual({ issues: { filter: ["assigned"] } });
    account();
    expect(writeSetting(store, HUMAN, "sync", filtered)).toBe(true);
  });

  test("the file refuses a value outside its list at its line", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeFileSync(configFilePath(dir), '[sync.issues]\nenabled = true\nstate = "some"\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:3: sync.issues.state must be open, closed or all, got "some"`);
    writeFileSync(configFilePath(dir), 'issue_sync = "sometimes"\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:1: issue_sync, now the sync setting, must be open, all or off`);
  });

  const OFF = { issues: { enabled: false }, pull_requests: { enabled: false }, labels: { enabled: false }, milestones: { enabled: false } };
  const migrated = { open: { issues: { state: "open" } }, all: { issues: { state: "all" } }, on: { issues: { state: "all" } }, off: OFF };
  for (const [old, sync] of Object.entries(migrated)) {
    test(`issue_sync = ${old} reads as the matching sync tables, and the next write stores sync alone`, () => {
      writeSetting(store, HUMAN, "base_branch", "main");
      writeFileSync(configFilePath(dir), `issue_sync = "${old}"\n`);
      expect(readSettings(store).sync).toEqual(sync as never);
      writeSetting(store, HUMAN, "base_branch", "dev");
      const text = readFileSync(configFilePath(dir), "utf8");
      expect(text).not.toContain("issue_sync");
      expect(text).toContain("\nsync.issues.");
      expect(readSettings(store).sync).toEqual(sync as never);
    });
  }

  test("[sync] wins over a left issue_sync", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeFileSync(configFilePath(dir), 'issue_sync = "off"\n[sync.issues]\nstate = "all"\n');
    expect(readSettings(store).sync).toEqual({ issues: { state: "all" } });
  });

  test("a record with no file reads its issue_sync row", () => {
    store.recordSettingChange(HUMAN, { key: "issue_sync", oldValue: null, newValue: JSON.stringify("on"), how: null });
    expect(readSettings(store).sync).toEqual({ issues: { state: "all" } });
  });

  test("the file holds dotted keys, those a preset sets before the others, each with its values behind it", () => {
    account();
    writeSetting(store, HUMAN, "sync", { issues: { enabled: true, filter: ["assigned"] }, labels: { direction: "pull" } });
    expect(syncKeysSet()).toEqual(["sync.issues.enabled = true # true | false", 'sync.issues.filter = ["assigned"]', 'sync.labels.direction = "pull" # pull']);
    writeSetting(store, HUMAN, "sync", {});
    expect(readSettings(store).sync).toEqual({});
  });

  test("issues take the direction bidirectional: it is in force once set, and the file is written with both values and read back", () => {
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional" } });
    expect(syncOf(readSettings(store)).issues).toEqual({ enabled: true, direction: "bidirectional", push: [], state: "open", filter: [] });
    expect(readFileSync(configFilePath(dir), "utf8")).toContain('sync.issues.direction = "bidirectional" # pull | bidirectional\n');
    writeFileSync(configFilePath(dir), readFileSync(configFilePath(dir), "utf8").replace('direction = "bidirectional"', 'direction = "pull"'));
    expect(syncOf(readSettings(store)).issues.direction).toBe("pull");
    writeFileSync(configFilePath(dir), readFileSync(configFilePath(dir), "utf8").replace('direction = "pull"', 'direction = "bidirectional"'));
    expect(syncOf(readSettings(store)).issues.direction).toBe("bidirectional");
  });

  const PUSH_NEEDS = 'sync.issues.push needs sync.issues.direction = "bidirectional": set the direction, or leave push empty';

  test("a push that is not empty needs the issues' direction to be bidirectional, on a write and in the file", () => {
    for (const issues of [{ push: ["fields"] }, { direction: "pull", push: ["fields"] }]) {
      expect(() => writeSetting(store, HUMAN, "sync", { issues })).toThrow(PUSH_NEEDS);
    }
    expect(readSettings(store).sync).toBeNull();
    writeSetting(store, HUMAN, "base_branch", "main");
    writeFileSync(configFilePath(dir), '[sync.issues]\npush = ["fields"]\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:2: ${PUSH_NEEDS}`);
    writeFileSync(configFilePath(dir), '[sync.issues]\ndirection = "pull"\npush = ["fields"]\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:3: ${PUSH_NEEDS}`);
    writeFileSync(configFilePath(dir), '[sync.issues]\ndirection = "bidirectional"\npush = ["note"]\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:3: sync.issues.push takes a list of fields, issues, notes and decisions, got "note"`);
    writeFileSync(configFilePath(dir), '[sync.issues]\npush = ["fields"]\ndirection = "bidirectional"\n');
    expect(syncOf(readSettings(store)).issues).toMatchObject({ direction: "bidirectional", push: ["fields"] });
  });

  test("an empty push is valid under either direction, left out included", () => {
    for (const issues of [{ push: [] }, { direction: "pull", push: [] }, { direction: "bidirectional", push: [] }] as const) {
      writeSetting(store, HUMAN, "sync", { issues });
      expect(syncOf(readSettings(store)).issues.push).toEqual([]);
    }
  });

  test("push is named once, written with its values, shown in the settings lines, and kept by the issue sync card", () => {
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["fields", "fields"] } });
    const { sync } = readSettings(store);
    expect(sync).toEqual({ issues: { direction: "bidirectional", push: ["fields"] } });
    expect(readFileSync(configFilePath(dir), "utf8")).toContain("# RISK: a public repo shows them to anyone at once, and an @name in one\n# notifies that person.\nsync.issues.push = [\"fields\"] # fields | issues | notes | decisions\n");
    expect(settingLines(readSettings(store))).toContain("sync: issues open (push: fields), pull requests all, labels on, milestones on, releases off");
    writeSetting(store, HUMAN, "sync", changedSync(sync, { preset: "all-activity" }));
    expect(syncOf(readSettings(store)).issues).toMatchObject({ enabled: true, direction: "bidirectional", push: ["fields"] });
  });

  test("push takes issues, notes and decisions, alone or with fields, and the settings lines and the file say who sees them", () => {
    for (const push of [["issues"], ["notes"], ["decisions"], ["fields", "issues", "notes", "decisions"]] as const) {
      expect(() => writeSetting(store, HUMAN, "sync", { issues: { push } })).toThrow(PUSH_NEEDS);
      writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push } });
      expect(syncOf(readSettings(store)).issues.push).toEqual([...push]);
      const line = settingLines(readSettings(store)).find((each) => each.startsWith("sync: "));
      expect(line).toContain(`(push: ${push.join(", ")}; what it names is posted under the account gh is signed in as, agents' words included, and a public repo shows it to anyone at once)`);
      expect(readFileSync(configFilePath(dir), "utf8")).toContain("is posted under the account gh is signed\n# in as. An issue not queued, as an older one, only when you edit it, whole.\n# RISK: a public repo");
    }
  });

  // Beside every preset, and beside separate keys and an old file's kinds.
  const CHOICES: SyncSettings[] = [
    {},
    ...SYNC_PRESETS.map((preset) => ({ preset, mentions_from: "members" as const, issues: { state: "all" as const, direction: "bidirectional" as const, push: ["fields" as const] }, releases: { enabled: true } })),
    { preset: "custom", issues: { filter: ["assigned"] }, labels: { enabled: false } },
    { issues: { enabled: false }, pull_requests: { filter: ["authored"] }, labels: {} },
  ];

  test("sync.enabled = false turns every kind off beside any choice and changes no other key; turned on again, the same choice is in force", () => {
    account();
    for (const sync of CHOICES) {
      writeSetting(store, HUMAN, "sync", sync);
      const before = syncOf(readSettings(store));
      const runs = syncerRuns(readSettings(store));
      writeSetting(store, HUMAN, "sync", changedSync(readSettings(store).sync, { enabled: false }));
      const off = readSettings(store);
      expect(off.sync).toEqual({ ...sync, enabled: false });
      expect(syncPresetOf(off.sync)).toBe(syncPresetOf(sync));
      expect(syncerRuns(off)).toBe(false);
      for (const kind of SYNC_KINDS) expect(syncOf(off)[kind].enabled).toBe(false);
      expect(syncOf(off).issues.push).toEqual([]);
      writeSetting(store, HUMAN, "sync", changedSync(off.sync, { enabled: true }));
      expect(readSettings(store).sync).toEqual({ ...sync, enabled: true });
      expect(syncOf(readSettings(store))).toEqual(before);
      expect(syncerRuns(readSettings(store))).toBe(runs);
    }
  });

  test("a preset or a covered key set while sync is off leaves it off, and both can be given in one call", () => {
    account();
    for (const preset of SYNC_PRESETS) expect(changedSync({ enabled: false, preset: "participating" }, { preset })).toMatchObject({ enabled: false, preset });
    expect(changedSync({ enabled: false, preset: "participating" }, { labels: { enabled: false } })).toMatchObject({ enabled: false, preset: "custom", labels: { enabled: false } });
    expect(changedSync({ preset: "participating" }, { enabled: false, labels: { enabled: false } })).toMatchObject({ enabled: false, preset: "custom" });
    expect(changedSync({ enabled: false, preset: "participating" }, { enabled: true, preset: "custom", mentions_from: "members" })).toMatchObject({ enabled: true, preset: "custom", mentions_from: "members" });
  });

  test("sync.enabled counts as answered, either value, and the settings line says it", () => {
    expect(syncAnswered({ enabled: false })).toBe(true);
    expect(syncAnswered({ enabled: true })).toBe(true);
    writeSetting(store, HUMAN, "sync", { enabled: false, preset: "all-activity", releases: { enabled: true } });
    expect(settingLines(readSettings(store))).toContain("sync: enabled false, preset all-activity, issues off, pull requests off, labels off, milestones off, releases off");
  });

  test("only issues or pull requests that take more are a widening; labels and milestones turned on, and narrowing, are not", () => {
    const of = (sync: object) => syncOf({ ...readSettings(store), sync });
    expect(syncTakesMore(of({ issues: { state: "open" } }), of({ issues: { state: "all" } }))).toBe(true);
    expect(syncTakesMore(of({ issues: { enabled: false } }), of({}))).toBe(true);
    expect(syncTakesMore(of({ issues: { filter: ["assigned"] } }), of({}))).toBe(true);
    expect(syncTakesMore(of({ mentions_from: "members", issues: { filter: ["team-mentioned"] } }), of({ issues: { filter: ["team-mentioned"] } }))).toBe(true);
    expect(syncTakesMore(of({ mentions_from: "members", issues: { filter: ["mentioned"] } }), of({ issues: { filter: ["team-mentioned"] } }))).toBe(true);
    expect(syncTakesMore(of({ issues: { filter: ["team-mentioned"] } }), of({ mentions_from: "members", issues: { filter: ["team-mentioned"] } }))).toBe(false);
    expect(syncTakesMore(of({ labels: { enabled: false }, milestones: { enabled: false } }), of({}))).toBe(false);
    expect(syncTakesMore(of({ issues: { state: "all" } }), of({ issues: { state: "open" } }))).toBe(false);
    expect(syncTakesMore(of({}), of({ issues: { enabled: false, state: "all" } }))).toBe(false);
  });

  describe("preset and mentions_from", () => {
    const of = (sync: SyncSettings | null) => syncOf({ ...readSettings(store), sync });
    const ALL = { issues: ["assigned", "authored", "commented", "mentioned", "team-mentioned"], pull_requests: ["assigned", "authored", "commented", "mentioned", "review-requested", "team-mentioned"] };
    const filters = (sync: SyncSettings | null) => ({ issues: of(sync).issues.filter, pull_requests: of(sync).pull_requests.filter });
    const NONE = { issues: [], pull_requests: [] };

    test("each of the four presets is taken, and says what is in force", () => {
      account();
      for (const preset of SYNC_PRESETS) {
        writeSetting(store, HUMAN, "sync", { preset });
        expect(readSettings(store).sync).toEqual({ preset });
        expect(syncerRuns(readSettings(store))).toBe(true);
      }
      expect(of({ preset: "all-activity" })).toEqual(of(null));
      expect(filters({ preset: "participating" })).toEqual(ALL as never);
      expect(filters({ preset: "custom", issues: { filter: ["authored"] } })).toEqual({ issues: ["authored"], pull_requests: [] });
    });

    test("under ignore issues come in only when named, pull requests by authored, no labels or milestones, and the separate keys hold", () => {
      const separate: SyncSettings = { issues: { state: "all", direction: "bidirectional", push: ["fields"] }, pull_requests: { state: "open" }, mentions_from: "members" };
      expect(of({ preset: "ignore", ...separate, releases: { enabled: true } })).toEqual({
        mentions_from: "members",
        issues: { enabled: true, named_only: true, filter: [], state: "all", direction: "bidirectional", push: ["fields"] },
        pull_requests: { enabled: true, filter: ["authored"], state: "open", direction: "pull" },
        labels: { enabled: false, direction: "pull" },
        milestones: { enabled: false, direction: "pull" },
        releases: { enabled: true, direction: "pull" },
      });
      expect(of({ preset: "ignore" }).releases.enabled).toBe(false);
      for (const preset of ["all-activity", "participating", "custom"] as const) expect(of({ preset }).issues).not.toHaveProperty("named_only");
      expect(() => writeSetting(store, HUMAN, "sync", { issues: { named_only: true } })).toThrow("sync.issues takes enabled, filter, state, direction and push, not named_only");
    });

    test("authored alone on pull requests needs no account, on a write and in the file, nor does a key written beside ignore; every other filter does", () => {
      for (const sync of [{ preset: "ignore" }, { pull_requests: { filter: ["authored"] } }] as SyncSettings[]) {
        writeSetting(store, HUMAN, "sync", sync);
        expect(readSettings(store).sync).toEqual(sync);
      }
      writeFileSync(configFilePath(dir), '[sync]\npreset = "ignore"\n[sync.labels]\nenabled = true\n');
      const custom = { preset: "custom", issues: { enabled: false, filter: [] }, pull_requests: { enabled: true, filter: ["authored"] }, labels: { enabled: true }, milestones: { enabled: false } };
      expect(readSettings(store).sync).toEqual(custom as never);
      writeSetting(store, HUMAN, "base_branch", "dev");
      expect(readSettings(store).sync).toEqual(custom as never);
      for (const sync of [{ pull_requests: { filter: ["authored", "mentioned"] } }, { pull_requests: { filter: ["assigned"] } }, { issues: { filter: ["authored"] } }] as SyncSettings[]) {
        expect(() => writeSetting(store, HUMAN, "sync", sync)).toThrow("filter needs the account setting");
      }
    });

    test("state, direction, push, enabled and releases hold under a preset", () => {
      for (const preset of ["all-activity", "participating", "custom"] as const) {
        const sync = of({ preset, issues: { state: "all", direction: "bidirectional", push: ["fields"] }, pull_requests: { enabled: false }, releases: { enabled: true } });
        expect(sync.issues).toMatchObject({ enabled: true, state: "all", direction: "bidirectional", push: ["fields"] });
        expect(sync.pull_requests.enabled).toBe(false);
        expect(sync.releases.enabled).toBe(true);
      }
    });

    test("with no preset set, a filter or a kind on by default turned off reads as custom, anything else as all-activity", () => {
      expect(syncPresetOf(null)).toBe("all-activity");
      expect(syncPresetOf({})).toBe("all-activity");
      expect(syncPresetOf({ issues: { state: "all", filter: [] }, releases: { enabled: true } })).toBe("all-activity");
      expect(syncPresetOf({ releases: { enabled: false } })).toBe("all-activity");
      expect(syncPresetOf({ pull_requests: { filter: ["authored"] } })).toBe("custom");
      for (const kind of ["issues", "pull_requests", "labels", "milestones"] as const) expect(syncPresetOf({ [kind]: { enabled: false } })).toBe("custom");
      expect(syncPresetOf({ preset: "ignore" })).toBe("ignore");
    });

    test("with no preset set, what is in force is what the tables say", () => {
      for (const sync of [null, {}, { issues: { state: "all" } }, { issues: { filter: ["mentioned"] } }, { pull_requests: { enabled: false }, issues: { filter: ["authored"] } }, { releases: { enabled: true } }] as (SyncSettings | null)[]) {
        const { mentions_from, ...kinds } = of(sync);
        expect(mentions_from).toBe("anyone");
        expect(kinds).toEqual(Object.fromEntries(SYNC_KINDS.map((kind) => [kind, { ...SYNC_DEFAULTS[kind], ...sync?.[kind] }])) as never);
      }
    });

    test("what is in force reads back as itself, so a poll's kept values resolve once", () => {
      for (const sync of [{}, { preset: "participating", mentions_from: "members" }, { preset: "ignore" }, { preset: "custom", issues: { filter: ["mentioned"] } }, { preset: "all-activity", labels: { enabled: false } }] as SyncSettings[]) {
        expect(of(of(sync))).toEqual(of(sync));
        expect(of(sync)).not.toHaveProperty("preset");
      }
    });

    test("participating needs account, on a write and in the file at its line", () => {
      const needs = 'sync.preset = "participating" needs the account setting, which says who takes part: set account to the user\'s login or logins, or choose another preset';
      expect(() => writeSetting(store, HUMAN, "sync", { preset: "participating" })).toThrow(needs);
      writeSetting(store, HUMAN, "base_branch", "main");
      writeFileSync(configFilePath(dir), '[sync]\nmentions_from = "members"\npreset = "participating"\n');
      expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:3: ${needs}`);
      writeFileSync(configFilePath(dir), 'account = "octo"\n[sync]\npreset = "participating"\n');
      expect(readSettings(store).sync).toEqual({ preset: "participating" });
    });

    test("the file refuses a bad value at its line", () => {
      writeSetting(store, HUMAN, "base_branch", "main");
      writeFileSync(configFilePath(dir), '[sync]\npreset = "all"\n');
      expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:2: sync.preset must be all-activity, participating, ignore or custom, got "all"`);
    });

    const ON = { labels: { enabled: true }, milestones: { enabled: true } };
    const byHand = (text: string) => {
      writeSetting(store, HUMAN, "base_branch", "main");
      writeFileSync(configFilePath(dir), `account = "octo"\n${text}`);
      return readSettings(store);
    };

    test("a covered key beside a named preset in the file wins, reads as custom, and tmb's next write of any setting writes it so", () => {
      const read = byHand('[sync]\npreset = "participating"\nmentions_from = "members"\n[sync.issues]\nstate = "all"\nfilter = ["authored", "assigned"]\n');
      const custom = { preset: "custom", mentions_from: "members", issues: { enabled: true, state: "all", filter: ["authored", "assigned"] }, pull_requests: { enabled: true, filter: ALL.pull_requests }, ...ON };
      expect(read.sync).toEqual(custom as never);
      expect(syncPresetOf(read.sync)).toBe("custom");
      expect(settingLines(read).find((one) => one.startsWith("sync:"))).toStartWith("sync: preset custom, mentions from members, issues all (authored, assigned), pull requests all (assigned, authored, commented, mentioned, review-requested, team-mentioned)");
      expect(readFileSync(configFilePath(dir), "utf8")).toContain('preset = "participating"');
      writeSetting(store, HUMAN, "base_branch", "dev");
      expect(readFileSync(configFilePath(dir), "utf8")).toContain('sync.preset = "custom" # all-activity | participating | ignore | custom\n');
      expect(readSettings(store).sync).toEqual(custom as never);
    });

    test("a covered key written with the preset's own value, or an empty filter, wins too; a separate key keeps the preset", () => {
      expect(filters(byHand('[sync]\npreset = "participating"\n[sync.issues]\nfilter = []\n').sync)).toEqual({ issues: [], pull_requests: ALL.pull_requests } as never);
      expect(syncPresetOf(byHand('[sync]\npreset = "all-activity"\n[sync.labels]\nenabled = true\n').sync)).toBe("custom");
      expect(byHand('[sync]\npreset = "participating"\n[sync.issues]\nstate = "all"\n[sync.releases]\nenabled = true\n').sync).toEqual({ preset: "participating", issues: { state: "all" }, releases: { enabled: true } });
    });

    test("issues.enabled = true beside ignore takes issues by the keys alone, and leaves the other kinds as ignore has them", () => {
      const read = byHand('[sync]\npreset = "ignore"\n[sync.issues]\nenabled = true\nstate = "all"\n[sync.releases]\nenabled = true\n');
      const sync = syncOf(read);
      expect(SYNC_KINDS.filter((kind) => sync[kind].enabled)).toEqual(["issues", "pull_requests", "releases"]);
      expect(sync.issues).toMatchObject({ state: "all", filter: [] });
      expect(sync.issues).not.toHaveProperty("named_only");
      expect(sync.pull_requests.filter).toEqual(["authored"]);
      expect(read.sync!.preset).toBe("custom");
      expect(syncerRuns(read)).toBe(true);
    });

    test("the file holds each key with its values, before the kinds' keys of its group, and reads back", () => {
      account();
      const sync = { issues: { state: "all" }, mentions_from: "members", preset: "participating" } as const;
      writeSetting(store, HUMAN, "sync", sync);
      expect(syncKeysSet()).toEqual(['sync.preset = "participating" # all-activity | participating | ignore | custom', 'sync.mentions_from = "members" # anyone | members', 'sync.issues.state = "all" # open | closed | all']);
      expect(readSettings(store).sync).toEqual(sync);
    });

    test("a preset that takes more, and mentions from anyone after members, are a widening; the other way is not", () => {
      const more = (before: SyncSettings, after: SyncSettings) => syncTakesMore(of(before), of(after));
      expect(more({ preset: "participating" }, { preset: "all-activity" })).toBe(true);
      expect(more({ preset: "ignore" }, { preset: "participating" })).toBe(true);
      expect(more({ preset: "custom", issues: { filter: ["assigned"] } }, { preset: "participating" })).toBe(true);
      expect(more({ preset: "all-activity" }, { preset: "participating" })).toBe(false);
      expect(more({ preset: "all-activity" }, { preset: "ignore" })).toBe(false);
      for (const wider of [{ preset: "all-activity" }, { preset: "custom", issues: { filter: ["assigned"] }, pull_requests: { filter: ["authored"] } }] as SyncSettings[]) expect(more({ preset: "ignore" }, wider)).toBe(true);
      expect(more({ preset: "ignore" }, { preset: "ignore", issues: { state: "all" } })).toBe(false);
      expect(more({ preset: "ignore" }, changedSync({ preset: "ignore" }, { preset: "custom" }))).toBe(false);
      // A kind that was off was not read, so what is held of it is owed a whole read too.
      expect(more({ preset: "custom", issues: { enabled: false } }, { preset: "ignore" })).toBe(true);
      expect(more({ enabled: false, preset: "ignore" }, { preset: "ignore" })).toBe(true);
      expect(more({}, { preset: "all-activity" })).toBe(false);
      const members = { preset: "participating", mentions_from: "members" } as const;
      expect(more(members, { preset: "participating" })).toBe(true);
      expect(more({ preset: "participating" }, members)).toBe(false);
      // Where no filter takes mentions, whose they are changes nothing.
      expect(more({ mentions_from: "members" }, {})).toBe(false);
      expect(more({ issues: { filter: ["assigned"] }, mentions_from: "members" }, { issues: { filter: ["assigned"] } })).toBe(false);
    });

    test("the settings line says the preset and whose mentions count when they are set, and the filters in force", () => {
      account();
      const line = () => settingLines(readSettings(store)).find((one) => one.startsWith("sync:"));
      writeSetting(store, HUMAN, "sync", { preset: "participating", mentions_from: "members" });
      expect(line()).toBe("sync: preset participating, mentions from members, issues open (assigned, authored, commented, mentioned, team-mentioned), pull requests all (assigned, authored, commented, mentioned, review-requested, team-mentioned), labels on, milestones on, releases off");
      writeSetting(store, HUMAN, "sync", { preset: "ignore" });
      expect(line()).toBe("sync: preset ignore, issues open (only those tmb is asked to work on), pull requests all (authored), labels off, milestones off, releases off");
    });
  });

  test("a preset or an issues table answers the issue sync card, and nothing else does", () => {
    for (const sync of [{ preset: "custom" }, { preset: "all-activity" }, { issues: { state: "open" } }, { issues: { enabled: false } }] as SyncSettings[]) expect(syncAnswered(sync)).toBe(true);
    for (const sync of [null, {}, { labels: { enabled: false } }, { mentions_from: "members" }] as (SyncSettings | null)[]) expect(syncAnswered(sync)).toBe(false);
  });

  test("releases are off until switched on, and stay on when a preset is chosen", () => {
    const releases = (sync: SyncSettings) => syncOf({ ...readSettings(store), sync }).releases.enabled;
    expect(releases({})).toBe(false);
    const on = { releases: { enabled: true } };
    expect(releases(changedSync(on, { preset: "all-activity" }))).toBe(true);
    writeSetting(store, HUMAN, "sync", on);
    expect(readFileSync(configFilePath(dir), "utf8")).toContain("sync.releases.enabled = true # true | false\n");
    expect(readSettings(store).sync).toEqual(on);
  });

  test("the settings lines say each kind", () => {
    const line = () => settingLines(readSettings(store)).find((one) => one.startsWith("sync:"));
    expect(line()).toBe("sync: issues open, pull requests all, labels on, milestones on, releases off (not set)");
    writeSetting(store, HUMAN, "sync", { issues: { enabled: false }, pull_requests: { state: "open" } });
    expect(line()).toBe("sync: issues off, pull requests open, labels on, milestones on, releases off");
  });
});


const NO_SETTINGS = { quota_balancer: null, account: null, wake_from: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host_roles: null, base_branch: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, types: null, fields: null, required: null } as const;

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

describe("graph resolution in the config file", () => {
  test.each([
    ["at the top level", "", 1],
    ["in [repo_defaults]", "[repo_defaults]\n", 2],
    ["in a repo's table", "[repos.web]\n", 2],
  ])("a value %s that is none of code-graph's is refused, naming its line and the values", (_where, table, line) => {
    for (const value of ['"fastest"', '""', "1"]) {
      writeFileSync(configFilePath(dir), `${table}graph_resolution = ${value}\n`);
      expect(() => readSettings(store)).toThrow(new SettingError(`${configFilePath(dir)}:${line}: graph resolution must be name-based or type-based, got ${value}`));
    }
  });
});

// The values it may take are code-graph's own list, which is undefined when code-graph did not load. The
// failure is made with CODE_GRAPH_ADDON naming a file that is not there, in a process of its own.
describe("graph resolution while code-graph is not loaded", () => {
  /** The settings of a project whose config file holds `text`, or the error's name and message. */
  function readWithoutCodeGraph(text: string): any {
    mkdirSync(path.join(dir, ".tmb"), { recursive: true });
    writeFileSync(path.join(dir, ".tmb", "config.toml"), text);
    const engine = path.join(import.meta.dir, "..", "..", "..", "..", "src", "engine", "index.ts");
    const script = `
      const { codeGraphLoadFailure, readProjectSettings } = await import(${JSON.stringify(engine)});
      if (codeGraphLoadFailure === null) throw new Error("code-graph loaded");
      let read;
      try { read = readProjectSettings(${JSON.stringify(dir)}); } catch (error) { read = { error: error.name, message: error.message }; }
      console.log(JSON.stringify(read));`;
    const env = { ...process.env, CODE_GRAPH_ADDON: path.join(dir, "no-such-addon.node") };
    const result = spawnSync(process.execPath, ["-e", script], { cwd: dir, env, encoding: "utf8", timeout: 20_000 });
    expect(result.stderr).toBe("");
    return JSON.parse(result.stdout);
  }

  test("a text is read as written at each level, whether or not code-graph would take it", () => {
    for (const value of ["type-based", "a-later-strategy"]) {
      expect(readWithoutCodeGraph(`graph_resolution = "${value}"\n`)).toMatchObject({ graph_resolution: value });
      expect(readWithoutCodeGraph(`[repo_defaults]\ngraph_resolution = "${value}"\n`)).toMatchObject({ graph_resolution: value });
      expect(readWithoutCodeGraph(`[repos.web]\nbase_branch = "main"\ngraph_resolution = "${value}"\n`)).toMatchObject({ repos: { web: { graph_resolution: value } } });
    }
  });

  test("a value that is not a text is refused at each level, naming its line", () => {
    const refused = (line: number) => ({ error: "SettingError", message: `${path.join(dir, ".tmb", "config.toml")}:${line}: graph resolution must be a text, got 1` });
    expect(readWithoutCodeGraph("graph_resolution = 1\n")).toEqual(refused(1));
    expect(readWithoutCodeGraph("[repo_defaults]\ngraph_resolution = 1\n")).toEqual(refused(2));
    expect(readWithoutCodeGraph('[repos.web]\nbase_branch = "main"\ngraph_resolution = 1\n')).toEqual(refused(3));
  });
});

describe("a curator pair in the record, a role tmb no longer has", () => {
  const PAIRS = { "host-a": { curator: { model: "opus" }, worker: { model: "sonnet" } } };

  test.each([[false, { "host-a": { worker: { model: "sonnet" } } }], [true, PAIRS]])("with the role created by the project: %p, the first file tmb writes holds its pair or not", (created, kept) => {
    store.recordSettingChange(HUMAN, { key: "role_models", oldValue: null, newValue: JSON.stringify(PAIRS) });
    if (created) store.createRole(HUMAN, { name: "curator", purpose: "Keeps the graph.", prompt: "Keep it." });
    writeSetting(store, HUMAN, "base_branch", "main");
    expect(readSettings(store).role_models).toEqual(kept);
    expect(store.listSettingChanges("role_models")).toHaveLength(1);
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
    expect(text).toContain('[repo_defaults]\ngraph_resolution = "name-based" # name-based | type-based\n');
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
    expect(text).toContain('[repos.web]\nbase_branch = "main" # a branch name\ngraph_resolution = "type-based" # name-based | type-based\n');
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

describe("the tmb_files setting", () => {
  test("a wrong value is refused as pr_merger's is, and the right ones are kept", () => {
    expect(() => validateSetting("tmb_files", "public")).toThrow(new SettingError('tmb_files must be private or shared, got "public"'));
    expect(validateSetting("tmb_files", "shared")).toBe("shared");
    expect(validateSetting("tmb_files", "private")).toBe("private");
  });

  test("config.toml shows the key with its two values behind it", () => {
    writeSetting(store, HUMAN, "tmb_files", "shared");
    expect(readFileSync(path.join(dir, "config.toml"), "utf8")).toContain('tmb_files = "shared" # private | shared\n');
  });
});

describe("attribution (trustmybot/tmb#970)", () => {
  test("written under the comment that says what it does and the risk, its values behind it, and read back", () => {
    writeSetting(store, HUMAN, "attribution", false);
    expect(readFileSync(path.join(dir, "config.toml"), "utf8")).toContain(
      [
        "# Ends each issue, comment and pull request body posted to the remote",
        "# with a line saying whose decision it was.",
        "# RISK when false: the user and the planner share one remote account,",
        "# so a reader cannot tell which of them a post speaks for.",
        "attribution = false # true | false",
      ].join("\n"),
    );
    expect(readSettings(store).attribution).toBe(false);
  });

  test("a value that is not true or false is refused, naming them, in a write and in a hand-edited file", () => {
    expect(() => validateSetting("attribution", "off")).toThrow(new SettingError('attribution must be true or false, got "off"'));
    writeFileSync(path.join(dir, "config.toml"), 'attribution = "no"\n');
    expect(() => readSettings(store)).toThrow('config.toml:1: attribution must be true or false, got "no"');
  });

  test("unset, it is on, and its line says so", () => {
    expect(settingLines(readSettings(store))).toContain("attribution: true (not set)");
    writeSetting(store, HUMAN, "attribution", false);
    expect(settingLines(readSettings(store))).toContain("attribution: false");
  });
});

describe("a repo's own sync, account, attribution and pr_merger (trustmybot/tmb#1048)", () => {
  const FIELDS = { issues: { direction: "bidirectional", push: ["fields"] } };
  /** Writes the workspace's settings, then one repo's policy under each name. */
  const given = (workspace: Record<string, unknown>, repos: Record<string, object>): void => {
    for (const [name, value] of Object.entries(workspace)) writeSetting(store, HUMAN, name as "sync", value);
    writeSetting(store, HUMAN, "repos", withBase(repos));
  };
  const withBase = (repos: Record<string, object>) => Object.fromEntries(Object.entries(repos).map(([name, policy]) => [name, { base_branch: "main", ...policy }]));
  const inForce = (repo: string | null) => settingsOf(readSettings(store), repo);
  /** The message `write` is refused with, after checking that it stored nothing. */
  const refused = (write: () => unknown): string => {
    const text = configFileText(dir);
    const changes = store.listSettingChanges().length;
    let message = "";
    try {
      write();
    } catch (error) {
      if (!(error instanceof SettingError)) throw error;
      message = error.message;
    }
    expect(message).not.toBe("");
    expect(configFileText(dir)).toBe(text);
    expect(store.listSettingChanges()).toHaveLength(changes);
    return message;
  };

  test("a repo's account, attribution and pr_merger replace the workspace's whole; a repo that sets none, the project folder and an unknown repo follow it", () => {
    given({ account: ["ann", "ann-work"], attribution: true, pr_merger: "planner", sync: { preset: "participating" } }, { own: { account: "bob", attribution: false, pr_merger: "human" }, none: {} });
    expect(inForce("own")).toMatchObject({ account: ["bob"], attribution: false, pr_merger: "human", sync: { preset: "participating" } });
    for (const repo of ["none", null, "gone"]) expect(inForce(repo)).toEqual(readSettings(store));
    expect(inForce("own").repos).toEqual(readSettings(store).repos);
  });

  test("with nothing set in the workspace, a repo's own values are in force and the rest is tmb's default", () => {
    given({}, { own: { account: ["bob"], sync: { issues: { state: "all" } } } });
    expect(inForce("own")).toMatchObject({ account: ["bob"], attribution: true, pr_merger: "human" });
    expect(syncOf(inForce("own"))).toEqual({ ...SYNC_DEFAULTS, issues: { ...SYNC_DEFAULTS.issues, state: "all" } });
    expect(syncOf(inForce(null))).toEqual(SYNC_DEFAULTS);
  });

  test("a repo that sets one separate key keeps the rest of the same kind and the workspace's preset", () => {
    given({ account: "ann", sync: { preset: "participating", mentions_from: "members", issues: { state: "all" } } }, { own: { sync: { issues: { direction: "bidirectional" } } } });
    const own = syncOf(inForce("own"));
    expect(own).toEqual({ ...syncOf(inForce(null)), issues: { ...syncOf(inForce(null)).issues, direction: "bidirectional" } });
    expect(own.issues).toMatchObject({ state: "all", filter: ["assigned", "authored", "commented", "mentioned", "team-mentioned"] });
    expect(syncPresetOf(inForce("own").sync)).toBe("participating");
  });

  test("a repo's preset takes none of the workspace's covered keys and keeps the others", () => {
    given({ account: "ann", sync: { preset: "participating", mentions_from: "members", pull_requests: { state: "open" }, releases: { enabled: true } } }, { own: { sync: { preset: "all-activity" } } });
    const own = syncOf(inForce("own"));
    expect(syncPresetOf(inForce("own").sync)).toBe("all-activity");
    expect(own.issues.filter).toEqual([]);
    expect(own.pull_requests).toEqual({ enabled: true, direction: "pull", state: "open", filter: [] });
    expect(own).toMatchObject({ mentions_from: "members", releases: { enabled: true } });

    writeSetting(store, HUMAN, "sync", { preset: "custom", issues: { enabled: false, state: "all" }, labels: { enabled: false } });
    expect(syncOf(inForce("own"))).toEqual({ ...SYNC_DEFAULTS, issues: { ...SYNC_DEFAULTS.issues, state: "all" } });
  });

  test("a repo's covered key with no preset is custom for that repo alone, from what is in force for the workspace", () => {
    given({ account: "ann", sync: { preset: "participating" } }, { own: { sync: { issues: { filter: ["assigned"] } } } });
    expect(syncPresetOf(inForce("own").sync)).toBe("custom");
    expect(syncOf(inForce("own"))).toEqual({ ...syncOf(inForce(null)), issues: { ...syncOf(inForce(null)).issues, filter: ["assigned"] } });
    expect(readSettings(store).sync).toEqual({ preset: "participating" });
    // The repo's own value alone is stored, so it follows a later change of the workspace's preset.
    writeSetting(store, HUMAN, "sync", { preset: "ignore" });
    expect(syncOf(inForce("own"))).toMatchObject({ issues: { enabled: false, filter: ["assigned"] }, pull_requests: { filter: ["authored"] }, labels: { enabled: false } });
    writeSetting(store, HUMAN, "sync", { pull_requests: { enabled: false } });
    expect(syncPresetOf(inForce("own").sync)).toBe("custom");
    expect(syncOf(inForce("own"))).toMatchObject({ issues: { enabled: true, filter: ["assigned"] }, pull_requests: { enabled: false }, labels: { enabled: true } });
  });

  test("a covered key beside a preset of the repo's own is custom from that preset, not from the workspace's", () => {
    given({ account: "ann", sync: { preset: "participating" } }, { own: { sync: { preset: "ignore", labels: { enabled: true } } } });
    expect(readSettings(store).repos!.own!.sync!.preset).toBe("custom");
    expect(syncOf(inForce("own"))).toMatchObject({ issues: { enabled: false, filter: [] }, pull_requests: { filter: ["authored"] }, labels: { enabled: true }, milestones: { enabled: false } });
  });

  test("a repo's direction pull with no push empties the workspace's push; its push with no direction goes by the workspace's", () => {
    given({ sync: FIELDS }, { pulls: { sync: { issues: { direction: "pull" } } }, follows: { sync: { issues: { state: "all" } } }, silent: { sync: { issues: { push: [] } } } });
    expect(syncOf(inForce("pulls")).issues).toMatchObject({ direction: "pull", push: [] });
    expect(syncOf(inForce("follows")).issues).toMatchObject({ direction: "bidirectional", push: ["fields"], state: "all" });
    expect(syncOf(inForce("silent")).issues).toMatchObject({ direction: "bidirectional", push: [] });

    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional" } });
    writeSetting(store, HUMAN, "repos", withBase({ pushes: { sync: { issues: { push: ["fields"] } } } }));
    expect(syncOf(inForce("pushes")).issues).toMatchObject({ direction: "bidirectional", push: ["fields"] });
  });

  test("a repo's sync.enabled wins both ways", () => {
    given({ sync: { enabled: false } }, { on: { sync: { enabled: true } }, none: {} });
    expect(["on", "none"].map((repo) => syncerRuns(inForce(repo)))).toEqual([true, false]);
    writeSetting(store, HUMAN, "sync", { enabled: true });
    writeSetting(store, HUMAN, "repos", withBase({ off: { sync: { enabled: false } }, none: {} }));
    expect(["off", "none"].map((repo) => syncerRuns(inForce(repo)))).toEqual([false, true]);
  });

  test("a push that has no bidirectional in force is refused naming the repo, whichever side was written", () => {
    const why = 'in the repo web, sync.issues.push needs sync.issues.direction = "bidirectional": set the direction, or leave push empty';
    given({}, { web: {} });
    const pushes = withBase({ web: { sync: { issues: { push: ["fields"] } } } });
    expect(refused(() => writeSetting(store, HUMAN, "repos", pushes))).toBe(why);
    expect(refused(() => writeSetting(store, HUMAN, "repos", withBase({ web: { sync: { issues: { direction: "pull", push: ["fields"] } } } })))).toBe(why);
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional" } });
    writeSetting(store, HUMAN, "repos", pushes);
    expect(refused(() => writeSetting(store, HUMAN, "sync", { issues: { direction: "pull" } }))).toBe(why);
    expect(refused(() => unsetSetting(store, HUMAN, "sync"))).toBe(why);
  });

  test("a preset or a filter needs an account in force for the repo, its own or the workspace's, which cannot go while the repo leans on it", () => {
    const takesPart = withBase({ web: { sync: { preset: "participating" } } });
    given({}, { web: {} });
    expect(refused(() => writeSetting(store, HUMAN, "repos", takesPart))).toStartWith('in the repo web, sync.preset = "participating" needs the account setting');
    expect(refused(() => writeSetting(store, HUMAN, "repos", withBase({ web: { sync: { issues: { filter: ["assigned"] } } } })))).toStartWith("in the repo web, sync.issues.filter needs the account setting");
    expect(writeSetting(store, HUMAN, "repos", withBase({ web: { account: "bob", sync: { preset: "participating" } } }))).toBe(true);

    writeSetting(store, HUMAN, "account", "ann");
    writeSetting(store, HUMAN, "repos", takesPart);
    expect(refused(() => unsetSetting(store, HUMAN, "account"))).toStartWith("in the repo web, ");
    expect(inForce("web").account).toEqual(["ann"]);
  });

  test("a bad value is refused as the workspace's is, naming the repo and the key", () => {
    const cases: [object, string, string[]][] = [
      [{ account: "a b" }, "account must be a GitHub login", ["account"]],
      [{ attribution: "no" }, 'attribution must be true or false, got "no"', ["attribution"]],
      [{ pr_merger: "nobody" }, 'pr_merger must be human or planner, got "nobody"', ["pr_merger"]],
      [{ sync: { issues: { state: "opened" } } }, 'sync.issues.state must be open, closed or all, got "opened"', ["sync", "issues", "state"]],
      [{ sync: { pull_requests: { direction: "bidirectional" } } }, "sync.pull_requests.direction must be pull", ["sync", "pull_requests", "direction"]],
      [{ sync: "off" }, "sync must be a table", ["sync"]],
    ];
    for (const [policy, message, keyPath] of cases) {
      let error: unknown;
      try {
        validateSetting("repos", withBase({ "apps/web": policy }));
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(SettingError);
      expect((error as SettingError).message).toStartWith(`in the repo apps/web, ${message}`);
      expect((error as SettingError).keyPath).toEqual(["repos", "apps/web", ...keyPath]);
    }
  });

  test("an exempt repo keeps the four with no effect, and a folder that is no repo takes none", () => {
    for (const field of [{ account: ["ann"] }, { attribution: false }, { pr_merger: "planner" as const }, { sync: { enabled: false } }]) {
      given({ account: ["zax"] }, { web: { exempt: true, ...field } });
      expect(readSettings(store).repos!.web).toEqual({ exempt: true, ...field, base_branch: "main" });
      expect(inForce("web")).toEqual(readSettings(store));
      expect(() => validateSetting("repos", { web: { git: false, ...field } })).toThrow("the folder web is not a repo, so it takes no ");
    }
  });
});

describe("the retired host_billing setting", () => {
  test("an old change of it still lists and survives a rebuild, and it is no setting", () => {
    const change = { key: "host_billing", oldValue: null, newValue: '{"host-a":"api"}', how: "planner" };
    store.recordSettingChange(HUMAN, change);
    store.rebuildProjections();
    expect(store.listSettingChanges("host_billing")).toMatchObject([change]);
    expect(Object.keys(readSettings(store))).not.toContain("host_billing");
    expect(settingLines(readSettings(store)).join("\n")).not.toContain("billing");
  });
});
