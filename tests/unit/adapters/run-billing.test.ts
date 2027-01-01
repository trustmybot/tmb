// How a run and a session were billed and which provider served their model, from each host's own hooks
// (trustmybot/tmb#838): the billing a row starts with, before the host's file says it
// (detected-billing.test.ts has what it says); the provider is the host's own word, and NULL where it gives none.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import type { Billing, Run, Session, Store } from "../../../src/engine/record/index.ts";
import { hostRunLines, hostRunSession } from "../../lib/host-runs/index.ts";
import { recordHostRun, withRecordAt } from "../../lib/record.ts";
import { useParentClimb } from "../../lib/test-flag.ts";
import { ATTENDED, createRecord, project, useTempProject } from "./claude-code/hook-fixture.ts";
import { appendOpenTask, codexWorkerName, codexWorkerRollout } from "../../lib/task-fixtures.ts";

setDefaultTimeout(30_000);

useTempProject();
useParentClimb();
beforeEach(createRecord);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const SESSION = "session-1";

const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);
const openSession = (host: HostAdapter, billing?: Billing) => withStore((store) => store.openSession({ host: host.id, hostSessionId: SESSION, role: "planner", billing }));
const raise = (host: HostAdapter, name: string, event: string, fields: Record<string, unknown> = {}) =>
  host.answerHook(name, JSON.stringify({ session_id: SESSION, cwd: project, hook_event_name: event, ...fields }), ATTENDED);
const sessionOf = (host: HostAdapter, id = SESSION): Session => withStore((store) => store.sessionOf(host.id, id)!);
/** The worktree of every task here. */
const worktree = () => path.join(project, ".tmb", "worktrees", "a");
const openTask = () => withStore((store) => appendOpenTask(store, project, PLANNER));
const runOf = (task: string): Run => withStore((store) => store.listTaskRuns(task).at(-1)!);

let files = 0;
function transcript(...lines: unknown[]): string {
  const file = path.join(project, `transcript-${files++}.jsonl`);
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
  return file;
}
const meta = (fields: Record<string, unknown> = {}) => ({ type: "session_meta", payload: { id: SESSION, ...fields } });
const TURN = { type: "turn_context", payload: { model: "gpt-6-luna", effort: "high" } };
const tokens = (output: number) => ({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 9, cached_input_tokens: 0, output_tokens: output } } } });

/** Starts a worker as a subagent of the main session of `host`, with the hook that host raises. */
function startWorker(host: HostAdapter, task: string): void {
  if (host === codex) {
    const taskName = withStore((store) => codexWorkerName(store, task));
    raise(host, "pre-tool-use", "PreToolUse", { tool_name: "collaborationspawn_agent", tool_input: { agent_type: "worker", task_name: taskName, message: "" } });
    raise(host, "subagent-start", "SubagentStart", { agent_type: "worker", agent_id: "agent-1", transcript_path: codexWorkerRollout(project, taskName, "agent-1", SESSION) });
  }
  else raise(host, "pre-tool-use", "PreToolUse", { tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: `task_id=${task}` } });
}
const stopWorker = (host: HostAdapter, file: string) => raise(host, "subagent-stop", "SubagentStop", { agent_id: "agent-1", agent_type: "worker", agent_transcript_path: file });

describe("the billing of a new run and session", () => {
  const inWorktree = () => ({ session_id: "worker", conversationId: "worker", rootConversationId: "worker", cwd: worktree(), workspacePaths: [worktree()] });

  test.each([[claudeCode.name, claudeCode, null], [codex.name, codex, null], [antigravity.name, antigravity, "subscription"]] as const)("on %s, which tmb starts for a task, is %p", (_name, host, billing) => {
    const task = openTask();
    raise(host, "session-start", "SessionStart", { ...inWorktree(), lastUserInput: `task_id=${task}` });
    if (host !== antigravity) raise(host, "user-prompt-submit", "UserPromptSubmit", { ...inWorktree(), prompt: `task_id=${task}` });
    expect([sessionOf(host, "worker").billing, runOf(task)]).toMatchObject([billing, { host: host.id, billing }]);
  });

  test.each([[claudeCode.name, claudeCode], [codex.name, codex]] as const)("on %s, a subagent's run starts as its session is billed, and keeps that with no stop", (_name, host) => {
    for (const billing of ["subscription", "api"] as const) {
      const task = openTask();
      openSession(host);
      withStore((store) => store.setSessionBilling(host.id, SESSION, billing));
      startWorker(host, task);
      expect(runOf(task)).toMatchObject({ billing, endedAt: null });
    }
  });

  test("is unknown for a subagent of a session whose billing is unknown", () => {
    const task = openTask();
    startWorker(claudeCode, task);
    expect([sessionOf(claudeCode).billing, runOf(task).billing]).toEqual([null, null]);
  });

  test("is not taken from a session on a local model", () => {
    const task = openTask();
    openSession(claudeCode, "subscription");
    withStore((store) => store.setSessionProvider(claudeCode.id, SESSION, "local"));
    startWorker(claudeCode, task);
    expect(runOf(task).billing).toBeNull();
  });

  test("is not taken from a planner's session on another host", () => {
    const task = openTask();
    openSession(claudeCode, "subscription");
    raise(codex, "session-start", "SessionStart", { ...inWorktree(), source: "startup" });
    raise(codex, "user-prompt-submit", "UserPromptSubmit", { ...inWorktree(), prompt: `task_id=${task}` });
    expect([sessionOf(codex, "worker").billing, runOf(task)]).toMatchObject([null, { host: "codex", billing: null }]);
  });
});

