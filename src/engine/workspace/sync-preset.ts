// How the `sync` setting's preset and the settings it covers follow each other (trustmybot/tmb#1040):
// choosing a preset drops what was written of them, and changing one of them makes the preset
// `custom`, from the values it had. A preset covers `enabled` and `filter` of the kinds on by
// default; every other key is separate and changes no preset.
import { type IssueSync, SYNC_DEFAULTS, SYNC_KINDS, type SyncFilter, type SyncKind, type SyncPreset, type SyncSettings } from "./setting-types.ts";

/** What `participating` takes of each kind: the items that involve the account. */
export const PARTICIPATING_FILTERS = {
  issues: ["assigned", "authored", "mentioned"],
  pull_requests: ["assigned", "authored", "mentioned", "review-requested"],
} as const satisfies Partial<Record<SyncKind, readonly SyncFilter[]>>;

const COVERED_KINDS = SYNC_KINDS.filter((kind) => SYNC_DEFAULTS[kind].enabled);
type KindTable = Record<string, unknown>;
const tableOf = (sync: SyncSettings, kind: SyncKind): KindTable => sync[kind] ?? {};

/** Whether `sync` sets a key a preset covers. */
const setsCovered = (sync: SyncSettings): boolean => COVERED_KINDS.some((kind) => tableOf(sync, kind).enabled !== undefined || tableOf(sync, kind).filter !== undefined);

/** Whether `sync` sets a preset that decides the covered keys itself, as every one but `custom` does. */
const isNamed = (sync: SyncSettings): boolean => sync.preset !== undefined && sync.preset !== "custom";

/** `sync` without the keys a preset covers; a table left with nothing goes too. */
function withoutCovered(sync: SyncSettings): SyncSettings {
  const next: Record<string, unknown> = { ...sync };
  for (const kind of COVERED_KINDS) {
    const { enabled: _, filter: __, ...separate } = tableOf(sync, kind);
    if (Object.keys(separate).length > 0) next[kind] = separate;
    else delete next[kind];
  }
  return next as SyncSettings;
}

/** A named preset as `custom`: every key it covers written out, one already written beside it winning. Releases, off under `ignore`, stay off. */
function asCustom(sync: SyncSettings): SyncSettings {
  const next: Record<string, unknown> = { ...sync, preset: "custom" };
  for (const kind of COVERED_KINDS) {
    const filter = kind !== "issues" && kind !== "pull_requests" ? {} : { filter: sync.preset === "participating" ? [...PARTICIPATING_FILTERS[kind]] : [] };
    next[kind] = { enabled: sync.preset !== "ignore", ...filter, ...sync[kind] };
  }
  if (sync.preset === "ignore" && sync.releases?.enabled === true) next.releases = { ...sync.releases, enabled: false };
  return next as SyncSettings;
}

/** `sync` as tmb reads it and writes it to the file: a covered key beside a named preset, as a hand edit leaves it, makes it `custom`. */
export function settledSync(sync: SyncSettings): SyncSettings {
  return isNamed(sync) && setsCovered(sync) ? asCustom(sync) : sync;
}

/** The preset in force: the one set, else `custom` when a covered kind is off or a filter is not empty, else `all-activity`. */
export function syncPresetOf(sync: SyncSettings | null): SyncPreset {
  if (sync === null) return "all-activity";
  const { preset } = settledSync(sync);
  if (preset !== undefined) return preset;
  const narrowed = COVERED_KINDS.some((kind) => {
    const { enabled, filter } = tableOf(sync, kind);
    return enabled === false || (Array.isArray(filter) && filter.length > 0);
  });
  return narrowed ? "custom" : "all-activity";
}

/**
 * `current` with a caller's change applied. A preset or a kind's table given replaces its own, the
 * others stay. A named preset given drops the covered keys written before. A covered key given under
 * a named preset, or `custom` chosen after one, writes `custom` with every value that was in force,
 * and the change on top, key by key: what the preset held is in no table for the caller to repeat.
 */
export function changedSync(current: SyncSettings | null, given: SyncSettings): SyncSettings {
  const start: SyncSettings = isNamed(given) ? { ...withoutCovered(current ?? {}), preset: given.preset } : (current ?? {});
  if (!isNamed(start) || !(given.preset === "custom" || setsCovered(given))) return { ...start, ...given };
  const next: Record<string, unknown> = { ...asCustom(start), ...(given.mentions_from === undefined ? {} : { mentions_from: given.mentions_from }) };
  for (const kind of SYNC_KINDS) if (given[kind] !== undefined) next[kind] = { ...(next[kind] as KindTable | undefined), ...given[kind] };
  return next as SyncSettings;
}

/**
 * `current` with the card's answer applied: off disables every kind, and open and all enable them
 * and set which issues come in. Every other key is kept. A kind off by default, as releases are, is
 * no part of the question: open and all leave it as it is, and off disables one switched on. Off is a
 * change of what a named preset covers, so it makes it `custom`; open and all keep a preset, but
 * `ignore`, under which nothing comes in, goes.
 */
export function withIssueSync(current: SyncSettings | null, mode: IssueSync): SyncSettings {
  const start = current !== null && mode === "off" && isNamed(current) ? asCustom(current) : (current ?? {});
  const next: Record<string, unknown> = {};
  if (start.preset !== undefined && start.preset !== "ignore") next.preset = start.preset;
  if (start.mentions_from !== undefined) next.mentions_from = start.mentions_from;
  for (const kind of SYNC_KINDS) {
    const { enabled, ...rest } = tableOf(start, kind);
    if (!SYNC_DEFAULTS[kind].enabled) {
      if (start[kind] !== undefined) next[kind] = enabled === true && mode === "off" ? { ...rest, enabled: false } : { ...start[kind] };
      continue;
    }
    const table = mode === "off" ? { enabled: false, ...rest } : kind === "issues" ? { ...rest, state: mode } : rest;
    if (Object.keys(table).length > 0) next[kind] = table;
  }
  return next as SyncSettings;
}
