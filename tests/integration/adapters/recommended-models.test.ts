// Onboarding on Claude Code end to end: the engine's questions over the adapter's model offers, laid
// out for AskUserQuestion, the Human's picks stored, and each shipped role's pair in its agent file.
// Then the default pairs on every host: what init writes, what onboarding asks, and what a role starts on.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { ASK_TOOL } from "../../../src/adapters/claude-code/host.ts";
import { adapter } from "../../../src/adapters/claude-code/index.ts";
import { adapterById, type HostAdapter, HOST_ADAPTERS, readConflictLog } from "../../../src/adapters/index.ts";
import { InitCommand } from "../../../src/cli/commands/init.ts";
import { runInit, type SetupOptions } from "../../../src/cli/commands/setup.ts";
import type { Runtime } from "../../../src/cli/program/index.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";
import { hostStartToRun, onboardAnswer, settingsSet } from "../../../src/engine/tools/handlers/index.ts";
import { type HostRoleModels, readSettings, subagentRolesOf, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { isolateCodexHome, isolateCodexProgram } from "../../lib/codex-home.ts";
import { fakeEnv } from "../../lib/feedback.ts";
import { antigravityNotInstalledFolder } from "../../lib/fake-host.ts";
import { initLogLines } from "../../lib/init-log.ts";
import { questionsAsGiven } from "../../lib/questions-as-given.ts";
import { olderSessionQuestions } from "../../lib/setup-questions.ts";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);
isolateCodexProgram();
isolateCodexHome();

// Init asks Antigravity for its models, so a stand-in that fails every call hides the machine's own.
const machinePath = process.env.PATH;
let noAntigravity: string;
beforeAll(() => {
  noAntigravity = mkdtempSync(path.join(tmpdir(), "tmb-no-agy-"));
  process.env.PATH = [antigravityNotInstalledFolder(noAntigravity), machinePath ?? ""].join(path.delimiter);
});
afterAll(() => {
  process.env.PATH = machinePath;
  rmSync(noAntigravity, { recursive: true, force: true });
});

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-claude-models-"));
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  const opened = openRecord({}, project);
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project, questionUi: askUserQuestion, modelAdvice: adapter.recommendModels, host: adapter.id });

/** The cards an older session shows, which asked each role's model. */
const olderCards = () => askUserQuestion.layOut(olderSessionQuestions(store, project, { models: adapter.recommendModels, host: adapter.id })) as AskUserQuestionLayout;

describe("an older session's questions on Claude Code", () => {
  test("ask issue sync, the worker's model and the reviewer's on one card, and no workflow, Opus at medium effort first, within the tool's limits", async () => {
    const layout = olderCards();
    expect(layout.tool).toBe(ASK_TOOL.name);
    expect(layout.cards).toHaveLength(1);
    const asked = layout.cards.flatMap((card) => card.questions);
    expect(asked.map((question) => question.header)).toEqual(["Issue sync", "Worker model", "Review model"]);
    for (const model of asked.slice(1)) {
      expect(model.options.map((option) => option.label)).toEqual(["Opus, medium effort (Recommended)", "Opus, high effort", "Sonnet, medium effort", "Same as this session"]);
      expect(model.multiSelect).toBe(false);
    }
    for (const card of layout.cards) {
      expect(card.questions.length).toBeLessThanOrEqual(ASK_TOOL.maxQuestions);
      for (const question of card.questions) {
        expect(question.header.length).toBeLessThanOrEqual(ASK_TOOL.headerLength);
        expect(question.options.length).toBeGreaterThanOrEqual(ASK_TOOL.minOptions);
        expect(question.options.length).toBeLessThanOrEqual(ASK_TOOL.maxOptions);
        for (const option of question.options) expect(option.label.length).toBeLessThanOrEqual(ASK_TOOL.labelLength);
      }
    }
  });

  test("the Human's picks are stored, and each role's agent file then carries its model and effort", async () => {
    const layout = olderCards();
    const answers: Record<string, string> = {};
    for (const question of layout.cards.flatMap((card) => card.questions)) {
      if (question.header === "Worker model") answers[question.question] = question.options[0]!.label;
      if (question.header === "Review model") answers[question.question] = "Same as this session";
    }
    onboardAnswer(store, PLANNER, { answers }, context());
    expect(readSettings(store).role_models).toEqual({ "claude-code": { worker: { model: "opus", effort: "medium" }, reviewer: { model: "session" } } });
    adapter.writeRoles(project, subagentRolesOf(store, adapter.id));
    const worker = readFileSync(path.join(project, ".claude", "agents", "worker.md"), "utf8");
    const reviewer = readFileSync(path.join(project, ".claude", "agents", "reviewer.md"), "utf8");
    expect(worker).toContain('model: "opus"');
    expect(worker).toContain('effort: "medium"');
    // "Same as this session" runs the reviewer on the session's model and effort, whatever its header names.
    expect(reviewer).toContain('model: "inherit"');
    expect(reviewer).not.toMatch(/^effort:/m);
  });
});

