import type { Icon } from '@primer/octicons-react';
import type { ComponentType, ReactNode } from 'react';
import type { Row } from '../../api/index.ts';

/** The value a filter takes for rows that hold none, such as an issue in no milestone. */
export const NO_VALUE = '~none';

/** Written in place of a field's default values when every value is wanted. */
export const ANY_VALUE = '~any';

/** A field's icon: Primer's, or one drawn as Primer draws its own. */
export type FieldIcon = Icon | ComponentType<{ size?: number; className?: string; 'aria-hidden'?: 'true' }>;

/** One categorical field a list filters by, read from its rows and kept in the address under `key`. */
export interface FilterField {
  key: string;
  label: string;
  icon: FieldIcon;
  values: (row: Row) => string[];
  /** The menu takes several values. `true`: a row holds several, such as labels, and must hold every one chosen. `'any'`: a row holds one or several, such as its kind or its billings, and any one chosen keeps it. */
  multi?: boolean | 'any';
  name?: (value: string) => string;
  /** Names the choice of every value where "Any" and the label do not read as short plain words, such as "Any link". */
  anyName?: string;
  /** What the list's rows draw for a value, such as its icon, shown beside its name, which says it in words; null for a value with none. */
  mark?: (value: string) => ReactNode;
  /** Offers the rows that hold no value under this name, such as "No milestone". */
  noneLabel?: string;
  /** Whether the field applies to a row, every row when left out. A row it does not apply to is counted under no option, not even `noneLabel`. */
  appliesTo?: (row: Row) => boolean;
  /** The page's read already keeps only the rows that hold a chosen value, so here a choice leaves out only the rows the field does not apply to. */
  filteredByRead?: boolean;
  /** Every value the menu offers, for a field the read filters by: with one chosen the rows hold no other, so the others show no count. */
  offered?: readonly string[];
  /** Set only by a link or the address, such as a stretch of days: no menu offers it, and a chip says and removes it. */
  chipOnly?: boolean;
  /** Whether a row holds a chosen value, where that is not one of its `values`, such as a day in a stretch of days. */
  matches?: (row: Row, value: string) => boolean;
  /** The order its values are listed in; most rows first when left out. */
  order?: readonly string[];
  /** Chosen while the address names none of this field's values. */
  defaults?: readonly string[];
}

/** One number a list filters by: the rows whose number is strictly above the whole number typed, kept in the address under `key` as typed. */
export interface NumberField {
  kind: 'number';
  key: string;
  label: string;
  icon: Icon;
  number: (row: Row) => number | null;
}

/** One field a list's tabs choose by: always exactly one of `order`, whose first is the tab an address that names none opens. */
export interface TabField extends FilterField {
  order: readonly [string, ...string[]];
  /** The tab that holds the rows of all the others, which an address that names several of them opens. */
  all?: string;
}

export type ListField = FilterField | NumberField;

export const isNumberField = (field: ListField): field is NumberField => 'kind' in field;

/** A typed whole number 0 or above in its shortest digits, or null when the text is anything else. */
const wholeNumber = (text: string): string | null => /^0*(\d+)$/.exec(text.trim())?.[1] ?? null;

/** Why a typed number filters nothing, in words, or null when it is empty or a whole number 0 or above. */
export const numberRefusal = (text: string): string | null =>
  text.trim() === '' || wholeNumber(text) !== null ? null : 'Type a whole number, 0 or above. This filter is not applied.';

/** A field's values from a row's own text column: none when it is empty. */
export const textValues = (key: string) => (row: Row) => (row[key] === null || row[key] === undefined || row[key] === '' ? [] : [String(row[key])]);

/** A field's values from a row's list column, such as its labels. */
export const listValues = (key: string) => (row: Row) => (Array.isArray(row[key]) ? (row[key] as unknown[]).map(String) : []);

/** Whether a search's lowercased needle is in any of a row's texts; an empty needle matches every row. */
export const matchesSearch = (needle: string, texts: readonly unknown[]) =>
  !needle ||
  texts
    .map((v) => (v === null || v === undefined ? '' : String(v)))
    .join(' ')
    .toLowerCase()
    .includes(needle);

export type FilterChoice = Record<string, string[]>;

/** Whether two choices in one field are the same, whatever their order. */
export const sameValues = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v) => b.includes(v));

export interface FacetOption {
  value: string;
  name: string;
  /** Left out when the rows read cannot tell. */
  count?: number;
  /** What the count is of, in words, where the name alone does not say it. */
  title?: string;
}

export function valueName(field: ListField, value: string): string {
  if (isNumberField(field)) return `more than ${value}`;
  return value === NO_VALUE ? (field.noneLabel ?? `No ${field.label.toLowerCase()}`) : (field.name?.(value) ?? value);
}

/** The name of the choice that leaves the field unfiltered. */
export const anyName = ({ anyName: own, label }: FilterField): string => own ?? `Any ${label.toLowerCase()}`;

export function chosenValues(params: URLSearchParams, field: ListField): string[] {
  if (isNumberField(field)) {
    const above = wholeNumber(params.get(field.key) ?? '');
    return above === null ? [] : [above];
  }
  const named = params.getAll(field.key).filter((v) => v !== '');
  if (named.includes(ANY_VALUE)) return [];
  return named.length > 0 ? [...new Set(named)] : [...(field.defaults ?? [])];
}

/** The tab the address opens: the first one when it names none of them. */
export function chosenTab(params: URLSearchParams, tabs: TabField): string {
  const inAddress = params.getAll(tabs.key);
  const named = tabs.order.filter((v) => inAddress.includes(v));
  return (named.length > 1 ? tabs.all : undefined) ?? named[0] ?? tabs.order[0];
}

