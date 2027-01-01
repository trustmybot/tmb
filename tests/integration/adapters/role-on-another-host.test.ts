// A worker on another host, from the settings to the host's own command: role_hosts and role_models set, task_start
// asked by a planner on one host, and the tmb command it answers with, which runs what the other host's real adapter builds.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { agentStartLine, hostStartOf } from "../../../src/engine/tools/handlers/start-on.ts";
import { writeSettings } from "../../lib/config.ts";
import { git } from "../../lib/git.ts";
import { appendOpenTask } from "../../lib/task-fixtures.ts";
import { useParentClimb } from "../../lib/test-flag.ts";
import { type LocalSession, readSettings, resolveRoleModel, type RoleModel, subagentRolesOf, writeSetting } from "../../../src/engine/index.ts";
import { continueStartPlan, hostStartPlan, hostStartToRun, questionAnswer, questionAsk, type RoleStartRequest, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import type { RoleModelPair } from "../../../src/engine/workspace/index.ts";
import { context, HUMAN, PLANNER, project, spec, store, useTaskProject } from "../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const originalPath = process.env.PATH;
const originalClaudeHome = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  process.env.CLAUDE_CONFIG_DIR = project;
  if (process.platform === "win32") return;
  const agy = path.join(project, ".tmb", "agy");
  writeFileSync(agy, '#!/bin/sh\n[ "$1" = models ] || exit 1\nprintf "%s\\n" gemini-4-neon-medium gemini-4-hydrogen-high gemini-helium-low\n');
  chmodSync(agy, 0o755);
  process.env.PATH = `${path.dirname(agy)}${path.delimiter}${originalPath ?? ""}`;
});
afterEach(() => {
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  if (originalClaudeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = originalClaudeHome;
});

const MODELS: Record<string, string> = { "claude-code": "claude-sonnet-5-5", codex: "gpt-6-luna", antigravity: "flash" };

/** Each host's own words for a pair named for one start, in place of the stored model at high effort. */
const NAMED: Record<string, { model: string; effort: string; words: string }> = {
  "claude-code": { model: "claude-opus-5-5", effort: "low", words: "--model claude-opus-5-5 --effort low" },
  codex: { model: "gpt-6.2-sol", effort: "low", words: "-m gpt-6.2-sol -c model_reasoning_effort=low" },
  antigravity: { model: "gemini-helium-low", effort: "low", words: "--model gemini-helium-low --effort low" },
};

test.each(HOST_ADAPTERS.map(({ id }) => id))("%s is given the model and the effort named for one start, and role_models' pair again on the next", (host) => {
  writeSetting(store, HUMAN, "host_roles", { [host]: "planner" });
  const stored = { [host]: { worker: { model: MODELS[host]!, effort: "high" } } };
  writeSetting(store, HUMAN, "role_models", stored);
  const { id } = taskStart(store, { kind: "agent", role: "planner", host }, spec(), context());
  const request = { role: "worker", prompt: `task_id=${id}`, host };
  const { words, ...pair } = NAMED[host]!;
  const before = hostStartPlan(store, project, request);
  const named = hostStartPlan(store, project, { ...request, ...pair });
  expect(named.argv.join(" ")).toContain(words);
  expect(named.asked).toEqual(pair);
  expect(readSettings(store).role_models).toEqual(stored);
  expect(hostStartPlan(store, project, request)).toEqual(before);
});

/** What `tmb role start` runs a worker on with the pair init writes for the host. */
const DEFAULT_WORDS: Record<string, string> = {
  "claude-code": "--model opus --effort medium",
  codex: "-m gpt-6.2-sol -c model_reasoning_effort=medium",
  antigravity: "--model gemini-4-neon-medium --effort medium",
};

test.each(HOST_ADAPTERS.filter(({ id }) => id !== "antigravity" || process.platform !== "win32"))("$id starts a worker on the first pair its adapter recommends", (host) => {
  writeSetting(store, HUMAN, "host_roles", { [host.id]: "planner" });
  const { model, effort } = host.recommendModels!.choices("worker")[0]!;
  writeSetting(store, HUMAN, "role_models", { [host.id]: { worker: { model, effort } } });
  const { id } = taskStart(store, { kind: "agent", role: "planner", host: host.id }, spec(), context());
  expect(hostStartPlan(store, project, { role: "worker", prompt: `task_id=${id}`, host: host.id }).argv.join(" ")).toContain(DEFAULT_WORDS[host.id]!);
});

for (const planner of HOST_ADAPTERS) {
  for (const other of HOST_ADAPTERS.filter(({ id }) => id !== planner.id)) {
    test(`a planner on ${planner.name} gets the ${other.name} worker's command, on that host's own pair`, () => {
      writeSetting(store, HUMAN, "host_roles", { [planner.id]: "planner", [other.id]: "planner" });
      writeSetting(store, HUMAN, "role_models", { [planner.id]: { worker: { model: MODELS[planner.id]!, effort: "low" } }, [other.id]: { worker: { model: MODELS[other.id]!, effort: "high" } } });
      writeSetting(store, HUMAN, "role_hosts", { worker: other.id });
      const { id, brief } = taskStart(store, { kind: "agent", role: "planner", host: planner.id }, spec(), { ...context(), tmbCommand: ["tmb"] });
      const worker = subagentRolesOf(store, other.id).find(({ name }) => name === "worker")!;
      expect(worker).toMatchObject({ model: MODELS[other.id]!, effort: "high" });
      const command = other.roleCommand(worker, `task_id=${id}`, brief.worktree!, project);
      const start = ["tmb", "role", "start", "worker", `task_id=${id}`];
      expect(brief.startOn).toEqual({ host: other.id, argv: start, command: start.join(" "), folder: brief.worktree! });
      expect(hostStartPlan(store, project, { role: "worker", prompt: start.at(-1)! })).toEqual({ host: other.id, ...command, folder: brief.worktree! });
    });
  }
}

const openTask = () => appendOpenTask(store, project, PLANNER);

test("Codex's generated and direct paid starts use the OpenAI catalog from a local planner", () => {
  const task = openTask();
  const home = path.join(project, ".codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "config.toml"), 'model_provider = "openrouter"\nmodel_catalog_json = "reseller.json"\n');
  writeFileSync(path.join(home, "reseller.json"), JSON.stringify({ models: [{ slug: "gpt-6.9-astra" }] }));
  writeFileSync(path.join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra", supported_reasoning_levels: [{ effort: "medium" }] }] }));
  const pair = { model: "astra", effort: "medium" };
  writeSettings(project, { host_roles: { codex: "planner" }, role_models: { codex: { worker: { ...pair, range: [pair, pair], billing: "api", max_usd: 2.5 } } } });
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    {
      const local = { server: "http://127.0.0.1:4444", model: "gpt-6.3-astra", effort: "medium" };
      const prompt = `task_id=${task}`;
      const brief = hostStartOf(store, { kind: "agent", role: "planner", host: "codex" }, "worker", ["tmb"], local)!(prompt, project);
      expect(brief.argv).toEqual(["tmb", "role", "start", "worker", prompt, "--host", "codex"]);
      const request = { role: "worker", host: brief.host, prompt };
      for (const options of [{}, { billing: "api" as const, maxUsd: 2 }]) {
        const plan = hostStartToRun(store, project, { ...request, ...options }, local);
        expect(plan).toMatchObject({ options: { model: "gpt-6.3-astra", effort: "medium", billing: "api" }, api: { maxUsd: options.maxUsd ?? 2.5 } });
        expect(plan.local).toBeUndefined();
        expect(plan.paidProvider).toStartWith("tmb_openai_");
        expect(plan.argv.join(" ")).toContain("-m gpt-6.3-astra -c model_reasoning_effort=medium");
      }
      // OpenAI's cache can be out of date, so OpenAI answers for an ID it leaves out.
      expect(hostStartToRun(store, project, { ...request, model: "gpt-6.9-astra" }, local).argv.join(" ")).toContain("-m gpt-6.9-astra -c model_reasoning_effort=medium");
    }
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});

test.each([
  ["codex", "codex", { model: "astra", effort: "medium" }, "gpt-6.3-astra"],
  ["claude-code", "codex", { model: "astra", effort: "medium" }, "gpt-6.3-astra"],
  ["codex", "claude-code", { model: "opus", effort: "medium" }, "opus"],
] as const)("a local %s planner starts its bounded hosted worker on %s", (planner, host, pair, model) => {
  const task = openTask();
  const home = path.join(project, ".codex");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra" }] }));
  writeSettings(project, {
    host_roles: { "claude-code": "planner", codex: "planner" },
    ...(planner === host ? {} : { role_hosts: { worker: host } }),
    role_models: { [host]: { worker: { ...pair, range: [pair, pair] } } },
  });
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  try {
    const local = { server: "http://127.0.0.1:4444", model: "qwen3:8b", effort: "medium" };
    const prompt = `task_id=${task}`;
    const brief = hostStartOf(store, { kind: "agent", role: "planner", host: planner }, "worker", ["tmb"], local)!(prompt, project);
    expect(brief).toMatchObject({
      host,
      argv: ["tmb", "role", "start", "worker", prompt, "--host", host],
      modelRange: { preferred: pair, minimum: pair, maximum: pair, between: [] },
    });
    for (const chosen of [{}, { model: pair.model, effort: "medium" }]) {
      const plan = hostStartToRun(store, project, { role: "worker", host, prompt, ...chosen }, local);
      expect(plan.options).toEqual({ model, effort: "medium" });
      expect(plan.asked).toEqual({ model, effort: "medium" });
      expect(plan.local).toBeUndefined();
      expect(plan.api).toBeUndefined();
    }
    if (host === "codex") {
      writeFileSync(path.join(home, "config.toml"), 'model_provider = "openrouter"\n');
      expect(() => hostStartToRun(store, project, { role: "worker", host, prompt }, local)).toThrow("model discovery is unavailable");
    }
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

test("a Claude Code user's gateway settings supply and validate the effective alias", () => {
  const task = openTask();
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = project;
  try {
    const request = { role: "worker", host: "claude-code", prompt: `task_id=${task}` };
    const pair = { model: "opus", effort: "medium" };
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker: { ...pair, range: [pair, pair] } } } });
    const settings = (model?: string) => writeFileSync(path.join(project, "settings.json"), JSON.stringify({
      env: { ANTHROPIC_BASE_URL: "https://gateway.invalid", ANTHROPIC_DEFAULT_OPUS_MODEL: model },
    }));
    settings("anthropic/claude-opus-4.7");
    claudeCode.setup(project, ["tmb"]);
    const native = () => claudeCode.answerHook("pre-tool-use", JSON.stringify({
      session_id: "session-1", cwd: project, hook_event_name: "PreToolUse",
      tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: request.prompt },
    }), { unattended: false });
    const command = () => hostStartToRun(store, project, request);
    expect(command()).toMatchObject({ asked: { model: "anthropic/claude-opus-4.7", effort: "medium" } });
    settings("anthropic/claude-sonnet-4.7");
    expect(() => command()).toThrow("a model of another family");
    expect(JSON.stringify(native())).toContain("a model of another family");
    settings("anthropic/claude-opus-4.7");
    expect(native()).toBe("");
    expect(store.listTaskRuns(task)[0]).toMatchObject({ requestedModel: "anthropic/claude-opus-4.7", effort: "medium" });
    expect(resolveRoleModel("claude-code", pair, { projectDir: project, billing: "api" })).toEqual({ pair });
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  }
});

test("a Claude Code family keeps its native alias where the environment names Anthropic's own API, and leaves it to Claude Code on another server", () => {
  const pair = { model: "opus", effort: "medium" };
  const previous = process.env.ANTHROPIC_BASE_URL;
  const resolved = (address: string) => {
    process.env.ANTHROPIC_BASE_URL = address;
    return resolveRoleModel("claude-code", pair, { projectDir: project });
  };
  try {
    for (const address of ["https://api.anthropic.com", "https://api.anthropic.com/"]) expect(resolved(address)).toEqual({ pair });
    for (const address of ["https://api.anthropic.com.gateway.invalid", "http://127.0.0.1:4444", "gateway"]) {
      expect(resolved(address)).toEqual({ pair, unverified: true });
    }
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_BASE_URL;
    else process.env.ANTHROPIC_BASE_URL = previous;
  }
});

describe("Claude Code gateway settings in nested directories", () => {
  useParentClimb();

  test("a Claude Code gateway alias from a nested primary directory is validated for native starts", () => {
    const pair = { model: "opus", effort: "medium" };
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker: { ...pair, range: [pair, pair] } } } });
    const task = openTask();
    claudeCode.setup(project, ["tmb"]);

    const nested = path.join(project, "src", "nested");
    const settingsDir = path.join(nested, ".claude");
    mkdirSync(settingsDir, { recursive: true });
    writeFileSync(path.join(settingsDir, "settings.json"), JSON.stringify({ env: { ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-sonnet-4-7" } }));
    const prompt = `task_id=${task}`;
    const previous = process.env.CLAUDE_PROJECT_DIR;
    const native = (primary?: string) => {
      if (primary === undefined) delete process.env.CLAUDE_PROJECT_DIR;
      else process.env.CLAUDE_PROJECT_DIR = primary;
      return claudeCode.answerHook("pre-tool-use", JSON.stringify({
        session_id: "session-1", cwd: nested, hook_event_name: "PreToolUse",
        tool_name: "Agent", tool_input: { subagent_type: "worker", prompt, model: "opus" },
      }), { unattended: false });
    };
    try {
      const denied = native(nested);
      expect(denied).toContain("claude-sonnet-4-7");
      expect(denied).toContain("a model of another family");
      const command = hostStartToRun(store, project, { role: "worker", host: "claude-code", prompt });
      expect(command.argv.join(" ")).toContain("--model opus --effort medium");
      expect(native()).toBe(denied);
      expect(store.listTaskRuns(task)).toHaveLength(0);
      expect(native(project)).toBe("");
      expect(store.listTaskRuns(task)[0]).toMatchObject({ requestedModel: "opus", effort: "medium" });
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_PROJECT_DIR;
      else process.env.CLAUDE_PROJECT_DIR = previous;
    }
  });

  test("a Claude Code gateway alias in a home repository uses local settings beside the primary directory", () => {
    const pair = { model: "opus", effort: "medium" };
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker: { ...pair, range: [pair, pair] } } } });
    const task = openTask();
    claudeCode.setup(project, ["tmb"]);
    const nested = path.join(project, "nested");
    mkdirSync(path.join(nested, ".claude"), { recursive: true });
    for (const [folder, model] of [[project, "claude-opus-4-8"], [nested, "claude-sonnet-4-9"]] as const) {
      const file = path.join(folder, ".claude", "settings.local.json");
      const existing = folder === project ? JSON.parse(readFileSync(file, "utf8")) : {};
      writeFileSync(file, JSON.stringify({ ...existing, env: { ANTHROPIC_DEFAULT_OPUS_MODEL: model } }));
    }

    const previous = { HOME: process.env.HOME, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };
    process.env.HOME = project;
    const prompt = `task_id=${task}`;
    const native = (primary: string) => {
      process.env.CLAUDE_PROJECT_DIR = primary;
      return claudeCode.answerHook("pre-tool-use", JSON.stringify({
        session_id: "session-1", cwd: nested, hook_event_name: "PreToolUse",
        tool_name: "Agent", tool_input: { subagent_type: "worker", prompt, model: "opus" },
      }), { unattended: false });
    };
    try {
      expect(native(nested)).toContain("claude-sonnet-4-9");
      expect(store.listTaskRuns(task)).toHaveLength(0);
      const worker = subagentRolesOf(store, "claude-code").find(({ name }) => name === "worker")!;
      expect(claudeCode.roleCommand(worker, prompt, nested, project).argv.join(" ")).toContain("--model claude-sonnet-4-9 --effort medium");
      expect(claudeCode.resume.command(worker, "session-1", "continue", nested, project).argv.join(" ")).toContain("--model claude-sonnet-4-9 --effort medium");
      expect(native(project)).toBe("");
      expect(store.listTaskRuns(task)[0]).toMatchObject({ requestedModel: "claude-opus-4-8", effort: "medium" });
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test.skipIf(process.platform === "win32")("Claude Code gateway settings follow the primary directory and linked checkout local precedence", () => {
    writeSettings(project, { host_roles: { "claude-code": "planner" } });
    const pair = { model: "opus", effort: "medium" };
    writeSetting(store, HUMAN, "role_models", { "claude-code": { worker: { ...pair, range: [pair, pair] } } });
    const { id, brief } = taskStart(store, { kind: "agent", role: "planner", host: "claude-code" }, spec(), context());
    const request = { role: "worker", host: "claude-code", prompt: `task_id=${id}` };
    claudeCode.setup(project, ["tmb"]);
    const worktree = brief.worktree!;
    const gateway = { ANTHROPIC_BASE_URL: "https://gateway.invalid", ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-4-6" };
    writeFileSync(path.join(project, "settings.json"), JSON.stringify({ env: gateway }));
    const writeShared = (folder: string, model: string) => {
      const settingsDir = path.join(folder, ".claude");
      mkdirSync(settingsDir, { recursive: true });
      writeFileSync(path.join(settingsDir, "settings.json"), JSON.stringify({ env: { ANTHROPIC_DEFAULT_OPUS_MODEL: model } }));
    };
    writeShared(project, "claude-sonnet-4-7");
    writeShared(worktree, "claude-sonnet-4-8");
    const nested = path.join(project, "src", "nested");
    const worktreeNested = path.join(worktree, "src", "nested");
    const unrelated = path.join(project, "unrelated-repo");
    for (const cwd of [nested, worktreeNested, unrelated]) writeShared(cwd, "claude-opus-4-9");
    git(unrelated, "init", "--quiet");
    const file = path.join(project, ".claude", "settings.local.json");
    const local = JSON.parse(readFileSync(file, "utf8"));
    const configure = (alias: string) => writeFileSync(file, JSON.stringify({
      ...local, env: { ANTHROPIC_DEFAULT_OPUS_MODEL: alias },
    }));
    const command = () => hostStartToRun(store, project, request);
    const native = (cwd = project, primary = project) => {
      const previous = process.env.CLAUDE_PROJECT_DIR;
      process.env.CLAUDE_PROJECT_DIR = primary;
      try {
        return claudeCode.answerHook("pre-tool-use", JSON.stringify({
          session_id: "session-1", cwd, hook_event_name: "PreToolUse",
          tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: request.prompt },
        }), { unattended: false });
      } finally {
        if (previous === undefined) delete process.env.CLAUDE_PROJECT_DIR;
        else process.env.CLAUDE_PROJECT_DIR = previous;
      }
    };

    expect(() => command()).toThrow("a model of another family");
    for (const cwd of [project, nested, worktree, worktreeNested, unrelated]) {
      expect(JSON.stringify(native(cwd))).toContain("a model of another family");
    }

    const worker = subagentRolesOf(store, "claude-code").find(({ name }) => name === "worker")!;
    writeShared(worktree, "claude-opus-4-7");
    expect(command().asked).toEqual({ model: "claude-opus-4-7", effort: "medium" });
    expect(command().argv.join(" ")).toContain("--model claude-opus-4-7 --effort medium");
    expect(native(worktreeNested)).toContain("claude-sonnet-4-7");
    expect(resolveRoleModel("claude-code", pair, { projectDir: path.dirname(project), folder: worktreeNested }))
      .toEqual({ pair: { model: "claude-opus-4-9", effort: "medium" } });
    expect(claudeCode.roleCommand(worker, request.prompt, worktreeNested, project).argv.join(" ")).toContain("--model claude-opus-4-9 --effort medium");
    expect(claudeCode.resume.command(worker, "session-1", "continue", worktreeNested, project).argv.join(" ")).toContain("--model claude-opus-4-9 --effort medium");

    writeFileSync(path.join(worktreeNested, ".claude", "settings.local.json"), JSON.stringify({ env: { ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-sonnet-4-9" } }));
    const launch = () => claudeCode.roleCommand(worker, request.prompt, worktreeNested, project).argv.join(" ");
    expect(launch()).toContain("--model claude-sonnet-4-9 --effort medium");
    expect(native(worktreeNested, worktreeNested)).toContain("claude-sonnet-4-9");

    configure("claude-opus-4-8");
    expect(command().asked).toEqual({ model: "claude-opus-4-8", effort: "medium" });
    expect(launch()).toContain("--model claude-opus-4-8 --effort medium");
    expect(native(worktreeNested, worktreeNested)).toBe("");
    expect(store.listTaskRuns(id)[0]).toMatchObject({ requestedModel: "claude-opus-4-8", effort: "medium" });

    for (const alias of ["", "opus"]) {
      configure(alias);
      expect(command().argv.join(" ")).toContain("--model opus --effort medium");
      expect(native()).toBe("");
      expect(store.listTaskRuns(id).map(({ requestedModel }) => requestedModel)).toContain("opus");
    }

    writeSetting(store, HUMAN, "role_models", { "claude-code": { worker: { ...pair, range: [pair, pair], billing: "api", max_usd: 2.5 } } });
    const paid = command();
    expect(paid).toMatchObject({ asked: pair, api: { maxUsd: 2.5 } });
    const inline = JSON.parse(paid.argv[paid.argv.indexOf("--settings") + 1]!);
    expect(inline.env).toMatchObject({ ANTHROPIC_BASE_URL: "", ANTHROPIC_DEFAULT_OPUS_MODEL: "" });
  });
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
    writeSettings(project, { host_roles: { antigravity: "planner" }, role_models: { antigravity: { worker: { ...pair, range: [pair, pair] } } } });
    {
      const request = { role: "worker", host: "antigravity", prompt: `task_id=${task}` };
      const preferred = hostStartToRun(store, project, request);
      expect(preferred.asked).toEqual({ model: "gemini-5-neon-medium", effort: "medium" });
      expect(hostStartToRun(store, project, { ...request, model: "gemini-5-neon-medium" }).argv).toEqual(preferred.argv);
      expect(() => hostStartToRun(store, project, { ...request, model: "gemini-6-neon-low" })).toThrow("outside its range");
      const worker = subagentRolesOf(store, "antigravity").find(({ name }) => name === "worker")!;
      expect(antigravity.roleCommand(worker, request.prompt, project).argv.join(" ")).toContain("--model gemini-5-neon-medium --effort medium");
    }
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
});

describe("a role with a range behind a mapped provider", () => {
  const PAIR = { model: "opus", effort: "medium" };
  const map = (model: string) => writeFileSync(path.join(project, "settings.json"), JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_DEFAULT_OPUS_MODEL: model } }));
  const spawn = (role: string, prompt: string, over: Record<string, string> = {}) => JSON.stringify(claudeCode.answerHook("pre-tool-use", JSON.stringify({
    session_id: "session-1", cwd: project, hook_event_name: "PreToolUse",
    tool_name: "Agent", tool_input: { subagent_type: role, prompt, ...over },
  }), { unattended: false }));

  test.each(["worker", "adviser"])("starts the %s inside them on a Bedrock-style or unknown ID, and refuses it outside them, by command and natively", (role) => {
    if (role !== "worker") store.createRole(PLANNER, { name: role, purpose: "Advises.", prompt: "You advise." });
    const task = openTask();
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { [role]: { ...PAIR, range: [PAIR, PAIR] } } } });
    claudeCode.setup(project, ["tmb"]);
    claudeCode.writeRoles(project, subagentRolesOf(store, "claude-code"));
    const prompt = role === "worker" ? `task_id=${task}` : agentStartLine(role);
    const command = (over: Record<string, string> = {}) => hostStartToRun(store, project, { role, host: "claude-code", prompt, ...over });
    const requested = () => store.pageRuns({ role, limit: 1, offset: 0 }).runs[0]?.requestedModel;
    for (const id of ["us.anthropic.claude-opus-5-6-v1:0", "team-large"]) {
      map(id);
      expect(command().argv.join(" ")).toContain(`--model ${id} --effort medium`);
      expect(spawn(role, prompt)).toBe('""');
      expect(requested()).toBe(id);
    }
    map("us.anthropic.claude-sonnet-5-6-v1:0");
    expect(() => command()).toThrow("a model of another family");
    expect(spawn(role, prompt)).toContain("a model of another family");
    map("team-large");
    for (const over of [{ model: "sonnet" }, { effort: "high" }] as Record<string, string>[]) {
      expect(() => command(over)).toThrow("outside its range");
      expect(spawn(role, prompt, over)).toContain("outside its range");
    }
  });
});