const DEFAULTS: HostRoleModels = {
  "claude-code": { worker: { model: "opus", effort: "medium" }, reviewer: { model: "opus", effort: "medium" } },
  codex: { worker: { model: "sol", effort: "medium" }, reviewer: { model: "sol", effort: "medium" } },
  antigravity: { worker: { model: "neon", effort: "medium" }, reviewer: { model: "neon", effort: "medium" } },
};
const IDS = HOST_ADAPTERS.map(({ id }) => id);
const COMMAND = ["tmb"];
const configFile = () => path.join(project, ".tmb", "config.toml");

function availableCodexModels(): void {
  writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({
    models: [
      { slug: "gpt-6.2-sol", supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }] },
      { slug: "gpt-6-luna", supported_reasoning_levels: [{ effort: "medium" }] },
    ],
  }));
}

/** The shipped adapter of each host, those of `installed` alone found on this machine. */
const machineWith = (installed: readonly string[]): HostAdapter[] =>
  HOST_ADAPTERS.map((host) => Object.create(host, { detect: { value: () => ({ installed: installed.includes(host.id) }) } }) as HostAdapter);

const initOptions = (installed: readonly string[], version = "1.0.0"): SetupOptions =>
  ({ projectDir: project, tmbCommand: COMMAND, program: { name: "tmb", version }, adapters: machineWith(installed), flags: {}, out: () => {} });

async function init(installed: readonly string[], version?: string): Promise<string[]> {
  await runInit(initOptions(installed, version));
  return initLogLines(project);
}

/** Each agent file's text, by host and file name. */
const agentFiles = () =>
  Object.fromEntries([".claude", ".codex", ".agents"].flatMap((dir) => readdirSync(path.join(project, dir, "agents")).map((name) => [`${dir}/${name}`, readFileSync(path.join(project, dir, "agents", name), "utf8")])));

