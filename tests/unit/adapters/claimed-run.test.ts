// A main session that claimed a run, by each host's real hook shapes (trustmybot/tmb#802): the claim, the stop
// raised twice, and every column of the run set that a subagent's run of the same host sets.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { usageOf } from "../../../src/adapters/common/index.ts";
import type { HookRun, HostAdapter } from "../../../src/adapters/index.ts";
import type { HostRunReading } from "../../../src/engine/index.ts";
import type { ModelUsage, PublishedPrice, Store } from "../../../src/engine/record/index.ts";
import { agyTranscript, withHome, writeConversation } from "../../lib/agy-conversation.ts";
import { writeSettings } from "../../lib/config.ts";
import { hostRunLines } from "../../lib/host-runs/index.ts";
import { recordHostRun, withRecordAt } from "../../lib/record.ts";
import { useParentClimb } from "../../lib/test-flag.ts";
import { ATTENDED, project, useTempProject } from "./claude-code/hook-fixture.ts";
import { appendOpenTask, codexWorkerName, codexWorkerRollout } from "../../lib/task-fixtures.ts";

setDefaultTimeout(30_000);

useTempProject({ checkRequests: true });
useParentClimb();

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const HUMAN = { kind: "human" } as const;
const SESSION = "07f3ccfe-cc3b-4716-9723-a1f35232b80e";
const SUBAGENT = "03a43331-c922-4d29-a1fb-68fbcec0c83b";
const AT = "2026-12-21T10:00:00.000Z";
/** A time before any usage a transcript here names: a run that starts then keeps its usage times. */
const BEFORE_USAGE = "2026-12-21T09:00:00.000Z";
afterEach(() => void setSystemTime());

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
  /** The model a claimed worker's run was asked for: the one the host's hook names, else the one tmb's command names. */
  asked: string;
  /** The model tmb's command names for the worker, whose header says `opus`. */
  commanded: string;
  /** A model the host knows, for a role's pair. */
  pair: string;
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
  asked: "opus",
  commanded: "opus",
  pair: "claude-sonnet-5-5",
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
  subagent: (task, file) => {
    const taskName = withStore((store) => codexWorkerName(store, task));
    return [
      ["pre-tool-use", { session_id: SESSION, cwd: project, tool_name: "collaborationspawn_agent", tool_input: { agent_type: "worker", task_name: taskName, model: "gpt-6-luna", message: "" } }],
      ["subagent-start", { session_id: SESSION, cwd: project, agent_id: SUBAGENT, agent_type: "worker", transcript_path: codexWorkerRollout(project, taskName, SUBAGENT, SESSION) }],
      ["subagent-stop", { session_id: SESSION, cwd: project, agent_id: SUBAGENT, agent_type: "worker", agent_transcript_path: file }],
    ];
  },
  claim: (prompt, file) => [
    ["session-start", main("SessionStart", file, { model: "gpt-6-luna", permission_mode: "default", source: "startup" })],
    ["user-prompt-submit", main("UserPromptSubmit", path.join(project, "not-yet.jsonl"), { turn_id: "t-1", model: "gpt-6-luna", permission_mode: "default", prompt })],
  ],
  stop: (file) => [
    ["stop", main("Stop", file, { turn_id: "t-1", model: "gpt-6-luna", last_assistant_message: "Done." })],
    ["session-end", main("SessionEnd", file, { reason: "other" })],
  ],
  asked: "gpt-6-luna",
  commanded: "gpt-6.2-sol",
  pair: "gpt-6-luna",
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
  asked: "gemini-helium-low",
  commanded: "gemini-4-neon-medium",
  pair: "gemini-4-hydrogen-low",
};

const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);

/** Prices of `model` for input and output, so a run's amount can be computed. */
function addPrices(store: Store, model: string): void {
  const row = (kind: PublishedPrice["kind"]): PublishedPrice => ({
    vendor: "v", model, kind, cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD",
    validFrom: "2026-01-01T00:00:00.000Z", validFromBasis: "first_seen", fetchedAt: "2026-01-01T00:00:00.000Z", source: "https://example.test/prices",
  });
  store.prices.addPrices({ prices: [row("input"), row("output")], days: [] }, store.modelRequests.modelsByProvider());
}

