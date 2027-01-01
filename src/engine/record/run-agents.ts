// Which host agent a run is of: the host's own id for it, which the run's events name at its start's bind and at its stop.
import type { EventLog } from "./event-log.ts";

/** The event data key that names the host's subagent whose stop ended a run (trustmybot/tmb#736). */
export const HOST_AGENT_ID = "host_agent_id";

export type AgentRun = { id: string; startedAt: string };

/** The host's ids of the agents the run names; empty when its host gives none. */
export function agentIdsOf(log: EventLog, runId: string): Set<string> {
  const rows = log.db
    .query(`SELECT DISTINCT json_extract(data, '$.${HOST_AGENT_ID}') AS agent FROM events WHERE record_kind = 'run' AND record_id = ? AND type = 'updated' AND json_extract(data, '$.${HOST_AGENT_ID}') IS NOT NULL`)
    .all(runId) as { agent: string }[];
  return new Set(rows.map(({ agent }) => agent));
}

/** The runs of each of these agents of `host`, oldest first; an agent with none is left out. */
export function runsOfAgents(log: EventLog, host: string, agentIds: readonly string[]): Map<string, AgentRun[]> {
  if (agentIds.length === 0) return new Map();
  // CROSS JOIN keeps SQLite at the runs' own events: else it reads every event of the record.
  const rows = log.db
    .query(
      `SELECT DISTINCT json_extract(events.data, '$.${HOST_AGENT_ID}') AS agent, runs.id, runs.started_at AS startedAt FROM runs CROSS JOIN events ON events.record_id = runs.id
       WHERE runs.host = ? AND events.record_kind = 'run' AND events.type = 'updated' AND json_extract(events.data, '$.${HOST_AGENT_ID}') IN (SELECT value FROM json_each(?))
       ORDER BY runs.started_at, runs.id`,
    )
    .all(host, JSON.stringify(agentIds)) as (AgentRun & { agent: string })[];
  return new Map([...Map.groupBy(rows, ({ agent }) => agent)].map(([agent, runs]) => [agent, runs.map(({ id, startedAt }) => ({ id, startedAt }))]));
}

/**
 * Whether `inner` is nearer than `outer` to an agent started inside both. Those runs are one inside the other, and the inner one's
 * agent started later. Two runs of one agent are not one inside the other.
 */
export function isInside(log: EventLog, inner: string, outer: string): boolean {
  const row = log.db.query("SELECT (SELECT started_at FROM runs WHERE id = ?1) > (SELECT started_at FROM runs WHERE id = ?2) AS isLater").get(inner, outer) as { isLater: number | null };
  return row.isLater === 1 && agentIdsOf(log, inner).isDisjointFrom(agentIdsOf(log, outer));
}
