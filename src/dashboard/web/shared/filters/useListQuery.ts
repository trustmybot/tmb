import { useMemo, useState } from 'react';
import { syncSearch, typedSearch, type SearchState, useListParams } from '../list/index.ts';
import { type ChoiceChange, chosenTab, chosenValues, type FilterChoice, type ListField, type NumberField, paramValues, readChoice, type TabField } from './facets.ts';
import type { TableSort } from '../DataTable.tsx';
import { replaceHash } from '../route.ts';
import { goQuery, queryHref, readSort, sortChanges, type QueryChanges } from './hashQuery.ts';

/** A list page's search, filters and sort, kept in its address so a link or a reload restores them. */
export interface ListQuery {
  /** The fields the filter bar offers. */
  fields: readonly ListField[];
  /** Every field that narrows the rows: the filter bar's, and the tabs' when the list has tabs. */
  narrowing: readonly ListField[];
  /** What is chosen in each of `narrowing`. */
  choice: FilterChoice;
  search: string;
  needle: string;
  setSearch: (value: string) => void;
  setValues: (field: ListField, values: string[]) => void;
  /** Sets several fields' values in one change of the address. */
  setChoices: (changes: readonly ChoiceChange[]) => void;
  /** A number field's text as typed, which the address holds even when it is refused. */
  typed: (field: NumberField) => string;
  setTyped: (field: NumberField, text: string) => void;
  clearChanges: QueryChanges;
  clear: () => void;
  active: boolean;
  sort: TableSort;
  setSort: (next: TableSort | null) => void;
}

/** `tabs` is the field the list's tabs choose by; it is no filter, so it has no menu or chip and Clear filters keeps it. */
export function useListQuery(fields: readonly ListField[], defaultSort: TableSort, tabs?: TabField): ListQuery {
  const params = useListParams();
  const hashQ = params.get('q') ?? '';
  const [searchState, setSearchState] = useState<SearchState>(() => ({ text: hashQ, synced: hashQ }));
  const synced = syncSearch(searchState, hashQ);
  if (synced !== searchState) setSearchState(synced);
  const narrowing = useMemo(() => (tabs ? [tabs, ...fields] : fields), [tabs, fields]);
  const choice = useMemo(() => ({ ...readChoice(params, fields), ...(tabs && { [tabs.key]: [chosenTab(params, tabs)] }) }), [params, fields, tabs]);
  const needle = synced.text.trim().toLowerCase();
  const setChoices = (changes: readonly ChoiceChange[]) => goQuery(Object.fromEntries(changes.map(([field, values]) => [field.key, paramValues(field, values)])));
  const clearChanges: QueryChanges = { q: null, ...Object.fromEntries(fields.map((f) => [f.key, paramValues(f, [])])) };
  return {
    fields,
    narrowing,
    choice,
    search: synced.text,
    needle,
    setSearch: (value) => {
      setSearchState(typedSearch(value));
      replaceHash(queryHref({ q: value.trim() || null }));
    },
    setValues: (field, values) => setChoices([[field, values]]),
    setChoices,
    typed: (field) => params.get(field.key) ?? '',
    setTyped: (field, text) => {
      replaceHash(queryHref({ [field.key]: text.trim() === '' ? null : text }));
    },
    clearChanges,
    clear: () => goQuery(clearChanges),
    active: needle !== '' || fields.some((f) => chosenValues(params, f).length > 0),
    sort: readSort(params, defaultSort),
    setSort: (next) => goQuery(sortChanges(next, defaultSort)),
  };
}