describe("the default pairs tmb init writes", () => {
  test("stores the Codex recommendation's full ID with no cache, as nothing resolves its family then", async () => {
    await init(["codex"]);
    const pair = { model: "gpt-6.2-sol", effort: "medium" };
    expect(readSettings(store).role_models).toEqual({ codex: { worker: pair, reviewer: pair } });
    const role = subagentRolesOf(store, "codex").find(({ name }) => name === "worker")!;
    expect(adapterById("codex")!.roleCommand(role, "task_id=fixture", project, project).argv.join(" "))
      .toContain("-m gpt-6.2-sol -c model_reasoning_effort=medium");
  });

  test("replaces a Codex default the user's own catalog leaves out with a recommendation it lists", async () => {
    availableCodexModels();
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-6.1-astra"\nmodel_reasoning_effort = "medium"\nmodel_catalog_json = "models_cache.json"\n');
    await init(["codex"]);
    expect(readSettings(store).role_models).toEqual({ codex: DEFAULTS.codex! });
    for (const role of subagentRolesOf(store, "codex")) {
      expect(adapterById("codex").roleCommand(role, "task_id=fixture", project, project).argv.join(" "))
        .toContain("-m gpt-6.2-sol -c model_reasoning_effort=medium");
    }
  });

  test("skips incompatible efforts in the Codex recommendations and fills only missing roles", async () => {
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"\n');
    writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({ models: [
      { slug: "gpt-6.2-sol", supported_reasoning_levels: [{ effort: "low" }] },
      { slug: "gpt-6-luna", supported_reasoning_levels: [{ effort: "medium" }] },
    ] }));
    const worker = { model: "sol", effort: "high", range: [{ model: "sol", effort: "high" }, { model: "sol", effort: "high" }] as const };
    writeSetting(store, { kind: "human" }, "role_models", { codex: { worker } });
    await init(["codex"]);
    expect(readSettings(store).role_models).toEqual({ codex: { worker, reviewer: { model: "luna", effort: "medium" } } });
    const reviewer = subagentRolesOf(store, "codex").find(({ name }) => name === "reviewer")!;
    expect(adapterById("codex").roleCommand(reviewer, "task_id=fixture", project, project).argv.join(" "))
      .toContain("-m gpt-6-luna -c model_reasoning_effort=medium");
  });

  test("keeps the user's unversioned Codex preference when the catalog supports it", async () => {
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-6.1-astra"\nmodel_reasoning_effort = "high"\n');
    writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({ models: [
      { slug: "gpt-6.2-astra", supported_reasoning_levels: [{ effort: "high" }] },
    ] }));
    await init(["codex"]);
    const pair = { model: "astra", effort: "high" };
    expect(readSettings(store).role_models).toEqual({ codex: { worker: pair, reviewer: pair } });
    const worker = subagentRolesOf(store, "codex").find(({ name }) => name === "worker")!;
    expect(adapterById("codex").roleCommand(worker, "task_id=fixture", project, project).argv.join(" "))
      .toContain("-m gpt-6.2-astra -c model_reasoning_effort=high");
  });

  test.each([false, true])("keeps a third-party Codex preference when only the OpenAI cache is available (project uses OpenAI: %s)", async (openAiProject) => {
    availableCodexModels();
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model_provider = "custom"\nmodel = "custom-sage"\n');
    if (openAiProject) {
      const dir = path.join(project, ".codex");
      mkdirSync(dir);
      writeFileSync(path.join(dir, "config.toml"), 'model_provider = "openai"\n');
    }
    await init(["codex"]);
    const pair = { model: "custom-sage" };
    expect(readSettings(store).role_models).toEqual({ codex: { worker: pair, reviewer: pair } });
  });

  test("leaves missing Codex preferences unset when the catalog supports no recommendation", async () => {
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-6.1-astra"\nmodel_catalog_json = "models_cache.json"\n');
    writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-5.4" }] }));
    await init(["codex"]);
    expect(readSettings(store).role_models?.codex).toBeUndefined();
  });

  test("keeps numeric-only GPT defaults separate from Codex's named tiers", async () => {
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-5.4"\nmodel_reasoning_effort = "high"\n');
    writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({ models: [
      { slug: "gpt-5.4" }, { slug: "gpt-6.2-sol" },
    ] }));
    await init(["codex"]);
    expect(readSettings(store).role_models).toEqual({ codex: {
      worker: { model: "gpt", effort: "high" }, reviewer: { model: "gpt", effort: "high" },
    } });
    const role = subagentRolesOf(store, "codex").find(({ name }) => name === "worker")!;
    const command = () => adapterById("codex")!.roleCommand(role, "task_id=fixture", project, project).argv.join(" ");
    expect(command()).toContain("-m gpt-5.4 -c model_reasoning_effort=high");
    rmSync(path.join(process.env.CODEX_HOME!, "models_cache.json"));
    expect(command).toThrow('model discovery is unavailable for codex');
  });

  test("read Codex Astra and Claude Opus from the configured homes and persist their families and efforts", async () => {
    const codex = path.join(process.env.CODEX_HOME!, "config.toml");
    const claude = path.join(process.env.CLAUDE_CONFIG_DIR!, "settings.json");
    const codexSettings = 'model = "gpt-6.1-astra"\nmodel_reasoning_effort = "xhigh"\n';
    const claudeSettings = JSON.stringify({ model: "claude-opus-5-7", effortLevel: "high" });
    writeFileSync(codex, codexSettings);
    writeFileSync(claude, claudeSettings);
    writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
    try {
      await init(["codex", "claude-code"]);
      const expected = {
        codex: { worker: { model: "astra", effort: "xhigh" }, reviewer: { model: "astra", effort: "xhigh" } },
        "claude-code": { worker: { model: "opus", effort: "high" }, reviewer: { model: "opus", effort: "high" } },
      };
      expect(readSettings(store).role_models).toEqual(expected);
      expect(readFileSync(claude, "utf8")).toBe(claudeSettings);
      expect(readFileSync(codex, "utf8")).toStartWith(codexSettings);
      writeFileSync(claude, "{}");
      await init(["codex", "claude-code"]);
      const reopened = openRecord({}, project).store;
      try {
        expect(readSettings(reopened).role_models).toEqual(expected);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(claude, { force: true });
    }
  });

  test("a Codex model ID the adapter does not list keeps its effort and API billing from setup to both commands", async () => {
    const pair = { model: "gpt-6.3-astra", effort: "medium" };
    const paid = { ...pair, billing: "api" as const, max_usd: 2 };
    const role_models = { codex: { worker: paid, reviewer: paid } };
    settingsSet(store, PLANNER, { role_models }, context());
    await init(["codex"]);
    const reopened = openRecord({}, project).store;
    try {
      expect(readSettings(reopened).role_models).toEqual(role_models);
      const issueId = reopened.createIssue(PLANNER, { title: "Models" });
      const task = reopened.appendTask(PLANNER, { issueId, title: "Models", state: "in_progress", worktree: project });
      for (const chosen of [{}, pair]) {
        const plan = hostStartToRun(reopened, project, { role: "worker", host: "codex", prompt: `task_id=${task}`, ...chosen });
        expect(plan).toMatchObject({ options: { ...pair, billing: "api" }, api: { maxUsd: 2 } });
        expect(plan.argv.join(" ")).toContain("-m gpt-6.3-astra -c model_reasoning_effort=medium");
      }
      const adapterCommand = adapterById("codex").roleCommand;
      for (const name of ["worker", "reviewer"]) {
        const command = adapterCommand({ name, ...pair, configuredModel: true, billing: "api", maxUsd: 2 }, "start line", project, project);
        expect(command.argv.join(" ")).toContain("-m gpt-6.3-astra -c model_reasoning_effort=medium");
        expect(command.paidProvider).toStartWith("tmb_openai_");
      }
      expect(readSettings(reopened).role_models).toEqual(role_models);
    } finally {
      reopened.close();
    }
  });

  test("empty user settings fall back to the first recommendation and later init and refresh keep it", async () => {
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), "");
    const claude = path.join(process.env.CLAUDE_CONFIG_DIR!, "settings.json");
    writeFileSync(claude, "{}");
    availableCodexModels();
    try {
      const lines = await init(IDS);
      expect(readSettings(store).role_models).toEqual(DEFAULTS);
      for (const id of IDS) {
        for (const role of ["worker", "reviewer"]) {
          const { model, effort } = adapterById(id).recommendModels!.choices(role)[0]!;
          expect({ model, effort }).toEqual({ effort: undefined, ...DEFAULTS[id]![role]! });
        }
      }
      expect(lines.filter((line, at) => line.startsWith("Wrote the worker") && lines.indexOf(line) !== at)).toEqual([]);

      const config = readFileSync(configFile(), "utf8");
      const files = agentFiles();
      const changes = store.listSettingChanges().length;
      await init(IDS);
      expect(readFileSync(configFile(), "utf8")).toBe(config);
      expect(store.listSettingChanges()).toHaveLength(changes);
      expect(agentFiles()).toEqual(files);
      refreshProject({ projectDir: project, program: { name: "tmb", version: "1.1.0" }, tmbCommand: COMMAND, adapters: HOST_ADAPTERS });
      expect(agentFiles()).toEqual(files);
    } finally {
      rmSync(claude, { force: true });
    }
  });

  test("a host a later init adds gets its own, and one set up earlier with none is filled though it is not wired again", async () => {
    availableCodexModels();
    await init(["codex"]);
    expect(readSettings(store).role_models).toEqual({ codex: DEFAULTS.codex! });
    writeSetting(store, { kind: "human" }, "role_models", {});
    await init(["codex", "antigravity"]);
    expect(readSettings(store).role_models).toEqual({ codex: DEFAULTS.codex!, antigravity: DEFAULTS.antigravity! });
    expect(readFileSync(path.join(project, ".codex", "agents", "worker.toml"), "utf8")).toContain('model = "gpt-6.2-sol"');
  });

  for (const [kind, pair] of [
    ["a hosted pair", { model: "claude-opus-5-5", effort: "high" }],
    ["a capped role preference with a range", { model: "opus", effort: "high", range: [{ model: "sonnet" }, { model: "opus", effort: "high" }], billing: "api", max_usd: 2 }],
    ["the session's word", { model: "session" }],
    ["a pair with a local server", { model: "qwen3:8b", server: "http://127.0.0.1:11434" }],
  ] as const) {
    test(`leave ${kind} as it is, and fill the roles beside it`, async () => {
      writeSetting(store, { kind: "human" }, "host_roles", { "claude-code": "planner" });
      writeSetting(store, { kind: "human" }, "role_models", { "claude-code": { worker: pair } });
      await init(["claude-code"]);
      expect(readSettings(store).role_models).toEqual({ "claude-code": { ...DEFAULTS["claude-code"]!, worker: pair } });
    });
  }

  test("an agent file the Human edited is kept, said once, and named in the conflict log and in init's outcome", async () => {
    await init(["codex"]);
    const file = path.join(project, ".codex", "agents", "worker.toml");
    const edited = `${readFileSync(file, "utf8")}# mine\n`;
    writeFileSync(file, edited);
    writeSetting(store, { kind: "human" }, "role_models", {});
    const outcome = await runInit(initOptions(["codex"]));
    const lines = initLogLines(project);
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(lines.filter((line) => line.includes("worker.toml differs from what tmb wrote"))).toHaveLength(1);
    expect(outcome.conflicts).toEqual([{ file: ".codex/agents/worker.toml", shipped: true }]);
    expect(readConflictLog(project)).toEqual([{ file: ".codex/agents/worker.toml", shipped: true, host: "codex" }]);
    expect(lines.at(-1)).toContain("ends with exit status 1");
  });

  test("tmb init exits 1 when it keeps an agent file the Human edited", async () => {
    await init(["codex"]);
    const file = path.join(project, ".codex", "agents", "worker.toml");
    writeFileSync(file, `${readFileSync(file, "utf8")}# mine\n`);
    writeSetting(store, { kind: "human" }, "role_models", {});
    class OnCodex extends InitCommand {
      protected override setupOptions(): SetupOptions {
        return initOptions(["codex"]);
      }
    }
    expect(await new OnCodex({ attended: false, feedbackEnvironment: () => fakeEnv({ env: { TMB_NO_FEEDBACK: "1" } }) } as unknown as Runtime).run([])).toBe(1);
  });
});