const raise = (host: Host, hooks: readonly Hook[], run: HookRun = ATTENDED) => hooks.map(([name, input]) => host.adapter.answerHook(name, JSON.stringify(input), run));

const started = (line: string): HookRun => ({ ...ATTENDED, start: { line, id: "start-1" } });
/** The hooks as raised in the main folder, by an agent that is not a worker's. */
const inMainFolder = (hooks: readonly Hook[]) => JSON.parse(JSON.stringify(hooks).replaceAll(worktree(), project)) as Hook[];
const asSession = (hooks: readonly Hook[], id: string) => JSON.parse(JSON.stringify(hooks).replaceAll(SESSION, id)) as Hook[];
/** What the host's reader makes of its recorded run. */
function recordedReading({ adapter }: Host): HostRunReading {
  const reader = adapter.runReader();
  for (const line of hostRunLines(adapter.id)) reader.read(line);
  return reader.end();
}

/** The only run of the task, as its row holds it, with the cost and the amount of its requests. */
function rowOf(task: string): Record<string, unknown> {
  const db = new Database(path.join(project, ".tmb", "trajectory.db"), { readonly: true });
  try {
    const rows = db.query("SELECT * FROM runs WHERE task_id = ?").all(task) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    const { cost, amount } = withStore((store) => store.getRun(String(rows[0]!.id))!);
    return { ...rows[0]!, cost, amount };
  } finally {
    db.close();
  }
}

/** The hooks as a host raises them that names neither a model nor an agent in them. */
const unnamed = (hooks: readonly Hook[]) => hooks.map(([name, { model: _model, modelName: _modelName, agent_type: _agent, ...input }]): Hook => [name, input]);

const filled = (row: Record<string, unknown>) => Object.keys(row).filter((column) => row[column] !== null).sort();

/** The host's transcript in a file of its own; each `name` gives other requests of the same tokens. */
function transcriptOf(host: Host, name = "transcript"): string {
  const file = path.join(project, `${name}.jsonl`);
  writeFileSync(file, host.transcript.map((line) => JSON.stringify(line)).join("\n").replaceAll('"m-1"', `"m-${name}"`));
  return file;
}