describe("a role with a range of models", () => {
  const stored = { model: "opus", effort: "medium", range: [{ model: "haiku", effort: "medium" }, { model: "fable", effort: "high" }] } as const;
  const starts = (worker: RoleModel = stored) => {
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker } } });
    claudeCode.setup(project, ["tmb"]);
    const task = openTask();
    const prompt = `task_id=${task}`;
    return {
      command: (over: Partial<RoleStartRequest> = {}, session?: LocalSession) => hostStartToRun(store, project, { role: "worker", host: "claude-code", prompt, ...over }, session),
      native: (over: Record<string, string> = {}) => claudeCode.answerHook("pre-tool-use", JSON.stringify({
        session_id: "session-1", cwd: project, hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: "worker", prompt, ...over },
      }), { unattended: false }),
      newest: () => store.pageRuns({ role: "worker", limit: 1, offset: 0 }).runs[0],
    };
  };

  test("starts every model between its ends natively and by command on the same pair, refuses the rest naming both ends, and stays as saved", () => {
    const { command, native, newest } = starts();
    for (const pair of [{ model: "opus", effort: "high" }, { model: "sonnet", effort: "max" }, { model: "haiku", effort: "high" }, { model: "fable", effort: "low" }]) {
      expect(command(pair).asked).toEqual(pair);
      expect(command(pair).argv.join(" ")).toContain(`--model ${pair.model} --effort ${pair.effort}`);
      expect(native(pair)).toBe("");
      expect(newest()).toMatchObject({ requestedModel: pair.model, effort: pair.effort });
    }
    const runs = store.pageRuns({ role: "worker", limit: 50, offset: 0 }).runs.length;
    for (const pair of [{ model: "haiku", effort: "low" }, { model: "fable", effort: "xhigh" }]) {
      expect(() => command(pair)).toThrow("outside its range, haiku:medium to fable:high");
      expect(native(pair)).toContain("outside its range, haiku:medium to fable:high");
    }
    expect(store.pageRuns({ role: "worker", limit: 50, offset: 0 }).runs).toHaveLength(runs);
    expect(readSettings(store).role_models).toEqual({ "claude-code": { worker: stored } });
  });

  test("a model named alone by command takes the preferred effort, moved to the nearest its end allows; a native start, whose effort tmb cannot move, is refused there", () => {
    const high = starts({ ...stored, effort: "max" });
    expect(high.command({ model: "fable" }).asked).toEqual({ model: "fable", effort: "high" });
    expect(high.command({ model: "claude-fable-5" }).asked).toEqual({ model: "claude-fable-5", effort: "high" });
    expect(high.command({ model: "haiku" }).asked).toEqual({ model: "haiku", effort: "max" });
    expect(high.native({ model: "fable" })).toContain("outside its range");
    expect(high.native({ model: "sonnet" })).toBe("");
    const low = starts({ ...stored, effort: "low" });
    expect(low.command({ model: "haiku" }).asked).toEqual({ model: "haiku", effort: "medium" });
    expect(low.command({ model: "fable" }).asked).toEqual({ model: "fable", effort: "low" });
  });

  test("runs hosted models alone, from a local planner too, on the billing it is configured with", () => {
    const { command } = starts();
    const session = { server: "http://127.0.0.1:4444", model: "gpt-oss:20b", effort: "low" };
    for (const local of [undefined, session]) {
      expect(command({}, local).asked).toEqual({ model: "opus", effort: "medium" });
      expect(command({ model: "sonnet" }, local).local).toBeUndefined();
      expect(() => command({ model: session.model }, local)).toThrow(local === undefined ? "does not know where the model" : "names this session's model on the local server");
      expect(() => command({ server: session.server, model: session.model }, local)).toThrow("takes no --server");
      expect(() => command({ billing: "api" }, local)).toThrow("must use its configured billing");
    }
  });

  test("takes no name of the local planner session's own model, one within its ends included", () => {
    const { command } = starts();
    const session = { server: "http://127.0.0.1:4444", model: "Sonnet" };
    for (const model of ["sonnet", " SONNET "]) expect(() => command({ model }, session)).toThrow(`names this session's model on the local server ${session.server}`);
    expect(command({ model: "sonnet" }).asked).toEqual({ model: "sonnet", effort: "medium" });
    expect(command({}, session).asked).toEqual({ model: "opus", effort: "medium" });
  });

  test.each([
    ["codex", ["luna:low", "astra:high"], ["gpt-9-sol:max", "gpt-9.9-astra:high", "gpt-9-luna:low"], ["gpt-9-luna:minimal", "gpt-9-astra:xhigh"], ["gpt-9:medium", "gpt-9-terra:medium"]],
    ["antigravity", ["helium:medium", "carbon:medium"], ["gemini-9-neon-xhigh", "gemini-4-neon-low", "gemini-helium-medium", "gemini-9-carbon-low"], ["gemini-helium-low", "gemini-4-carbon-high", "gemini-4-hydrogen-high", "flash", "flash:low", "pro:low"], ["gemini-pro-orchestrator"]],
    ["codex", ["haiku:medium", "fable:high"], ["anthropic/claude-opus-9:high", "anthropic/claude-haiku-9:medium"], ["anthropic/claude-haiku-9:low", "gpt-9-sol:high"], ["anthropic/claude-mythos-9:high"]],
  ] as const)("on %s, %j bounds versions tmb has never seen: %j start, %j do not, and the place of %j is not known", (host, ends, inside, outside, unknown) => {
    const previous = { PATH: process.env.PATH, CODEX_HOME: process.env.CODEX_HOME };
    Object.assign(process.env, { PATH: path.join(project, "empty"), CODEX_HOME: path.join(project, ".codex") });
    try {
      const pairOf = (text: string) => { const [model, effort] = text.split(":") as [string, string?]; return { model, ...(effort === undefined ? {} : { effort }) }; };
      const [minimum, maximum] = ends.map(pairOf) as [RoleModelPair, RoleModelPair];
      writeSettings(project, { host_roles: { [host]: "planner" }, role_models: { [host]: { worker: { ...minimum, range: [minimum, maximum] } } } });
      const prompt = `task_id=${openTask()}`;
      const start = (asked: string) => hostStartToRun(store, project, { role: "worker", host, prompt, ...pairOf(asked) });
      for (const asked of inside) expect(start(asked).asked!.model).toBe(pairOf(asked).model);
      for (const asked of outside) expect(() => start(asked)).toThrow(`outside its range, ${ends[0]} to ${ends[1]}`);
      for (const asked of unknown) expect(() => start(asked)).toThrow(/does not know where the model .* stands in the order .*; name one of these families, or update tmb/);
      if (host === "antigravity") for (const [word, started] of [["pro", "gemini-helium-medium"], ["pro:high", "gemini-helium-high"]] as const) expect(start(word).asked!.model).toBe(started);
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe("the spellings of a model in a range", () => {
  const SPELLINGS = [["opus", "opus"], ["Opus", "opus"], ["opus[1m]", "opus[1m]"], ["OPUS[1M]", "opus[1m]"], ["anthropic/opus", "opus"]] as const;
  const MAPPING = "ANTHROPIC_DEFAULT_OPUS_MODEL";

  test("each meet the alias's mapping, by command and natively, and start with their context size kept", () => {
    const top = { model: "opus", effort: "high" };
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker: { ...top, range: [{ model: "haiku" }, top] } } } });
    claudeCode.setup(project, ["tmb"]);
    const prompt = `task_id=${openTask()}`;
    const command = (model: string) => hostStartToRun(store, project, { role: "worker", host: "claude-code", prompt, model, effort: "high" }).argv.join(" ");
    const native = (model: string) => JSON.stringify(claudeCode.answerHook("pre-tool-use", JSON.stringify({
      session_id: "session-1", cwd: project, hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: "worker", prompt, model, effort: "high" },
    }), { unattended: false }));
    const map = (model?: string) => writeFileSync(path.join(project, "settings.json"), JSON.stringify({ env: { [MAPPING]: model } }));
    map("claude-fable-5");
    for (const [asked] of SPELLINGS) {
      expect(() => command(asked)).toThrow("a model of another family");
      expect(native(asked)).toContain("a model of another family");
    }
    map("team-large");
    expect(command("Opus[1m]")).toContain("--model team-large[1m] --effort high");
    map();
    for (const [asked, started] of SPELLINGS) {
      expect(command(asked)).toContain(`--model ${started} --effort high`);
      expect(native(asked)).toBe('""');
      expect(store.pageRuns({ role: "worker", limit: 1, offset: 0 }).runs[0]).toMatchObject({ requestedModel: started });
    }
  });
});