/** The host settings of one row: Claude Code's user settings, Codex's config and catalog files, and the ids `agy models` lists. */
type Machine = { claude?: Record<string, unknown>; codex?: string; cache?: unknown; catalog?: unknown; agy?: readonly string[] };
type Row = readonly [name: string, host: string, machine: Machine, stored: { model: string; effort?: string }, started: string, said: string | null];

const claude = (env: Record<string, string>, model?: string): Machine => ({ claude: { env, ...(model === undefined ? {} : { model, effortLevel: "high" }) } });
const codex = (model: string | undefined, over: Machine = {}, config = ""): Machine =>
  ({ ...over, codex: `${model === undefined ? "" : `model = "${model}"\nmodel_reasoning_effort = "high"\n`}${config}` });
const BEDROCK = { CLAUDE_CODE_USE_BEDROCK: "1" };
const VERTEX = { CLAUDE_CODE_USE_VERTEX: "1" };
const GATEWAY = { ANTHROPIC_BASE_URL: "https://gateway.invalid" };
const BEDROCK_ID = "us.anthropic.claude-opus-5-6-v1:0";
const mappedTo = (id: string) => ({ ANTHROPIC_DEFAULT_OPUS_MODEL: id });
const high = (model: string) => ({ model, effort: "high" });
const medium = (model: string) => ({ model, effort: "medium" });
const listing = (...slugs: string[]) => ({ models: slugs.map((slug) => ({ slug })) });
const CUSTOM = 'model_provider = "custom"\n';
const CATALOG = 'model_catalog_json = "catalog.json"\n';

