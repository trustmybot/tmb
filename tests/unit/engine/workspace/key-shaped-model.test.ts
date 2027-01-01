// A key pasted into any setting, as a value or a name (trustmybot/tmb#1059): refused, repeated nowhere and
// stored nowhere, while every real model name and every ordinary value is still taken.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hasKeyShape, withoutCredentials, withoutKeys } from "../../../../src/engine/platform/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { configFilePath, readProjectSettings, readSettings, removeRetiredKey, SETTING_NAMES, type SettingName, settingsFromRemoteLists, validateSetting, writeSetting } from "../../../../src/engine/workspace/index.ts";
import { setHostModelRulesForTest } from "../../../lib/host-model-rules.ts";
import { processorMs } from "../../../lib/processor-time.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

/** A host's advice on its models, so the worker's card is asked. */
const ADVICE = { choices: () => [{ model: "model-a", label: "Model A", detail: "made up" }], startOn: "" };
const HUMAN = { kind: "human" } as const;
const REPO = path.resolve(import.meta.dir, "../../../..");
/** The worker's model card, by its question's id. */
const CARD = "role_model:worker";

// Made up and put together here, so no secret scanner reads one in the file.
const made = (prefix: string, length: number): string => prefix + "Ab1c".repeat(32).slice(0, length);
const KEYS = [
  made(["sk", ""].join("-"), 48),
  made(["sk", "ant", "api03", ""].join("-"), 90),
  made(["sk", "proj", ""].join("-"), 90),
  made(["sk", "or", "v1", ""].join("-"), 64),
  made(["sk", "None", ""].join("-"), 48),
  made(["sk", "kimi", ""].join("-"), 64),
  made(["sk", "cp", ""].join("-"), 90),
  made(["AI", "za"].join(""), 35),
  made("gsk" + "_", 52),
  made("xai" + "-", 80),
  made("gh" + "p_", 36),
  made("github" + "_pat_", 82),
  made("hf" + "_", 34),
  "AK" + "IA" + "ABCD1234EFGH5678",
];
const KEY = KEYS[1]!;
const PRIVATE_HEADER = ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ");
const PRIVATE_BODY = "Ab1c".repeat(16);
const PRIVATE_KEY = `${PRIVATE_HEADER}\n${PRIVATE_BODY}\n${PRIVATE_BODY}\n${PRIVATE_HEADER.replace("BEGIN", "END")}`;
/** The same key as an encrypted one is written: two more lines and an empty one, right after its header. */
const ENCRYPTED_PRIVATE_KEY = `${PRIVATE_HEADER}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${"0A".repeat(16)}\n\n${PRIVATE_BODY}\n${PRIVATE_BODY}\n${PRIVATE_HEADER.replace("BEGIN", "END")}`;
/** A piece every made key holds, which a clipped copy would still hold. */
const PIECE = "Ab1cAb1c";

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-key-model-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
  writeSetting(store, HUMAN, "base_branch", "main");
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

async function call(tool: string, input: Record<string, unknown>): Promise<{ text: string; isError?: boolean }> {
  const session = new ToolSession(project, "claude-code", false, undefined, undefined, undefined, undefined, undefined, undefined, ADVICE);
  try {
    const answer = await session.call(tool, { ...input, role: "planner" });
    return { text: JSON.stringify(answer), isError: answer.isError };
  } finally {
    session.close();
  }
}

/** The files under the project, the record and its log included, that hold `key`. */
function filesHolding(key: string): string[] {
  return readdirSync(project, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(key));
}

async function refusedAndNowhere(tool: string, input: Record<string, unknown>, key: string): Promise<string> {
  const before = readFileSync(configFilePath(store.folder), "utf8");
  const { text, isError } = await call(tool, input);
  expect(isError).toBe(true);
  expect(text).not.toContain(key);
  expect(JSON.stringify(store.listSettingChanges())).not.toContain(key);
  expect(readFileSync(configFilePath(store.folder), "utf8")).toBe(before);
  expect(filesHolding(key)).toEqual([]);
  return text;
}

const typedForms = (key: string): string[] => [key, `${key}:high`, `:${key}`, `session:${key}`, `claude-opus-5-5:${key}`, `openrouter/${key}`, `my key is ${key}`, `\n${key}`];

