// What the record's requests say of a run's or a session's usage, beside the `cost` the same reading wrote.
import { expect } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { type HeldRequest, type ModelUsage, type Store, type UsageOwner, usageOf } from "../../src/engine/record/index.ts";
import { withRecordAt } from "./record.ts";

/** Gives a session tmb work of its own, as an issue its agent makes does: only then is its usage kept. Returns the session's id. */
export function workIn(store: Store, host: string, hostSessionId: string): string {
  const { id } = store.sessionOf(host, hostSessionId)!;
  store.createIssue({ kind: "agent", role: "planner", host, session: id }, { title: "Work of the session" });
  return id;
}

const COUNTS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
/** The tokens per model, and per part where the usage has them: how a usage is cut into entries and in what order is not its content. */
function tokensOf(usage: readonly ModelUsage[] | null): unknown {
  const sums = new Map<string, number[]>();
  for (const { model, parts, ...whole } of usage ?? []) {
    for (const part of [whole, ...(parts ?? [])]) {
      const key = JSON.stringify([model, ...("tier" in part ? ["part", part.firstUsedAt, part.tier, part.region, part.promptOver, part.promptUpTo] : ["all"])]);
      sums.set(key, COUNTS.map((count, i) => (sums.get(key)?.[i] ?? 0) + part[count]));
    }
  }
  return [...sums].sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * Expects the owner's own requests to add up to its stored cost, by model and by part. Returns those of the agents started inside it, which
 * the cost leaves out, so a test says which it expects.
 */
export function expectRequestsAsCost(store: Store, owner: UsageOwner, { byPart = true }: { byPart?: boolean } = {}): HeldRequest[] {
  const cost = owner.of === "run" ? store.getRun(owner.id)!.cost : store.sessions.getSession(owner.id)!.cost;
  const held = store.modelRequests.requestsOf(owner);
  const [own, started] = [held.filter(({ agentId }) => agentId === undefined), held.filter(({ agentId }) => agentId !== undefined)];
  const plain = (usage: readonly ModelUsage[] | null) => (byPart ? usage : (usage ?? []).map(({ parts: _, ...whole }) => whole));
  // The record's own sum leaves the parts of an unsplit total out, as the cost does; it holds the started agents' requests too.
  const usage = started.length === 0 ? store.modelRequests.usageOf(owner) : usageOf(own);
  expect(tokensOf(plain(usage))).toEqual(tokensOf(plain(cost)));
  return started;
}

/** expectRequestsAsCost for every run and session of the record. */
export function expectEveryRequestAsCost(store: Store): void {
  for (const of of ["run", "session"] as const) {
    for (const { id } of store["log"].db.query(`SELECT id FROM ${of}s`).all() as { id: string }[]) expectRequestsAsCost(store, { of, id });
  }
}

/** expectEveryRequestAsCost of the record in `project`, for an `afterEach` that covers every write a file's tests make, none of which gives two runs the same request ids; nothing to check when a test left it none, or a broken one. */
export function expectRequestsAsCostAt(project: string): void {
  const file = path.join(project, ".tmb", "trajectory.db");
  if (existsSync(file) && readFileSync(file).subarray(0, 15).toString() === "SQLite format 3") withRecordAt(project, expectEveryRequestAsCost);
}
