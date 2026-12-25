// A key pasted where a model is named, and in the other settings' refused values (trustmybot/tmb#1059):
// refused, repeated nowhere and stored nowhere, while every real model name is still taken.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hasKeyShape, withoutKeys } from "../../../../src/engine/platform/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { configFilePath, readSettings, registerHostModels, validateSetting, writeSetting } from "../../../../src/engine/workspace/index.ts";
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
      expect(text).toContain("has the shape of an API key");
    }
  });

  test.each(typedForms(KEY))("written in config.toml by hand is refused at its line, not repeated (%#)", async (typed) => {
    const file = configFilePath(store.folder);
    writeFileSync(file, `base_branch = "main"\n[role_models.claude-code]\nworker = { model = ${JSON.stringify(typed)} }\n`);
    expect(() => readSettings(store)).toThrow(`${file}:3: the role worker's model has the shape of an API key`);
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
    expect(message).toStartWith(`${file}:3: the role worker's effort has the shape of an API key`);
    expect(message).not.toContain(PIECE);
  });

  test("a key stored would be found by the search of the project's files", async () => {
    const name = "made-up-model-name-1";
    await call("settings_set", { role_models: { "claude-code": { worker: { model: name } } } });
    expect(filesHolding(name).length).toBeGreaterThan(1);
  });

  test("is refused for a host that lists its models, without the list naming it", () => {
    registerHostModels("host-listed", { knownModels: ["model-a"] });
    let message = "";
    try {
      validateSetting("role_models", { "host-listed": { worker: { model: KEY } } });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("has the shape of an API key");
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
    ["host_billing", { host_billing: { "claude-code": KEY } }],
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
  const filled = (unit: string): string => unit.repeat(Math.ceil(LENGTH / unit.length)).slice(0, LENGTH);
  const BEGIN = "-----BEGIN" + " ";
  const PEM = BEGIN + "PRIVATE" + " KEY-----";
  // Each almost a key, over and over, so that a shape which reads on from every start would take minutes.
  test.each([
    ...["eyJ-", "-eyJ", "eyJaaaaaaaa-", "eyJaaaaaaaa.", "eyJaaaaaaaa.a.", "-eyJa.bbbbbbbb.bbbbbbbb", "sk-", "sk-a-", "sk-or-v1", "xoxb-", "AIza-", "glpat-", "gsk_", "-", "a"].map((unit) => [unit, filled(unit)]),
    ["BEGIN, repeated", filled(BEGIN)],
    ["BEGIN, then letters", BEGIN + filled("A")],
    ["BEGIN, then the words", BEGIN + filled("PRIVATE KEY ")],
    ["a private key with no end", PEM + filled("-----END ")],
    ["a private key whose end never closes", PEM + filled("-----END PRIVATE KEY ")],
  ])("are read in linear time (%s)", (_, text) => {
    const start = performance.now();
    withoutKeys(text!);
    hasKeyShape(text!);
    // About 50 ms on a laptop; the room is for a busy machine.
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
