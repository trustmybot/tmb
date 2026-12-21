import { useSyncExternalStore } from 'react';

/** The address's parameter that names the chosen repo, which every page keeps. */
export const REPO_PARAM = 'repo';

/** The link to a page, with `params`, keeping the repo the address has chosen. */
export function pageHref(path: string, params: Record<string, string> = {}): string {
  const repo = hashParams().get(REPO_PARAM);
  const query = new URLSearchParams(repo === null ? params : { ...params, [REPO_PARAM]: repo }).toString();
  return `#/${path}${query ? `?${query}` : ''}`;
}

export const go = (path: string) => {
  window.location.hash = pageHref(path);
};

export const currentHash = () => (typeof window === 'undefined' ? '' : window.location.hash);
export const hashParams = () => new URLSearchParams(currentHash().split('?')[1] ?? '');
export const routeQuery = () => hashParams().get('q') ?? '';
export const hashPath = () => currentHash().replace(/^#\/?/, '').split('?')[0]!;

export type ParamOverrides = Record<string, string | null | undefined>;

export function hrefWith(params: ParamOverrides, path: string = hashPath()): string {
  const next = hashParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') next.delete(key);
    else next.set(key, value);
  }
  const query = next.toString();
  return `#/${path}${query ? `?${query}` : ''}`;
}

export const subscribeHash = (onChange: () => void) => {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
};

export function useHashParam(key: string): string | null {
  return useSyncExternalStore(subscribeHash, () => hashParams().get(key), () => null);
}
