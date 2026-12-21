import type { TableSort } from '../DataTable.tsx';
import { hashParams, hashPath } from '../route.ts';

/** A parameter's new values: several, one, or null to drop it from the address. */
export type QueryChanges = Record<string, readonly string[] | string | null>;

export const SORT_PARAM = 'sort';
export const ORDER_PARAM = 'order';

/** The link to this page's address with `changes` made, keeping every other parameter. */
export function queryHref(changes: QueryChanges, path: string = hashPath()): string {
  const next = hashParams();
  for (const [key, value] of Object.entries(changes)) {
    next.delete(key);
    for (const v of value === null ? [] : typeof value === 'string' ? [value] : value) if (v !== '') next.append(key, v);
  }
  const query = next.toString();
  return `#/${path}${query ? `?${query}` : ''}`;
}

export function goQuery(changes: QueryChanges): void {
  window.location.hash = queryHref(changes);
}

export function readSort(params: URLSearchParams, fallback: TableSort): TableSort {
  const key = params.get(SORT_PARAM);
  if (!key) return fallback;
  const order = params.get(ORDER_PARAM);
  return { key, desc: order === null ? fallback.desc : order !== 'asc' };
}

/** The address's changes for `sort`; none, or the fallback itself, leaves the address without one. */
export function sortChanges(sort: TableSort | null, fallback: TableSort): QueryChanges {
  if (!sort || (sort.key === fallback.key && sort.desc === fallback.desc)) return { [SORT_PARAM]: null, [ORDER_PARAM]: null };
  return { [SORT_PARAM]: sort.key, [ORDER_PARAM]: sort.desc ? 'desc' : 'asc' };
}
