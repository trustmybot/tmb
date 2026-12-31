import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, type Store } from "../../../src/engine/index.ts";
import { readEvidence, reconcile } from "../../../scripts/reconcile-codex-usage.ts";

setDefaultTimeout(30_000);

let dir: string;
let store: Store;
const planner = { kind: "agent", role: "planner", host: "codex" } as const;
const worker = { kind: "agent", role: "worker", host: "codex" } as const;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-reconcile-"));
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function rollout(id: string, parent?: string, task?: string, name = "task_" + task?.toLowerCase()) {
  const file = path.join(dir, id + ".jsonl");
  const payload = parent ? { id, source: { subagent: { thread_spawn: { parent_thread_id: parent, agent_path: `/root/${name}`, agent_role: "worker" } } } } : { id, source: "cli" };
  writeFileSync(file, [
    { type: "session_meta", payload },
    { type: "turn_context", payload: { model: "test-model" } },
    { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 12, cached_input_tokens: 4, output_tokens: 3, cache_write_input_tokens: 2 } } } },
  ].map((line) => JSON.stringify(line)).join("\n"));
  return readEvidence(file);
}

const THREAD = "0198c0de-0000-7000-8000-000000000001";
const PAGE = "0198c0df-0000-7000-8000-000000000001";

function page(pageId: string | null, total: number, request: number, source: unknown = "cli"): string {
  const day = pageId === null ? "01" : "02";
  const file = path.join(dir, "sessions", "2026", "12", day, `rollout-2026-12-${day}T10-00-00-${THREAD}${pageId === null ? "" : `_${pageId}`}.jsonl`);
  const base = pageId === null ? {} : { history_base: { thread_id: THREAD, end_ordinal_exclusive: 3, end_byte_offset: 90 } };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, [
    { type: "session_meta", payload: { id: THREAD, source, ...base } },
    { type: "turn_context", payload: { model: "test-model" } },
    { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: total, output_tokens: 0 }, last_token_usage: { input_tokens: request, output_tokens: 0 } } } },
  ].map((line) => JSON.stringify(line)).join("\n"));
  return file;
}

function taskRun(sessionId: string) {
  const issueId = store.createIssue(planner, { title: "Issue", body: "" });
  const taskId = store.appendTask(planner, { issueId, title: "Task" });
  const runId = store.appendRun({ ...worker, session: sessionId }, { role: "worker", taskId, host: "codex", endedAt: "2026-01-02T00:00:00Z", outcome: "finished" });
  return { taskId, runId };
}

test("preview and apply repair only named workers and retain run states on repeat", () => {
  const session = store.openSession({ host: "codex", hostSessionId: "parent", role: "planner" });
  const a = taskRun(session);
  const b = taskRun(session);
  const entries = [rollout("a", "parent", a.taskId), rollout("b", "parent", b.taskId, "work_task_2")];
  const before = store.getRun(a.runId);
  expect(reconcile(store, entries, false).map((r) => r.target)).toEqual([a.runId, b.runId]);
  expect(store.getRun(a.runId)).toEqual(before);
  expect(reconcile(store, entries, true).map((r) => r.target)).toEqual([a.runId, b.runId]);
  expect(store.getRun(a.runId)).toMatchObject({ endedAt: before?.endedAt, outcome: before?.outcome, usageSource: "transcript", cost: [{ model: "test-model", inputTokens: 6, outputTokens: 3, cacheReadTokens: 4, cacheWriteTokens: 2 }] });
  expect(store.history(a.runId).at(-1)?.actor).toEqual({ ...worker, session });
  expect(store.agentRun("worker", "codex", "a")?.id).toBe(a.runId);
  expect(store.boundAgentId(a.runId)).toBeNull();
  const history = store.history(a.runId);
  expect(reconcile(store, entries, true).every((r) => !r.target)).toBe(true);
  expect(store.history(a.runId)).toEqual(history);
});

test("a retry rollout repairs only the run that recorded its attempt name", () => {
  const session = store.openSession({ host: "codex", hostSessionId: "parent", role: "planner" });
  const { taskId } = taskRun(session);
  const append = (spawnName: string) => store.appendRun({ ...worker, session }, {
    role: "worker", taskId, endedAt: "2026-01-03T00:00:00Z", outcome: "finished", spawnName,
  });
  const first = append("task");
  const retry = append("task__attempt_2");
  const entry = rollout("retry", "parent", taskId, "task__attempt_2");
  expect(reconcile(store, [entry], true)[0]?.target).toBe(retry);
  expect(store.getRun(first)?.cost).toBeNull();
});

