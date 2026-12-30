// A run's model from its host's own hooks, start to stop: empty while only a model was asked for, then the
// transcript's id exactly as written, whatever it is. A message Claude Code marks <synthetic> names no model.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { resolveRoleModel, subagentRolesOf } from "../../../src/engine/index.ts";
import { hostStartToRun } from "../../../src/engine/tools/handlers/role-start.ts";
import { hostStartOf } from "../../../src/engine/tools/handlers/start-on.ts";
import type { Run, Session, Store } from "../../../src/engine/record/index.ts";
import { ATTENDED, project, useTempProject } from "./claude-code/hook-fixture.ts";
import { openRecord } from "../../lib/record.ts";
import { writeSettings } from "../../lib/config.ts";
import { appendOpenTask } from "../../lib/task-fixtures.ts";

setDefaultTimeout(30_000);

useTempProject();

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const SESSION = "session-1";
const SUBAGENT = { agent_id: "agent-1", agent_type: "worker" };
/** No list could hold these: a model nobody has made, and an id with a suffix. */
const UNLISTED_IDS = ["nimbus-9.9-preview-20310101", "claude-opus-5-5[1m]"];

function withStore<T>(use: (store: Store) => T): T {
  const opened = openRecord({}, project);
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

function openTask(): string {
  return withStore((store) => appendOpenTask(store, project, PLANNER));
}

function transcript(...lines: unknown[]): string {
  const file = path.join(project, "transcript.jsonl");
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
  return file;
}

const claudeMessage = (id: string, model: string, output: number) => ({ type: "assistant", message: { id, model, usage: { input_tokens: 1, output_tokens: output } } });
const SYNTHETIC = claudeMessage("s-1", "<synthetic>", 500);

type Host = {
  name: string;
  start(task: string, model: string): unknown;
  stop(file: string): unknown;
  transcriptOf(model: string): string;
};

const hook = (event: string, fields: Record<string, unknown>) => JSON.stringify({ session_id: SESSION, cwd: project, hook_event_name: event, ...fields });

const CLAUDE_CODE: Host = {
  name: "Claude Code",
  start: (task, model) => claudeCode.answerHook("pre-tool-use", hook("PreToolUse", { tool_name: "Agent", tool_input: { subagent_type: "worker", model, prompt: `task_id=${task}` } }), ATTENDED),
  stop: (file) => claudeCode.answerHook("subagent-stop", hook("SubagentStop", { ...SUBAGENT, agent_transcript_path: file }), ATTENDED),
  transcriptOf: (model) => transcript(claudeMessage("m-1", model, 5)),
};
const CODEX: Host = {
  name: "Codex",
  start: (task, model) =>
    codex.answerHook("pre-tool-use", hook("PreToolUse", { tool_name: "collaborationspawn_agent", tool_input: { agent_type: "worker", task_name: `task_${task.toLowerCase()}`, model, message: "" } }), ATTENDED),
  stop: (file) => codex.answerHook("subagent-stop", hook("SubagentStop", { ...SUBAGENT, agent_transcript_path: file }), ATTENDED),
  transcriptOf: (model) =>
    transcript(
      { type: "turn_context", payload: { model } },
      { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 9, cached_input_tokens: 0, output_tokens: 5 } } } },
    ),
};

const runOf = (task: string): Run => withStore((store) => store.listTaskRuns(task)[0]!);

for (const host of [CLAUDE_CODE, CODEX]) {
  describe(`a run's model on ${host.name}`, () => {
    for (const id of UNLISTED_IDS) {
      test(`is empty after a start that asks for an alias, then ${id} as the transcript has it`, () => {
        const task = openTask();
        expect(host.start(task, "sonnet")).toBe("");
        expect(runOf(task)).toMatchObject({ endedAt: null, model: null, requestedModel: "sonnet" });
        host.stop(host.transcriptOf(id));
        expect(runOf(task)).toMatchObject({ endedAt: expect.any(String), model: id, requestedModel: "sonnet" });
      });

      test(`is empty after a start that asks for ${id}, which passes through start and stop unchanged`, () => {
        const task = openTask();
        host.start(task, id);
        expect(runOf(task)).toMatchObject({ model: null, requestedModel: id });
        host.stop(host.transcriptOf(id));
        expect(runOf(task)).toMatchObject({ model: id, requestedModel: id });
      });
    }

    test("stays empty when the run ends with no transcript", () => {
      const task = openTask();
      host.start(task, "sonnet");
      host.stop(path.join(project, "absent.jsonl"));
      expect(runOf(task)).toMatchObject({ endedAt: expect.any(String), model: null, requestedModel: "sonnet", cost: null });
    });
  });
}

