// What a Codex rollout file holds that tmb records: the model and effort of the last turn_context and
// the session's token total from the last token_count with a total. A rollout is JSON lines; its shapes
// are reconstructed from codex-rs/protocol and may change, so anything unreadable gives null for what
// is missing and never an error.
import { readFileSync } from "node:fs";
import type { ModelUsage } from "../../engine/index.ts";
import { isObject, type JsonObject } from "../common/index.ts";

/** What a rollout shows: each field null when the file has no line for it. */
export type RolloutReading = { model: string | null; effort: string | null; usage: ModelUsage[] | null };

const NOTHING: RolloutReading = { model: null, effort: null, usage: null };

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

const COUNTERS = ["input_tokens", "cached_input_tokens", "output_tokens", "cache_write_input_tokens"] as const;

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/** Read cumulative advances under the model active when each total was reported. */
export function readingOfRollout(rollout: string): RolloutReading {
  let model: string | null = null;
  let effort: string | null = null;
  const previous = new Map<string, number>();
  const perModel = new Map<string, ModelUsage>();
  for (const line of rollout.split("\n")) {
    if (line.trim() === "") continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(entry) || !isObject(entry.payload)) continue;
    const { payload } = entry;
    if (entry.type === "turn_context") {
      model = text(payload.model) ?? model;
      effort = text(payload.effort);
      continue;
    }
    if (entry.type !== "event_msg" || payload.type !== "token_count" || !isObject(payload.info) || !isObject(payload.info.total_token_usage)) continue;
    const total = payload.info.total_token_usage;
    const advances = COUNTERS.map((key) => {
      const current = total[key];
      const before = previous.get(key) ?? 0;
      if (typeof current !== "number" || !Number.isFinite(current) || current < before) return 0;
      previous.set(key, current);
      return current - before;
    });
    if (model === null || !advances.some((n) => n > 0)) continue;
    const [input = 0, cached = 0, output = 0, written = 0] = advances;
    const cacheRead = Math.min(cached, input);
    const usage = perModel.get(model) ?? { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    usage.inputTokens += input - cacheRead;
    usage.cacheReadTokens += cacheRead;
    usage.outputTokens += output;
    usage.cacheWriteTokens += written;
    const at = timestamp(entry.timestamp);
    if (at !== null) {
      if (usage.firstUsedAt === undefined || at < usage.firstUsedAt) usage.firstUsedAt = at;
      if (usage.lastUsedAt === undefined || at > usage.lastUsedAt) usage.lastUsedAt = at;
    }
    perModel.set(model, usage);
  }
  return { model, effort, usage: perModel.size === 0 ? null : [...perModel.values()].sort((a, b) => a.model.localeCompare(b.model)) };
}

/** Reads the rollout at `file`; nothing when the path is missing, null or unreadable. */
export function readRollout(file: string | undefined | null): RolloutReading {
  if (file === undefined || file === null || file === "") return NOTHING;
  try {
    return readingOfRollout(readFileSync(file, "utf8"));
  } catch {
    return NOTHING;
  }
}

/** The spawn name and parent thread recorded in a subagent's session metadata. */
export function spawnOfRollout(file: string | undefined): { agentPath: string | null; parentThreadId: string | null } {
  const missing = { agentPath: null, parentThreadId: null };
  if (!file) return missing;
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      let entry: unknown;
      try { entry = JSON.parse(line); } catch { continue; }
      if (!isObject(entry) || entry.type !== "session_meta" || !isObject(entry.payload)) continue;
      const source = entry.payload.source;
      if (!isObject(source) || !isObject(source.subagent) || !isObject(source.subagent.thread_spawn)) return missing;
      const spawn = source.subagent.thread_spawn;
      return { agentPath: text(spawn.agent_path), parentThreadId: text(spawn.parent_thread_id) };
    }
  } catch {}
  return missing;
}
