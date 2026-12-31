// Onboarding on Claude Code end to end: the engine's questions over the adapter's model offers, laid
// out for AskUserQuestion, the Human's picks stored, and each shipped role's pair in its agent file.
// Then the default pairs on every host: what init writes, what onboarding asks, and what a role starts on.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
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
import { initLogLines } from "../../lib/init-log.ts";
import { questionsAsGiven } from "../../lib/questions-as-given.ts";
import { olderSessionQuestions } from "../../lib/setup-questions.ts";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);
isolateCodexProgram();
isolateCodexHome();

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
  test("uses the Codex recommendation with no cache while storing a family", async () => {
    await init(["codex"]);
    expect(readSettings(store).role_models).toEqual({ codex: DEFAULTS.codex! });
    const role = subagentRolesOf(store, "codex").find(({ name }) => name === "worker")!;
    expect(adapterById("codex")!.roleCommand(role, "task_id=fixture", project, project).argv.join(" "))
      .toContain("-m gpt-6.2-sol -c model_reasoning_effort=medium");
  });

  test("replaces an unavailable Codex family with a recommendation the catalog supports", async () => {
    availableCodexModels();
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-6.1-astra"\nmodel_reasoning_effort = "medium"\n');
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
    const worker = { model: "sol", effort: "high", choices: [{ model: "sol", effort: "high" }] };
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
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-6.1-astra"\n');
    writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-5.4" }] }));
    await init(["codex"]);
    expect(readSettings(store).role_models?.codex).toBeUndefined();
  });

  test("keeps numeric-only GPT defaults separate from Codex's named tiers", async () => {
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'model = "gpt-5.4"\nmodel_reasoning_effort = "high"\n');
    await init(["codex"]);
    expect(readSettings(store).role_models).toEqual({ codex: {
      worker: { model: "gpt", effort: "high" }, reviewer: { model: "gpt", effort: "high" },
    } });
    const role = subagentRolesOf(store, "codex").find(({ name }) => name === "worker")!;
    const command = () => adapterById("codex")!.roleCommand(role, "task_id=fixture", project, project).argv.join(" ");
    expect(command).toThrow('model discovery is unavailable for codex');
    writeFileSync(path.join(process.env.CODEX_HOME!, "models_cache.json"), JSON.stringify({ models: [
      { slug: "gpt-5.4" }, { slug: "gpt-6.2-sol" },
    ] }));
    expect(command()).toContain("-m gpt-5.4 -c model_reasoning_effort=high");
  });

  test("read Codex Astra and Claude Opus from the configured homes and persist their families and efforts", async () => {
    const codex = path.join(process.env.CODEX_HOME!, "config.toml");
    const claude = path.join(process.env.CLAUDE_CONFIG_DIR!, "settings.json");
    const codexSettings = 'model = "gpt-6.1-astra"\nmodel_reasoning_effort = "xhigh"\n';
    const claudeSettings = JSON.stringify({ model: "claude-opus-5-7[1m]", effortLevel: "high" });
    writeFileSync(codex, codexSettings);
    writeFileSync(claude, claudeSettings);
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
    ["an ordered and capped role preference", { model: "opus", effort: "high", choices: [{ model: "sonnet" }, { model: "opus", effort: "high" }], billing: "api", max_usd: 2 }],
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
