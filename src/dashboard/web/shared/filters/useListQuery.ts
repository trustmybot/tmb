import { useMemo, useReducer, useState } from 'react';
import { syncSearch, typedSearch, type SearchState, useListParams } from '../list/index.ts';
import { chosenValues, type FilterChoice, type ListField, type NumberField, paramValues, readChoice } from './facets.ts';
import type { TableSort } from '../DataTable.tsx';
import { goQuery, queryHref, readSort, sortChanges, type QueryChanges } from './hashQuery.ts';

/** A list page's search, filters and sort, kept in its address so a link or a reload restores them. */
export interface ListQuery {
  fields: readonly ListField[];
  choice: FilterChoice;
  search: string;
  needle: string;
  setSearch: (value: string) => void;
  setValues: (field: ListField, values: string[]) => void;
  /** A number field's text as typed, which the address holds even when it is refused. */
  typed: (field: NumberField) => string;
  setTyped: (field: NumberField, text: string) => void;
  clearChanges: QueryChanges;
  clear: () => void;
  active: boolean;
  sort: TableSort;
  setSort: (next: TableSort | null) => void;
}

export function useListQuery(fields: readonly ListField[], defaultSort: TableSort): ListQuery {
  const params = useListParams();
  // replaceState fires no hashchange, so typing renders the list again itself.
  const [, readAddress] = useReducer((n: number) => n + 1, 0);
  const hashQ = params.get('q') ?? '';
  const [searchState, setSearchState] = useState<SearchState>(() => ({ text: hashQ, synced: hashQ }));
  const synced = syncSearch(searchState, hashQ);
  if (synced !== searchState) setSearchState(synced);
  const choice = useMemo(() => readChoice(params, fields), [params, fields]);
  const needle = synced.text.trim().toLowerCase();
  const clearChanges: QueryChanges = { q: null, ...Object.fromEntries(fields.map((f) => [f.key, paramValues(f, [])])) };
  return {
    fields,
    choice,
    search: synced.text,
    needle,
    setSearch: (value) => {
      setSearchState(typedSearch(value));
      window.history.replaceState(null, '', queryHref({ q: value.trim() || null }));
    },
    setValues: (field, values) => goQuery({ [field.key]: paramValues(field, values) }),
    typed: (field) => params.get(field.key) ?? '',
    setTyped: (field, text) => {
      window.history.replaceState(null, '', queryHref({ [field.key]: text.trim() === '' ? null : text }));
      readAddress();
    },
    clearChanges,
    clear: () => goQuery(clearChanges),
    active: needle !== '' || fields.some((f) => chosenValues(params, f).length > 0),
    sort: readSort(params, defaultSort),
    setSort: (next) => goQuery(sortChanges(next, defaultSort)),
  };
}