describe("the environment of a Claude Code start", () => {
  const OVERRIDES = ["CLAUDE_CODE_EFFORT_LEVEL", "CLAUDE_CODE_SUBAGENT_MODEL_FORCE"];
  const pair = { model: "opus", effort: "medium" };

  test.each([["the host's own billing", {}], ["the API's billing", { billing: "api", max_usd: 2 }]] as const)("loses the variables that override the pair of a role with a range, and keeps them for one without, on %s", (_name, billing) => {
    const prompt = `task_id=${openTask()}`;
    const env = (worker: RoleModel) => {
      writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker } } });
      return hostStartToRun(store, project, { role: "worker", host: "claude-code", prompt }).env ?? {};
    };
    const bounded = env({ ...pair, ...billing, range: [pair, pair] });
    for (const name of OVERRIDES) expect([name, name in bounded, bounded[name]]).toEqual([name, true, undefined]);
    expect("CLAUDE_CODE_EFFORT_LEVEL" in env({ ...pair, ...billing })).toBe(false);
  });
});

describe("a stored pair with no range", () => {
  const withoutProgram = () => { process.env.PATH = path.join(project, "empty"); };

  test.each([["pro", undefined, "gemini-helium-xhigh"], ["pro", "medium", "gemini-helium-medium"], ["pro", "max", "gemini-helium-xhigh"], ["gemini-4-neon-medium", "high", "gemini-4-neon-medium"], ["gemini-4-neon-low", undefined, "gemini-4-neon-low"]])(
    "starts on Antigravity as %s at %s effort, with its model list or without",
    (model, effort, started) => {
      const task = openTask();
      writeSettings(project, { host_roles: { antigravity: "planner" }, role_models: { antigravity: { worker: { model, ...(effort === undefined ? {} : { effort }) } } } });
      const request = { role: "worker", host: "antigravity", prompt: `task_id=${task}` };
      const words = `--model ${started} --effort ${started.split("-").at(-1)}`;
      expect(hostStartToRun(store, project, request).argv.join(" ")).toContain(words);
      withoutProgram();
      expect(hostStartToRun(store, project, request).argv.join(" ")).toContain(words);
      expect(() => hostStartToRun(store, project, { ...request, model: "gemini-4-neon-medium", effort: "high" })).toThrow('it would run at "medium"');
    },
  );

  describe("starts on Codex as before its catalogs were read", () => {
    const levels = (...efforts: string[]) => efforts.map((effort) => ({ effort }));
    const home = () => path.join(project, ".codex");
    const PAIR = { model: "gpt-6.2-sol", effort: "medium" };
    const other = [{ slug: "gpt-6.3-astra" }];
    const narrow = [{ slug: PAIR.model, supported_reasoning_levels: levels("low", "high") }];
    const previous = process.env.CODEX_HOME;
    beforeEach(() => { process.env.CODEX_HOME = home(); });
    afterEach(() => {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
    });
    const startsWith = (models: unknown, own: boolean, billing?: "api") => {
      mkdirSync(home(), { recursive: true });
      writeFileSync(path.join(home(), own ? "own.json" : "models_cache.json"), JSON.stringify({ models }));
      if (own) writeFileSync(path.join(home(), "config.toml"), 'model_catalog_json = "own.json"\n');
      writeSettings(project, { host_roles: { codex: "planner" }, role_models: { codex: { worker: { ...PAIR, ...(billing === undefined ? {} : { billing, max_usd: 2 }) } } } });
      const prompt = `task_id=${openTask()}`;
      return (options: Partial<RoleStartRequest> = {}) => hostStartToRun(store, project, { role: "worker", host: "codex", prompt, ...options }).argv.join(" ");
    };

    for (const billing of [undefined, "api"] as const) {
      for (const own of [false, true]) {
        const catalog = `${own ? "the user's own catalog" : "the default cache"}, billing ${billing ?? "the host's"}`;
        test(`on an ID left out of ${catalog}; a word it has no model of is refused`, () => {
          const start = startsWith(other, own, billing);
          expect(start()).toContain("-m gpt-6.2-sol -c model_reasoning_effort=medium");
          expect(() => start({ model: "luna" })).toThrow('does not list the family "luna"');
        });

        test(`on an ID listed without its stored effort in ${catalog}; an effort named at the start is refused`, () => {
          const start = startsWith(narrow, own, billing);
          expect(start()).toContain("-m gpt-6.2-sol -c model_reasoning_effort=medium");
          expect(() => start({ effort: "medium" })).toThrow('at the effort "medium"; it takes low, high');
          expect(start({ model: "Sol", effort: "high" })).toContain("-m gpt-6.2-sol -c model_reasoning_effort=high");
        });
      }
    }
  });

  test("starts on Antigravity without the effort stored beside an ID that takes none, and refuses one named for it", () => {
    writeSettings(project, { host_roles: { antigravity: "planner" }, role_models: { antigravity: { worker: { model: "gemini-pro-orchestrator", effort: "high" } } } });
    const request = { role: "worker", host: "antigravity", prompt: `task_id=${openTask()}` };
    for (const list of [() => {}, withoutProgram]) {
      list();
      expect(hostStartToRun(store, project, request).options).toEqual({ model: "gemini-pro-orchestrator" });
      expect(() => hostStartToRun(store, project, { ...request, effort: "high" })).toThrow('at the effort "high"');
    }
  });

  test.each(["claude-code", "codex"])("on the session's model gives its stored effort to no model named for one start on %s", (host) => {
    writeSettings(project, { host_roles: { [host]: "planner" }, role_models: { [host]: { worker: { model: "session", effort: "high" } } } });
    const { model } = NAMED[host]!;
    expect(hostStartToRun(store, project, { role: "worker", host, prompt: `task_id=${openTask()}`, model }).options).toEqual({ model });
  });

  test("starts on Claude Code at a stored effort its list lacks, and refuses it named at the start", () => {
    writeSettings(project, { host_roles: { "claude-code": "planner" }, role_models: { "claude-code": { worker: { model: "opus", effort: "ultra" } } } });
    const request = { role: "worker", host: "claude-code", prompt: `task_id=${openTask()}` };
    expect(hostStartToRun(store, project, request).argv.join(" ")).toContain("--model opus --effort ultra");
    expect(() => hostStartToRun(store, project, { ...request, effort: "ultra" })).toThrow("does not take the effort");
  });

  test.each([[undefined, "gpt-6.3-astra"], ["api", "gpt-6.2-astra"]] as const)("a Codex family skips hidden models, and with billing %s starts on %s", (billing, latest) => {
    const home = path.join(project, ".codex");
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, "models_cache.json"), JSON.stringify({ models: [
      { slug: "gpt-6.4-astra", visibility: "hide" }, { slug: "gpt-6.3-astra", visibility: "list", supported_in_api: false }, { slug: "gpt-6.2-astra", visibility: "list", supported_in_api: true },
    ] }));
    const previous = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    try {
      expect(resolveRoleModel("codex", { model: "astra" }, { projectDir: project, ...(billing === undefined ? {} : { billing }) })).toEqual({ pair: { model: latest } });
    } finally {
      if (previous === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previous;
    }
  });
});

