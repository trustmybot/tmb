import { useSyncExternalStore } from 'react';

/** The address's parameter that names the chosen repo, which every page keeps. */
export const REPO_PARAM = 'repo';

/** The link to a page, with `params`, a list of pairs where one name takes several values, keeping the repo the address has chosen. */
export function pageHref(path: string, params: Record<string, string> | Array<[string, string]> = {}): string {
  const repo = hashParams().get(REPO_PARAM);
  const named = new URLSearchParams(params);
  if (repo !== null) named.set(REPO_PARAM, repo);
  const query = named.toString();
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

/** Told when replaceHash changes the address, for which the browser fires no hashchange. */
const HASH_REPLACED = 'tmb:hashreplaced';
const HASH_EVENTS = ['hashchange', HASH_REPLACED];

export const subscribeHash = (onChange: () => void) => {
  for (const event of HASH_EVENTS) window.addEventListener(event, onChange);
  return () => {
    for (const event of HASH_EVENTS) window.removeEventListener(event, onChange);
  };
};

/** Moves the address to `href` with no new history entry, as typing does, and tells every reader of it. */
export function replaceHash(href: string): void {
  window.history.replaceState(null, '', href);
  window.dispatchEvent(new Event(HASH_REPLACED));
}

export function useHashParam(key: string): string | null {
  return useSyncExternalStore(subscribeHash, () => hashParams().get(key), () => null);
}
