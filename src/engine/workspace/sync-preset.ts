// How the `sync` setting's preset and the settings it covers follow each other (trustmybot/tmb#1040):
// choosing a preset drops what was written of them, and changing one of them makes the preset
// `custom`, from the values it had. A preset covers `enabled` and `filter` of the kinds on by
// default; every other key is separate and changes no preset.
import { DEFAULT_SYNC_PRESET, SYNC_DEFAULTS, SYNC_KINDS, SYNC_OWN_VALUES, SYNC_PRESETS, type SyncFilter, type SyncKind, type SyncPreset, type SyncSettings } from "./setting-types.ts";

type NamedPreset = Exclude<SyncPreset, "custom">;

/** The filters each named preset sets: `participating` the items that involve the account, `ignore` the pull requests it opened. */
const PRESET_FILTERS: Record<NamedPreset, Record<"issues" | "pull_requests", readonly SyncFilter[]>> = {
  "all-activity": { issues: [], pull_requests: [] },
  participating: { issues: ["assigned", "authored", "commented", "mentioned", "team-mentioned"], pull_requests: ["assigned", "authored", "commented", "mentioned", "review-requested", "team-mentioned"] },
  ignore: { issues: [], pull_requests: ["authored"] },
};

/** The presets that decide the covered keys themselves, every one but `custom`: the choices a question starts from. */
export const NAMED_PRESETS = SYNC_PRESETS.filter((preset): preset is NamedPreset => preset !== "custom");

/** The kinds whose `enabled` and `filter` a preset decides. */
const COVERED_KINDS = SYNC_KINDS.filter((kind) => SYNC_DEFAULTS[kind].enabled);

/** Whether a preset decides this key of a kind: the one rule on what a preset covers. */
export function presetCovers(kind: SyncKind, key: string): boolean {
  return COVERED_KINDS.includes(kind) && (key === "enabled" || key === "filter");
}

/**
 * The covered keys a preset gives a kind, as the file can say them; none for `custom` and no preset. The
 * file has no word for the issues `ignore` takes, those tmb is asked to work on, so issues are off here.
 */
export function presetValues(preset: SyncPreset | undefined, kind: SyncKind): { enabled?: boolean; filter?: SyncFilter[] } {
  if (preset === undefined || preset === "custom" || !COVERED_KINDS.includes(kind)) return {};
  const enabled = preset !== "ignore" || kind === "pull_requests";
  return kind === "issues" || kind === "pull_requests" ? { enabled, filter: [...PRESET_FILTERS[preset][kind]] } : { enabled };
}

type KindTable = Record<string, unknown>;
const tableOf = (sync: SyncSettings, kind: SyncKind): KindTable => sync[kind] ?? {};

/** Whether `sync` sets a key a preset covers. */
const setsCovered = (sync: SyncSettings): boolean => SYNC_KINDS.some((kind) => Object.entries(tableOf(sync, kind)).some(([key, value]) => value !== undefined && presetCovers(kind, key)));

/** Whether `sync` sets a preset that decides the covered keys itself, as every one but `custom` does. */
const isNamed = (sync: SyncSettings): boolean => sync.preset !== undefined && sync.preset !== "custom";

/** `sync` without the keys a preset covers; a table left with nothing goes too. */
function withoutCovered(sync: SyncSettings): SyncSettings {
  const next: Record<string, unknown> = { ...sync };
  for (const kind of COVERED_KINDS) {
    const separate = Object.fromEntries(Object.entries(tableOf(sync, kind)).filter(([key]) => !presetCovers(kind, key)));
    if (Object.keys(separate).length > 0) next[kind] = separate;
    else delete next[kind];
  }
  return next as SyncSettings;
}

/** A named preset as `custom`: every key it covers written out, one already written beside it winning. */
function asCustom(sync: SyncSettings): SyncSettings {
  const next: Record<string, unknown> = { ...sync, preset: "custom" };
  for (const kind of COVERED_KINDS) next[kind] = { ...presetValues(sync.preset, kind), ...sync[kind] };
  return next as SyncSettings;
}

/** `sync` as tmb reads it and writes it to the file: a covered key beside a named preset, as a hand edit leaves it, makes it `custom`. */
export function settledSync(sync: SyncSettings): SyncSettings {
  return isNamed(sync) && setsCovered(sync) ? asCustom(sync) : sync;
}

/** The preset in force: the one set, else `custom` when a covered kind is off or a filter is not empty, else `all-activity`. */
export function syncPresetOf(sync: SyncSettings | null): SyncPreset {
  if (sync === null) return DEFAULT_SYNC_PRESET;
  const { preset } = settledSync(sync);
  if (preset !== undefined) return preset;
  const narrowed = COVERED_KINDS.some((kind) => {
    const { enabled, filter } = tableOf(sync, kind);
    return enabled === false || (Array.isArray(filter) && filter.length > 0);
  });
  return narrowed ? "custom" : DEFAULT_SYNC_PRESET;
}

/** Whether the Human answered how much comes in: sync is turned on or off, a preset is set, or the issues table is, which the card before the presets always wrote. */
export function syncAnswered(sync: SyncSettings | null): boolean {
  return sync?.enabled !== undefined || sync?.preset !== undefined || sync?.issues !== undefined;
}

/** `start` with every key `given` sets in place of its own, each kind's table key by key. */
function keyByKey(start: SyncSettings, given: SyncSettings): SyncSettings {
  const next: Record<string, unknown> = { ...start };
  for (const key of Object.keys(SYNC_OWN_VALUES) as (keyof typeof SYNC_OWN_VALUES)[]) if (given[key] !== undefined) next[key] = given[key];
  for (const kind of SYNC_KINDS) if (given[kind] !== undefined) next[kind] = { ...tableOf(start, kind), ...given[kind] };
  return next as SyncSettings;
}

/**
 * The `sync` in force for a repo: the workspace's with the repo's `own` over it, key by key. A preset
 * of the repo's own leaves out the workspace's covered keys, which it decides instead. A covered key
 * with no preset makes the repo `custom`, from the values the workspace had. `pull` with no `push`
 * empties the workspace's push, which only `bidirectional` can send.
 */
export function syncOverridden(workspace: SyncSettings | null, own: SyncSettings): SyncSettings {
  const base = settledSync(workspace ?? {});
  const repo = settledSync(own);
  const start = repo.preset !== undefined ? withoutCovered(base) : setsCovered(repo) ? asCustom(base) : base;
  const next = keyByKey(start, repo);
  return repo.issues?.direction === "pull" && repo.issues.push === undefined ? { ...next, issues: { ...next.issues, push: [] } } : next;
}

/**
 * `current` with a caller's change applied. A preset or a kind's table given replaces its own, the
 * others stay. A named preset given drops the covered keys written before. A covered key given under
 * a named preset, or `custom` chosen after one, writes `custom` with every value that was in force,
 * and the change on top, key by key: what the preset held is in no table for the caller to repeat.
 * No change but its own touches `enabled`.
 */
export function changedSync(current: SyncSettings | null, given: SyncSettings): SyncSettings {
  const start: SyncSettings = isNamed(given) ? { ...withoutCovered(current ?? {}), preset: given.preset } : (current ?? {});
  if (!isNamed(start) || !(given.preset === "custom" || setsCovered(given))) return { ...start, ...given };
  const { preset: _, ...keys } = given;
  return keyByKey(asCustom(start), keys);
}
