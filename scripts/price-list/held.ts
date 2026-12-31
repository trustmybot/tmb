// The held-back prices a person has been told of, in held.json beside the price file: they are what tells a price held
// back for the first time, which makes the run red, from one held back since an earlier run. prices.json does not hold
// them, because installed tmb versions read it.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { checkKey, isObject, isTime, lines } from "./file.ts";
import type { Jump } from "./plausibility.ts";
import { keyId, type Key } from "./types.ts";

/** A held price as its last good read showed it; `since` is the time it was first held back. */
export type Held = Key & { was: number; is: number; since: string };

export const heldPath = (priceFile: string): string => path.join(path.dirname(priceFile), "held.json");

const isAmount = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;

function checkHeld(h: unknown, at: string): string | null {
  if (!isObject(h)) return `${at} is not an object`;
  const wrongKey = checkKey(h, at);
  if (wrongKey) return wrongKey;
  const field = !isAmount(h.was) ? "was" : !isAmount(h.is) ? "is" : !isTime(h.since) ? "since" : null;
  return field && `${at}: ${field} is ${JSON.stringify(h[field])}`;
}

/** The entries at this path, none when there is no file; a file that cannot be read or has another form throws. */
export function readHeld(file: string): Held[] {
  if (!existsSync(file)) return [];
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} cannot be read: ${(e as Error).message}`);
  }
  if (!Array.isArray(json)) throw new Error(`${file} is not a list of held prices`);
  for (const [i, h] of json.entries()) {
    const wrong = checkHeld(h, `[${i}]`);
    if (wrong) throw new Error(`${file} is not a list of held prices: ${wrong}`);
  }
  return json as Held[];
}

export const serializeHeld = (held: readonly Held[]): string => `${lines([...held], "")}\n`;

/** The entries after a read that holds these jumps back, one per price: a price already known keeps its `since`, whatever its amount is now. */
export function heldAfter(known: readonly Held[], jumps: readonly Jump[], now: string): Held[] {
  const since = new Map(known.map((h) => [keyId(h), h.since]));
  const next = new Map<string, Held>();
  for (const { key, was, is } of jumps) {
    const id = keyId(key);
    if (next.has(id)) continue; // a price can jump now and again on an announced date
    const { model, kind, cache_ttl, tier, prompt_over, prompt_up_to, region } = key;
    next.set(id, { model, kind, cache_ttl, tier, prompt_over, prompt_up_to, region, was, is, since: since.get(id) ?? now });
  }
  return [...next.values()];
}
