// The project's Theme settings behind the page's: what the project holds wins over what this browser
// kept, a choice shows at once and is saved to the project, and one that is not saved goes back.
import { useSyncExternalStore } from 'react';
import { THEME_SETTING_NAMES, type ThemeSettingName, type ThemeValues } from '../../../theme-settings.ts';
import { COLOR_MODE } from './colorMode.ts';
import { BACKGROUND, DOCKS, FONT, IDENTITY, type Setting } from './settings.ts';

/** How the page reaches the project's Theme settings; main.tsx hands in the API's calls. */
export type ThemeProject = {
  read(): Promise<ThemeValues>;
  save(name: ThemeSettingName, value: string): Promise<void>;
};

/** A choice the project did not take, or a read of its values that failed, and why, in words. */
export type ThemeFailure = { readonly kind: 'save'; readonly name: ThemeSettingName; readonly reason: string } | { readonly kind: 'read'; readonly reason: string };

const SETTINGS: { readonly [N in ThemeSettingName]: Setting<ThemeValues[N]> } = { color_mode: COLOR_MODE, background: BACKGROUND, font: FONT, docks: DOCKS, identity: IDENTITY };

let project: ThemeProject | null = null;
let failure: ThemeFailure | null = null;
const listeners = new Set<() => void>();
/** How many saves of each setting are under way: its newest choice stays on show until the last one ends. */
const saving = new Map<ThemeSettingName, number>();
const isSaving = (name: ThemeSettingName) => (saving.get(name) ?? 0) > 0;
/** One request at a time, so that answers come in the order of the choices. */
let queue: Promise<void> = Promise.resolve();

const shown = () => Object.fromEntries(THEME_SETTING_NAMES.map((name) => [name, SETTINGS[name].stored()])) as ThemeValues;

/** The project's values as last known: those the page was served with, or else this browser's cache of them, until the first read answers. */
let known: ThemeValues = shown();

function setFailure(next: ThemeFailure | null) {
  failure = next;
  for (const listener of listeners) listener();
}

function showKnown<N extends ThemeSettingName>(name: N) {
  if (!isSaving(name)) SETTINGS[name].set(SETTINGS[name].parse(known[name]));
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Reads the project's values and shows them; a read that fails leaves those last known and says why, unless a failed save is already being told. */
async function readProject(from: ThemeProject) {
  try {
    known = await from.read();
  } catch (error) {
    if (failure === null) setFailure({ kind: 'read', reason: reasonOf(error) });
    return;
  }
  if (failure?.kind === 'read') setFailure(null);
  for (const name of THEME_SETTING_NAMES) showKnown(name);
}

/** The project's values the server wrote into the page (index.html's `tmb-theme` block); none when it could not read them. */
function servedValues(): Partial<Record<ThemeSettingName, unknown>> {
  try {
    return JSON.parse(document.getElementById('tmb-theme')?.textContent ?? '') ?? {};
  } catch {
    return {};
  }
}

function restoreSetting<N extends ThemeSettingName>(name: N, served: unknown) {
  const setting = SETTINGS[name];
  const value = setting.parse(served);
  if (value === served) setting.set(value);
  else setting.restore();
}

/** Shows what the page's first paint showed: the project's values it was served with, and this browser's cache for any that is missing. */
export function restoreTheme() {
  const served = servedValues();
  for (const name of THEME_SETTING_NAMES) restoreSetting(name, served[name]);
}

/** Shows the project's values in place of this browser's, and saves each later choice to the project. */
export function connectTheme(to: ThemeProject): Promise<void> {
  project = to;
  known = shown();
  queue = queue.then(() => readProject(to));
  return queue;
}

/** Shows a choice at once and saves it to the project; when the save fails, the page returns to the project's value and says why. */
export function chooseTheme<N extends ThemeSettingName>(name: N, value: ThemeValues[N]) {
  SETTINGS[name].set(value);
  setFailure(null);
  const to = project;
  if (to === null) return;
  saving.set(name, (saving.get(name) ?? 0) + 1);
  queue = queue.then(async () => {
    let reason: string | null = null;
    try {
      await to.save(name, value);
      known = { ...known, [name]: value };
    } catch (error) {
      reason = reasonOf(error);
    }
    saving.set(name, saving.get(name)! - 1);
    // A newer choice of the same setting is on show, and its own save says how it ended.
    if (reason === null || isSaving(name)) return;
    showKnown(name);
    setFailure({ kind: 'save', name, reason });
    await readProject(to);
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Why the page may not show the project's values or the newest choice was not saved, until the next choice. */
export const useThemeFailure = (): ThemeFailure | null => useSyncExternalStore(subscribe, () => failure, () => null);
