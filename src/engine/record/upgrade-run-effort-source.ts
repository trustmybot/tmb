// Schema version 46: a run says where its effort came from in the nullable `runs.effort_source`. A run that
// has an effort took it from its host's transcript, so it reads `transcript`. An ended run with none gets
// the effort of its host and role in the `role_models` setting in force when it started, else `medium`,
// marked `backfilled` as no host reported it; an open run keeps NULL, as its stop may still say. Each
// changed run gets one updated event, stamped at its end, or its start while open, so a rebuild from
// events gives the same rows. No transcript is read: an upgrade depends on nothing outside the record.
// Nothing here reads today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

const VERSION_46_SQL = `ALTER TABLE runs ADD COLUMN effort_source TEXT;`;

const FALLBACK_EFFORT = "medium";

/** The host a `role_models` value with no host level meant: the only one there was. */
const HOST_BEFORE_HOST_LEVEL = "claude-code";

// A run from before version 25 names its host only in its creator.
const RUNS_SQL = `
SELECT id, role, coalesce(host, json_extract(created_by, '$.host')) AS host, effort, started_at, ended_at
FROM runs WHERE effort IS NOT NULL OR ended_at IS NOT NULL ORDER BY id
`;

type RunRow = { id: string; role: string; host: string | null; effort: string | null; started_at: string; ended_at: string | null };
type RoleModelsChange = { at: number; value: unknown };

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

/** The effort of a `{model, effort}` pair, or undefined when `value` is no pair or names none. */
function effortOfPair(value: unknown): string | undefined {
  const effort = field(value, "effort");
  return typeof field(value, "model") === "string" && typeof effort === "string" && effort.trim() !== "" ? effort : undefined;
}

/** The effort a `role_models` value gives a role on a host: from the host's own table, else, for the one host it can mean, from a role mapped straight to its pair. */
function effortIn(roleModels: unknown, host: string | null, role: string): string | undefined {
  if (host === null) return undefined;
  const own = field(field(roleModels, host), role);
  if (own !== undefined && typeof own === "object") return effortOfPair(own);
  return host === HOST_BEFORE_HOST_LEVEL ? effortOfPair(field(roleModels, role)) : undefined;
}

/** Adds `runs.effort_source`, says where each known effort came from, and fills the effort of every ended run that has none. */
export function upgradeRunEffortSource(db: Database): void {
  db.run(VERSION_46_SQL);
  const changes: RoleModelsChange[] = (db.query("SELECT new_value, created_at FROM setting_changes WHERE key = 'role_models' ORDER BY id").all() as { new_value: string | null; created_at: string }[]).map((row) => ({
    at: Date.parse(row.created_at),
    value: row.new_value === null ? null : JSON.parse(row.new_value),
  }));
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  for (const run of db.query(RUNS_SQL).all() as RunRow[]) {
    const startedAt = Date.parse(run.started_at);
    const inForce = changes.findLast((change) => change.at <= startedAt)?.value;
    const data = run.effort !== null ? { effort_source: "transcript" } : { effort: effortIn(inForce, run.host, run.role) ?? FALLBACK_EFFORT, effort_source: "backfilled" };
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'run', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, run.id, JSON.stringify(data), run.ended_at ?? run.started_at);
    db.query("UPDATE runs SET effort = ?, effort_source = ? WHERE id = ?").run(data.effort ?? run.effort, data.effort_source, run.id);
  }
}
