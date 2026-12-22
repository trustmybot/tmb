// What an agy transcript holds that tmb records: the tokens of each model response, summed per model. The
// file is JSON lines, one per step of the conversation, and only grows; a line that is no model response,
// or cannot be read, is skipped and never an error.
import { readFileSync } from "node:fs";
import { mainModelOf, type ModelUsage } from "../../engine/index.ts";
import { isObject, type JsonObject } from "../common/index.ts";
import { EFFORT_LEVELS } from "./host.ts";

const COUNTERS = ["input_tokens", "cache_read_tokens", "output_tokens"] as const;

type Response = { model: string; input: number; cacheRead: number; output: number; at: string | null };

function timestamp(value: unknown): string | null {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/** The model response a line holds; null when it names no model or counts no tokens. */
function responseOf(entry: JsonObject): Response | null {
  const { model } = entry;
  if (typeof model !== "string" || model.trim() === "") return null;
  const counts = COUNTERS.map((key) => {
    const count = entry[key];
    return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : null;
  });
  if (counts.every((count) => count === null)) return null;
  const [input, cacheRead, output] = counts;
  return { model, input: input ?? 0, cacheRead: cacheRead ?? 0, output: output ?? 0, at: timestamp(entry.created_at) };
}

/** The tokens per model of a transcript's text, a step written twice counted once; null when it holds no model response. */
export function usageOfTranscript(transcript: string): ModelUsage[] | null {
  const responses = new Map<unknown, Response>();
  for (const line of transcript.split("\n")) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(entry)) continue;
    const response = responseOf(entry);
    if (response !== null) responses.set(typeof entry.step_index === "number" ? entry.step_index : Symbol(), response);
  }
  const perModel = new Map<string, ModelUsage>();
  for (const { model, input, cacheRead, output, at } of responses.values()) {
    const usage = perModel.get(model) ?? { model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    usage.inputTokens += input;
    usage.cacheReadTokens += cacheRead;
    usage.outputTokens += output;
    if (at !== null) {
      if (usage.firstUsedAt === undefined || at < usage.firstUsedAt) usage.firstUsedAt = at;
      if (usage.lastUsedAt === undefined || at > usage.lastUsedAt) usage.lastUsedAt = at;
    }
    perModel.set(model, usage);
  }
  return perModel.size === 0 ? null : [...perModel.values()].sort((a, b) => a.model.localeCompare(b.model));
}

/** The effort a run's usage shows: the level its main model's name ends in; null when the name ends in none of EFFORT_LEVELS. */
export function effortOfUsage(usage: readonly ModelUsage[]): string | null {
  const model = mainModelOf(usage);
  return EFFORT_LEVELS.find((level) => model?.endsWith(`-${level}`)) ?? null;
}

/** Reads the transcript at `file`; null when the path is missing or the file is empty or unreadable. */
export function readTranscriptUsage(file: string | undefined): ModelUsage[] | null {
  if (file === undefined) return null;
  try {
    return usageOfTranscript(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
