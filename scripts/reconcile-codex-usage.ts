import { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { legacySpawnTarget } from "../src/adapters/codex/host.ts";
import { firstPageMissing, readRollout } from "../src/adapters/codex/rollout.ts";
import { openProjectStore, projectDbPath, SCHEMA_VERSION, Store, type ModelUsage } from "../src/engine/index.ts";

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): v is ObjectValue => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => typeof v === "string" && v.trim() !== "" ? v : null;
type Evidence = { id: string; parent: string | null; agentPath: string | null; role: string | null; usage: ModelUsage[] };

export function readEvidence(file: string): Evidence {
  if (!statSync(file).isFile()) throw new Error("not a local file");
  const contents = readFileSync(file, "utf8");
  const metadata: ObjectValue[] = [];
  for (const line of contents.split("\n")) {
    let entry: unknown;
    try { entry = JSON.parse(line); } catch { continue; }
    if (object(entry) && entry.type === "session_meta" && object(entry.payload)) metadata.push(entry.payload);
  }
  const meta = metadata[0];
  if (metadata.length !== 1 || !meta || !text(meta.id)) throw new Error("missing or ambiguous session metadata");
  const source = meta.source;
  let parent: string | null = null;
  let agentPath: string | null = null;
  let role: string | null = null;
  if (object(source) && "subagent" in source) {
    const sub = source.subagent;
    const spawn = object(sub) && object(sub.thread_spawn) ? sub.thread_spawn : null;
    if (!spawn || !(parent = text(spawn.parent_thread_id)) || !(agentPath = text(spawn.agent_path))) throw new Error("incomplete subagent metadata");
    role = text(spawn.agent_role);
  }
  if (firstPageMissing(file)) throw new Error("the thread's first page is missing");
  const usage = readRollout(file).usage;
  if (!usage?.length) throw new Error("no measured usage");
  return { id: text(meta.id)!, parent, agentPath, role, usage };
}

type Result = { id?: string; target?: string; reason: string; evidence?: Evidence; kind?: "session" | "run" };

export function reconcile(store: Store, entries: (Evidence | Error)[], apply: boolean): Result[] {
  const plan = (): Result[] => {
    const results = entries.map((entry): Result => {
      if (entry instanceof Error) return { reason: entry.message };
      const { id, parent, agentPath, role } = entry;
      const reject = (reason: string): Result => ({ id, reason });
      if (parent === null) {
        const session = store.sessionOf("codex", id);
        if (!session || session.endedAt !== null) return reject("no active matching Codex session");
        return { id, target: session.id, kind: "session", evidence: entry, reason: "active session checkpoint" };
      }
      const session = store.sessionOf("codex", parent);
      if (!session || id === parent) return reject("no matching parent session");
      const name = agentPath?.split("/").at(-1);
      if (!agentPath?.startsWith("/root/") || !name) return reject("invalid spawn name");
      if (role !== null && role !== "worker" && role !== "reviewer") return reject("role mismatch");
      const candidates = [];
      for (const expectedRole of ["worker", "reviewer"] as const) {
        const target = legacySpawnTarget(store, expectedRole === "worker" ? "task" : "feature", name);
        for (let offset = 0; ; offset += 200) {
          const page = store.pageRuns({ role: expectedRole, state: "ended", limit: 200, offset });
          candidates.push(...page.runs.filter((run) => {
            if (run.sessionId !== session.id || run.createdBy.kind !== "agent" || run.createdBy.host !== "codex" || run.stopCause === "not_started") return false;
            const recordedName = store.runs.spawnName(run.id);
            if (recordedName !== null) return recordedName === name;
            if (target?.kind === "task") return run.taskId === target.id && run.featureId === null;
            return target?.kind === "feature" && run.featureId === target.id && run.taskId === null;
          }));
          if (offset + 200 >= page.total) break;
        }
      }
      if (candidates.length > 0 && role !== null && !candidates.some((run) => run.role === role)) return reject("role mismatch");
      const bound = store.agentRun("worker", "codex", id) ?? store.agentRun("reviewer", "codex", id);
      if (bound && !candidates.some((run) => run.id === bound.id && (role === null || role === run.role))) return reject("thread binding conflicts with target");
      const matching = candidates.filter((run) => {
        const binding = store.boundAgentId(run.id);
        return (role === null || role === run.role) && (!bound || bound.id === run.id) && (binding === null || binding === id);
      });
      if (matching.length !== 1) return reject("missing or ambiguous ended run");
      const run = matching[0]!;
      if (store.runs.isMeasured(run.id)) return reject("run already measured");
      return { id, target: run.id, kind: "run", evidence: entry, reason: "missing run usage" };
    });
    const ids = new Map<string, number>();
    const targets = new Map<string, number>();
    for (const result of results) {
      if (result.id) ids.set(result.id, (ids.get(result.id) ?? 0) + 1);
      if (result.target) targets.set(result.target, (targets.get(result.target) ?? 0) + 1);
    }
    return results.map((result) => result.id && ((ids.get(result.id) ?? 0) > 1 || (result.target && (targets.get(result.target) ?? 0) > 1))
      ? { id: result.id, reason: "duplicate or conflicting input" } : result);
  };
  if (!apply) return plan();
  return store.transaction(() => {
    const results = plan();
    for (const result of results) {
      if (!result.target || !result.evidence) continue;
      if (result.kind === "session") store.sessions.recordUsage("codex", result.id!, result.evidence.usage);
      else {
        const run = store.getRun(result.target)!;
        const actor = { kind: "agent", role: run.role, host: "codex", ...(run.sessionId === null ? {} : { session: run.sessionId }) } as const;
        const model = result.evidence.usage.length === 1 ? result.evidence.usage[0]!.model : undefined;
        store.setRunCost(actor, result.target, result.evidence.usage, { usageSource: "transcript" }, model, result.id);
      }
    }
    return results;
  });
}

function main(args: string[]): void {
  if (args[0] !== "--project" || !args[1] || args[1].startsWith("--")) throw new Error("usage: --project <workspace root> [--apply] <rollout paths...>");
  const project = path.resolve(args[1]);
  const rest = args.slice(2);
  const apply = rest[0] === "--apply";
  const files = apply ? rest.slice(1) : rest;
  if (!files.length || files.some((f) => f.startsWith("--"))) throw new Error("explicit rollout paths required");
  const entries = files.map((file): Evidence | Error => {
    try { return readEvidence(file); } catch (error) { return new Error(error instanceof Error ? error.message : "unreadable file"); }
  });
  const db = new Database(projectDbPath(project), { readonly: true, strict: true });
  try {
    const version = db.query("PRAGMA user_version").get() as { user_version: number };
    if (version.user_version !== SCHEMA_VERSION) throw new Error("record schema must match the current version");
    if (!apply) {
      print(reconcile(new Store(db), entries, false), false);
      return;
    }
  } finally { db.close(); }
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try { print(reconcile(opened.store, entries, true), true); } finally { opened.store.close(); }
}

function print(results: Result[], apply: boolean): void {
  console.log(JSON.stringify({
    mode: apply ? "apply" : "preview",
    matched: results.filter((r) => r.target).length,
    rejected: results.filter((r) => !r.target).length,
    results: results.map(({ id, target, reason, kind }) => ({ id, target, kind, reason })),
  }, null, 2));
}

if (import.meta.main) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(error instanceof Error ? error.message : "reconciliation failed");
    process.exitCode = 1;
  }
}