describe("a key typed as a role's model", () => {
  test.each(KEYS)("is refused on the card, not repeated or stored (%#)", async (key) => {
    const text = await refusedAndNowhere("settings_answer", { answers: { [CARD]: key } }, key);
    expect(text).toContain("what was given is not an answer to");
  });

  test.each(typedForms(KEY))("is refused on the card as %#", async (typed) => {
    await refusedAndNowhere("settings_answer", { answers: { [CARD]: typed } }, KEY);
  });

  test.each(KEYS)("is refused by settings_set, as the model and as the effort (%#)", async (key) => {
    const forms = [{ model: key }, { model: `session:${key}` }, { model: `:${key}` }, { model: "claude-opus-5-5", effort: key }];
    for (const pair of forms) {
      const text = await refusedAndNowhere("settings_set", { role_models: { "claude-code": { worker: pair } } }, key);
      expect(text).toContain("has the shape of a key");
    }
  });

  test.each(typedForms(KEY))("written in config.toml by hand is refused at its line, not repeated (%#)", async (typed) => {
    const file = configFilePath(store.folder);
    writeFileSync(file, `base_branch = "main"\n[role_models.claude-code]\nworker = { model = ${JSON.stringify(typed)} }\n`);
    expect(() => readSettings(store)).toThrow(`${file}:3: the role worker's model has the shape of a key`);
    const { text, isError } = await call("settings_get", {});
    expect(isError).toBe(true);
    expect(text).not.toContain(KEY);
  });

  test.each([KEY, `session:${KEY}`, `:${KEY}`])("written in config.toml as the effort is refused at its line, not repeated (%#)", (typed) => {
    const file = configFilePath(store.folder);
    writeFileSync(file, `base_branch = "main"\n[role_models.claude-code]\nworker = { model = "opus", effort = ${JSON.stringify(typed)} }\n`);
    let message = "";
    try {
      readSettings(store);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toStartWith(`${file}:3: the role worker's effort has the shape of a key`);
    expect(message).not.toContain(PIECE);
  });

  test("a key stored would be found by the search of the project's files", async () => {
    const name = "made-up-model-name-1";
    await call("settings_set", { role_models: { "claude-code": { worker: { model: name } } } });
    expect(filesHolding(name).length).toBeGreaterThan(1);
  });

  test("is refused for a host that lists its models, without the list naming it", () => {
    setHostModelRulesForTest("host-listed", { knownModels: ["model-a"] });
    let message = "";
    try {
      validateSetting("role_models", { "host-listed": { worker: { model: KEY } } });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("has the shape of a key");
    expect(message).not.toContain(KEY);
  });
});

describe("a key given where another setting is refused", () => {
  const SETS: [string, Record<string, unknown>][] = [
    ["a repo's name", { repos: { [KEY]: { base_branch: "main" } } }],
    ["a repo's name with no policy", { repos: { [KEY]: {} } }],
    ["a repo's policy key", { repos: { web: { [KEY]: 1 } } }],
    ["a repo's base branch", { repos: { web: { base_branch: [KEY] } } }],
    ["checks", { checks: KEY }],
    ["base_branch", { base_branch: [KEY] }],
    ["account", { account: `${KEY} x` }],
    ["an unknown field", { [KEY]: "main" }],
    ["sync", { sync: { preset: KEY } }],
    ["session_areas", { session_areas: [KEY] }],
    ["role_hosts", { role_hosts: { worker: KEY } }],
    ["role_hosts, as the role", { role_hosts: { [KEY]: "claude-code" } }],
    ["role_models", { role_models: KEY }],
    ["a host's role models", { role_models: { "claude-code": KEY } }],
    ["a role's model as a text", { role_models: { "claude-code": { worker: KEY } } }],
    ["a role's model as a list", { role_models: { "claude-code": { worker: { model: [KEY] } } } }],
    ["a role's effort as a list", { role_models: { "claude-code": { worker: { model: "opus", effort: [KEY] } } } }],
    ["a role's pair's key", { role_models: { "claude-code": { worker: { model: "opus", [KEY]: "high" } } } }],
    ["a role's name in role_models", { role_models: { "claude-code": { [KEY]: { model: "opus" } } } }],
    ["a host's name in role_models", { role_models: { [KEY]: {} } }],
    ["issue_remote", { issue_remote: `${KEY} x` }],
    ["graph_resolution", { graph_resolution: KEY }],
    ["pr_merger", { pr_merger: KEY }],
    ["pr_tests", { pr_tests: { command: "x", report: `/${KEY}` } }],
    ["labels", { labels: { groups: { [KEY]: {} } } }],
    ["types", { types: { [KEY]: 1 } }],
    ["required", { required: { [KEY]: true } }],
    ["dashboard", { dashboard: { theme: KEY, [KEY]: "x" } }],
    ["a value right after a control character", { pr_merger: `\u0001${KEY}` }],
    ["a value right after an underscore", { pr_merger: `key_${KEY}` }],
  ];

  test.each(SETS)("is not repeated by settings_set: %s", async (name, input) => {
    if (name.startsWith("a repo")) writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" } });
    await refusedAndNowhere("settings_set", input, PIECE);
  });

  test.each([
    ["the whole of the answers", { answers: KEY }],
    ["a field's name", { [KEY]: "x" }],
    ["a question's id", { answers: { [KEY]: "x" } }],
    ["the role of a model's card", { answers: { [`role_model:${KEY}`]: "opus" } }],
  ])("is not repeated by settings_answer: %s", async (_, input) => {
    await refusedAndNowhere("settings_answer", input, PIECE);
  });

  test.each([
    `[repo_defaults]\n"${KEY}" = 1`,
    `repo_defaults = "${KEY}"`,
    `[repos."${KEY}"]`,
    `checks = "${KEY}"`,
    `base_branch = ["${KEY}"]`,
    `account = "${KEY} x"`,
    `"${KEY}" = 1`,
  ])("is not repeated by a read of config.toml (%#)", (lines) => {
    writeFileSync(configFilePath(store.folder), `${lines}\n`);
    let message = "";
    try {
      readSettings(store);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toBe("");
    expect(message).not.toContain(PIECE);
  });
});

const BELONGS = "a key belongs in the operating system's credential store or an environment variable";

/** For each setting that takes free text, or names of the caller's own, a value whole but for the key in it, and how a refusal names its place. */
const TAKEN: [SettingName, string, unknown][] = [
  ["base_branch", "base_branch", KEY],
  ["base_branch", "base_branch", `feature/${KEY}`],
  ["checks", "checks", ["bun test", `API_KEY=${KEY} bun test`]],
  ["checks", "checks", [`curl -H "x-api-key: ${KEY}" localhost`]],
  ["checks", "checks", [`echo "${PRIVATE_KEY}" > key.pem`]],
  ["shared_folders", "shared_folders", ["node_modules", KEY]],
  ["pr_tests", "pr_tests.command", { command: `KEY='${KEY}' bun test`, report: "out.xml" }],
  ["pr_tests", "pr_tests.report", { command: "bun test", report: `${KEY}/out.xml` }],
  ["pr_tests", "pr_tests.deep.command", { deep: { command: `KEY='${KEY}' bun test`, report: "out.xml" } }],
  ["account", "account", ["octo", ["gh" + "p", KEYS[10]!.slice(4)].join("_")]],
  ["wake_from", "wake_from", ["octo", ["gh" + "p", KEYS[10]!.slice(4)].join("_")]],
  ["issue_remote", "issue_remote", `octo/${KEY}`],
  ["types", "types.Bug", { Bug: `Broken ${KEY}` }],
  ["types", "a name in types", { [KEY]: "Broken" }],
  ["fields", "fields.Priority", { Priority: ["P0", KEY] }],
  ["fields", "a name in fields", { [KEY]: [] }],
  ["required", "required.labels", { labels: [KEY] }],
  ["labels", "labels.groups.area.labels.area/web", { groups: { area: { labels: { "area/web": KEY } } } }],
  ["labels", "a name in labels.other", { groups: {}, other: { [KEY]: "x" } }],
  ["labels", "a name in labels.mapping", { groups: {}, other: { a: "x" }, mapping: { [KEY]: "a" } }],
  ["host_roles", "a name in host_roles", { [KEY]: "planner" }],
  ["role_hosts", "role_hosts.worker", { worker: KEY }],
  ["dashboard", "dashboard.theme", { theme: KEY }],
  ["sync", "sync.issues.filter", { issues: { filter: [KEY] } }],
  ["graph_resolution", "graph_resolution", KEY],
  ["attribution", "attribution", KEY],
  ["pr_merger", "pr_merger", KEY],
  ["tmb_files", "tmb_files", KEY],
  ["role_models", "the role worker's model", { "claude-code": { worker: { model: KEY } } }],
  ["repos", "a name in repos", { [KEY]: { base_branch: "main" } }],
  ["repos", "repos.apps/web.base_branch", { "apps/web": { base_branch: KEY } }],
  ["repos", "repos.web.checks", { web: { base_branch: "main", checks: [KEY] } }],
  ["repos", "repos.web.shared_folders", { web: { base_branch: "main", shared_folders: [KEY] } }],
  ["repos", "repos.web.labels.other.a", { web: { base_branch: "main", labels: { groups: {}, other: { a: KEY } } } }],
];

/** The message `use` throws; empty when it throws none. */
function thrownBy(use: () => unknown): string {
  try {
    use();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

/** A refusal in the one form: the place, where a key belongs, and nothing of the key. */
function expectKeyRefused(message: string, place: string): void {
  expect(message).toContain(`${place} has the shape of a key; ${BELONGS}`);
  expect(message.toLowerCase()).not.toContain(PIECE.toLowerCase());
}

function expectNowhere(): void {
  expect(JSON.stringify(store.listSettingChanges()).toLowerCase()).not.toContain(PIECE.toLowerCase());
  for (const piece of [PIECE, PIECE.toLowerCase()]) expect(filesHolding(piece)).toEqual([]);
}

describe("a key in any setting", () => {
  test("has a case here for every setting", () => {
    expect([...new Set(TAKEN.map(([name]) => name))].sort()).toEqual([...SETTING_NAMES].sort());
  });

  test.each(TAKEN)("is refused by the engine's write, which the command line and the dashboard use: %s, %s (%#)", (name, place, value) => {
    const before = readFileSync(configFilePath(store.folder), "utf8");
    expectKeyRefused(thrownBy(() => writeSetting(store, HUMAN, name, value)), place);
    expectKeyRefused(thrownBy(() => validateSetting(name, value)), place);
    expect(readFileSync(configFilePath(store.folder), "utf8")).toBe(before);
    expectNowhere();
  });

  test.each(TAKEN.filter(([name]) => name !== "host_roles"))("is refused by settings_set: %s, %s (%#)", async (name, place, value) => {
    if (name === "repos") writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" }, "apps/web": { base_branch: "main" } });
    expectKeyRefused(await refusedAndNowhere("settings_set", { [name]: value }, PIECE), place);
    expectNowhere();
  });

  test("is refused by settings_set as an area of the session, and as a field's name", async () => {
    expectKeyRefused(await refusedAndNowhere("settings_set", { session_areas: [KEY] }, PIECE), "session_areas");
    expectKeyRefused(await refusedAndNowhere("settings_set", { [KEY]: "x" }, PIECE), "a setting's name");
  });

  test("beside a setting that is right leaves both as they were", async () => {
    await refusedAndNowhere("settings_set", { pr_merger: "planner", checks: [KEY] }, PIECE);
    expect(readSettings(store).pr_merger).not.toBe("planner");
  });

  test.each(TAKEN)("is refused by a read of config.toml, at its line: %s, %s (%#)", async (name, place, value) => {
    const file = configFilePath(store.folder);
    // As dotted keys, one to a line, so the line of each is its own.
    const lines = (at: string, inner: unknown): string[] =>
      typeof inner === "object" && inner !== null && !Array.isArray(inner) ? Object.entries(inner).flatMap(([key, next]) => lines(`${at}.${JSON.stringify(key)}`, next)) : [`${at} = ${JSON.stringify(inner)}`];
    const text = ["# made up", ...lines(name, value)];
    writeFileSync(file, `${text.join("\n")}\n`);
    const line = text.findIndex((each) => each.toLowerCase().includes(PIECE.toLowerCase())) + 1;
    expect(line).toBeGreaterThan(1);
    for (const read of [() => readSettings(store), () => readProjectSettings(project)]) {
      const message = thrownBy(read);
      expectKeyRefused(message, place);
      expect(message).toStartWith(`${file}:${line}: `);
    }
    const { text: answer, isError } = await call("settings_get", {});
    expect(isError).toBe(true);
    expect(answer.toLowerCase()).not.toContain(PIECE.toLowerCase());
  });

  test.each([
    [`[repo_defaults]\nbase_branch = "${KEY}"`, 2, "repo_defaults.base_branch"],
    [`# x\nhost = "${KEY}"`, 2, "host"],
    [`graph_links = "${KEY}"`, 1, "graph_links"],
    [`issue_sync = "${KEY}"`, 1, "issue_sync"],
    [`review_mode = "${KEY}"`, 1, "review_mode"],
    [`host_billing.codex = "${KEY}"`, 1, "host_billing"],
    [`host_billing.made-up-host = "${KEY}"`, 1, "host_billing"],
    [`host_billing."${KEY}" = "api"`, 1, "a name in host_billing"],
    [`[repo_defaults]\nhost_billing.made-up-host = "${KEY}"`, 2, "repo_defaults.host_billing"],
    [`[repos.web]\nhost_billing.made-up-host = "${KEY}"`, 2, "repos.web.host_billing"],
    [`[repos.web]\nbase_branch = "main"\nbranching_strategy = "${KEY}"`, 3, "repos.web.branching_strategy"],
    [`[role_models]\nworker = { model = "${KEY}" }`, 2, "the role worker's model"],
    [`"${KEY}" = 1`, 1, "a setting's name"],
  ])("under an old, an ignored or an unknown name in config.toml is refused at its line (%#)", (text, line, place) => {
    writeFileSync(configFilePath(store.folder), `${text}\n`);
    const message = thrownBy(() => readSettings(store));
    expect(message).toStartWith(`${configFilePath(store.folder)}:${line}: `);
    expect(message).not.toContain("made-up-host");
    expectKeyRefused(message, place);
  });

  test("already in config.toml stops every write until its line is mended, and no write copies it", async () => {
    const file = configFilePath(store.folder);
    const held = `base_branch = "main"\nchecks = ["API_KEY=${KEY} bun test"]\n`;
    writeFileSync(file, held);
    const { text, isError } = await call("settings_set", { checks: ["bun test"] });
    expect(isError).toBe(true);
    expect(text).toContain(`${file}:2: checks has the shape of a key`);
    expect(text).not.toContain(PIECE);
    expect(readFileSync(file, "utf8")).toBe(held);
    expect(JSON.stringify(store.listSettingChanges())).not.toContain(PIECE);
    writeFileSync(file, 'base_branch = "main"\nchecks = ["bun test"]\n');
    expect(readSettings(store).checks).toEqual(["bun test"]);
  });

  test("in a comment of config.toml stops no read and no write", () => {
    writeFileSync(configFilePath(store.folder), `# old: ${KEY}\nbase_branch = "main" # ${KEY}\n`);
    expect(readSettings(store).base_branch).toBe("main");
    expect(readProjectSettings(project).base_branch).toBe("main");
    writeSetting(store, HUMAN, "pr_merger", "human");
    expect(readSettings(store).pr_merger).toBe("human");
  });

  test("in a row from before config.toml is not copied into the file by another setting's write", () => {
    const old = mkdtempSync(path.join(tmpdir(), "tmb-key-row-"));
    const opened = openCopiedProjectStore(old);
    if (!opened.ok) throw opened.error;
    try {
      opened.store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: JSON.stringify(KEY) });
      expectKeyRefused(thrownBy(() => writeSetting(opened.store, HUMAN, "pr_merger", "human")), "base_branch");
      expect(existsSync(configFilePath(opened.store.folder))).toBe(false);
      writeSetting(opened.store, HUMAN, "base_branch", "main");
      writeSetting(opened.store, HUMAN, "pr_merger", "human");
      expect(readFileSync(configFilePath(opened.store.folder), "utf8")).not.toContain(PIECE);
    } finally {
      opened.store.close();
      rmSync(old, { recursive: true, force: true });
    }
  });

  test("in the retired host key is not folded into host_roles by doctor's fix", () => {
    expectKeyRefused(thrownBy(() => removeRetiredKey(`host = "${KEY}"\n`, "host")), "host");
  });

  test.each([[{ [CARD]: KEY }], [{ [CARD]: [KEY, "opus"] }], [{ [KEY]: "opus" }], [{ issue_sync: KEY }]])("is refused on a card, saying where a key belongs (%#)", async (answers) => {
    expect(await refusedAndNowhere("settings_answer", { answers }, PIECE)).toContain(BELONGS);
  });

  test("on a remote's own label leaves its lists readable, as no one typed it as a setting", () => {
    const read = settingsFromRemoteLists({ labels: [{ name: "a", description: KEY }], types: null, fields: null, openMilestone: null });
    expect(Object.keys(read.labels.other!)).toEqual(["a"]);
  });
});

describe("an ordinary value of a setting", () => {
  const HASH = "0123456789abcdef".repeat(4);
  const PLAIN: [SettingName, unknown][] = [
    ["base_branch", "main"],
    ["base_branch", `release/${HASH}`],
    ["base_branch", HASH.slice(0, 40)],
    ["base_branch", `users/sk-${HASH.slice(0, 40)}`],
    ["base_branch", `sk-${HASH}`],
    ["base_branch", "feat/sk-learn-pipeline-for-the-nightly-classifier-and-its-many-reports"],
    ["base_branch", "task-sk-refactor-the-settings-reader-and-every-one-of-its-callers"],
    ["checks", ['test -n "$API_KEY" && bun test', "OPENAI_API_KEY=$OPENAI_API_KEY bun test", "ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY:?} make e2e", `git diff ${HASH.slice(0, 40)} --stat`, "pytest -k sk-llama-3-8b-instruct", `docker run app@sha256:${HASH}`]],
    ["base_branch", "users/sk-add_retry_to_uploader"],
    ["base_branch", "users/sk-add_oauth2_to_uploader"],
    ["checks", ["bun test locales/sk-translations_and_fonts"]],
    // Plain words after a vendor's word.
    ["base_branch", "sk-admin-dashboard-redesign"],
    ["base_branch", "sk-proj-management-dashboard"],
    ["base_branch", "feat/sk-admin-translations-update"],
    ["checks", ["bun test locales/sk-admin-translations_and_fonts.test.ts"]],
    // A scan for a private key's header, literal or as a pattern, holds no key.
    ["checks", [`! grep -rn -e '${PRIVATE_HEADER}' src/components/authentication/providers`, `! git grep -e "${PRIVATE_HEADER}"`, PRIVATE_HEADER]],
    ["checks", [`! grep -rPzo '${PRIVATE_HEADER}\\s*[A-Za-z0-9+/=]{20,}' src`, `! grep -rE '-----BEGIN ([A-Z]+ )?PRIVATE KEY-----' src`, `! grep -rE '${PRIVATE_HEADER}|${PRIVATE_HEADER.replace("RSA ", "")}' src`]],
    ["pr_tests", { command: `! grep -r -- '${PRIVATE_HEADER}' src`, report: "out.xml" }],
    ["shared_folders", ["node_modules", "apps/web/.venv", "packages/sk-learn-helpers-and-other-things/node_modules"]],
    ["account", ["octo-cat", "a".repeat(39)]],
    ["issue_remote", "octo/sk-support-classifier"],
    ["labels", { groups: { area: { labels: { "area/sk-tokens": "What reads an sk- or ghp_ token" } } }, other: { "good first issue": "Small" } }],
    ["types", { Bug: "Something broken" }],
    ["fields", { Priority: ["P0", "P1"] }],
    ["pr_tests", { command: "bun test --reporter=junit", report: ".tmb-pr-tests.xml" }],
    ["repos", { "apps/sk-learn-and-other-long-names": { base_branch: "main", checks: ["test -n \"$API_KEY\""] } }],
  ];

  test.each(PLAIN)("is stored and read back: %s (%#)", (name, value) => {
    writeSetting(store, HUMAN, name, value);
    expect(readSettings(store)[name] as unknown).toEqual(value);
  });

  test("such as this repo's own checks is stored and read back", () => {
    const { scripts } = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> };
    const checks = [...Object.keys(scripts).map((name) => `bun run ${name}`), ...Object.values(scripts)];
    expect(checks.length).toBeGreaterThan(5);
    writeSetting(store, HUMAN, "checks", checks);
    expect(readSettings(store).checks).toEqual(checks);
  });
});

describe("the shape of a key in a setting", () => {
  const OTHERS = [
    made(["sk", ""].join("-"), 32),
    made(["sk", "svcacct", ""].join("-"), 90),
    made(["sk", "admin", ""].join("-"), 90),
    made(["gl", "pat-"].join(""), 20),
    made(["xo", "xb-"].join(""), 40),
    `${["ey", "J"].join("")}${["Ab1c".repeat(5), "Ab1c".repeat(8), "Ab1c".repeat(8)].join(".")}`,
  ];
  test.each([...KEYS, ...OTHERS])("is known for each vendor's key (%#)", (key) => {
    expect(hasKeyShape(key)).toBe(true);
    expect(withoutKeys(key)).not.toContain(PIECE);
  });

  test.each([
    ["whole", PRIVATE_KEY],
    ["with no end", `${PRIVATE_HEADER}\n${PRIVATE_BODY}`],
    ["on one line", PRIVATE_KEY.replaceAll("\n", " ")],
    ["with its line ends escaped", PRIVATE_KEY.replaceAll("\n", "\\n")],
    ["with Windows line ends", PRIVATE_KEY.replaceAll("\n", "\r\n")],
    ["encrypted", ENCRYPTED_PRIVATE_KEY],
  ])("is known for a private key %s", (_, key) => {
    expect(hasKeyShape(`KEY='${key}'`)).toBe(true);
  });

  test.each([
    ["as many small letters and digits as some vendors' keys have", "0a1b2c3d".repeat(4)],
    ["one character more than a hash", `${"0a1b2c3d".repeat(5)}0`],
    ["a hash's length, with a letter no hash has", "0a1b2c3z".repeat(5)],
    ["a hash's length, with a capital", "0A1b2c3d".repeat(5)],
  ])("is known after sk- for %s", (_, run) => {
    const key = ["sk", run].join("-");
    expect(hasKeyShape(key)).toBe(true);
    expect(withoutKeys(`it is ${key}.`)).toBe("it is <removed>.");
  });

  test.each([`sk-${"0a1b2c3d".repeat(5)}`, `sk-${"0a1b2c3d".repeat(8)}`, "sk-add-retry-to-the-uploader", "sk-add_oauth_2_to_uploader"])("is not a name that starts with sk-, which stays in a message (%#)", (name) => {
    expect(hasKeyShape(`users/${name}`)).toBe(false);
    expect(withoutKeys(`on users/${name}, pushed`)).toBe(`on users/${name}, pushed`);
  });

  test("a private key's header alone has none", () => {
    expect(hasKeyShape(PRIVATE_HEADER)).toBe(false);
  });

  test.each(["sk-add_retry_to_uploader", "sk-translations_and_fonts_for_every_locale", "sk-add_oauth2_to_uploader"])("is not a branch of plain words: %s", (name) => {
    expect(hasKeyShape(`users/${name}`)).toBe(false);
  });
});

describe("what follows a vendor's word after sk-", () => {
  const VENDORS = [["ant"], ["ant", "api03"], ["ant", "admin01"], ["proj"], ["svcacct"], ["admin"], ["or", "v1"]].map((words) => ["sk", ...words, ""].join("-"));
  const KEY_TAILS = [
    "Ab1c".repeat(20),
    "0a1b2c3d".repeat(8),
    ["Ab1c".repeat(5), "Ab1c".repeat(6), "Ab1c".repeat(5)].join("-"),
    ["Ab1c".repeat(5), "Ab1c".repeat(6), "Ab1c".repeat(5)].join("_"),
    // One part alone tells the key: a capital, letters and digits mixed, a long run of letters, a long number, an empty part.
    "plain-words_and-Then-more-words",
    "plain-words_and-more-words-a1b",
    `plain-words-${"abcd".repeat(4)}-and-more`,
    "plain-words-and-more-123",
    "plain-words--and-more-words",
    "plain-words-and-more-words-",
    // One long run of small letters is no two words.
    "abcd".repeat(4),
  ];
  test.each(VENDORS.flatMap((vendor) => KEY_TAILS.map((tail) => vendor + tail)))("is a key unless all of it is plain words (%#)", (key) => {
    for (const text of [key, `feat/${key}`, `API_KEY='${key}' bun test`, `a\\n${key}`]) expect(hasKeyShape(text)).toBe(true);
    expect(withoutKeys(`it is ${key}.`)).toBe("it is <removed>.");
  });

  test.each(["ant", "proj", "svcacct", "admin", "or-v1"])("is a name when all of it is plain words, which a message still loses: %s", (vendor) => {
    for (const words of ["dashboard-redesign", "add_oauth_2_to-uploader", `${"a".repeat(15)}-b`]) {
      const name = `sk-${vendor}-${words}`;
      for (const text of [name, `feat/${name}`, `mask-${name}`, `${name}.git`, `${name}-sk-admin-${words}`]) expect(hasKeyShape(text)).toBe(false);
      expect(withoutKeys(`it is ${name}.`)).toBe("it is <removed>.");
    }
  });

  test("is a key after a name in the same word, or in the next one", () => {
    const key = `${VENDORS[3]}${"Ab1c".repeat(10)}`;
    for (const between of ["-", "_", "/", " "]) expect(hasKeyShape(`sk-admin-dashboard-redesign${between}${key}`)).toBe(true);
  });

  test("is told however long it is", () => {
    for (const unit of ["-ab", "-a", "_12", "-sk-admin", `-${"a".repeat(15)}`]) {
      const name = `sk-admin-dashboard${unit.repeat(Math.ceil(1_000_000 / unit.length))}`;
      const start = performance.now();
      expect(hasKeyShape(name)).toBe(false);
      expect(hasKeyShape(`${name}-Ab1c`)).toBe(true);
      expect(withoutCredentials(`https://h.example/${name}`) === `https://h.example/${name}`).toBe(true);
      expect(performance.now() - start).toBeLessThan(5_000);
    }
  });
});

describe("a private key in a text that is cleaned", () => {
  const END = PRIVATE_HEADER.replace("BEGIN", "END");
  const AFTER = "\n  1a2b3c4 fix the parser\nReview the branch first, then push again.";

  test.each([
    ["at the end", `scan for ${PRIVATE_HEADER}`],
    ["before other commits and the way on", `it brings 2 commits:\n  9f8e7d6 refuse ${PRIVATE_HEADER}${AFTER}`],
    ["before a whole commit hash", `${PRIVATE_HEADER}\n${"1a2b3c4d".repeat(5)} fix the parser`],
    ["before a path", `${PRIVATE_HEADER} src/components/authentication/providers holds it`],
    ["twice", `${PRIVATE_HEADER}\n${PRIVATE_HEADER}${AFTER}`],
    ["with its end line quoted too", `from ${PRIVATE_HEADER} to ${END}${AFTER}`],
  ])("a header with no key after it is kept, with all the text: %s", (_, text) => {
    expect(withoutKeys(text)).toBe(text);
  });

  test.each([
    ["whole", PRIVATE_KEY],
    ["whole, on one line", PRIVATE_KEY.replaceAll("\n", " ")],
    ["whole, its line ends escaped", PRIVATE_KEY.replaceAll("\n", "\\n")],
    ["whole, with Windows line ends", PRIVATE_KEY.replaceAll("\n", "\r\n")],
    ["whole, each line quoted", PRIVATE_KEY.replaceAll("\n", "\n> ")],
    ["whole, encrypted", ENCRYPTED_PRIVATE_KEY],
    ["cut after a line", `${PRIVATE_HEADER}\n${PRIVATE_BODY}`],
    ["cut within a line", `${PRIVATE_HEADER}\n${PRIVATE_BODY}\n${PIECE}`],
    ["cut within its first line", `${PRIVATE_HEADER}\n${PIECE}`],
  ])("a key is removed, and the text around it stays: %s", (_, key) => {
    const text = `a header, ${PRIVATE_HEADER}, then a key:\n${key}${AFTER}`;
    const clean = withoutKeys(text);
    expect(clean).not.toContain(PIECE);
    expect(clean).toStartWith(`a header, ${PRIVATE_HEADER}, then a key:\n<removed>`);
    expect(clean).toEndWith(AFTER);
  });
});

describe("a private key that is cut off", () => {
  const QUOTED = (text: string): string => text.replaceAll("\n", "\n> ");
  const SMALL = "ab3cde";

  test.each([
    ["with a last piece of small letters and digits", `\n${PRIVATE_BODY}\n${SMALL}`],
    ["with a last piece of small letters", `\n${PRIVATE_BODY}\n${PRIVATE_BODY}\nabcde`],
    ["quoted, after a line", QUOTED(`\n${PRIVATE_BODY}\n${PRIVATE_BODY}`)],
    ["quoted, within a line", QUOTED(`\n${PRIVATE_BODY}\n${PIECE}`)],
    ["quoted, with a last piece of small letters", QUOTED(`\n${PRIVATE_BODY}\n${SMALL}`)],
    ["with its line ends escaped", `\\n${PRIVATE_BODY}\\n${SMALL}`],
    ["on one line", ` ${PRIVATE_BODY} ${SMALL}`],
    ["within its first line, after six letters", "\nMIIEvQ"],
    ["within its first line, with no digit", "\nMIIEvQIBADANBg"],
    ["after two letters", "\nMI"],
    ["encrypted, within its first line", `\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${"0A".repeat(16)}\n\n${SMALL}`],
    ["encrypted and quoted", QUOTED(`\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${"0A".repeat(16)}\n\n${PRIVATE_BODY}\n${SMALL}`)],
  ])("leaves none of its characters: %s", (_, body) => {
    for (const after of ["", "\n", "\n  1a2b3c4 fix the parser\nThen push again.", '"', "…"]) expect(withoutKeys(`it holds ${PRIVATE_HEADER}${body}${after}`)).toBe(`it holds <removed>${after}`);
  });

  test.each([
    ["words on the next line", "\nthen push again"],
    ["a commit's line", "\n1a2b3c4 fix the parser"],
    ["a quoted line of words", "\n> then push again"],
  ])("leaves the text after it: %s", (_, after) => {
    expect(withoutKeys(`${PRIVATE_HEADER}\n${PRIVATE_BODY}${after}`)).toBe(`<removed>${after}`);
  });

  test.each(["\n> then push again", "\nMain branch first", " > out.txt", "\ndone"])("a header alone stays, with the text after it (%#)", (after) => {
    expect(withoutKeys(`${PRIVATE_HEADER}${after}`)).toBe(`${PRIVATE_HEADER}${after}`);
  });
});

// A key of made-up characters with no order, so a piece of it is in no other text here.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
let state = 7;
const line = (length: number): string => Array.from({ length }, () => ALPHABET[(state = (state * 1103515245 + 12345) & 0x7fffffff) >>> 25]!).join("");

describe("two secrets, one right after the other", () => {
  const word = (length: number): string => line(length).replace(/[+/]/g, "7");
  const VENDORS: [string, () => string][] = [
    ...["gh" + "p_", "github" + "_pat_", "gl" + "pat-", "s" + "k-", "s" + "k-ant-", "s" + "k-proj-", "s" + "k-kimi-", "xo" + "xb-", "AI" + "za", "gs" + "k_", "xa" + "i-", "h" + "f_"].map((prefix): [string, () => string] => [prefix, () => `${prefix}${word(40)}`]),
    ["AK" + "IA", () => `${"AK" + "IA"}${word(16).toUpperCase()}`],
    ["a JSON Web Token", () => `${"ey" + "J"}${word(20)}.${word(20)}.${word(12)}_${word(12)}`],
    ["a JSON Web Token with a long header", () => `${"ey" + "J"}${word(12)}-${word(20)}.${word(20)}.${word(24)}`],
  ];
  const LINE_ENDS = ["\n", "\r\n", "\\n", " ", "\n> "];
  const body = (lineEnd: string): string => [PRIVATE_HEADER, `MIIE${line(60)}`, line(64), ""].join(lineEnd);
  const PRIVATE: [string, () => string][] = LINE_ENDS.flatMap((lineEnd): [string, () => string][] => [
    [`whole, ${JSON.stringify(lineEnd)}`, () => `${body(lineEnd)}${line(20)}==${lineEnd}${PRIVATE_HEADER.replace("BEGIN", "END")}`],
    [`cut after a line, ${JSON.stringify(lineEnd)}`, () => body(lineEnd).slice(0, -lineEnd.length)],
    [`cut in its last line, ${JSON.stringify(lineEnd)}`, () => `${body(lineEnd)}${line(8)}B`],
    [`cut in a long line, ${JSON.stringify(lineEnd)}`, () => `${body(lineEnd)}${line(30)}`],
  ]);
  const BETWEEN = [" ", "\n", "\r\n", "\\n", "\\\\n", "\\r\\n", '"', "'", "> ", "\n> "];
  // A token's shape may take the letter of an escape before it.
  const ONLY_MARKS = /^(?:<removed>|\s|\\[nr]?|["'>])*$/;

  /** Every ordered pair of `first` and `second`, with each of `between`: nothing of either stays. */
  function expectNothingLeft(first: readonly [string, () => string][], second: readonly [string, () => string][], between: readonly string[]): void {
    for (const [a, one] of first)
      for (const [b, two] of second)
        for (const mark of between) {
          const left = withoutKeys(`${one()}${mark}${two()}`);
          if (!ONLY_MARKS.test(left)) throw new Error(`${a}, then ${JSON.stringify(mark)}, then ${b}: ${left.length} characters stay`);
        }
  }

  test("a vendor's key after or before a private key goes whole, with nothing between them too", () => {
    expectNothingLeft(PRIVATE, VENDORS, ["", ...BETWEEN]);
    expectNothingLeft(VENDORS, PRIVATE, ["", ...BETWEEN]);
  });

  test("two private keys, and two vendors' keys, go whole", () => {
    expectNothingLeft(PRIVATE, PRIVATE, ["", ...BETWEEN]);
    expectNothingLeft(VENDORS, VENDORS, BETWEEN);
  });

  test("an address keeps its host beside any key", () => {
    const ADDRESSES: [string, string][] = [
      [`https://ana:p?key=${PIECE}@h.example/r`, "https://h.example/r"],
      [`https://ana@corp.example:pa#${PIECE}@h.example/r`, "https://h.example/r"],
      [`https://h.example/r?token=${PIECE}&b=2`, "https://h.example/r?b=2"],
      [`ssh://git:${PIECE}@h.example/r`, "ssh://git@h.example/r"],
    ];
    for (const [address, clean] of ADDRESSES)
      for (const [, secret] of [...PRIVATE, ...VENDORS])
        for (const mark of [" ", "\n", '"']) {
          expect(withoutKeys(`${address}${mark}${secret()}`)).toBe(`${clean}${mark}<removed>`);
          expect(withoutKeys(`${secret()}${mark}${address}`)).toBe(`<removed>${mark}${clean}`);
        }
  });

  test("the last piece of a cut-off key goes whatever stands after it", () => {
    for (const lineEnd of LINE_ENDS)
      for (const piece of ["Ab", "Ab1cAb1cAb1", "ab3cde", `${line(18)}B`])
        for (const after of ["_name", "-name", ".md", ".md holds it", "@h", "--", "...", "_", "."]) expect(withoutKeys(`${body(lineEnd)}${piece}${after}`)).toBe(`<removed>${after}`);
  });
});

describe("a private key as a value", () => {
  const LINES = [`MIIE${line(60)}`, line(64), line(30)];
  const PLACES: [string, string, string][] = [
    ["a query's private_key", "at https://h.example/r?private_key=", "&b=2"],
    ["a query's key, at the end", "at https://h.example/r?a=1&key=", ""],
    ["a form's token", "a=1&token=", "&b=2"],
    ["a form's first field", "private_key=", "&b=2"],
    ["a quoted address", "'https://h.example/r?private_key=", "' failed"],
    ["JSON", '{"key":"', '","b":1}'],
  ];

  test.each(PLACES)("leaves none of its characters, whole or cut off anywhere: %s", (_, before, after) => {
    for (const lineEnd of ["\n", "\r\n", "\\n", "\n> ", " "]) {
      const body = LINES.join(lineEnd);
      const whole = `${PRIVATE_HEADER}${lineEnd}${body}${lineEnd}${PRIVATE_HEADER.replace("BEGIN", "END")}`;
      expect(withoutKeys(`${before}${whole}${after}`)).toBe(`${before}<removed>${after}`);
      expect(withoutKeys(withoutCredentials(`${before}${whole}${after}`))).toBe(`${before}<removed>${after}`);
      for (let length = 1; length <= body.length; length += 1) {
        // Only a line end may follow what is taken out: a cut can fall within one.
        const clean = withoutKeys(`${before}${PRIVATE_HEADER}${lineEnd}${body.slice(0, length)}${after}`);
        expect(clean).toStartWith(`${before}<removed>`);
        expect(clean).toEndWith(after);
        expect(clean.slice(before.length + "<removed>".length, clean.length - after.length)).toMatch(/^(?:\s|\\n?|>)*$/);
      }
    }
  });
});

/** Every model tmb names for a host: the ones its adapter offers or lists, and the words that stand for one. */
const SHIPPED: Readonly<Record<string, readonly string[]>> = {
  "claude-code": ["claude-opus-5-5", "claude-sonnet-5-5", "opus", "sonnet", "haiku", "fable", "inherit"],
  codex: ["gpt-6.2-sol", "gpt-6-luna"],
  antigravity: [
    ...["flash", "pro", "gemini-pro-orchestrator", "gemini-pro-orchestrator-neon"],
    ...["low", "medium", "high", "xhigh"].flatMap((effort) => ["gemini-4-neon", "gemini-4-hydrogen", "gemini-helium"].map((family) => `${family}-${effort}`)),
    ...["low", "medium", "high"].map((effort) => `gemini-4-carbon-${effort}`),
  ],
};

/** Forms no file here may name: a provider's path, a [1m] suffix, session forms, Bedrock, Vertex and OpenRouter. */
const LONG_NAMES = [
  "session",
  "Session",
  "opus",
  "claude-opus-5-5[1m]",
  "claude-sonnet-5-5-20991231",
  "us.anthropic.claude-sonnet-5-5-v1:0",
  "global.anthropic.claude-opus-5-5-20991231-v1:0",
  "arn:aws:bedrock:us-east-1:123456789012:inference-profile/us.anthropic.claude-sonnet-5-5-v1:0",
  "arn:aws:bedrock:eu-west-1:123456789012:application-inference-profile/a1b2c3d4e5f6",
  "claude-sonnet-5-5@20991231",
  "projects/my-project-123/locations/us-east5/publishers/anthropic/models/claude-opus-5-5@20991231",
  "arn:aws:bedrock:us-gov-west-1:123456789012:provisioned-model/a1b2c3d4e5f6g7h8i9j0",
  "bedrock/converse/us.meta.llama4-maverick-17b-instruct-v1:0",
  "projects/123456789012/locations/europe-west4/endpoints/1234567890123456789",
  "openrouter/anthropic/claude-sonnet-5-5",
  "ollama/hf.co/unsloth/DeepSeek-R1-Distill-Qwen-32B-GGUF:UD-Q4_K_XL",
  "registry.ollama.ai/library/qwen3-coder:480b-a35b-instruct-q4_K_M",
  "meta-llama/llama-4-maverick-17b-128e-instruct:free",
  "nousresearch/deephermes-3-llama-3-8b-preview:free",
  "cognitivecomputations/dolphin-mistral-24b-venice-edition:free",
  "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct",
  "hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M",
  "xai/grok-code-fast-1",
  "xai-grok-4-fast-reasoning-latest",
  "skt/A.X-4.0",
  "mask-sk-base-uncased-finetuned",
  "task-specific-routing-model-preview-20991231",
  "ft:gpt-4.1-mini-2025-04-14:my-org:custom-suffix-name:AbC123xYz",
  // sk- at a word's start, with words after it.
  "ollama/sk-llama-3-8b-instruct",
  "sk-kimi-k2-instruct-0905",
  "ft:gpt-4o-mini:acme:sk-support-classifier:abc",
];

/** Every word of the repo's sources, price list, tests and docs that starts as a model's name does. */
function modelNamesInRepo(): string[] {
  const names = new Set<string>();
  const NAME = /(?:[a-z0-9-]+[./])*(?:claude|gpt|gemini|codex|o[1-9]|llama|mistral|deepseek|qwen|grok|kimi|glm)[-.\/][A-Za-z0-9._:\/@[\]-]*/g;
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const at = path.join(folder, entry.name);
      if (entry.name === "node_modules") continue;
      if (entry.isDirectory()) walk(at);
      else if (/\.(ts|tsx|md|json|yaml|yml|toml|html|txt)$/.test(entry.name)) for (const [name] of readFileSync(at, "utf8").matchAll(NAME)) names.add(name);
    }
  };
  for (const folder of ["src", "scripts", "tests", "docs", "prompts"]) walk(path.join(REPO, folder));
  return [...names];
}

describe("a real model name", () => {
  test("in the repo's price list, tests, docs and sources has no key's shape", () => {
    const names = modelNamesInRepo();
    expect(names.length).toBeGreaterThan(100);
    expect(names.filter(hasKeyShape)).toEqual([]);
  });

  test.each(Object.entries(SHIPPED).flatMap(([host, names]) => names.map((name) => [host, name] as const)))("that tmb ships for %s is taken: %s", (host, model) => {
    expect(validateSetting("role_models", { [host]: { worker: { model, effort: "xhigh" } } })[host]!.worker).toEqual({ model, effort: "xhigh" });
  });

  test.each(LONG_NAMES)("is taken as typed: %s", (name) => {
    expect(validateSetting("role_models", { "claude-code": { worker: { model: name } } })["claude-code"]!.worker!.model.toLowerCase()).toBe(name.toLowerCase());
  });
});

describe("the shapes on a long text", () => {
  const LENGTH = 1_000_000;
  // A test's limit counts clock time, so it leaves room for a machine ten times slower.
  const TIME_LIMIT_MS = 120_000;
  const filled = (unit: string): string => unit.repeat(Math.ceil(LENGTH / unit.length)).slice(0, LENGTH);
  const BEGIN = "-----BEGIN" + " ";
  const PEM = BEGIN + "PRIVATE" + " KEY-----";
  // Each almost a key, over and over, so that a shape which reads on from every start would take minutes.
  test.each([
    ...["eyJ-", "-eyJ", "eyJaaaaaaaa-", "eyJaaaaaaaa.", "eyJaaaaaaaa.a.", "-eyJa.bbbbbbbb.bbbbbbbb", "sk-", "sk-a-", "sk-or-v1", "sk-or-v1-", "sk-admin-", "sk-admin-ab-", "xoxb-", "AIza-", "glpat-", "gsk_", "-", "a"].map((unit) => [unit, filled(unit)]),
    ["BEGIN, repeated", filled(BEGIN)],
    ["BEGIN, then letters", BEGIN + filled("A")],
    ["BEGIN, then the words", BEGIN + filled("PRIVATE KEY ")],
    ["a private key with no end", PEM + filled("-----END ")],
    ["a private key's header, repeated", filled(`${PEM}\n`)],
    ["a private key's header, then line ends", PEM + filled("\n")],
    ["a private key's header, then backslashes", PEM + filled("\\")],
    ["sk- before letters with no digit", "sk-" + filled("a")],
    ["a private key's header, then quote marks", PEM + filled("> ")],
    ["a private key's lines, quoted", PEM + filled(`\n> ${PRIVATE_BODY}`)],
    ["sk- before words", "sk-" + filled("ab-")],
    ["an address with no end", "https://" + filled("a?b@")],
    ["an address of backslashes", `https://${filled("\\")}@h`],
    ...["://", "?token", "?token=", "&a=", "&token=a&", "a@", "aaaaaaaaaaaaaaaaaaaa@", "ssh://a@"].map((unit) => [`${unit}, repeated`, filled(unit)]),
    ["a private key whose end never closes", PEM + filled("-----END PRIVATE KEY ")],
  ])("are read in linear time (%s)", (_, text) => {
    const took = processorMs(() => {
      withoutKeys(text!);
      hasKeyShape(text!);
    });
    // About 50 ms on a laptop; the room is for a slower machine.
    expect(took).toBeLessThan(5_000);
  }, TIME_LIMIT_MS);

  test("take under half a second for 100,000 characters of any kind after any shape's start", () => {
    const line = `${PEM}\n${PRIVATE_BODY}`;
    const encrypted = `${PEM}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES`;
    const starts = [BEGIN, PEM, line, `${line}\nab3`, `${line} ab3`, `${PEM}\nMI`, encrypted, `${encrypted}\nab`, "sk-", "sk-or-v1", "sk-admin-ab-", "xoxb-", "AIza", "eyJaaaaaaaa.", "https://", "ssh://a:", "https://a?", "https://h?token=", "x&key", `${"a".repeat(20)}@`];
    const units = [" ", "\n", "\r\n", "\t", ">", "\n> ", "\\", "\\n", "a", "A", "1", "-", "=", ".", "@", "?", "&", '"', "'", "a@", "&a="];
    for (const start of starts)
      for (const unit of units) {
        const text = `${start}${filled(unit).slice(0, 100_000)}!`;
        const took = processorMs(() => {
          withoutKeys(text);
          withoutCredentials(text);
          hasKeyShape(text);
        });
        if (took >= 500) throw new Error(`${JSON.stringify(unit)} after ${starts.indexOf(start)} took ${took} ms`);
      }
  }, TIME_LIMIT_MS);

  test("hide no credential from a query's cleaning by their length", () => {
    expect(withoutCredentials(`https://h/r?token=${filled("a")}`)).toBe("https://h/r");
    expect(withoutCredentials(`https://h/r?a=b${"&token=x".repeat(LENGTH / 5)}`)).toBe("https://h/r?a=b");
  });

  // Longer units, put together from the shapes' own starts and marks. A shape that reads on from each of them takes
  // sixteen times as long for four times the text; one that reads each character a fixed number of times, four times.
  const ADDRESS = "https://" + "a:b";
  const JWT_START = "ey" + "J";
  const PARTS = [JWT_START, "AI" + "za", ADDRESS, "ssh://a@", "@", "&token=x@", "'", ".aaaaaaaa", PEM, PRIVATE_BODY, BEGIN];
  const UNITS = [...PARTS, ...PARTS.flatMap((one) => PARTS.map((two) => one + two))];
  const took = (text: string): number =>
    processorMs(() => {
      withoutKeys(text);
      withoutCredentials(text);
      hasKeyShape(text);
    });
  test.each([
    ["nothing", ""],
    ["a private key's header", PEM],
    ["an address", ADDRESS],
    ["a query field", "https://h?token="],
  ])("grow about linearly with units of several shapes after %s", (_, start) => {
    for (const unit of UNITS)
      for (const end of ["+", "@h"]) {
        const text = (length: number): string => start + unit.repeat(Math.ceil(length / unit.length)).slice(0, length) + end;
        // What takes half a second at 100,000 characters by growing with the square takes 30 ms at 25,000: only the slow ones are read at both lengths.
        if (took(text(25_000)) < 15) continue;
        // One reading can come out high, as when memory is collected during it, so the fastest of up to five counts.
        let [short, long] = [Infinity, Infinity];
        const grows = (): boolean => {
          short = Math.min(short, took(text(25_000)));
          long = Math.min(long, took(text(100_000)));
          return long > 250 && long / short > 8;
        };
        if ([1, 2, 3, 4, 5].every(grows)) throw new Error(`${JSON.stringify(unit)} and ${JSON.stringify(end)} grow ${(long / short).toFixed(1)} times, to ${long.toFixed(0)} ms`);
      }
  }, TIME_LIMIT_MS);
});
