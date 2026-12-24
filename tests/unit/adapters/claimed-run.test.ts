// A main session that claimed a run, by each host's real hook shapes (trustmybot/tmb#802): the claim, the stop
// raised twice, and every column of the run set that a subagent's run of the same host sets.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import type { PublishedPrice, Store } from "../../../src/engine/record/index.ts";
import { withRecordAt } from "../../lib/record.ts";
import { useParentClimb } from "../../lib/test-flag.ts";
import { ATTENDED, project, useTempProject } from "./claude-code/hook-fixture.ts";
import { appendOpenTask } from "./task-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();
useParentClimb();

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const SESSION = "07f3ccfe-cc3b-4716-9723-a1f35232b80e";
const SUBAGENT = "03a43331-c922-4d29-a1fb-68fbcec0c83b";
const AT = "2026-12-21T10:00:00.000Z";

type Hook = readonly [name: string, input: Record<string, unknown>];
type Host = {
  adapter: HostAdapter;
  model: string;
  transcript: unknown[];
  /** The hooks of a subagent's worker run, from its start to its stop, raised from the main folder. */
  subagent(task: string, file: string): Hook[];
  claim(prompt: string, file: string): Hook[];
  /** The main agent's end of a turn, and the session's end where the host has one. */
  stop(file: string): Hook[];
  /** The columns a subagent's run has and a claimed run cannot: the host's main-agent hooks do not carry them. */
  notGiven: string[];
};

const worktree = () => path.join(project, ".tmb", "worktrees", "a");
const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const main = (hook_event_name: string, file: string, fields: Record<string, unknown> = {}) => ({ session_id: SESSION, transcript_path: file, cwd: worktree(), hook_event_name, ...fields });

const CLAUDE_CODE: Host = {
  adapter: claudeCode,
  model: "claude-opus-5-5",
  transcript: [
    { type: "assistant", timestamp: AT, effort: "high", message: { id: "m-1", model: "claude-opus-5-5", usage, content: [{ type: "tool_use", id: "t-1", name: "Bash", input: {} }] } },
    { type: "user", timestamp: AT, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t-1", content: "ok" }] } },
  ],
  subagent: (task, file) => [
    ["pre-tool-use", { session_id: SESSION, cwd: project, tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: `task_id=${task}`, model: "opus" } }],
    ["subagent-stop", { session_id: SESSION, cwd: project, agent_id: SUBAGENT, agent_type: "worker", agent_transcript_path: file }],
  ],
  // `claude -p --agent worker`: the main agent's hooks name the agent's type and no agent_id.
  claim: (prompt, file) => [
    ["session-start", main("SessionStart", file, { source: "startup", agent_type: "worker" })],
    ["user-prompt-submit", main("UserPromptSubmit", path.join(project, "not-yet.jsonl"), { prompt_id: "p-1", permission_mode: "default", agent_type: "worker", prompt })],
  ],
  stop: (file) => [
    ["stop", main("Stop", file, { effort: { level: "high" }, agent_type: "worker", last_assistant_message: "Done." })],
    ["session-end", main("SessionEnd", file, { reason: "other", agent_type: "worker" })],
  ],
  notGiven: ["requested_model"],
};

const CODEX: Host = {
  adapter: codex,
  model: "gpt-6-luna",
  transcript: [
    { timestamp: AT, type: "turn_context", payload: { model: "gpt-6-luna", effort: "high" } },
    { timestamp: AT, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 20 }, last_token_usage: { input_tokens: 100 } } } },
    { timestamp: AT, type: "response_item", payload: { type: "custom_tool_call", call_id: "c-1", name: "exec", input: "" } },
    { timestamp: AT, type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c-1", output: "ok" } },
  ],
  subagent: (task, file) => [
    ["pre-tool-use", { session_id: SESSION, cwd: project, tool_name: "collaborationspawn_agent", tool_input: { agent_type: "worker", task_name: `task_${task.toLowerCase()}`, model: "gpt-6-luna", message: "" } }],
    ["subagent-stop", { session_id: SESSION, cwd: project, agent_id: SUBAGENT, agent_type: "worker", agent_transcript_path: file }],
  ],
  claim: (prompt, file) => [
    ["session-start", main("SessionStart", file, { model: "gpt-6-luna", permission_mode: "default", source: "startup" })],
    ["user-prompt-submit", main("UserPromptSubmit", path.join(project, "not-yet.jsonl"), { turn_id: "t-1", model: "gpt-6-luna", permission_mode: "default", prompt })],
  ],
  stop: (file) => [
    ["stop", main("Stop", file, { turn_id: "t-1", model: "gpt-6-luna", last_assistant_message: "Done." })],
    ["session-end", main("SessionEnd", file, { reason: "other" })],
  ],
  notGiven: ["runner"],
};

