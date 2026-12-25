import { useSyncExternalStore } from 'react';
import { THEME_SETTINGS, type ThemeSettingName, type ThemeValues } from '../../../theme-settings.ts';

export type Setting<T extends string> = {
  readonly key: string;
  readonly values: readonly T[];
  readonly fallback: T;
  parse(raw: unknown): T;
  stored(): T;
  apply(value: T): void;
  restore(): void;
  set(value: T): void;
  use(): T;
};

/** THEME_SETTINGS typed by name, so that a setting's values follow from its name. */
const CHOICES: { readonly [N in ThemeSettingName]: { readonly values: readonly ThemeValues[N][]; readonly fallback: ThemeValues[N] } } = THEME_SETTINGS;

/**
 * One Theme setting as this page shows it: mirrored on <html> as `data-<name>` and kept in
 * localStorage under `tmb-<name>`, a cache of the project's value that index.html's inline script
 * writes on <html> before first paint when the served page holds none of the project's own. `set` shows and caches a value and saves nothing to the
 * project, which project.ts does. A stored value that is not one of the setting's reads as its default.
 */
export function createSetting<N extends ThemeSettingName>(name: N): Setting<ThemeValues[N]> {
  type T = ThemeValues[N];
  const { values, fallback } = CHOICES[name];
  const attribute = name.replaceAll('_', '-');
  const key = `tmb-${attribute}`;
  /** The value storage could not take (private mode, quota), which this page still shows. */
  let unstored: T | null = null;
  const event = `${key}-change`;
  const parse = (raw: unknown): T => (values.includes(raw as T) ? (raw as T) : fallback);
  const stored = (): T => {
    if (unstored !== null) return unstored;
    try {
      return parse(window.localStorage.getItem(key));
    } catch {
      return fallback;
    }
  };
  const apply = (value: T) => document.documentElement.setAttribute(`data-${attribute}`, value);
  const subscribe = (onChange: () => void) => {
    window.addEventListener(event, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(event, onChange);
      window.removeEventListener('storage', onChange);
    };
  };
  const set = (value: T) => {
    try {
      window.localStorage.setItem(key, value);
      unstored = null;
    } catch {
      unstored = value;
    }
    apply(value);
    window.dispatchEvent(new Event(event));
  };
  return {
    key,
    values,
    fallback,
    parse,
    stored,
    apply,
    restore: () => apply(stored()),
    set,
    use: () => useSyncExternalStore(subscribe, stored, () => fallback),
  };
}

export type Background = ThemeValues['background'];
export type Font = ThemeValues['font'];
export type Docks = ThemeValues['docks'];
export type IdentityShown = ThemeValues['identity'];

export const BACKGROUND = createSetting('background');
export const FONT = createSetting('font');
export const DOCKS = createSetting('docks');
export const IDENTITY = createSetting('identity');