const PROVIDERS: readonly Row[] = [
  // Claude Code resolves an alias itself, whoever serves its models.
  ...([["plain login", {}], ["Bedrock", BEDROCK], ["Vertex", VERTEX], ["a gateway", GATEWAY]] as const).flatMap(([provider, env]): Row[] => [
    [`${provider}, no default`, "claude-code", claude(env), medium("opus"), "--model opus --effort medium", "name no default model"],
    [`${provider}, a family`, "claude-code", claude(env, "opus"), high("opus"), "--model opus --effort high", null],
    [`${provider}, a word Claude Code resolves`, "claude-code", claude(env, "opusplan"), high("opusplan"), "--model opusplan --effort high", null],
  ]),
  ["plain login, an exact ID", "claude-code", claude({}, "claude-opus-5-5"), high("opus"), "--model opus --effort high", null],
  ["plain login, a qualified ID", "claude-code", claude({}, "claude-opus-5-5[1m]"), high("claude-opus-5-5[1m]"), "--model claude-opus-5-5[1m] --effort high", null],
  ["plain login, a qualified family", "claude-code", claude({}, "opus[1m]"), high("opus[1m]"), "--model opus[1m] --effort high", null],
  ["plain login, a qualified word Claude Code resolves", "claude-code", claude({}, "opusplan[1m]"), high("opusplan[1m]"), "--model opusplan[1m] --effort high", null],
  ["plain login, the word default", "claude-code", claude({}, "default"), medium("opus"), "--model opus --effort medium", '"default" is a choice for a session'],
  ["Bedrock, an exact ID", "claude-code", claude(BEDROCK, BEDROCK_ID), high(BEDROCK_ID), `--model ${BEDROCK_ID} --effort high`, null],
  ["Bedrock, a qualified ID", "claude-code", claude(BEDROCK, `${BEDROCK_ID}[1m]`), high(`${BEDROCK_ID}[1m]`), `--model ${BEDROCK_ID}[1m] --effort high`, null],
  ["Bedrock, a qualified family", "claude-code", claude(BEDROCK, "opus[1m]"), high("opus[1m]"), "--model opus[1m] --effort high", null],
  ["Vertex, an exact ID", "claude-code", claude(VERTEX, "claude-opus-4-5@20251101"), high("claude-opus-4-5@20251101"), "--model claude-opus-4-5@20251101 --effort high", null],
  ["a gateway, a name of its own", "claude-code", claude(GATEWAY, "team-model"), high("team-model"), "--model team-model --effort high", null],
  ["a mapped gateway, no default", "claude-code", claude({ ...GATEWAY, ...mappedTo(BEDROCK_ID) }), medium("opus"), `--model ${BEDROCK_ID} --effort medium`, "name no default model"],
  ["a mapped gateway, a family", "claude-code", claude({ ...GATEWAY, ...mappedTo("team-large") }, "opus"), high("opus"), "--model team-large --effort high", null],
  ["a mapped gateway, an exact ID", "claude-code", claude({ ...GATEWAY, ...mappedTo(BEDROCK_ID) }, "claude-opus-5-5"), high("opus"), `--model ${BEDROCK_ID} --effort high`, null],
  ["a gateway that maps opus to another family, an exact ID", "claude-code", claude({ ...GATEWAY, ...mappedTo("claude-sonnet-5-6") }, "claude-opus-5-5"), high("claude-opus-5-5"), "--model claude-opus-5-5 --effort high", null],
  ["a gateway that maps opus to an older model, an exact ID", "claude-code", claude({ ...GATEWAY, ...mappedTo("claude-opus-4-5@20251101") }, "claude-opus-5-5"), high("claude-opus-5-5"), "--model claude-opus-5-5 --effort high", null],
  ["a gateway that maps opus to a name of its own, an exact ID", "claude-code", claude({ ...GATEWAY, ...mappedTo("team-large") }, "claude-opus-5-5"), high("opus"), "--model team-large --effort high", null],
  ["plain login, an effort Claude Code is not known to take", "claude-code", { claude: { model: "claude-opus-5-5", effortLevel: "turbo" } }, { model: "opus" }, "--model opus", 'does not take the effort "turbo"'],

  ["OpenAI, no default", "codex", codex(undefined, { cache: listing("gpt-6.2-sol") }), medium("sol"), "-m gpt-6.2-sol -c model_reasoning_effort=medium", "name no default model"],
  ["OpenAI, a family", "codex", codex("astra", { cache: listing("gpt-6.3-astra") }), high("astra"), "-m gpt-6.3-astra -c model_reasoning_effort=high", null],
  ["OpenAI, an exact ID", "codex", codex("gpt-6.1-astra", { cache: listing("gpt-6.3-astra") }), high("astra"), "-m gpt-6.3-astra -c model_reasoning_effort=high", null],
  ["OpenAI, an ID newer than its family's latest in the cache", "codex", codex("gpt-6.3-sol", { cache: listing("gpt-6.2-sol") }), high("gpt-6.3-sol"), "-m gpt-6.3-sol -c model_reasoning_effort=high", null],
  ["OpenAI, an ID the cache hides", "codex", codex("gpt-6.3-sol", { cache: { models: [{ slug: "gpt-6.3-sol", visibility: "hide" }, { slug: "gpt-6.2-sol", visibility: "list" }] } }), high("gpt-6.3-sol"), "-m gpt-6.3-sol -c model_reasoning_effort=high", null],
  ["OpenAI, an ID the cache offers", "codex", codex("gpt-6.3-sol", { cache: listing("gpt-6.2-sol", "gpt-6.3-sol") }), high("sol"), "-m gpt-6.3-sol -c model_reasoning_effort=high", null],
  ["OpenAI, an ID older than its family's latest in the cache", "codex", codex("gpt-6.3-sol", { cache: listing("gpt-6.2-sol", "gpt-6.4-sol") }), high("sol"), "-m gpt-6.4-sol -c model_reasoning_effort=high", null],
  ["no cache, no default", "codex", codex(undefined), medium("gpt-6.2-sol"), "-m gpt-6.2-sol -c model_reasoning_effort=medium", "name no default model"],
  ["no cache, an exact ID", "codex", codex("gpt-6.3-astra"), high("gpt-6.3-astra"), "-m gpt-6.3-astra -c model_reasoning_effort=high", null],
  ["no cache, a family only a catalog resolves", "codex", codex("sol"), high("sol"), "-m gpt-6.2-sol -c model_reasoning_effort=high", null],
  ["a stale cache, no default", "codex", codex(undefined, { cache: listing("gpt-5.4") }), medium("gpt-6.2-sol"), "-m gpt-6.2-sol -c model_reasoning_effort=medium", "name no default model"],
  ["a stale cache, an exact ID", "codex", codex("gpt-6.3-astra", { cache: listing("gpt-5.4") }), high("gpt-6.3-astra"), "-m gpt-6.3-astra -c model_reasoning_effort=high", null],
  ["a stale cache, a family it lacks", "codex", codex("sol", { cache: listing("gpt-5.4") }), medium("gpt-6.2-sol"), "-m gpt-6.2-sol -c model_reasoning_effort=medium", 'does not list the family "sol"'],
  ["a cache that rules out the effort", "codex", codex("gpt-6.3-astra", { cache: { models: [{ slug: "gpt-6.3-astra", supported_reasoning_levels: [{ effort: "low" }] }, { slug: "gpt-6.2-sol" }] } }), medium("sol"), "-m gpt-6.2-sol -c model_reasoning_effort=medium", 'at the effort "high"; it takes low'],
  ["a cache that rules out the effort for all but an older model of the family", "codex", codex("gpt-6.3-sol", { cache: { models: [{ slug: "gpt-6.3-sol", supported_reasoning_levels: [{ effort: "low" }] }, { slug: "gpt-6.2-sol" }] } }), high("sol"), "-m gpt-6.2-sol -c model_reasoning_effort=high", 'at the effort "high"; it takes low'],
  ["a custom provider, no default", "codex", codex(undefined, {}, CUSTOM), medium("gpt-6.2-sol"), "-m gpt-6.2-sol -c model_reasoning_effort=medium", "name no default model"],
  ["a custom provider, an exact ID", "codex", codex("gpt-6.3-astra", { cache: listing("gpt-5.4") }, CUSTOM), high("gpt-6.3-astra"), "-m gpt-6.3-astra -c model_reasoning_effort=high", null],
  ["a custom provider, a qualified ID", "codex", codex("anthropic/claude-opus-4.7", {}, CUSTOM), high("anthropic/claude-opus-4.7"), "-m anthropic/claude-opus-4.7 -c model_reasoning_effort=high", null],
  ["a custom provider, a name of its own", "codex", codex("custom-sage", {}, CUSTOM), high("custom-sage"), "-m custom-sage -c model_reasoning_effort=high", null],
  ["a configured catalog, no default", "codex", codex(undefined, { catalog: listing("gpt-6.4-luna") }, CATALOG), medium("luna"), "-m gpt-6.4-luna -c model_reasoning_effort=medium", "name no default model"],
  ["a configured catalog, an ID it lists", "codex", codex("anthropic/claude-opus-4.6", { catalog: listing("anthropic/claude-opus-4.7") }, CUSTOM + CATALOG), high("opus"), "-m anthropic/claude-opus-4.7 -c model_reasoning_effort=high", null],
  ["a configured catalog, an ID with a variant", "codex", codex("anthropic/claude-opus-4.6:free", { catalog: listing("anthropic/claude-opus-4.6:free", "anthropic/claude-opus-4.7") }, CUSTOM + CATALOG), high("anthropic/claude-opus-4.6:free"), "-m anthropic/claude-opus-4.6:free -c model_reasoning_effort=high", null],
  ["a configured catalog, an ID it leaves out", "codex", codex("gpt-6.3-astra", { catalog: listing("gpt-6.2-sol") }, CATALOG), medium("sol"), "-m gpt-6.2-sol -c model_reasoning_effort=medium", 'does not list the model "gpt-6.3-astra"'],
  ["a configured catalog, an ID it leaves out for an older one of its family", "codex", codex("gpt-6.3-sol", { catalog: listing("gpt-6.2-sol") }, CATALOG), high("sol"), "-m gpt-6.2-sol -c model_reasoning_effort=high", 'does not list the model "gpt-6.3-sol"'],

  ["its model list", "antigravity", { agy: ["gemini-5-neon-medium"] }, medium("neon"), "--model gemini-5-neon-medium --effort medium", "name no default model"],
  ["a model list without the first recommendation", "antigravity", { agy: ["gemini-helium-medium"] }, medium("helium"), "--model gemini-helium-medium --effort medium", "name no default model"],
  ["no model list", "antigravity", { agy: [] }, medium("neon"), "--model gemini-4-neon-medium --effort medium", "name no default model"],
];