/** Each tab with how many rows it holds under every filter in force. */
export function tabCounts(rows: readonly Row[], fields: readonly ListField[], choice: FilterChoice, tabs: TabField): FacetOption[] {
  const filtered = applyFilters(rows, fields, choice, tabs.key);
  return tabs.order.map((value) => ({ value, name: valueName(tabs, value), count: filtered.filter((row) => tabs.values(row).includes(value)).length }));
}

export const readChoice = (params: URLSearchParams, fields: readonly ListField[]): FilterChoice =>
  Object.fromEntries(fields.map((f) => [f.key, chosenValues(params, f)]));

/** What the address holds for `field` once `values` are chosen: nothing when they are its defaults. */
export function paramValues(field: ListField, values: readonly string[]): string[] {
  if (isNumberField(field)) return [...values];
  const defaults = field.defaults ?? [];
  if (sameValues(values, defaults)) return [];
  return values.length === 0 ? [ANY_VALUE] : [...values];
}

const applies = (field: FilterField, row: Row) => field.appliesTo?.(row) ?? true;

function holds(row: Row, field: ListField, chosen: readonly string[]): boolean {
  if (chosen.length === 0) return true;
  if (isNumberField(field)) {
    const n = field.number(row);
    return n !== null && n > Number(chosen[0]);
  }
  if (!applies(field, row)) return false;
  if (field.filteredByRead) return true;
  if (field.matches) return chosen.some((v) => field.matches!(row, v));
  const values = field.values(row);
  const has = (v: string) => (v === NO_VALUE ? values.length === 0 : values.includes(v));
  return field.multi === true ? chosen.every(has) : chosen.some(has);
}

/** The rows that hold what is chosen in every field, but `except`. */
export const applyFilters = (rows: readonly Row[], fields: readonly ListField[], choice: FilterChoice, except?: string): Row[] =>
  rows.filter((row) => fields.every((f) => f.key === except || holds(row, f, choice[f.key] ?? [])));

const NAMES = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Orders a menu's options by name: A to Z, case ignored, numbers by their value, and the no-value option last. */
export const byOptionName = (a: FacetOption, b: FacetOption) => Number(a.value === NO_VALUE) - Number(b.value === NO_VALUE) || NAMES.compare(a.name, b.name);

/**
 * The values `field` offers: each one any row holds, and any chosen, with how many rows hold it
 * under the other fields' filters.
 */
export function facetOptions(rows: readonly Row[], fields: readonly ListField[], choice: FilterChoice, field: FilterField): FacetOption[] {
  const scoped = applyFilters(rows, fields, choice, field.key);
  const chosen = choice[field.key] ?? [];
  const counts = new Map<string, number | undefined>();
  const note = (row: Row, n: number) => {
    if (!applies(field, row)) return;
    const values = field.values(row);
    for (const v of values.length === 0 && field.noneLabel ? [NO_VALUE] : new Set(values)) counts.set(v, (counts.get(v) ?? 0) + n);
  };
  for (const row of rows) note(row, 0);
  for (const row of scoped) note(row, 1);
  for (const v of chosen) if (!counts.has(v)) counts.set(v, 0);
  for (const v of field.offered ?? []) if (!counts.has(v)) counts.set(v, chosen.length > 0 ? undefined : 0);
  const rank = (v: string) => (v === NO_VALUE ? Number.MAX_SAFE_INTEGER : field.order?.includes(v) ? field.order.indexOf(v) : (field.order?.length ?? 0));
  return [...counts]
    .map(([value, count]) => ({ value, name: valueName(field, value), count }))
    .sort((a, b) => rank(a.value) - rank(b.value) || (field.order ? 0 : (b.count ?? 0) - (a.count ?? 0)) || a.name.localeCompare(b.name));
}

/** The values a dependent filter offers: those of `field` that occur in a row under the other fields' filters, any chosen, and each one `offered`, as the rows read cannot rule it out. */
export const occurringOptions = (rows: readonly Row[], fields: readonly ListField[], choice: FilterChoice, field: FilterField): FacetOption[] =>
  facetOptions(rows, fields, choice, field).filter((o) => (o.count ?? 0) > 0 || (choice[field.key] ?? []).includes(o.value) || field.offered?.includes(o.value));

/** Two filters a reader narrows together, by their keys: they share one button in the filter bar, which opens a wheel picker for each. */
export type FilterPair = readonly [string, string];

export type PairedFields = readonly [FilterField, FilterField];

/** The one or two filters behind a button that opens a wheel picker for each. */
export type WheelFields = readonly [FilterField] | PairedFields;

export interface SharedMark {
  /** The one mark drawn for the pair's two values together, in place of a mark for each. */
  markBoth?: (first: string, second: string) => ReactNode;
}

/** A list header's filters by wheel picker: one, or a pair with the one icon its button shows. */
export type FilterWheels = { keys: readonly [string] } | ({ keys: FilterPair; icon: FieldIcon } & SharedMark);

/** The declared pairs whose two filters are both among `offered`. */
export const pairedFields = (offered: readonly ListField[], pairs: readonly FilterPair[]): readonly PairedFields[] =>
  pairs.flatMap((keys) => {
    const [first, second] = keys.map((key) => offered.find((f): f is FilterField => f.key === key && !isNumberField(f)));
    return first && second ? [[first, second] as const] : [];
  });

export type ChoiceChange = readonly [field: ListField, values: string[]];
