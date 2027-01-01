// A run's model from its host's own hooks, start to stop: empty while only a model was asked for, then the
// transcript's id exactly as written, whatever it is. A message Claude Code marks <synthetic> names no model.
import { workIn } from "../../lib/model-requests.ts";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import type { Run, Session, Store } from "../../../src/engine/record/index.ts";
import { ATTENDED, project, useTempProject } from "./claude-code/hook-fixture.ts";
import { openRecord } from "../../lib/record.ts";
import { writeSettings } from "../../lib/config.ts";
import { appendOpenTask, codexWorkerName, codexWorkerRollout } from "../../lib/task-fixtures.ts";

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
    {
      const taskName = withStore((store) => codexWorkerName(store, task));
      const result = codex.answerHook("pre-tool-use", hook("PreToolUse", { tool_name: "collaborationspawn_agent", tool_input: { agent_type: "worker", task_name: taskName, model, message: "" } }), ATTENDED);
      codex.answerHook("subagent-start", hook("SubagentStart", { ...SUBAGENT, transcript_path: codexWorkerRollout(project, taskName, SUBAGENT.agent_id, SESSION) }), ATTENDED);
      return result;
    },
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
    withStore((store) => workIn(store, "claude-code", SESSION));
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
  const preferred = { model: "astra", effort: "medium" };
  const range = [{ model: "sol", effort: "high" }, preferred] as const;

  for (const role of ["worker", "reviewer"] as const) {
    test(`routes a titled native Codex ${role} start, records its Astra pair and refuses a call naming another model than its agent file`, () => {
      const target = role === "worker" ? { taskId: openTask() } : {
        featureId: withStore((store) => store.createFeature(PLANNER, { name: "feat/model-range", baseBranch: "main", baseCommit: "0".repeat(40) })),
      };
      const { taskId } = target;
      const taskName = taskId === undefined ? "feat_model_range" : withStore((store) => codexWorkerName(store, taskId));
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
        writeSettings(project, { role_models: { codex: { [role]: { ...preferred, range } } } });
        codex.setup(project, ["tmb"]);
        const file = readFileSync(path.join(codexDir, "agents", `${role}.toml`), "utf8");
        expect(Bun.TOML.parse(file)).toMatchObject({ model: "gpt-6.3-astra", model_reasoning_effort: "medium" });
        const spawn = (model?: string) => codex.answerHook("pre-tool-use", hook("PreToolUse", {
          tool_name: "collaborationspawn_agent",
          tool_input: { agent_type: role, task_name: taskName, ...(model === undefined ? {} : { model }), message: "" },
        }), ATTENDED);
        expect(JSON.stringify(spawn("gpt-6.2-sol"))).toContain(`The ${role}'s agent file names`);
        expect(withStore((store) => store.pageRuns({ role, limit: 5, offset: 0 }).runs)).toEqual([]);
        expect(spawn()).toBe("");
        withStore((store) => {
          const { runs } = store.pageRuns({ role, limit: 5, offset: 0 });
          expect(runs).toEqual([expect.objectContaining({ ...target, requestedModel: "gpt-6.3-astra", effort: "medium" })]);
          expect(store.runs.spawnName(runs[0]!.id)).toBe(taskName);
        });
      } finally {
        if (home === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = home;
      }
    });
  }

  test("leaves a native Codex start to the host when its pair has no range, whatever its agent file names, and denies it with one", () => {
    const task = openTask();
    const home = process.env.CODEX_HOME;
    const codexDir = path.join(project, ".codex");
    mkdirSync(codexDir, { recursive: true });
    process.env.CODEX_HOME = codexDir;
    try {
      const pair = { model: "sol", effort: "medium" };
      writeSettings(project, { role_models: { codex: { worker: { ...pair, range: [{ model: "luna", effort: "medium" }, pair] } } } });
      codex.setup(project, ["tmb"]);
      const file = path.join(codexDir, "agents", "worker.toml");
      const current = readFileSync(file, "utf8");
      const spawn = () => codex.answerHook("pre-tool-use", hook("PreToolUse", {
        tool_name: "collaborationspawn_agent",
        tool_input: { agent_type: "worker", task_name: withStore((store) => codexWorkerName(store, task)), message: "" },
      }), ATTENDED);
      writeFileSync(file, current.replace("gpt-6.2-sol", "gpt-6-luna"));
      expect(JSON.stringify(spawn())).toContain("does not supply its current preferred pair");
      expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
      writeFileSync(file, current);
      expect(spawn()).toBe("");
      expect(runOf(task)).toMatchObject({ requestedModel: "gpt-6.2-sol", effort: "medium" });
      writeSettings(project, { role_models: { codex: { worker: pair } } });
      for (const [text, requestedModel] of [[current.replace("gpt-6.2-sol", "gpt-6-luna"), "gpt-6-luna"], ["", null]] as const) {
        writeFileSync(file, text);
        expect(spawn()).toBe("");
        expect(withStore((store) => store.listTaskRuns(task)).map((run) => run.requestedModel)).toContain(requestedModel);
      }
    } finally {
      if (home === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = home;
    }
  });

  test("refuses a Claude Code effort-only override outside the configured pair", () => {
    const task = openTask();
    const choice = { model: "opus", effort: "medium" };
    writeSettings(project, { role_models: { "claude-code": { worker: { ...choice, range: [choice, choice] } } } });
    claudeCode.setup(project, ["tmb"]);
    const spawn = (effort: string) => claudeCode.answerHook("pre-tool-use", hook("PreToolUse", {
      tool_name: "Agent",
      tool_input: { subagent_type: "worker", effort, prompt: `task_id=${task}` },
    }), ATTENDED);
    expect(JSON.stringify(spawn("high"))).toContain("outside its range");
    expect(spawn("medium")).toBe("");
    expect(runOf(task)).toMatchObject({ requestedModel: "opus", effort: "medium" });
  });
});

test("a Codex pin the default cache leaves out starts on both launch paths", () => {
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
      tool_input: { agent_type: "worker", task_name: withStore((store) => codexWorkerName(store, task)), message: "" },
    }), ATTENDED);
    expect(answer).toBe("");
    expect(runOf(task)).toMatchObject({ requestedModel: "gpt-6.2-sol", effort: "medium" });
    expect(codex.roleCommand({ name: "worker", configuredModel: true, model: "gpt-6.2-sol", effort: "medium" }, `task_id=${task}`, project, project).argv.join(" "))
      .toContain("-m gpt-6.2-sol -c model_reasoning_effort=medium");
  } finally {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  }
});
