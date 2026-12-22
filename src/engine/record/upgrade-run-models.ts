// Schema version 48 (trustmybot/tmb#834): an older run's start wrote the short name it was asked for, such
// as `opus`, into `model`. Each ended run that still holds one gets one updated event, and the same column
// values: `requested_model` takes the short name, unless the run already holds one, and `model` takes the
// exact model its `cost` shows did most of its work, NULL when the cost names none. That is the rule a stop
// follows at this version: the model with the most output tokens, the first by name on a tie, where a
// message its host marks `<synthetic>` names no model. The event is stamped at the run's end. A run
// still open is left for its own stop. A rebuild from events gives the same rows. Nothing here reads
// today's projection code, so a later change to a table never changes this step.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";

/** The names a start could ask for that are no exact model. */
const SHORT_NAMES: readonly string[] = ["opus", "sonnet", "haiku", "fable"];
const SYNTHETIC_MODEL = "<synthetic>";

type RunRow = { id: string; model: string; requested_model: string | null; cost: string | null; ended_at: string };
type Usage = { model: string; output: number };

/** The usage a stored cost holds per named model: a list of models, or the one flat object the plugin migration wrote. */
function usagesOf(cost: string | null): Usage[] {
  if (cost === null) return [];
  const stored = JSON.parse(cost) as unknown;
  return (Array.isArray(stored) ? stored : [stored]).flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { model, outputTokens, tokens_out: flatOutput } = entry as Record<string, unknown>;
    if (typeof model !== "string" || model.trim() === "" || model === SYNTHETIC_MODEL) return [];
    const output = outputTokens ?? flatOutput;
    return [{ model, output: typeof output === "number" ? output : 0 }];
  });
}

/** The exact model that did most of the work in `cost`; null when it names none, or names that one only by a short name. */
function exactModel(cost: string | null): string | null {
  let main: Usage | null = null;
  for (const usage of usagesOf(cost)) {
    if (main === null || usage.output > main.output || (usage.output === main.output && usage.model < main.model)) main = usage;
  }
  return main === null || SHORT_NAMES.includes(main.model) ? null : main.model;
}

/** Moves the short name an ended run holds in `model` to `requested_model`, and sets `model` to the exact one its cost names. */
export function upgradeRunModels(db: Database): void {
  let lastEvent = (db.query("SELECT max(id) AS id FROM events").get() as { id: string | null }).id ?? undefined;
  const marks = SHORT_NAMES.map(() => "?").join(", ");
  const rows = db
    .query(`SELECT id, model, requested_model, cost, ended_at FROM runs WHERE ended_at IS NOT NULL AND model IN (${marks}) ORDER BY id`)
    .all(...SHORT_NAMES) as RunRow[];
  for (const row of rows) {
    const model = exactModel(row.cost);
    const id = newId(lastEvent);
    lastEvent = id;
    db.query(
      "INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_role, actor_host, actor_source, at) VALUES (?, 'run', ?, 'updated', ?, 'tmb', NULL, NULL, 'upgrade', ?)",
    ).run(id, row.id, JSON.stringify({ model, ...(row.requested_model === null ? { requested_model: row.model } : {}) }), row.ended_at);
    db.query("UPDATE runs SET model = ?, requested_model = ? WHERE id = ?").run(model, row.requested_model ?? row.model, row.id);
  }
}