describe("a message Claude Code marks <synthetic>", () => {
  /** The session after its main agent's prompt and its end, both reading `file`. */
  function sessionReading(file: string): Session {
    withStore(() => undefined);
    claudeCode.answerHook("session-start", hook("SessionStart", {}), ATTENDED);
    claudeCode.answerHook("user-prompt-submit", hook("UserPromptSubmit", { transcript_path: file }), ATTENDED);
    claudeCode.answerHook("session-end", hook("SessionEnd", { transcript_path: file }), ATTENDED);
    return withStore((store) => store.sessionOf("claude-code", SESSION)!);
  }

  test("adds no model to a run, though it counts the most output tokens", () => {
    const task = openTask();
    CLAUDE_CODE.start(task, "sonnet");
    CLAUDE_CODE.stop(transcript(claudeMessage("m-1", "claude-sonnet-5-5", 5), SYNTHETIC));
    const run = runOf(task);
    expect(run.model).toBe("claude-sonnet-5-5");
    expect(run.cost!.map((usage) => usage.model)).toEqual(["claude-sonnet-5-5"]);
  });

  test("adds no model to a session", () => {
    const session = sessionReading(transcript(claudeMessage("m-1", "claude-sonnet-5-5", 5), SYNTHETIC));
    expect(session.endedAt).not.toBeNull();
    expect(session.cost!.map((usage) => usage.model)).toEqual(["claude-sonnet-5-5"]);
  });

  test("alone in a transcript gives its run no model and no cost", () => {
    const task = openTask();
    CLAUDE_CODE.start(task, "sonnet");
    CLAUDE_CODE.stop(transcript(SYNTHETIC));
    expect(runOf(task)).toMatchObject({ endedAt: expect.any(String), model: null, requestedModel: "sonnet", cost: null, usageSource: "not_measured" });
  });

  test("alone in a transcript gives its session no cost", () => {
    const session = sessionReading(transcript(SYNTHETIC));
    expect(session.endedAt).not.toBeNull();
    expect(session.cost).toBeNull();
  });
});

describe("a run's effort on Claude Code", () => {
  const start = (task: string, input: Record<string, unknown> = {}) =>
    claudeCode.answerHook("pre-tool-use", hook("PreToolUse", { tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: `task_id=${task}`, ...input } }), ATTENDED);

  test("is the one its Agent call asked for, then the one its transcript shows", () => {
    const task = openTask();
    start(task, { effort: "max" });
    expect(runOf(task)).toMatchObject({ effort: "max", effortSource: "asked" });
    CLAUDE_CODE.stop(transcript({ ...claudeMessage("m-1", "claude-opus-5-5", 5), effort: "high" }, { ...SYNTHETIC, effort: "low" }));
    expect(runOf(task)).toMatchObject({ endedAt: expect.any(String), effort: "high", effortSource: "transcript" });
  });

  test("is its role's when the call asks for none, and stays when the transcript shows none", () => {
    const task = openTask();
    start(task);
    CLAUDE_CODE.stop(CLAUDE_CODE.transcriptOf("claude-opus-5-5"));
    expect(runOf(task)).toMatchObject({ endedAt: expect.any(String), effort: "medium", effortSource: "asked" });
  });
});