describe("the pair init stores starts", () => {
  let saved: { PATH: string | undefined; CLAUDE_CONFIG_DIR: string | undefined };
  beforeEach(() => {
    saved = { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  });
  afterEach(() => {
    process.env.PATH = saved.PATH;
    process.env.CLAUDE_CONFIG_DIR = saved.CLAUDE_CONFIG_DIR;
  });

  function prepare({ claude: settings, codex: config, cache, catalog, agy }: Machine): void {
    const home = path.join(project, ".tmb", "host-home");
    mkdirSync(home, { recursive: true });
    process.env.CLAUDE_CONFIG_DIR = home;
    if (settings !== undefined) writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings));
    for (const [name, content] of [["config.toml", config], ["models_cache.json", cache && JSON.stringify(cache)], ["catalog.json", catalog && JSON.stringify(catalog)]] as const) {
      if (typeof content === "string") writeFileSync(path.join(process.env.CODEX_HOME!, name), content);
    }
    if (agy === undefined) return;
    const program = path.join(home, "agy");
    writeFileSync(program, agy.length === 0 ? "#!/bin/sh\nexit 1\n" : `#!/bin/sh\n[ "$1" = models ] || exit 1\nprintf '%s\\n' ${agy.join(" ")}\n`);
    chmodSync(program, 0o755);
    process.env.PATH = `${home}${path.delimiter}${saved.PATH ?? ""}`;
  }

  for (const [name, host, machine, stored, started, said] of PROVIDERS) {
    test.skipIf(host === "antigravity" && process.platform === "win32")(`${host}: ${name}`, async () => {
      prepare(machine);
      const lines = await init([host]);
      expect(readSettings(store).role_models).toEqual({ [host]: { worker: stored, reviewer: stored } });
      const issueId = store.createIssue(PLANNER, { title: "Models" });
      const task = store.appendTask(PLANNER, { issueId, title: "Models", state: "in_progress", worktree: project });
      expect(hostStartToRun(store, project, { role: "worker", host, prompt: `task_id=${task}` }).argv.join(" ")).toContain(started);
      const reviewer = subagentRolesOf(store, host).find((role) => role.name === "reviewer")!;
      expect(adapterById(host).roleCommand(reviewer, "feature=fixture", project, project).argv.join(" ")).toContain(started);
      const told = lines.filter((line) => line.includes("runs the worker and the reviewer on"));
      expect(told).toEqual(said === null ? [] : [expect.stringContaining(said)]);
    });
  }

  test("nothing is stored, and init says why, when the user's own catalog lists no recommendation", async () => {
    prepare(codex("gpt-6.3-astra", { catalog: listing("other-model") }, CATALOG));
    const lines = await init(["codex"]);
    expect(readSettings(store).role_models?.codex).toBeUndefined();
    expect(lines.filter((line) => line.includes("on no stored model, as"))).toHaveLength(1);
  });
});

