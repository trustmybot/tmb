import { useSyncExternalStore } from 'react';
import { createSetting } from './settings.ts';

export type ColorMode = 'auto' | 'light' | 'dark';

export const COLOR_MODE = createSetting<ColorMode>('tmb-color-mode', 'color-mode', ['auto', 'light', 'dark'], 'auto');

export function useColorMode(): [ColorMode, (mode: ColorMode) => void] {
  return [COLOR_MODE.use(), COLOR_MODE.set];
}

const DARK_QUERY = '(prefers-color-scheme: dark)';

/** Whether `mode` shows night, `auto` following the system's colour scheme. */
export function isNight(mode: ColorMode = COLOR_MODE.parse(document.documentElement.dataset['colorMode'])): boolean {
  if (mode !== 'auto') return mode === 'dark';
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function subscribeNight(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-mode'] });
  const query = typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null;
  query?.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    query?.removeEventListener('change', onChange);
  };
}

/** Whether the page shows night now, following the colour mode and, under auto, the system. */
export const useNight = (): boolean => useSyncExternalStore(subscribeNight, () => isNight(), () => false);
