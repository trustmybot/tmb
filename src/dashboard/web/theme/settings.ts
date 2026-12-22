import { useSyncExternalStore } from 'react';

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

/**
 * A theme choice kept in localStorage under `key` and mirrored on <html> as `data-<attribute>`,
 * where index.html's inline script also writes it before first paint. A stored value that is not
 * one of `values` reads as `fallback`.
 */
export function createSetting<T extends string>(key: string, attribute: string, values: readonly T[], fallback: T): Setting<T> {
  const event = `${key}-change`;
  const parse = (raw: unknown): T => (values.includes(raw as T) ? (raw as T) : fallback);
  const stored = (): T => {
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
    } catch {
      // Storage can be unavailable (private mode, quota); the choice still applies for this page.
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

export type Background = 'static' | 'rain' | 'aurora' | 'stars';
export type Font = 'jetbrains-mono' | 'geist' | 'system';
/** Whether the floating docks hide while not in use, or stay shown. */
export type Docks = 'hide' | 'shown';

export const BACKGROUND = createSetting<Background>('tmb-background', 'background', ['static', 'rain', 'aurora', 'stars'], 'static');
export const FONT = createSetting<Font>('tmb-font', 'font', ['jetbrains-mono', 'geist', 'system'], 'jetbrains-mono');
export const DOCKS = createSetting<Docks>('tmb-docks', 'docks', ['hide', 'shown'], 'hide');