describe("the provider on Codex", () => {
  test("is the rollout's own word on a subagent's run and on the session, a custom name kept as written", () => {
    const task = openTask();
    raise(codex, "session-start", "SessionStart");
    startWorker(codex, task);
    expect(runOf(task).provider).toBeNull();
    stopWorker(codex, transcript(meta({ model_provider: "My-Gateway_2" }), TURN, tokens(5)));
    raise(codex, "session-end", "SessionEnd", { transcript_path: transcript(meta({ model_provider: "openai" }), TURN, tokens(5)) });
    expect([runOf(task).provider, sessionOf(codex).provider]).toEqual(["My-Gateway_2", "openai"]);
  });

  test("is unknown where the rollout names none, whatever its model, and where it cannot be read", () => {
    const [none, blank, absent] = [openTask(), openTask(), openTask()];
    for (const [task, file] of [[none, transcript(meta(), TURN, tokens(5))], [blank, transcript(meta({ model_provider: " " }), TURN)], [absent, path.join(project, "absent.jsonl")]] as const) {
      startWorker(codex, task);
      stopWorker(codex, file);
    }
    raise(codex, "session-end", "SessionEnd", { transcript_path: "/none/rollout.jsonl" });
    expect([none, blank, absent].map((task) => runOf(task).provider)).toEqual([null, null, null]);
    expect(sessionOf(codex).provider).toBeNull();
  });

  test("is set when the rollout names it only after the row was made, and kept when a later reading names none", () => {
    raise(codex, "session-start", "SessionStart");
    raise(codex, "user-prompt-submit", "UserPromptSubmit", { prompt: "go on", transcript_path: "/none/rollout.jsonl" });
    expect(sessionOf(codex).provider).toBeNull();
    // A rollout with no usage yet names the provider all the same.
    raise(codex, "user-prompt-submit", "UserPromptSubmit", { prompt: "go on", transcript_path: transcript(meta({ model_provider: "openai" })) });
    expect(sessionOf(codex).provider).toBe("openai");
    raise(codex, "session-end", "SessionEnd", { transcript_path: "/none/rollout.jsonl" });
    expect(sessionOf(codex).provider).toBe("openai");
  });

  test("goes onto the run and the session of a main session that claimed a run", () => {
    const task = openTask();
    raise(codex, "session-start", "SessionStart", { cwd: worktree() });
    raise(codex, "user-prompt-submit", "UserPromptSubmit", { cwd: worktree(), prompt: `task_id=${task}` });
    raise(codex, "stop", "Stop", { cwd: worktree(), transcript_path: transcript(meta({ model_provider: "openai" }), TURN, tokens(5)) });
    expect([runOf(task).provider, sessionOf(codex).provider]).toEqual(["openai", "openai"]);
  });

  test("of a fork is the fork's own, not its parent's", () => {
    const task = openTask();
    startWorker(codex, task);
    stopWorker(codex, transcript(meta({ forked_from_id: "p", model_provider: "own" }), { type: "session_meta", payload: { id: "p", model_provider: "parents" } }, TURN, tokens(5)));
    expect(runOf(task).provider).toBe("own");
  });
});

describe("the provider of a run tmb started itself", () => {
  /** A worker's run claimed on `host` by the session its saved output names, then what that output reported stored on it. */
  function reported(host: HostAdapter, lines: readonly string[]): { run: string | null; session: string | null } {
    const task = openTask();
    const id = hostRunSession(host.id);
    const fields = { session_id: id, conversationId: id, rootConversationId: id, cwd: worktree(), workspacePaths: [worktree()] };
    raise(host, "session-start", "SessionStart", { ...fields, lastUserInput: `task_id=${task}` });
    if (host !== antigravity) raise(host, "user-prompt-submit", "UserPromptSubmit", { ...fields, prompt: `task_id=${task}` });
    const reader = host.runReader();
    for (const line of lines) reader.read(line);
    recordHostRun({ projectDir: project, host: host.id, startId: "none" }, reader.end(), { exitCode: 0, signal: null, wallMs: 1 });
    return { run: runOf(task).provider, session: sessionOf(host, id).provider };
  }

  test("on Claude Code is the word its result gives for the model, as written", () => {
    expect(reported(claudeCode, hostRunLines("claude-code"))).toEqual({ run: "firstParty", session: "firstParty" });
  });

  test("on Claude Code is unknown where its result gives none, and its key source, tier and region are none", () => {
    const lines = hostRunLines("claude-code").map((line) => line.replaceAll(/, "provider": "firstParty"/gu, ""));
    expect(lines.join("\n")).toContain('"apiKeySource"');
    expect(reported(claudeCode, lines)).toEqual({ run: null, session: null });
  });

  for (const host of [codex, antigravity]) {
    test(`on ${host.name} is unknown, as its output names none`, () => {
      expect(reported(host, hostRunLines(host.id))).toEqual({ run: null, session: null });
    });
  }
});