describe("a role on its default pair", () => {
  const FILES: Record<string, { file: (role: string) => string; model: string }> = {
    "claude-code": { file: (role) => `.claude/${role}.md`, model: 'model: "opus"' },
    codex: { file: (role) => `.codex/${role}.toml`, model: 'model = "gpt-6.2-sol"' },
    antigravity: { file: (role) => `.agents/${role}.md`, model: "model: inherit" },
  };
  const COMMANDS: Record<string, string> = {
    "claude-code": "--model opus --effort medium",
    codex: "-m gpt-6.2-sol -c model_reasoning_effort=medium",
    antigravity: "--model gemini-4-neon-medium --effort medium",
  };

  for (const id of IDS) {
    test.skipIf(id === "antigravity" && process.platform === "win32")(`${id}: the agent file and the command tmb role start builds name it, for the worker and the reviewer`, async () => {
      availableCodexModels();
      const previousPath = process.env.PATH;
      if (id === "antigravity") {
        const fixture = path.join(project, "agy");
        writeFileSync(fixture, '#!/bin/sh\n[ "$1" = models ] || exit 1\necho gemini-4-neon-medium\n');
        chmodSync(fixture, 0o755);
        process.env.PATH = `${project}${path.delimiter}${previousPath ?? ""}`;
      }
      try {
        await init(IDS);
        const files = agentFiles();
        for (const role of ["worker", "reviewer"]) {
          expect(files[FILES[id]!.file(role)]!.split("\n")).toContain(FILES[id]!.model);
          const run = subagentRolesOf(store, id).find(({ name }) => name === role)!;
          expect(adapterById(id).roleCommand(run, "start line", project, project).argv.join(" ")).toContain(COMMANDS[id]!);
        }
      } finally {
        if (previousPath === undefined) delete process.env.PATH;
        else process.env.PATH = previousPath;
      }
    });
  }
});