for (const host of [CLAUDE_CODE, CODEX, ANTIGRAVITY]) {
  describe(`a claimed run on ${host.adapter.name}`, () => {
    const transcript = () => transcriptOf(host);

    test("sets every column a subagent's run sets, once, with none of its usage on the session", () => {
      // Both runs start before the transcript's usage, so each keeps the times the transcript gives.
      setSystemTime(new Date(BEFORE_USAGE));
      const file = transcript();
      const [task, other] = withStore((store) => [appendOpenTask(store, project, PLANNER), appendOpenTask(store, project, PLANNER)]);
      // One folder per task: the subagent's task leaves the shared one to the claimed task.
      raise(host, host.subagent(other!, transcriptOf(host, "subagent")));
      withStore((store) => store.updateTask(PLANNER, other!, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "test" } }));

      const claimed = `${SESSION.slice(0, -1)}f`;
      const asClaimed = (hooks: Hook[]) => JSON.parse(JSON.stringify(hooks).replaceAll(SESSION, claimed)) as Hook[];
      const told = raise(host, asClaimed(host.claim(`task_id=${task}\nRead your brief.`, file))).at(-1);
      expect(String(told)).toContain("You are a worker");
      expect(rowOf(task!)).toMatchObject({ role: "worker", host: host.adapter.id, ended_at: null, runner: "worker", requested_model: host.asked, effort: "medium", effort_source: "asked" });
      for (const hooks of [host.stop(file), host.stop(file)]) raise(host, asClaimed(hooks));

      withStore((store) => addPrices(store, host.model));
      const [row, subagentRow] = [rowOf(task!), rowOf(other!)];
      expect(filled(subagentRow).filter((column) => row[column] === null)).toEqual([]);
      for (const column of ["session_id", "host", "role", "task_id", "model", "effort", "cost", "amount", "usage_source", "tool_calls", "tools", "started_at", "ended_at", "outcome"]) expect({ column, set: row[column] !== null }).toEqual({ column, set: true });
      expect(row).toMatchObject({ runner: subagentRow.runner, extension_id: subagentRow.extension_id, requested_model: host.asked, model: host.model, usage_source: "transcript", outcome: "stopped", cost: subagentRow.cost, tools: subagentRow.tools, tool_calls: subagentRow.tool_calls });
      expect(withStore((store) => store.sessionOf(host.adapter.id, claimed))).toMatchObject({ id: row.session_id, role: "worker", cost: null });
    });

    test("of a session tmb started as the worker names the worker as who made the run and the session's row, and both end, the run no earlier than its last usage", () => {
      const file = transcript();
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      const run = started(`task_id=${task}`);
      raise(host, host.claim("Go.", file), run);
      raise(host, host.stop(file), run);
      const row = rowOf(task);
      const session = withStore((store) => store.sessionOf(host.adapter.id, SESSION))!;
      expect(JSON.parse(String(row.created_by))).toMatchObject({ kind: "agent", role: "worker", host: host.adapter.id, session: session.id });
      expect(session).toMatchObject({ role: "worker", createdBy: { kind: "agent", role: "worker", host: host.adapter.id }, endedAt: expect.any(String) });
      const used = (row.cost as ModelUsage[]).map((usage) => Date.parse(usage.lastUsedAt ?? AT));
      expect(Date.parse(String(row.ended_at))).toBeGreaterThanOrEqual(Math.max(...used));
    });

    test("takes the model, the effort and the agent from tmb's own command when the host's hook names none", () => {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      raise(host, unnamed(host.claim(`task_id=${task}`, transcript())));
      expect(rowOf(task)).toMatchObject({ requested_model: host.commanded, effort: "medium", effort_source: "asked", runner: "worker" });
    });

    test("of a role the project created leaves none of the model asked for, effort, runner and extension null, from the main folder", () => {
      const file = transcript();
      const { task, extensionId } = withStore((store) => {
        store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
        const extensionId = store.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN).id;
        writeSettings(project, { role_models: { [host.adapter.id]: { designer: { model: host.pair, effort: "low" } } } });
        return { task: appendOpenTask(store, project, PLANNER), extensionId };
      });
      const inProject = (hooks: Hook[]) => JSON.parse(JSON.stringify(hooks).replaceAll(worktree(), project).replaceAll('"agent_type":"worker"', '"agent_type":"designer"')) as Hook[];
      const claim = unnamed(inProject(host.claim(`agent=designer\ntask_id=${task}\nDraw it.`, file)));
      const told = String(raise(host, claim).at(-1));
      expect(told).toContain("You draw screens.");
      expect(told).not.toContain("You are bro");
      const asked = { role: "designer", host: host.adapter.id, runner: "designer", extension_id: extensionId, requested_model: host.pair };
      expect(rowOf(task)).toMatchObject({ ...asked, effort: "low", effort_source: "asked", ended_at: null });
      raise(host, inProject(host.stop(file)));
      expect(rowOf(task)).toMatchObject({ ...asked, model: host.model, effort: expect.any(String), effort_source: "transcript", usage_source: "transcript", ended_at: expect.any(String) });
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

  describe(`a session of ${host.adapter.name} that tmb started`, () => {
    const REPORTED = { projectDir: "", host: host.adapter.id, startId: "start-1" };
    const PROMPT = "Do the work.";

    const transcript = () => transcriptOf(host);

    test("claims its task at its session start from the environment, whatever its prompt says", () => {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      const [first, ...later] = host.claim(PROMPT, transcript());
      const told = String(raise(host, [first!], started(`task_id=${task}`))[0]);
      expect(told).toContain("You are a worker");
      expect(rowOf(task)).toMatchObject({ role: "worker", runner: "worker", ended_at: null });
      expect(raise(host, later, started(`task_id=${task}`)).join("")).toBe("");
      expect(withStore((store) => store.runOfStart("start-1"))?.taskId).toBe(task);
    });

    test("is a created role's from the main folder, with none of the planner's session start", () => {
      withStore((store) => {
        store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
        appendOpenTask(store, project, PLANNER);
      });
      const told = raise(host, inMainFolder(host.claim(PROMPT, transcript())), started("agent=designer")).join("");
      expect(told).toContain("You draw screens.");
      for (const planners of ["You are bro", "Open work in the record"]) expect(told).not.toContain(planners);
      expect(withStore((store) => store.sessionOf(host.adapter.id, SESSION))?.role).toBe("designer");
    });

    test("that could not claim its line is told so, and gets nothing of the planner's at its start or a later turn", () => {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      const run = started(`task_id=${task}`);
      const hooks = inMainFolder(host.claim(PROMPT, transcript()));
      const [first, ...later] = raise(host, hooks, run).map(String);
      expect(first).toContain("neither that agent nor the planner");
      expect(first).toContain("is not the worktree of a task");
      expect(first).not.toContain("You are bro");
      expect(later.join("")).toBe("");
      expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
    });

    test("leaves its start to no second session, and a start for work of another record to none", () => {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      const run = started(`task_id=${task}`);
      raise(host, host.claim(PROMPT, transcript()), run);
      const second = raise(host, asSession(inMainFolder(host.claim(PROMPT, transcript())), SUBAGENT), run).join("");
      expect(second).toContain("You are bro");
      expect(rowOf(task).ended_at).toBeNull();
      const elsewhere = asSession(inMainFolder(host.claim(PROMPT, transcript())), SESSION.replace("07", "08"));
      expect(raise(host, elsewhere, { ...ATTENDED, start: { line: "task_id=01MAB0000000000000000000AB", id: "start-2" } }).join("")).toContain("You are bro");
    });

    test("has every column a subagent's run fills, and the host's report, once its process ends", () => {
      const file = transcript();
      const [task, other] = withStore((store) => [appendOpenTask(store, project, PLANNER), appendOpenTask(store, project, PLANNER)]);
      raise(host, host.subagent(other!, transcriptOf(host, "subagent")));
      withStore((store) => store.updateTask(PLANNER, other!, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "test" } }));
      const claimed = `${SESSION.slice(0, -1)}f`;
      raise(host, asSession(host.claim(PROMPT, file), claimed), started(`task_id=${task}`));
      raise(host, asSession(host.stop(file), claimed));
      const before = rowOf(task!);
      const reading = recordedReading(host);
      expect(recordHostRun({ ...REPORTED, projectDir: project }, reading, { exitCode: 0, signal: null, wallMs: 5 })).toBe(before.id as string);

      withStore((store) => addPrices(store, host.model));
      const [row, subagentRow] = [rowOf(task!), rowOf(other!)];
      expect(filled(subagentRow).filter((column) => row[column] === null)).toEqual([]);
      // The transcript's own reading stands; only calls it does not count are added.
      const nested = reading.nestedTools?.toolCalls ?? 0;
      expect(row).toMatchObject({ model: before.model, cost: before.cost, usage_source: "transcript", tool_calls: (before.tool_calls as number) + nested });
      expect(JSON.parse(row.host_report as string)).toEqual({ exitCode: 0, signal: null, wallMs: 5, ...reading.report });
    });

    test("whose host raised no stop and left no transcript has its run and session ended, with what the output says", () => {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      raise(host, host.claim(PROMPT, path.join(project, "none.jsonl")), started(`task_id=${task}`));
      const reading = recordedReading(host);
      recordHostRun({ ...REPORTED, projectDir: project }, reading, { exitCode: 2, signal: null, wallMs: 5 });
      expect(rowOf(task)).toMatchObject({ ended_at: expect.any(String), outcome: "stopped", stop_cause: "failed", stop_detail: "the host exited with code 2", tool_calls: reading.tools!.toolCalls, tools: JSON.stringify(reading.tools!.tools) });
      if (reading.model !== null) expect(rowOf(task)).toMatchObject({ model: reading.model, usage_source: "host_report" });
      expect(withStore((store) => store.sessionOf(host.adapter.id, SESSION))?.endedAt).not.toBeNull();
    });
  });
}

