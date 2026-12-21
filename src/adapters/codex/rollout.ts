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

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * The tokens of a token_count total under `model`. Codex's input count includes its cached part, so
 * tmb's input is the rest; its output count includes the reasoning tokens, which are not added again.
 */
function usageOf(total: JsonObject, model: string): ModelUsage {
  const input = count(total.input_tokens);
  const cached = Math.min(count(total.cached_input_tokens), input);
  return { model, inputTokens: input - cached, outputTokens: count(total.output_tokens), cacheReadTokens: cached, cacheWriteTokens: count(total.cache_write_input_tokens) };
}

/** The reading of a rollout's text; usage is null when no model is known to put it under. */
export function readingOfRollout(rollout: string): RolloutReading {
  let model: string | null = null;
  let effort: string | null = null;
  let total: JsonObject | null = null;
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
      // The effort may change between turns, so the last turn's counts, and a turn with none leaves none.
      model = text(payload.model) ?? model;
      effort = text(payload.effort);
    } else if (entry.type === "event_msg" && payload.type === "token_count" && isObject(payload.info) && isObject(payload.info.total_token_usage)) {
      total = payload.info.total_token_usage;
    }
  }
  return { model, effort, usage: model === null || total === null ? null : [usageOf(total, model)] };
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
