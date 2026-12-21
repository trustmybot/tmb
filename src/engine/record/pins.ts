// Pins: the rows the Human keeps at the top of a dashboard list. They are kept the way the program
// tie is kept, as a history like a setting: each pin or unpin is one setting change under the key
// `pins.<list>`, for the repo its row belongs to, and the newest change holds the list's current
// pins, newest first. No table of their own, so a build without pins opens the same record.
import type { Actor } from "./actor.ts";
import type { Store } from "./store.ts";
import { ValueError } from "./values.ts";

/** The dashboard lists a row can be pinned on, each with the kinds of row it lists. */
export const PIN_KINDS = {
  issues: ["issue"],
  tasks: ["task"],
  runs: ["run", "check"],
  audit: ["audit"],
} as const;

export type PinList = keyof typeof PIN_KINDS;
export type PinKind = (typeof PIN_KINDS)[PinList][number];

export const PIN_LISTS = Object.keys(PIN_KINDS) as PinList[];

/** How many rows one list keeps pinned in one repo. */
export const PINS_PER_LIST = 3;

/** One pinned row: its kind, its id and when it was pinned. */
export type Pin = { kind: PinKind; id: string; at: string };

/** A list's pins in one repo, null for the project folder or a row in no repo. */
export type RepoPins = { repo: string | null; pins: Pin[] };

/** What a pin or unpin names: the list, the row's kind and id, and the repo the row belongs to. */
export type PinTarget = { list: PinList; kind: PinKind; id: string; repo: string | null };

/** True when a pinned row is still in the record; a pin whose row is gone is dropped on the next change. */
export type PinnedRowExists = (pin: Pin) => boolean;

export const pinKey = (list: PinList) => `pins.${list}`;

export function isPinList(value: unknown): value is PinList {
  return typeof value === "string" && Object.hasOwn(PIN_KINDS, value);
}

export function isPinKind(list: PinList, value: unknown): value is PinKind {
  return (PIN_KINDS[list] as readonly unknown[]).includes(value);
}

function parsePins(list: PinList, value: string | null): Pin[] {
  if (value === null) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry: { kind?: unknown; id?: unknown; at?: unknown }) =>
    isPinKind(list, entry?.kind) && typeof entry.id === "string" && typeof entry.at === "string" ? [{ kind: entry.kind, id: entry.id, at: entry.at }] : [],
  );
}

/** A list's pins in `repo`, newest first. */
export function pinsIn(store: Store, list: PinList, repo: string | null): Pin[] {
  return parsePins(list, store.newestSettingChange(pinKey(list), repo)?.newValue ?? null);
}

/** A list's pins in every repo that has any, the repo changed last first, each repo's newest first. */
export function pinsByRepo(store: Store, list: PinList): RepoPins[] {
  const newest = new Map<string | null, string | null>();
  for (const change of store.listSettingChanges(pinKey(list))) {
    newest.delete(change.repo);
    newest.set(change.repo, change.newValue);
  }
  return [...newest].reverse().map(([repo, value]) => ({ repo, pins: parsePins(list, value) })).filter((entry) => entry.pins.length > 0);
}

const samePin = (a: { kind: string; id: string }, b: { kind: string; id: string }) => a.kind === b.kind && a.id === b.id;

function assertTarget(actor: Actor, target: PinTarget): void {
  if (actor.kind !== "human") throw new ValueError("only the Human pins and unpins rows");
  if (!isPinList(target.list)) throw new ValueError(`a pin's list must be one of ${PIN_LISTS.join(", ")}, got ${JSON.stringify(target.list)}`);
  if (!isPinKind(target.list, target.kind)) throw new ValueError(`a pin on ${target.list} names a row of kind ${PIN_KINDS[target.list].join(" or ")}, got ${JSON.stringify(target.kind)}`);
}

function recordPins(store: Store, actor: Actor, target: PinTarget, from: Pin[], to: Pin[]): void {
  store.recordSettingChange(actor, { key: pinKey(target.list), repo: target.repo, oldValue: from.length === 0 ? null : JSON.stringify(from), newValue: JSON.stringify(to) });
}

/**
 * Pins a row for the Human, newest first. A row already pinned changes nothing; a fourth row is
 * refused, naming the cap. Pins whose rows `exists` no longer finds are dropped first.
 */
export function pinRow(store: Store, actor: Actor, target: PinTarget, exists: PinnedRowExists = () => true): { changed: boolean; pins: Pin[] } {
  assertTarget(actor, target);
  const from = pinsIn(store, target.list, target.repo);
  if (from.some((pin) => samePin(pin, target))) return { changed: false, pins: from };
  const kept = from.filter(exists);
  if (kept.length >= PINS_PER_LIST) {
    throw new ValueError(`${target.list} keeps at most ${PINS_PER_LIST} pinned rows per repo; unpin one before pinning another`);
  }
  const to = [{ kind: target.kind, id: target.id, at: new Date().toISOString() }, ...kept];
  recordPins(store, actor, target, from, to);
  return { changed: true, pins: to };
}

/** Unpins a row for the Human; a row not pinned changes nothing. */
export function unpinRow(store: Store, actor: Actor, target: PinTarget): { changed: boolean; pins: Pin[] } {
  assertTarget(actor, target);
  const from = pinsIn(store, target.list, target.repo);
  const to = from.filter((pin) => !samePin(pin, target));
  if (to.length === from.length) return { changed: false, pins: from };
  recordPins(store, actor, target, from, to);
  return { changed: true, pins: to };
}
