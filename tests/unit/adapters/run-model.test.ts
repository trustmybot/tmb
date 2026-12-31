// A run's model from its host's own hooks, start to stop: empty while only a model was asked for, then the
// transcript's id exactly as written, whatever it is. A message Claude Code marks <synthetic> names no model.
import { workIn } from "../../lib/model-requests.ts";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import type { Run, Session, Store } from "../../../src/engine/record/index.ts";
import { ATTENDED, project, useTempProject } from "./claude-code/hook-fixture.ts";
import { openRecord } from "../../lib/record.ts";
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