describe("the subagent roles' models on an older session's cards", () => {
  for (const id of IDS) {
    test(`${id}: asks each, the default first, recommended and stored after init, and stores the answer under that host`, async () => {
      availableCodexModels();
      await init(IDS);
      const planner: Actor = { kind: "agent", role: "planner", host: id };
      const on = { projectDir: project, modelAdvice: adapterById(id).recommendModels, host: id, questionUi: questionsAsGiven };
      const asked = () => olderSessionQuestions(store, project, { models: on.modelAdvice, host: id }).questions.filter((question) => question.id.startsWith("role_model:"));
      const questions = asked();
      expect(questions.map((question) => question.id)).toEqual(["role_model:worker", "role_model:reviewer"]);
      for (const question of questions) {
        expect(question.options).toHaveLength(4);
        expect(question.options[0]).toMatchObject({ recommended: true, stored: true });
        expect(question.options.at(-1)).toMatchObject({ value: "session" });
      }
      const other = questions[0]!.options[2]!;
      onboardAnswer(store, planner, { answers: { "role_model:worker": other.label, "role_model:reviewer": "session" } }, on);
      const { model, effort } = adapterById(id).recommendModels!.choices("worker")[2]!;
      expect(readSettings(store).role_models).toEqual({ ...DEFAULTS, [id]: { ...DEFAULTS[id]!, worker: { model, ...(effort === undefined ? {} : { effort }) }, reviewer: { model: "session" } } });
      const again = asked()[0]!.options;
      expect(again[0]).toMatchObject({ recommended: true });
      expect(again[0]!.stored).toBeUndefined();
      expect(again[1]).toMatchObject({ value: other.value, stored: true });
    });
  }

  test("a stored pair no longer offered is offered as the model set now", async () => {
    writeSetting(store, { kind: "human" }, "role_models", { "claude-code": { worker: { model: "claude-opus-5-5", effort: "medium" } } });
    const [worker] = olderSessionQuestions(store, project, { models: adapter.recommendModels, host: adapter.id }).questions.filter((question) => question.id === "role_model:worker");
    expect(worker!.options.slice(0, 2)).toMatchObject([{ value: "opus:medium", recommended: true }, { value: "claude-opus-5-5:medium", detail: "The model set now", stored: true }]);
  });
});