const agy = (hookEventName: string, conversationId: string, fields: Record<string, unknown>) => ({ conversationId, rootConversationId: SESSION, hookEventName, modelName: "gemini-helium-low", ...fields });
const ANTIGRAVITY: Host = {
  adapter: antigravity,
  model: "gemini-helium-low",
  transcript: [
    { step_index: 1, type: "PLANNER_RESPONSE", created_at: AT, model: "gemini-helium-low", input_tokens: 100, cache_read_tokens: 0, output_tokens: 20, tool_calls: [{ name: "run_command", args: {} }] },
    { step_index: 2, type: "GENERIC", created_at: AT, content: "ok" },
  ],
  subagent: (task, file) => {
    const toolCall = { args: { Prompt: `task_id=${task}`, Role: "worker", TypeName: "worker" }, id: "call_1", name: "invoke_subagent" };
    const inProject = { cwd: project, workspacePaths: [project] };
    return [
      ["pre-tool-use", agy("PreToolUse", SESSION, { ...inProject, stepIdx: 2, toolCall })],
      ["post-tool-use", agy("PostToolUse", SESSION, { ...inProject, stepIdx: 2, toolCall, error: "", result: `Created the following subagent:\n${JSON.stringify({ conversationId: SUBAGENT })}` })],
      ["stop", agy("Stop", SUBAGENT, { ...inProject, fullyIdle: true, transcriptPath: file })],
    ];
  },
  claim: (prompt) => [["session-start", agy("SessionStart", SESSION, { cwd: worktree(), workspacePaths: [worktree()], lastUserInput: prompt })]],
  stop: (file) => [["stop", agy("Stop", SESSION, { cwd: worktree(), workspacePaths: [worktree()], fullyIdle: true, transcriptPath: file })]],
  notGiven: ["runner", "requested_model"],
};

const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);

/** Prices of `model` for input and output, so a run's amount can be computed. */
function addPrices(store: Store, model: string): void {
  const row = (kind: PublishedPrice["kind"]): PublishedPrice => ({
    vendor: "v", model, kind, cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD",
    validFrom: "2026-01-01T00:00:00.000Z", validFromBasis: "first_seen", fetchedAt: "2026-01-01T00:00:00.000Z", source: "https://example.test/prices",
  });
  store.prices.addPrices({ prices: [row("input"), row("output")], days: [] });
}

const raise = (host: Host, hooks: readonly Hook[]) => hooks.map(([name, input]) => host.adapter.answerHook(name, JSON.stringify(input), ATTENDED));

/** The only run of the task, as its row holds it. */
function rowOf(task: string): Record<string, unknown> {
  const db = new Database(path.join(project, ".tmb", "trajectory.db"), { readonly: true });
  try {
    const rows = db.query("SELECT * FROM runs WHERE task_id = ?").all(task) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    return rows[0]!;
  } finally {
    db.close();
  }
}

const filled = (row: Record<string, unknown>) => Object.keys(row).filter((column) => row[column] !== null).sort();

for (const host of [CLAUDE_CODE, CODEX, ANTIGRAVITY]) {
  describe(`a claimed run on ${host.adapter.name}`, () => {
    function transcript(): string {
      const file = path.join(project, "transcript.jsonl");
      writeFileSync(file, host.transcript.map((line) => JSON.stringify(line)).join("\n"));
      return file;
    }

    test("sets every column a subagent's run sets but those its hooks do not carry, once, with none of its usage on the session", () => {
      const file = transcript();
      const [task, other] = withStore((store) => [appendOpenTask(store, project, PLANNER), appendOpenTask(store, project, PLANNER)]);
      // One folder per task: the subagent's task leaves the shared one to the claimed task.
      raise(host, host.subagent(other!, file));
      withStore((store) => store.updateTask(PLANNER, other!, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "test" } }));

      const claimed = `${SESSION.slice(0, -1)}f`;
      const asClaimed = (hooks: Hook[]) => JSON.parse(JSON.stringify(hooks).replaceAll(SESSION, claimed)) as Hook[];
      const told = raise(host, asClaimed(host.claim(`task_id=${task}\nRead your brief.`, file))).at(-1);
      expect(String(told)).toContain("You are a worker");
      expect(rowOf(task!)).toMatchObject({ role: "worker", host: host.adapter.id, ended_at: null });
      for (const hooks of [host.stop(file), host.stop(file)]) raise(host, asClaimed(hooks));

      withStore((store) => addPrices(store, host.model));
      const [row, subagentRow] = [rowOf(task!), rowOf(other!)];
      expect(filled(subagentRow).filter((column) => row[column] === null)).toEqual(host.notGiven.filter((column) => subagentRow[column] !== null));
      for (const column of ["session_id", "host", "role", "task_id", "model", "effort", "cost", "amount", "usage_source", "tool_calls", "tools", "started_at", "ended_at", "outcome"]) expect({ column, set: row[column] !== null }).toEqual({ column, set: true });
      expect(row).toMatchObject({ model: host.model, usage_source: "transcript", outcome: "stopped", cost: subagentRow.cost, tools: subagentRow.tools, tool_calls: subagentRow.tool_calls });
      expect(withStore((store) => store.sessionOf(host.adapter.id, claimed))).toMatchObject({ id: row.session_id, role: "worker", cost: null });
    });

    test("takes its usage from a stop raised after its close removed the worktree the session works in", () => {
      const file = transcript();
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      raise(host, host.claim(`task_id=${task}`, file));
      withStore((store) => {
        store.updateTask(PLANNER, task, { state: "done", move: { cause: "checks_passed", causeRef: null } });
        store.endRun(PLANNER, store.listTaskRuns(task)[0]!.id, { outcome: "finished" });
      });
      rmSync(worktree(), { recursive: true });
      raise(host, host.stop(file));
      const row = rowOf(task);
      expect(row).toMatchObject({ outcome: "finished", model: host.model, usage_source: "transcript" });
      expect(row.cost).not.toBeNull();
    });

    test("is not opened by the same prompt from the main folder", () => {
      const file = transcript();
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      raise(host, JSON.parse(JSON.stringify(host.claim(`task_id=${task}`, file)).replaceAll(worktree(), project)) as Hook[]);
      expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
    });
  });
}
