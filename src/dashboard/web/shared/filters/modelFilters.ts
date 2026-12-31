// The filters on a run's model, which Insights and Runs & Gates share: the vendor that served it, family, model,
// model ID and effort, what each offers from the record's read, and the words for what is chosen.
import { CpuIcon, HashIcon, type Icon, OrganizationIcon, StackIcon, ZapIcon } from '@primer/octicons-react';
import { useEffect, useRef } from 'react';
import type { InsightFilterOption, InsightFilterOptions } from '../../api/index.ts';
import { byOptionName, type FacetOption, type FilterChoice, type FilterField, NO_VALUE, valueName } from './facets.ts';
import { queryHref } from './hashQuery.ts';

const noValues = () => [];

/** The read's value for a family or a model the record's list of models does not tell. */
const UNKNOWN_GROUP = 'unknown';
const partName = (value: string) => (value === UNKNOWN_GROUP ? 'Unknown' : value);

/** Names the runs and conversations whose record does not tell who served them. */
const VENDOR_NOT_RECORDED = 'Not recorded';
const NO_MODEL_RECORDED = 'No model recorded';

type ModelFieldKey = 'vendor' | 'family' | 'model' | 'model_id' | 'effort';

export interface ModelField extends FilterField {
  key: ModelFieldKey;
  icon: Icon;
  /** Several of its values, in words: "vendors". */
  plural: string;
  /** What the button says when only runs with no value are chosen, where `noneLabel` does not say of what. */
  noneChosen?: string;
}

/** The Model menu's settings, highest first: a choice in one narrows what the read offers for those after it. */
export const MODEL_FIELDS: readonly ModelField[] = [
  { key: 'vendor', label: 'Vendor', plural: 'vendors', icon: OrganizationIcon, values: noValues, multi: true, noneLabel: VENDOR_NOT_RECORDED, noneChosen: 'Vendor not recorded' },
  { key: 'family', label: 'Family', plural: 'families', icon: StackIcon, values: noValues, multi: true, name: partName, noneLabel: NO_MODEL_RECORDED },
  { key: 'model', label: 'Model', plural: 'models', icon: CpuIcon, values: noValues, multi: true, name: partName, noneLabel: NO_MODEL_RECORDED },
  { key: 'model_id', label: 'Model ID', plural: 'model IDs', icon: HashIcon, values: noValues, multi: true, noneLabel: NO_MODEL_RECORDED },
  { key: 'effort', label: 'Effort', plural: 'efforts', icon: ZapIcon, values: noValues, multi: true, noneLabel: 'No effort' },
];

/** A value of one of the Model menu's settings as the menu names it, null for the runs that have none. */
export const modelValueName = (key: ModelFieldKey, value: string | null): string => valueName(MODEL_FIELDS.find((field) => field.key === key)!, value ?? NO_VALUE);

/** What is chosen in one setting, in words: its one value's name, or how many when several; null when none is. */
function chosenWords(field: ModelField, chosen: readonly string[]): string | null {
  if (chosen.length === 0) return null;
  if (chosen.length > 1) return `${chosen.length} ${field.plural}`;
  if (chosen[0] === NO_VALUE && field.noneChosen) return field.noneChosen;
  return chosen[0] === UNKNOWN_GROUP && field.name ? `Unknown ${field.label.toLowerCase()}` : valueName(field, chosen[0]!);
}

export const settingWords = (field: ModelField, filters: FilterChoice): string => chosenWords(field, filters[field.key] ?? []) ?? `All ${field.plural}`;

/** The Model button's words: each setting's choice, or "All models". */
export const modelSummary = (filters: FilterChoice): string => MODEL_FIELDS.flatMap((f) => chosenWords(f, filters[f.key] ?? []) ?? []).join(' · ') || 'All models';

/** The parameters a read takes for what is chosen in `fields`, each value repeated under its field's key. */
export const fieldParams = (fields: readonly FilterField[], filters: FilterChoice): Array<[string, string]> => fields.flatMap((f) => (filters[f.key] ?? []).map((v): [string, string] => [f.key, v]));

const counted = (count: number, noun: string) => `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;

/** How the "No model recorded" count differs from the plugin's dev dashboard, which left these conversations out. */
export const NO_MODEL_COUNTS_NO_TOKEN_USE = 'Conversations with no token use are counted here.';

/** What "No model recorded" counts: "2 runs and 30 conversations whose record names no model", then that sentence. */
const noModelTitle = ({ runs, conversations }: InsightFilterOption) =>
  `${[...(runs > 0 || conversations === 0 ? [counted(runs, 'run')] : []), ...(conversations > 0 ? [counted(conversations, 'conversation')] : [])].join(' and ')} whose record names no model. ${NO_MODEL_COUNTS_NO_TOKEN_USE}`;

/** A field's options as the menu lists them, by name, from the read's values and how many runs and conversations hold each; only a role is marked as a conversation's, when no run holds it. */
export const optionsOf = (field: FilterField, options: InsightFilterOptions | undefined): Array<FacetOption & { count: number }> =>
  ((options as Record<string, InsightFilterOption[] | undefined> | undefined)?.[field.key] ?? [])
    .map((o) => {
      const value = o.value ?? NO_VALUE;
      return { value, name: valueName(field, value) + (field.key === 'role' && o.conversations > 0 && o.runs === 0 ? ' (conversation)' : ''), count: o.runs + o.conversations, ...(field.noneLabel === NO_MODEL_RECORDED && o.value === null ? { title: noModelTitle(o) } : {}) };
    })
    .sort(byOptionName);

/** The changes that drop each chosen value the read no longer offers because a higher choice excludes it; null when it offers them all. */
export function excludedChanges(filters: FilterChoice, options: InsightFilterOptions): FilterChoice | null {
  const changes = MODEL_FIELDS.flatMap((field) => {
    const chosen = filters[field.key] ?? [];
    const offered = new Set(optionsOf(field, options).map((o) => o.value));
    const kept = chosen.filter((value) => offered.has(value));
    return kept.length === chosen.length ? [] : [[field.key, kept] as const];
  });
  return changes.length === 0 ? null : Object.fromEntries(changes);
}

/** What the Model menu offers for some filters: `isPlaceholderData` while it is still the answer for others. */
export interface ModelOptionsRead {
  data?: InsightFilterOptions | undefined;
  isPlaceholderData: boolean;
}

const dropFromAddress = (changes: FilterChoice) => window.location.replace(queryHref(changes));

/** Drops, from the address when `drop` is left out, each chosen value a higher choice excludes, once the read for these filters has answered. */
export function useDropExcluded(filters: FilterChoice, read: ModelOptionsRead, drop: (changes: FilterChoice) => void = dropFromAddress): void {
  const current = read.isPlaceholderData ? undefined : read.data;
  const latest = useRef(drop);
  latest.current = drop;
  useEffect(() => {
    const changes = current && excludedChanges(filters, current);
    if (changes) latest.current(changes);
  }, [current, filters]);
}
