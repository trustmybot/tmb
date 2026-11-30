// The plugin's rows as its database holds them, and their conversions into tmb's actors, times,
// states, specs and costs.
import { type Actor, createIdFactory, type Role } from "../../../engine/index.ts";
import { HOST_ID } from "../host.ts";

/** The plugin ran its agents on Claude Code. */
const PLUGIN_HOST = HOST_ID;
export const HUMAN: Actor = { kind: "human" };

export type IssueRow = {
  id: number;
  objective: string;
  description: string;
  status: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  gh_iid: number | null;
  gl_iid: number | null;
  repo: string | null;
  milestone: string | null;
};
export type DiscussionRow = { id: number; issue_id: number; author: string; kind: string; body: string; created_at: string };
export type TaskRow = {
  id: number;
  issue_id: number;
  branch_id: string;
  title: string;
  description: string;
  status: string;
  spec_body: string;
  commit_sha: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  worktree_path: string | null;
  workflow_mode: string | null;
  base_sha: string | null;
  no_code_class: string | null;
  repo: string | null;
};
export type AttemptRow = {
  id: number;
  task_id: number;
  attempt_n: number;
  agent: string;
  verdict: string;
  feedback: string;
  created_at: string;
  reviewed_sha: string | null;
  probes_json: string | null;
};
export type FindingRow = {
  task_id: number;
  attempt_n: number;
  criterion_id: string | null;
  probe_cmd: string;
  expected: string;
  observed: string;
  status: string;
  severity: string;
  class: string | null;
};
export type VerificationRow = {
  id: number;
  task_id: number;
  commit_sha: string;
  source: string;
  started_at: string;
  finished_at: string | null;
  exit_code: number | null;
  timed_out: number;
};
export type CommandRow = { run_id: number; ordinal: number; command: string; exit_code: number | null; elapsed_s: number | null; output_tail: string | null };
export type AgentRunRow = {
  id: number;
  task_id: number | null;
  issue_id: number | null;
  agent_type: string;
  tokens_in: number | null;
  tokens_out: number | null;
  cache_read_tokens: number | null;
  cache_creation_tokens: number | null;
  tool_uses: number;
  duration_ms: number;
  started_at: string | null;
  completed_at: string | null;
  model: string | null;
  host: string | null;
  exit_reason: string | null;
  effort: string | null;
};

/** The probes a review recorded; a value that is not a JSON list is kept as it was. */
export function probesOf(json: string | null): unknown[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [json];
  }
}

/** The plugin's agent names to tmb's roles; any other agent counts as the planner, as bro was. */
export function roleOf(agent: string): Role {
  if (agent === "swe") return "worker";
  if (agent === "code-reviewer" || agent === "reviewer") return "reviewer";
  return "planner";
}

export function actorOf(author: string, host: string | null = null): Actor {
  if (/^(human|user)$/i.test(author.trim())) return HUMAN;
  return { kind: "agent", role: roleOf(author.trim()), host: host === "codex" ? "codex" : PLUGIN_HOST };
}

/** A plugin time as ISO 8601; SQLite's own `YYYY-MM-DD HH:MM:SS` is UTC. Null when it is no time. */
export function isoTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = /^\d{4}-\d\d-\d\d \d/.test(value) && !/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? `${value.replace(" ", "T")}Z` : value;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

export const TASK_CLOSED_STATES = new Set(["closed", "completed", "failed", "escalated"]);
/** The plugin's discussion kinds that tmb has; any other kind is left behind, not folded into these. */
export const DISCUSSION_KINDS = new Set(["note", "decision"]);

export function firstLine(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  return line.length <= 120 ? line : `${line.slice(0, 119)}…`;
}

/** The task's spec as the plugin wrote it; its status beyond open or closed is left behind. */
export function taskSpec(task: TaskRow): string {
  return task.spec_body.trim() !== "" ? task.spec_body : task.description;
}

export function taskKind(task: TaskRow): string {
  return task.no_code_class === null ? "code" : "docs";
}

export function checkResult(run: VerificationRow): string {
  if (run.finished_at === null) return "not_run";
  return run.exit_code === 0 && run.timed_out === 0 ? "passed" : "failed";
}

export function commandStatus(command: CommandRow): string {
  if (command.exit_code === null) return "not_run";
  return command.exit_code === 0 ? "passed" : "failed";
}

/** A plugin agent run's measured cost; null when it was never measured. */
export function runCost(run: AgentRunRow): Record<string, unknown> | null {
  const cost: Record<string, unknown> = {};
  for (const [key, value] of Object.entries({
    tokens_in: run.tokens_in,
    tokens_out: run.tokens_out,
    cache_read_tokens: run.cache_read_tokens,
    cache_creation_tokens: run.cache_creation_tokens,
    model: run.model,
    effort: run.effort,
  })) {
    if (value !== null) cost[key] = value;
  }
  if (Object.keys(cost).length === 0) return null;
  return { ...cost, tool_uses: run.tool_uses, duration_ms: run.duration_ms };
}

/** Makes ids that carry each record's own creation time, in order within one kind. */
export function backdatedIds(): (at: string) => string {
  let time = 0;
  const factory = createIdFactory(() => time);
  return (at) => {
    time = Date.parse(at);
    return factory();
  };
}
