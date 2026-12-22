// The project's Theme settings behind the page's: what the project holds wins over what this browser
// kept, a choice shows at once and is saved to the project, and one that is not saved goes back.
import { useSyncExternalStore } from 'react';
import { THEME_SETTING_NAMES, type ThemeSettingName, type ThemeValues } from '../../../theme-settings.ts';
import { COLOR_MODE } from './colorMode.ts';
import { BACKGROUND, DOCKS, FONT, type Setting } from './settings.ts';

/** How the page reaches the project's Theme settings; main.tsx hands in the API's calls. */
export type ThemeProject = {
  read(): Promise<ThemeValues>;
  save(name: ThemeSettingName, value: string): Promise<void>;
};

/** A choice the project did not take, and why, in words. */
export type ThemeSaveFailure = { readonly name: ThemeSettingName; readonly reason: string };

const SETTINGS: { readonly [N in ThemeSettingName]: Setting<ThemeValues[N]> } = { color_mode: COLOR_MODE, background: BACKGROUND, font: FONT, docks: DOCKS };

let project: ThemeProject | null = null;
let failure: ThemeSaveFailure | null = null;
const listeners = new Set<() => void>();
/** How many saves of each setting are under way: its newest choice stays on show until the last one ends. */
const saving = new Map<ThemeSettingName, number>();
const isSaving = (name: ThemeSettingName) => (saving.get(name) ?? 0) > 0;
/** One request at a time, so that answers come in the order of the choices. */
let queue: Promise<void> = Promise.resolve();

const shown = () => Object.fromEntries(THEME_SETTING_NAMES.map((name) => [name, SETTINGS[name].stored()])) as ThemeValues;

/** The project's values as last known: this browser's cache of them until the first read answers. */
let known: ThemeValues = shown();

function setFailure(next: ThemeSaveFailure | null) {
  failure = next;
  for (const listener of listeners) listener();
}

function showKnown<N extends ThemeSettingName>(name: N) {
  if (!isSaving(name)) SETTINGS[name].set(SETTINGS[name].parse(known[name]));
}

/** Reads the project's values and shows them; a read that fails leaves those last known. */
async function readProject(from: ThemeProject) {
  try {
    known = await from.read();
  } catch {
    return;
  }
  for (const name of THEME_SETTING_NAMES) showKnown(name);
}

export function restoreTheme() {
  for (const name of THEME_SETTING_NAMES) SETTINGS[name].restore();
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
      reason = error instanceof Error ? error.message : String(error);
    }
    saving.set(name, saving.get(name)! - 1);
    // A newer choice of the same setting is on show, and its own save says how it ended.
    if (reason === null || isSaving(name)) return;
    showKnown(name);
    setFailure({ name, reason });
    await readProject(to);
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The newest choice's failure to save, until the next choice. */
export const useThemeSaveFailure = (): ThemeSaveFailure | null => useSyncExternalStore(subscribe, () => failure, () => null);
