// Requests that come to an amount a test names. An amount is worked out from requests and prices, so a test that needs one gives its owner
// requests of the day, and prices of a tier of their own that make those tokens cost it.
import type { Database } from "bun:sqlite";
import type { Amount, UsageOwner } from "../../src/engine/record/index.ts";

const KINDS = ["input", "output", "cache_read", "cache_write"] as const;
type Counts = [number, number, number, number];
type Piece = { model: string; day: string; currency: string; low: number; high: number } | { model: string; day: string; why: string };

/**
 * Makes the owner's usage of each model the amount names come to it, in a record whose `prices` hold at most one vendor per model. A model's
 * tokens stay as they were; one it used none of gets a million input tokens. An unpriced day before the model's first price is one of
 * those, and any other has no price of its tier.
 */
export function giveAmount(db: Database, { of, id }: UsageOwner, amount: Amount): void {
  const column = `${of}_id`;
  const { provider, billing } = db.query(`SELECT provider, billing FROM ${of}s WHERE id = ?`).get(id) as { provider: string | null; billing: string | null };
  db.query("INSERT OR IGNORE INTO request_sources (host) VALUES ('given')").run();
  const source = (db.query("SELECT id FROM request_sources WHERE host = 'given'").get() as { id: number }).id;
  const pieces: Piece[] = [...amount.lines, ...amount.missing.map(({ model, day, why }) => ({ model, day: day!, why }))];
  for (const model of new Set(pieces.map((piece) => piece.model))) {
    const groups = `SELECT id FROM usage_groups WHERE ${column} = ?1 AND model = ?2`;
    const held = db.query(`SELECT sum(input_tokens), sum(output_tokens), sum(cache_read_tokens), sum(cache_write_tokens) FROM model_requests WHERE group_id IN (${groups})`).values(id, model)[0] as (number | null)[];
    db.query(`DELETE FROM model_requests WHERE group_id IN (${groups})`).run(id, model);
    db.query(`DELETE FROM usage_groups WHERE ${column} = ?1 AND model = ?2`).run(id, model);
    const own = pieces.filter((piece) => piece.model === model);
    const total = held.some((count) => count) ? (held.map(Number) as Counts) : ([own.length * 1_000_000, 0, 0, 0] satisfies Counts);
    own.forEach((piece, i) => {
      const counts = shareOf(total, i, own.length);
      const tier = `${id}-${i}`;
      const { lastInsertRowid: group } = db
        .query(`INSERT INTO usage_groups (${column}, host, model, provider, billing, tier) VALUES (?, 'given', ?, ?, ?, ?)`)
        .run(id, model, provider, billing, tier);
      const at = Date.parse(`${piece.day}T12:00:00.000Z`);
      db.query("INSERT INTO model_requests (source_id, request_id, group_id, first_at, last_at, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(source, `${tier}-${model}`, group, at, at, ...counts);
      if (!("why" in piece)) addPrices(db, piece, tier, counts);
    });
  }
  if (of === "run") db.query("UPDATE runs SET usage_source = coalesce(usage_source, 'transcript') WHERE id = ?").run(id);
}

/** The i-th of n shares of the tokens: an even part of one kind, or a kind each when there are several. */
function shareOf(total: Counts, i: number, n: number): Counts {
  const used = total.flatMap((count, kind) => (count > 0 ? [kind] : []));
  if (used.length < n) return total.map((count) => count / n) as Counts;
  return total.map((count, kind) => (Math.min(used.indexOf(kind), n - 1) === i ? count : 0)) as Counts;
}

/** Prices of a tier that make these tokens cost from `low` to `high`: the first kind used costs it, and the others nothing. */
export function addPrices(db: Database, { model, day, currency, low, high }: Extract<Piece, { low: number }>, tier: string, counts: Counts): void {
  const vendor = (db.query("SELECT vendor FROM prices WHERE model = ? LIMIT 1").get(model) as { vendor: string } | null)?.vendor ?? "v";
  const paid = counts.findIndex((count) => count > 0);
  const add = db.query(`INSERT INTO prices (vendor, model, kind, tier, prompt_over, prompt_up_to, amount, currency, valid_from, valid_from_basis, fetched_at, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, 'https://example.test/prices')`);
  counts.forEach((count, kind) => {
    if (count === 0) return;
    const rates = kind !== paid ? [0] : low === high ? [low] : [low, high];
    rates.forEach((cost, i) => add.run(vendor, model, KINDS[kind]!, tier, i === 0 ? null : 200_000, rates.length > 1 && i === 0 ? 200_000 : null, (cost * 1_000_000) / count, currency, `${day}T00:00:00Z`, `${day}T00:00:00Z`));
  });
}