describe("the command that starts a role again once its conversation is gone", () => {
  const SOL = "gpt-6.2-sol";
  const previous = process.env.CODEX_HOME;
  beforeEach(() => {
    process.env.CODEX_HOME = path.join(project, ".codex");
    mkdirSync(process.env.CODEX_HOME, { recursive: true });
    writeFileSync(path.join(process.env.CODEX_HOME, "models_cache.json"), JSON.stringify({ models: [
      { slug: SOL, supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] }, { slug: "gpt-6-luna", supported_reasoning_levels: [{ effort: "low" }] },
    ] }));
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  });
  const LOCAL = { model: SOL, server: "http://127.0.0.1:4444" };

  test.each([
    ["the stored pair, whose effort the cache leaves out", "codex", { model: SOL, effort: "medium" }, {}, [], ""],
    ["the stored family", "codex", { model: "sol", effort: "high" }, {}, [], ""],
    ["the stored pair on the API", "codex", { model: SOL, effort: "medium", billing: "api", max_usd: 2 }, {}, [], "--billing api --max-usd 2"],
    ["the header's pair", "codex", undefined, {}, [], ""],
    ["another effort", "codex", { model: SOL, effort: "medium" }, { effort: "high" }, [], "--effort high"],
    ["another model at the stored effort, which it does not list", "codex", { model: SOL, effort: "medium" }, { model: "gpt-6-luna" }, [], "--model gpt-6-luna"],
    ["another pair", "codex", { model: SOL, effort: "medium" }, { model: "gpt-6-luna", effort: "low" }, [], "--model gpt-6-luna --effort low"],
    ["the stored pair beside a local model of its name", "codex", { model: SOL, effort: "high" }, { model: SOL }, ["claude-code"], ""],
    ["a family's model beside a local model of its name", "codex", { model: "sol", effort: "high", range: [{ model: "sol" }, { model: "astra" }] }, {}, ["claude-code"], ""],
    ["the stored pair on Claude Code", "claude-code", { model: "opus", effort: "ultra" }, {}, [], ""],
  ] as const)("names what differs from the role's own pair, so it is accepted and runs on the same one: %s", (_what, host, worker, options, localOn, flags) => {
    writeSettings(project, {
      host_roles: { "claude-code": "planner", codex: "planner" },
      role_models: { ...Object.fromEntries(localOn.map((id) => [id, { worker: LOCAL }])), ...(worker === undefined ? {} : { [host]: { worker: worker as RoleModel } }) },
    });
    const task = openTask();
    const request = { role: "worker", host, prompt: `task_id=${task}` };
    const first = hostStartToRun(store, project, { ...request, ...options });
    const session = store.openSession({ host, hostSessionId: "gone", role: "worker", launchFolder: path.relative(project, first.folder) });
    const actor = { kind: "agent", role: "worker", host, session } as const;
    const run = store.appendRun(actor, { role: "worker", host, taskId: task });
    store.bindRunAgent(actor, run, "gone", `start-${run}`, first.options);
    const { id } = questionAsk(store, actor, { question: "A or B?" }, context());
    store.endRun(actor, run, { outcome: "stopped", stopCause: "input_required", stopDetail: "A or B?" });
    questionAnswer(store, PLANNER, { id, answer: "A", answered_by: "planner" }, context());
    let said = "";
    try {
      continueStartPlan(store, project, { role: "worker", resume: id });
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toContain(`role start worker task_id=${task} --host ${host}${flags === "" ? "" : ` ${flags}`}\``);
    const given = (flag: string) => new RegExp(`${flag} (\\S+)`).exec(flags)?.[1];
    const again = { model: given("--model"), effort: given("--effort"), ...(given("--billing") === undefined ? {} : { billing: "api" as const, maxUsd: Number(given("--max-usd")) }) };
    expect(hostStartToRun(store, project, { ...request, ...again }).options).toEqual(first.options);
  });
});

