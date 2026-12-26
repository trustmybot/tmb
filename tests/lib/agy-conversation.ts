// The conversations agy and the desktop app keep under the user's home folder, made up: one transcript per conversation.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export type AgyResponse = { at: string | null; model: string; input: number; cacheRead?: number; output?: number };

/** The lines of a transcript with one model response each. */
export const agyTranscript = (responses: readonly AgyResponse[]): string =>
  responses
    .map(({ at, model, input, cacheRead = 0, output = 0 }, step) => JSON.stringify({ step_index: step, type: "PLANNER_RESPONSE", ...(at === null ? {} : { created_at: at }), model, input_tokens: input, cache_read_tokens: cacheRead, output_tokens: output }))
    .join("\n");

/** The folder under `.gemini` that agy, or the desktop app, keeps its conversations in. */
export type ConversationKeeper = "antigravity-cli" | "antigravity";

/** Writes the transcript of the conversation `id` where `keeper` keeps it under the home folder `home`. */
export function writeConversation(home: string, id: string, transcript: string, keeper: ConversationKeeper = "antigravity-cli"): void {
  const logs = path.join(home, ".gemini", keeper, "brain", id, ".system_generated", "logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(path.join(logs, "transcript_full.jsonl"), transcript);
}

/** Runs `use` with `home` as the user's home folder. */
export async function withHome<T>(home: string, use: () => T | Promise<T>): Promise<T> {
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    return await use();
  } finally {
    if (saved === undefined) delete process.env.HOME;
    else process.env.HOME = saved;
  }
}