/** Puts tmb's skill `name` where Codex and agy keep a project's skills, in the main folder; returns its file. */
function skillInMainFolder(name: string): string {
  const file = path.join(project, ".agents", "skills", name, "SKILL.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "# A skill\n");
  return file;
}

describe("the reading of a session's run", () => {
  const lines = (...entries: object[]) => entries.map((entry) => JSON.stringify(entry)).join("\n");
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  /** Runs `use` with the environment's `name` set to a folder of the project's. */
  function withFolder<T>(name: string, use: (folder: string) => T): T {
    const saved = process.env[name];
    const folder = path.join(project, "host-home");
    process.env[name] = folder;
    try {
      return use(folder);
    } finally {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    }
  }

  const claudeRequest = (id: string, input: number) => ({ type: "assistant", timestamp: AT, message: { id, model: "m", usage: { ...usage, input_tokens: input } } });
  const codexThread = (id: string, input: number, source: unknown) => {
    const tokens = { input_tokens: input, cached_input_tokens: 0, output_tokens: 1 };
    return lines(
      { timestamp: AT, type: "session_meta", payload: { id, session_id: SESSION, source } },
      { timestamp: AT, type: "turn_context", payload: { model: "m" } },
      { timestamp: AT, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: tokens, last_token_usage: tokens } } },
    );
  };
  const agyRequest = (id: string, input: number, tool_calls: object[] = []) => ({ step_index: 1, type: "PLANNER_RESPONSE", created_at: AT, model: "m", input_tokens: input, output_tokens: 1, response_id: id, tool_calls });

  test.each([
    ["Claude Code", () => withFolder("CLAUDE_CONFIG_DIR", (home) => {
      const session = path.join(home, "projects", "p", SESSION);
      write(`${session}.jsonl`, lines(claudeRequest("own", 1)));
      write(path.join(session, "subagents", `agent-${SUBAGENT}.jsonl`), lines(claudeRequest("nested", 20)));
      write(path.join(session, "subagents", `agent-${SUBAGENT}.meta.json`), JSON.stringify({ agentType: "Explore", spawnDepth: 1 }));
      return claudeCode.resume!.readSession(SESSION);
    })],
    ["Codex", () => withFolder("CODEX_HOME", (home) => {
      const file = (id: string) => path.join(home, "sessions", "2026", "12", "21", `rollout-2026-12-21T10-00-00-${id}.jsonl`);
      write(file(SESSION), codexThread(SESSION, 1, "cli"));
      write(file(SUBAGENT), codexThread(SUBAGENT, 20, { subagent: { thread_spawn: { parent_thread_id: SESSION, depth: 1 } } }));
      return codex.readSession(SESSION);
    })],
    ["Antigravity", () => withFolder("HOME", (home) => {
      const result = { step_index: 2, type: "GENERIC", content: `Created the following subagent:\n${JSON.stringify({ conversationId: SUBAGENT })}` };
      writeConversation(home, SESSION, lines(agyRequest("own", 1, [{ name: "invoke_subagent", args: {} }]), result));
      writeConversation(home, SUBAGENT, lines(agyRequest("nested", 20)));
      return antigravity.readSession(SESSION);
    })],
  ])("on %s gives its requests, which add up to its usage, and those of an agent started inside it apart", (_, read) => {
    const { cost, requests } = read();
    expect(requests!.map(({ agentId, request }) => [agentId, request.inputTokens])).toEqual([[undefined, 1], [SUBAGENT, 20]]);
    expect(usageOf(requests!.filter(({ agentId }) => agentId === undefined))).toEqual(cost);
  });
});