describe("native starts with a model preference", () => {
  const choices = [{ model: "astra", effort: "medium" }, { model: "sol", effort: "high" }] as const;

  for (const role of ["worker", "reviewer"] as const) {
    test(`records the catalog's Astra pair on a native Codex ${role} start and denies an out-of-range full ID`, () => {
      const task = openTask();
      const home = process.env.CODEX_HOME;
      const codexDir = path.join(project, ".codex");
      mkdirSync(codexDir, { recursive: true });
      process.env.CODEX_HOME = codexDir;
      try {
        writeFileSync(path.join(codexDir, "models_cache.json"), JSON.stringify({ models: [
          { slug: "gpt-6.2-astra", supported_reasoning_levels: [{ effort: "medium" }] },
          { slug: "gpt-6.3-astra", supported_reasoning_levels: [{ effort: "medium" }] },
          { slug: "gpt-6.2-sol", supported_reasoning_levels: [{ effort: "medium" }, { effort: "high" }] },
        ] }));
        writeSettings(project, { role_models: { codex: { [role]: { ...choices[0], choices } } } });
        codex.setup(project, ["tmb"]);
        const file = readFileSync(path.join(codexDir, "agents", `${role}.toml`), "utf8");
        expect(Bun.TOML.parse(file)).toMatchObject({ model: "gpt-6.3-astra", model_reasoning_effort: "medium" });
        const spawn = (model?: string) => codex.answerHook("pre-tool-use", hook("PreToolUse", {
          tool_name: "collaborationspawn_agent",
          tool_input: { agent_type: role, task_name: `task_${task.toLowerCase()}`, ...(model === undefined ? {} : { model }), message: "" },
        }), ATTENDED);
        expect(JSON.stringify(spawn("gpt-6.2-sol"))).toContain("outside its allowed choices");
        expect(spawn()).toBe("");
        expect(withStore((store) => store.pageRuns({ role, limit: 5, offset: 0 }).runs)).toEqual([
          expect.objectContaining({ requestedModel: "gpt-6.3-astra", effort: "medium" }),
        ]);
      } finally {
        if (home === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = home;
      }
    });
  }

  test("refuses a Claude Code effort-only override outside the configured pair", () => {
    const task = openTask();
    const choice = { model: "opus", effort: "medium" };
    writeSettings(project, { role_models: { "claude-code": { worker: { ...choice, choices: [choice] } } } });
    claudeCode.setup(project, ["tmb"]);
    const spawn = (effort: string) => claudeCode.answerHook("pre-tool-use", hook("PreToolUse", {
      tool_name: "Agent",
      tool_input: { subagent_type: "worker", effort, prompt: `task_id=${task}` },
    }), ATTENDED);
    expect(JSON.stringify(spawn("high"))).toContain("outside its allowed choices");
    expect(spawn("medium")).toBe("");
    expect(runOf(task)).toMatchObject({ requestedModel: "opus", effort: "medium" });
  });
});

test("Codex's generated and direct paid starts use the OpenAI catalog from a local planner", () => {
  const task = openTask();
  const home = path.join(project, ".codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "config.toml"), 'model_provider = "openrouter"\nmodel_catalog_json = "reseller.json"\n');
  writeFileSync(path.join(home, "reseller.json"), JSON.stringify({ models: [{ slug: "gpt-6.9-astra" }] }));
  writeFileSync(path.join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra", supported_reasoning_levels: [{ effort: "medium" }] }] }));
  const pair = { model: "astra", effort: "medium" };
  writeSettings(project, { host_roles: { codex: "planner" }, role_models: { codex: { worker: { ...pair, choices: [pair], billing: "api", max_usd: 2.5 } } } });
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    withStore((store) => {
      const local = { server: "http://127.0.0.1:4444", model: "gpt-6.3-astra", effort: "medium" };
      const prompt = `task_id=${task}`;
      const brief = hostStartOf(store, { ...PLANNER, host: "codex" }, "worker", ["tmb"], local)!(prompt, project);
      expect(brief.argv).toEqual(["tmb", "role", "start", "worker", prompt, "--host", "codex"]);
      const request = { role: "worker", host: brief.host, prompt };
      for (const options of [{}, { billing: "api" as const, maxUsd: 2 }]) {
        const plan = hostStartToRun(store, project, { ...request, ...options }, local);
        expect(plan).toMatchObject({ options: { model: "gpt-6.3-astra", effort: "medium", billing: "api" }, api: { maxUsd: options.maxUsd ?? 2.5 } });
        expect(plan.local).toBeUndefined();
        expect(plan.paidProvider).toStartWith("tmb_openai_");
        expect(plan.argv.join(" ")).toContain("-m gpt-6.3-astra -c model_reasoning_effort=medium");
      }
      expect(() => hostStartToRun(store, project, { ...request, model: "gpt-6.9-astra" }, local)).toThrow("openai does not list");
    });
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test("orders catalog releases by version independent of the provider prefix when dates are unavailable", () => {
  const home = path.join(project, ".codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "config.toml"), 'model_provider = "openrouter"\nmodel_catalog_json = "reseller.json"\n');
  writeFileSync(path.join(home, "reseller.json"), JSON.stringify({ models: [
    { slug: "opus" }, { slug: "claude-opus-4.6" }, { slug: "anthropic/claude-opus-4.7" },
  ] }));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    expect(resolveRoleModel("codex", { model: "opus", effort: "medium" }, { projectDir: project }))
      .toEqual({ pair: { model: "anthropic/claude-opus-4.7", effort: "medium" } });
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test("refuses a legacy Codex pin missing from the selected provider on both launch paths", () => {
  const task = openTask();
  const home = path.join(project, ".codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    writeSettings(project, { host_roles: { codex: "planner" }, role_models: { codex: { worker: { model: "gpt-6.2-sol", effort: "medium" } } } });
    codex.setup(project, ["tmb"]);
    const file = readFileSync(path.join(home, "agents", "worker.toml"), "utf8");
    expect(Bun.TOML.parse(file)).toMatchObject({ model: "gpt-6.2-sol", model_reasoning_effort: "medium" });
    const answer = codex.answerHook("pre-tool-use", hook("PreToolUse", {
      tool_name: "collaborationspawn_agent",
      tool_input: { agent_type: "worker", task_name: `task_${task.toLowerCase()}`, message: "" },
    }), ATTENDED);
    expect(JSON.stringify(answer)).toContain("openai does not list");
    expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
    expect(() => withStore((store) => hostStartToRun(store, project, { role: "worker", host: "codex", prompt: `task_id=${task}` }))).toThrow("openai does not list");
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test("a Claude Code user's gateway settings supply and validate the effective alias", () => {
  const task = openTask();
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = project;
  try {
    const request = { role: "worker", host: "claude-code", prompt: `task_id=${task}` };
    const pair = { model: "opus", effort: "medium" };
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker: { ...pair, choices: [pair] } } } });
    const settings = (model?: string) => writeFileSync(path.join(project, "settings.json"), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: "https://gateway.invalid", ANTHROPIC_DEFAULT_OPUS_MODEL: model },
    }));
    settings("anthropic/claude-opus-4.7");
    claudeCode.setup(project, ["tmb"]);
    const native = () => claudeCode.answerHook("pre-tool-use", hook("PreToolUse", {
      tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: request.prompt },
    }), ATTENDED);
    const command = () => withStore((store) => hostStartToRun(store, project, request));
    expect(command()).toMatchObject({ asked: { model: "anthropic/claude-opus-4.7", effort: "medium" } });
    settings("anthropic/claude-sonnet-4.7");
    expect(() => command()).toThrow("outside its allowed choices");
    expect(JSON.stringify(native())).toContain("outside its allowed choices");
    settings("anthropic/claude-opus-4.7");
    expect(native()).toBe("");
    expect(runOf(task)).toMatchObject({ requestedModel: "anthropic/claude-opus-4.7", effort: "medium" });
    expect(resolveRoleModel("claude-code", pair, { projectDir: project, billing: "api" })).toEqual({ pair });
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  }
});

test.skipIf(process.platform === "win32")("Antigravity starts on the installed catalog's newest compatible variant", () => {
  const task = openTask();
  const previous = process.env.PATH;
  const binary = path.join(project, "agy");
  writeFileSync(binary, '#!/bin/sh\n[ "$1" = models ] || exit 1\nprintf "%s\\n" "  gemini-4-neon-medium" "  gemini-5-neon-medium" "  gemini-6-neon-low"\n');
  chmodSync(binary, 0o755);
  process.env.PATH = `${project}${path.delimiter}${previous ?? ""}`;
  try {
    const pair = { model: "neon", effort: "medium" };
    writeSettings(project, { host_roles: { antigravity: "planner" }, role_models: { antigravity: { worker: { ...pair, choices: [pair] } } } });
    withStore((store) => {
      const request = { role: "worker", host: "antigravity", prompt: `task_id=${task}` };
      const preferred = hostStartToRun(store, project, request);
      expect(preferred.asked).toEqual({ model: "gemini-5-neon-medium", effort: "medium" });
      expect(hostStartToRun(store, project, { ...request, model: "gemini-5-neon-medium" }).argv).toEqual(preferred.argv);
      expect(() => hostStartToRun(store, project, { ...request, model: "gemini-6-neon-low" })).toThrow("outside its allowed choices");
      const worker = subagentRolesOf(store, "antigravity").find(({ name }) => name === "worker")!;
      expect(antigravity.roleCommand(worker, request.prompt, project).argv.join(" ")).toContain("--model gemini-5-neon-medium --effort medium");
    });
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
});