test("reject ambiguous runs even when one is measured, mismatches and duplicate inputs", () => {
  const session = store.openSession({ host: "codex", hostSessionId: "parent", role: "planner" });
  const a = taskRun(session);
  const entry = rollout("a", "parent", a.taskId);
  expect(reconcile(store, [entry, entry], true).every((r) => !r.target)).toBe(true);
  const other = store.appendRun({ ...worker, session }, { role: "worker", taskId: a.taskId, host: "codex", endedAt: "2026-01-03T00:00:00Z" });
  store.setRunCost({ kind: "human" }, other, entry.usage);
  expect(reconcile(store, [entry], true)[0]?.target).toBeUndefined();
  expect(reconcile(store, [rollout("orphan", "missing", a.taskId)], true)[0]?.target).toBeUndefined();
  expect(store.getRun(a.runId)?.cost).toBeNull();
});

test("main checkpoints use cumulative session events and reject ended sessions", () => {
  store.openSession({ host: "codex", hostSessionId: "main", role: "planner" });
  const entry = rollout("main");
  expect(reconcile(store, [entry], false)[0]?.target).toBeTruthy();
  expect(store.sessionOf("codex", "main")?.cost).toBeNull();
  reconcile(store, [entry], true);
  const measured = store.sessionOf("codex", "main");
  reconcile(store, [entry], true);
  expect(store.sessionOf("codex", "main")).toEqual(measured);
  store.endSession("codex", "main");
  expect(reconcile(store, [entry], true)[0]?.target).toBeUndefined();
});

test("a thread binding must agree with the named run", () => {
  const session = store.openSession({ host: "codex", hostSessionId: "parent", role: "planner" });
  const a = taskRun(session);
  const b = taskRun(session);
  store.bindRunAgent({ ...planner, session }, b.runId, "thread");
  expect(reconcile(store, [rollout("thread", "parent", a.taskId)], true)[0]?.target).toBeUndefined();
  expect(store.getRun(a.runId)?.cost).toBeNull();
});

test("a missing project is never created by preview", () => {
  const missing = path.join(dir, "missing");
  const result = Bun.spawnSync(["bun", "scripts/reconcile-codex-usage.ts", "--project", missing, path.join(dir, "absent.jsonl")]);
  expect(result.exitCode).not.toBe(0);
  expect(existsSync(missing)).toBe(false);
});

test("an edited session is measured over every page up to the file given", () => {
  store.openSession({ host: "codex", hostSessionId: THREAD, role: "planner" });
  page(null, 250, 250);
  const edited = page(PAGE, 300, 50);
  expect(reconcile(store, [readEvidence(edited)], true)[0]?.kind).toBe("session");
  expect(store.sessionOf("codex", THREAD)?.cost?.map(({ model, inputTokens }) => [model, inputTokens])).toEqual([["test-model", 300]]);
});

test("an edited run is measured over every page up to the file given", () => {
  const session = store.openSession({ host: "codex", hostSessionId: "parent", role: "planner" });
  const { taskId, runId } = taskRun(session);
  const source = { subagent: { thread_spawn: { parent_thread_id: "parent", agent_path: `/root/task_${taskId.toLowerCase()}`, agent_role: "worker" } } };
  page(null, 250, 250, source);
  const edited = page(PAGE, 300, 50, source);
  expect(reconcile(store, [readEvidence(edited)], true)[0]?.target).toBe(runId);
  expect(store.getRun(runId)?.cost?.map(({ model, inputTokens }) => [model, inputTokens])).toEqual([["test-model", 300]]);
});

test("a later page with no first page is rejected with its reason, and nothing is written for it", () => {
  store.openSession({ host: "codex", hostSessionId: THREAD, role: "planner" });
  const edited = page(PAGE, 300, 50);
  const result = Bun.spawnSync(["bun", "scripts/reconcile-codex-usage.ts", "--project", dir, "--apply", edited]);
  expect(JSON.parse(result.stdout.toString())).toEqual({ mode: "apply", matched: 0, rejected: 1, results: [{ reason: "the thread's first page is missing" }] });
  expect(result.exitCode).toBe(0);
  expect(store.sessionOf("codex", THREAD)?.cost).toBeNull();
});