describe("the skills of a role in a worktree", () => {
  test("come with their files' paths on Codex, which finds none there: the role's own, and those its prompt names", () => {
    const own = skillInMainFolder("tmb-code-review");
    const named = skillInMainFolder("tmb-doc-review");
    const other = skillInMainFolder("tmb-software-planning");
    withStore((store) => store.createRole(PLANNER, { name: "judge", purpose: "Judges.", prompt: "Follow tmb-code-review; block drift under tmb-doc-review." }));
    const told = String(raise(CODEX, inMainFolder(CODEX.claim("Judge it.", "/none")), started("agent=judge"))[0]);
    for (const file of [own, named]) expect(told).toContain(file);
    expect(told).not.toContain(other);
  });

  test("are left to the host's own list on Claude Code and Antigravity, and to it too where no file is there", () => {
    const file = skillInMainFolder("tmb-programming");
    for (const host of [CLAUDE_CODE, ANTIGRAVITY]) {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      const told = String(raise(host, host.claim("Do it.", "/none"), { ...ATTENDED, start: { line: `task_id=${task}`, id: `start-${host.adapter.id}` } })[0]);
      expect(told).toContain("Load the skill tmb-programming before you start.");
      expect(told).not.toContain(file);
      withStore((store) => store.updateTask(PLANNER, task, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "test" } }));
    }
    rmSync(file);
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    const told = String(raise(CODEX, CODEX.claim("Do it.", "/none"), { ...ATTENDED, start: { line: `task_id=${task}`, id: "start-3" } })[0]);
    expect(told).toContain("Load the skill tmb-programming before you start.");
    expect(told).not.toContain("SKILL.md");
  });
});