describe("a stored pair that names a local server", () => {
  const SERVER = "http://127.0.0.1:4444";
  const SESSION = { server: SERVER, model: "gpt-oss:20b", effort: "low" };
  const LOCAL_PAIR = { model: "qwen3:8b", effort: "high", server: SERVER };
  /** The words each host's command names a model and an effort by. */
  const WORDS: Record<string, (model: string, effort?: string) => string> = {
    "claude-code": (model, effort) => `--model ${model}${effort === undefined ? "" : ` --effort ${effort}`}`,
    codex: (model, effort) => `-m ${model}${effort === undefined ? "" : ` -c model_reasoning_effort=${effort}`}`,
  };
  /** What each host runs for the worker's header, which no stored pair gave. */
  const HEADER: Record<string, string> = { "claude-code": "opus", codex: "gpt-6.2-sol" };
  const startOf = (host: string, worker?: RoleModel) => {
    writeSettings(project, { host_roles: { [host]: "planner" }, ...(worker === undefined ? {} : { role_models: { [host]: { worker } } }) });
    const prompt = `task_id=${openTask()}`;
    return (options: Partial<RoleStartRequest> = {}, session?: LocalSession) => hostStartToRun(store, project, { role: "worker", host, prompt, ...options }, session);
  };
  const previous = process.env.CODEX_HOME;
  beforeEach(() => { process.env.CODEX_HOME = path.join(project, ".codex"); });
  afterEach(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  });

  for (const at of ["claude-code", "codex"]) {
    test.each(HOST_ADAPTERS.map(({ id }) => id))(`on ${at} lends its model's name to no hosted start on %s`, (host) => {
      writeSettings(project, { host_roles: Object.fromEntries([at, host].map((id) => [id, "planner"])), role_models: { [at]: { worker: LOCAL_PAIR } } });
      const prompt = `task_id=${openTask()}`;
      for (const options of [{}, { effort: "high" }, ...(host === "antigravity" ? [] : [{ billing: "api" as const }])]) {
        for (const model of [LOCAL_PAIR.model, " QWEN3:8b "]) {
          expect(() => hostStartToRun(store, project, { role: "worker", host, prompt, model, ...options }))
            .toThrow(`add --server ${SERVER}${at === host ? "" : ` and --host ${at}`}, or leave --model out`);
        }
      }
    });

    test(`on ${at} leaves the other host's stored hosted model of its name to that host`, () => {
      const host = at === "codex" ? "claude-code" : "codex";
      const { model } = NAMED[host]!;
      const start = (stored: string, options: Partial<RoleStartRequest>) => {
        writeSettings(project, { host_roles: { [at]: "planner", [host]: "planner" }, role_models: { [at]: { worker: { ...LOCAL_PAIR, model } }, [host]: { worker: { model: stored, effort: "high" } } } });
        return hostStartToRun(store, project, { role: "worker", host, prompt: `task_id=${openTask()}`, ...options });
      };
      expect(start(model, { model }).options).toEqual({ model, effort: "high" });
      expect(start(model, { model, effort: "low" }).options).toEqual({ model, effort: "low" });
      expect(() => start(MODELS[host]!, { model })).toThrow(`names the worker's model on the local server ${SERVER}`);
    });

    test(`on ${at} gives way, like an API-billed one, to a server named for one start from a local planner too`, () => {
      const named = { server: "http://127.0.0.1:5555", model: "q" };
      for (const worker of [LOCAL_PAIR, { model: NAMED[at]!.model, billing: "api" as const }]) expect(startOf(at, worker)(named, SESSION).local).toEqual(named);
    });
  }

  for (const host of ["claude-code", "codex"]) {
    test(`gives ${host}'s API neither its model nor its effort`, () => {
      const start = startOf(host, LOCAL_PAIR);
      for (const [options, model, effort] of [
        [{}, HEADER[host]!, "medium"],
        [{ effort: "low" }, HEADER[host]!, "low"],
        [{ model: NAMED[host]!.model }, NAMED[host]!.model, undefined],
        [{ model: NAMED[host]!.model, effort: "low" }, NAMED[host]!.model, "low"],
      ] as const) {
        const plan = start({ billing: "api", ...options });
        expect(plan.argv.join(" ")).toContain(WORDS[host]!(model, effort));
        expect(plan.options).toEqual({ model, ...(effort === undefined ? {} : { effort }), billing: "api", maxUsd: 5 });
        expect(plan.asked).toEqual({ model, ...(effort === undefined ? {} : { effort }) });
        expect(plan.local).toBeUndefined();
        expect(JSON.stringify(plan)).not.toContain(LOCAL_PAIR.model);
      }
    });

    test(`on ${host} or the session's own serves every role without a range in a local planner's session, an API-billed one too, and no key pays there`, () => {
      const { model } = NAMED[host]!;
      for (const [worker, local] of [[undefined, SESSION], [{ model, billing: "api", max_usd: 2 }, SESSION], [LOCAL_PAIR, LOCAL_PAIR]] as const) {
        const start = startOf(host, worker);
        const plan = start({}, SESSION);
        expect(plan).toMatchObject({ local, options: local });
        expect([plan.api, plan.paidProvider, plan.options.billing]).toEqual([undefined, undefined, undefined]);
        expect(() => start({ billing: "api" }, SESSION)).toThrow("runs on that session's server, so --billing api does not go with it");
        expect(() => start({ model }, SESSION)).toThrow("names a hosted model");
        const brief = hostStartOf(store, { kind: "agent", role: "planner", host }, "worker", ["tmb"], SESSION)!("task_id=x", project);
        expect(brief.argv.slice(5)).toEqual(["--host", host, "--server", local.server, "--model", local.model, "--effort", local.effort]);
      }
    });

    test(`is not in the way of a hosted or an API-billed pair on ${host}, which keeps its model and effort`, () => {
      const { model } = NAMED[host]!;
      for (const more of [{}, { billing: "api", max_usd: 2 }] as const) {
        const start = startOf(host, { model, effort: "high", ...more });
        expect(start({ billing: "api" }).options).toMatchObject({ model, effort: "high", billing: "api" });
        expect(start({ billing: "api", effort: "low" }).options).toMatchObject({ model, effort: "low", billing: "api" });
      }
    });
  }
});
