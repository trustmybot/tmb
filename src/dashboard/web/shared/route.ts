import { useSyncExternalStore } from 'react';

/** The address's parameter that names the chosen repo, which every page keeps. */
export const REPO_PARAM = 'repo';

/** The address's parameter that names the selected account, which every page keeps; the reads that follow the account take it under the same name. */
export const ACCOUNT_PARAM = 'account';

/** The header's choices, which a link to another page carries. */
const KEPT_PARAMS = [REPO_PARAM, ACCOUNT_PARAM];

const keptParams = (): Array<[string, string]> => {
  const params = hashParams();
  return KEPT_PARAMS.flatMap((key): Array<[string, string]> => (params.has(key) ? [[key, params.get(key)!]] : []));
};

const hrefOf = (path: string, params: URLSearchParams) => {
  const query = params.toString();
  return `#/${path}${query ? `?${query}` : ''}`;
};

function override(params: URLSearchParams, overrides: ParamOverrides): URLSearchParams {
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null || value === undefined || value === '') params.delete(key);
    else params.set(key, value);
  }
  return params;
}

/** The link to a page, with `params`, a list of pairs where one name takes several values, keeping the repo and the account the address has chosen. */
export function pageHref(path: string, params: Record<string, string> | Array<[string, string]> = {}): string {
  const named = new URLSearchParams(params);
  for (const [key, value] of keptParams()) named.set(key, value);
  return hrefOf(path, named);
}

/** The link to a page opened afresh: of the address it carries only the header's choices, changed by `kept`. */
export const freshHref = (path: string, kept: ParamOverrides = {}): string => hrefOf(path, override(new URLSearchParams(keptParams()), kept));

/** A read's `path` with each of `params` that has a value. */
export function readNaming(path: string, params: ParamOverrides): string {
  const named = override(new URLSearchParams(), params).toString();
  return named === '' ? path : `${path}${path.includes('?') ? '&' : '?'}${named}`;
}

export const go = (path: string) => {
  window.location.hash = pageHref(path);
};

export const currentHash = () => (typeof window === 'undefined' ? '' : window.location.hash);
export const hashParams = () => new URLSearchParams(currentHash().split('?')[1] ?? '');
export const routeQuery = () => hashParams().get('q') ?? '';
export const hashPath = () => currentHash().replace(/^#\/?/, '').split('?')[0]!;

export type ParamOverrides = Record<string, string | null | undefined>;

export const hrefWith = (params: ParamOverrides, path: string = hashPath()): string => hrefOf(path, override(hashParams(), params));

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