describe("a run tmb's own start ends", () => {
  const ENDED = { exitCode: 0, signal: null, wallMs: 5 };

  /** Runs `use` with `lines` as the rollout Codex keeps for the session. */
  function withRollout(lines: readonly unknown[], use: () => void): void {
    const home = path.join(project, "codex-home");
    const day = path.join(home, "sessions", "2026", "12", "21");
    mkdirSync(day, { recursive: true });
    writeFileSync(path.join(day, `rollout-2026-12-21T10-00-00-${SESSION}.jsonl`), lines.map((line) => JSON.stringify(line)).join("\n"));
    const saved = process.env.CODEX_HOME;
    process.env.CODEX_HOME = home;
    try {
      use();
    } finally {
      if (saved === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = saved;
    }
  }

  /** A task whose Codex run tmb started and whose close removed its folder before the host ended. */
  function closedCodexTask(): string {
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    raise(CODEX, CODEX.claim("Do it.", "/none"), started(`task_id=${task}`));
    withStore((store) => {
      store.updateTask(PLANNER, task, { state: "done", move: { cause: "checks_passed", causeRef: null } });
      store.endRun(PLANNER, store.listTaskRuns(task)[0]!.id, { outcome: "finished" });
    });
    return task;
  }

  const codexStart = { projectDir: "", host: "codex", startId: "start-1", readSession: codex.readSession };

  test("on Codex, which runs no hook once the close removed its folder, takes its usage from the session's rollout", () => {
    withRollout(CODEX.transcript, () => {
      const task = closedCodexTask();
      recordHostRun({ ...codexStart, projectDir: project }, recordedReading(CODEX), ENDED);
      expect(rowOf(task)).toMatchObject({ outcome: "finished", stop_cause: null, model: "gpt-6-luna", effort: "high", usage_source: "transcript", cost: expect.any(Array) });
      expect(withStore((store) => store.sessionOf("codex", SESSION))).toMatchObject({ cost: null, endedAt: expect.any(String) });
    });
  });

  test("on Codex counts the command an exec call ran once, as that call: four calls in the rollout are four on the run", () => {
    const [context, usage] = CODEX.transcript;
    const ids = ["c-1", "c-2", "c-3", "c-4"];
    const rollout = ids.flatMap((id) => [
      { timestamp: AT, type: "response_item", payload: { type: "custom_tool_call", call_id: id, name: "exec", input: "" } },
      { timestamp: AT, type: "response_item", payload: { type: "custom_tool_call_output", call_id: id, output: "ok" } },
    ]);
    const item = (event: string, body: object) => JSON.stringify({ type: `item.${event}`, item: body });
    const reader = codex.runReader();
    for (const id of ids) {
      reader.read(item("started", { id, type: "tool_call", tool: "exec" }));
      if (id === "c-4") {
        reader.read(item("started", { id: "command", type: "command_execution", command: "wc -l", aggregated_output: "", status: "in_progress" }));
        reader.read(item("completed", { id: "command", type: "command_execution", command: "wc -l", aggregated_output: "       3\n", status: "completed" }));
      }
      reader.read(item("completed", { id, type: "tool_call", tool: "exec" }));
    }
    withRollout([context, usage, ...rollout], () => {
      const task = closedCodexTask();
      recordHostRun({ ...codexStart, projectDir: project }, reader.end(), ENDED);
      const row = rowOf(task);
      expect(row.tool_calls).toBe(4);
      expect(JSON.parse(row.tools as string)).toEqual({ exec: { calls: 4, resultChars: 8 } });
    });
  });

  /** An Antigravity run tmb started whose Stop read the transcript at `file`, ended with what its output reported. */
  async function endedAgyRun(file: string): Promise<Record<string, unknown>> {
    const home = path.join(project, "home");
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    raise(ANTIGRAVITY, ANTIGRAVITY.claim("Do it.", file), started(`task_id=${task}`));
    raise(ANTIGRAVITY, ANTIGRAVITY.stop(file), started(`task_id=${task}`));
    await withHome(home, () => recordHostRun({ projectDir: project, host: "antigravity", startId: "start-1", readSession: antigravity.readSession }, recordedReading(ANTIGRAVITY), ENDED));
    return rowOf(task);
  }
  const AGY_USAGE = agyTranscript([{ at: AT, model: ANTIGRAVITY.model, input: 100, output: 20 }]);
  const parts = (row: Record<string, unknown>) => (row.cost as ModelUsage[]).map((each) => each.parts?.map(({ inputTokens }) => inputTokens));

  test("on Antigravity takes the split of its session's kept transcript when its stop read none", async () => {
    writeConversation(path.join(project, "home"), SESSION, AGY_USAGE);
    const row = await endedAgyRun("/none");
    expect(row).toMatchObject({ model: ANTIGRAVITY.model, provider: null, usage_source: "transcript" });
    expect(parts(row)).toEqual([[100]]);
    expect(withStore((store) => store.sessionOf("antigravity", SESSION))).toMatchObject({ provider: null, cost: null });
  });

  test("on Antigravity with no transcript keeps its output's totals, which say not_split", async () => {
    const row = await endedAgyRun("/none");
    expect(row).toMatchObject({ provider: null, usage_source: "host_report" });
    expect(parts(row)).toEqual([undefined]);
    expect(row.amount).toEqual({ lines: [], missing: [{ model: "gemini-4-hydrogen-low", why: "not_split" }] });
  });

  test("on Antigravity never puts its output's totals over the split its stop recorded", async () => {
    const file = path.join(project, "transcript.jsonl");
    writeFileSync(file, AGY_USAGE);
    const row = await endedAgyRun(file);
    expect(row).toMatchObject({ model: ANTIGRAVITY.model, usage_source: "transcript", host_report: expect.any(String) });
    expect(parts(row)).toEqual([[100]]);
  });

  test("is stuck only while its work waits for someone: not once a newer start took it over", () => {
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    raise(CODEX, CODEX.claim("Do it.", "/none"), started(`task_id=${task}`));
    raise(CODEX, asSession(CODEX.claim("Do it.", "/none"), SUBAGENT), { ...ATTENDED, start: { line: `task_id=${task}`, id: "start-2" } });
    for (const startId of ["start-1", "start-2"]) recordHostRun({ projectDir: project, host: "codex", startId }, recordedReading(CODEX), ENDED);
    const runs = withStore((store) => store.listTaskRuns(task)).sort((a, b) => a.id.localeCompare(b.id));
    expect(runs.map(({ outcome, stopCause }) => ({ outcome, stopCause }))).toEqual([{ outcome: "stopped", stopCause: null }, { outcome: "stopped", stopCause: "stuck" }]);
  });
});
