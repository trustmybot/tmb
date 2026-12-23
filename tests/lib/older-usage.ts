// Usage as an older tmb stored it, totals with no parts and no amount, and the Claude Code transcripts
// it came from: for the tests of the search for its split.
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ModelUsage } from "../../src/engine/index.ts";

/** One model's totals, not split. */
export const totals = (model: string, inputTokens: number, outputTokens = 0): ModelUsage => ({ model, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 });

/** Takes the amounts away from the record at `file`, as they were before tmb wrote any. */
export function forgetAmounts(file: string): void {
  const db = new Database(file);
  try {
    db.run("UPDATE runs SET amount = NULL");
    db.run("UPDATE sessions SET amount = NULL");
  } finally {
    db.close();
  }
}

export type Message = { at: string | null; model: string; input: number; output?: number };

/**
 * Writes a transcript under the Claude Code config folder `config`, one line per message: the agent
 * `agent`'s of the session, or with no agent the session's own. Returns its file.
 */
export function writeTranscript(config: string, { project = "project", session, agent }: { project?: string; session: string; agent?: string }, messages: readonly Message[]): string {
  const folder = path.join(config, "projects", project);
  const file = agent === undefined ? path.join(folder, `${session}.jsonl`) : path.join(folder, session, "subagents", `agent-${agent}.jsonl`);
  mkdirSync(path.dirname(file), { recursive: true });
  const lines = messages.map(({ at, model, input, output = 0 }, i) => JSON.stringify({ type: "assistant", ...(at === null ? {} : { timestamp: at }), message: { id: `m${i}`, model, usage: { input_tokens: input, output_tokens: output } } }));
  writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
