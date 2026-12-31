// Adds rows for what a page lists now. Rows are only added: the price at t is the row with the greatest
// valid_from <= t, and on a tie the later row in the file, so a later row overrides an earlier one without erasing it.
import { keyId, type Key, type ParsedVendor, type Row, type Step, type Vendor } from "./types.ts";

export type Context = { vendor: Vendor; currency: string; source: string; now: string };

const startOf = (date: string): string => `${date}T00:00:00.000Z`;

/** The amount a file's rows give at t: undefined when no row applies yet; null when the price is no longer listed. */
export function fileAmountAt(rows: readonly Row[], t: string): number | null | undefined {
  let best: Row | undefined;
  for (const row of rows) if (row.valid_from <= t && (!best || row.valid_from >= best.valid_from)) best = row;
  return best?.amount;
}

/** The last amount in force at or before t, also of a price that has ended since; undefined when it never had one. */
export function lastAmountAt(rows: readonly Row[], t: string): number | undefined {
  const starts = rows.map((r) => r.valid_from).filter((start) => start <= t).sort().reverse();
  for (const start of starts) {
    const amount = fileAmountAt(rows, start); // not the row's own: a later row can have replaced it from the same start
    if (amount !== null && amount !== undefined) return amount;
  }
  return undefined;
}

/** The amount a page lists at t, undefined when it lists none. */
export function pageAmountAt(steps: readonly Step[], t: string): number | undefined {
  let amount: number | undefined;
  let from = "";
  for (const s of steps) {
    const start = s.from === null ? "" : startOf(s.from);
    if (start <= t && start >= from) {
      amount = s.amount;
      from = start;
    }
  }
  return amount;
}

/** Whether a page lists this amount at a time and names no other one for any moment until a later time. */
export function listsThroughout(steps: readonly Step[], amount: number, from: string, until: string): boolean {
  const changes = steps.some((s) => s.from !== null && startOf(s.from) > from && startOf(s.from) < until && s.amount !== amount);
  return pageAmountAt(steps, from) === amount && !changes;
}

/** Rows of this vendor and currency, by key, in file order. */
export function rowsByKey(prices: readonly Row[], vendor: Vendor, currency: string): Map<string, Row[]> {
  const byKey = new Map<string, Row[]>();
  for (const row of prices) {
    if (row.vendor !== vendor || row.currency !== currency) continue;
    const id = keyId(row);
    byKey.set(id, [...(byKey.get(id) ?? []), row]);
  }
  return byKey;
}

const same = (a: number | null | undefined, b: number | null | undefined): boolean => (a ?? null) === (b ?? null);

/** The rows to append so the file gives what the page lists, now and at every future date either one names. */
export function rowsToAdd(prices: readonly Row[], parsed: ParsedVendor, ctx: Context): Row[] {
  const existing = rowsByKey(prices, ctx.vendor, ctx.currency);
  const listed = new Map(parsed.listed.map((l) => [keyId(l.key), l]));
  const added: Row[] = [];
  for (const id of new Set([...existing.keys(), ...listed.keys()])) {
    const page = listed.get(id);
    const rows = [...(existing.get(id) ?? [])];
    const key: Key = page?.key ?? pickKey(rows[0]!);
    const dates = new Set<string>([ctx.now]);
    for (const s of page?.steps ?? []) if (s.from !== null && startOf(s.from) > ctx.now) dates.add(startOf(s.from));
    for (const r of rows) if (r.valid_from > ctx.now) dates.add(r.valid_from);
    for (const t of [...dates].sort()) {
      const wanted = page ? pageAmountAt(page.steps, t) : undefined;
      if (same(fileAmountAt(rows, t), wanted)) continue;
      const stated = page?.steps.some((s) => s.from !== null && startOf(s.from) === t) ?? false;
      const row: Row = {
        vendor: ctx.vendor,
        model: key.model,
        kind: key.kind,
        cache_ttl: key.cache_ttl,
        tier: key.tier,
        prompt_over: key.prompt_over,
        prompt_up_to: key.prompt_up_to,
        region: key.region,
        amount: wanted ?? null,
        currency: ctx.currency,
        valid_from: t,
        valid_from_basis: stated && t !== ctx.now ? "published" : "first_seen",
        fetched_at: ctx.now,
        source: ctx.source,
      };
      rows.push(row);
      added.push(row);
    }
  }
  return added;
}

function pickKey(r: Row): Key {
  return { model: r.model, kind: r.kind, cache_ttl: r.cache_ttl, tier: r.tier, prompt_over: r.prompt_over, prompt_up_to: r.prompt_up_to, region: r.region };
}
