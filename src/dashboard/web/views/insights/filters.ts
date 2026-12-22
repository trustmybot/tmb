// The Insights page's filters: role, model and effort, each a field of the shared filter menus kept
// in the address, the reads taking the same parameters, and which cards cannot apply them.
import { CpuIcon, PersonIcon, ZapIcon } from '@primer/octicons-react';
import type { InsightFilterOptions } from '../../api/index.ts';
import { type FacetOption, type FilterChoice, type FilterField, NO_VALUE, readChoice, valueName } from '../../shared/index.ts';

const noValues = () => [];

export const FILTER_FIELDS: readonly FilterField[] = [
  { key: 'role', label: 'Role', icon: PersonIcon, values: noValues, multi: true, noneLabel: 'No role' },
  { key: 'model', label: 'Model', icon: CpuIcon, values: noValues, multi: true, noneLabel: 'No model recorded' },
  { key: 'effort', label: 'Effort', icon: ZapIcon, values: noValues, multi: true, noneLabel: 'No effort recorded' },
];

export const NO_FILTERS: FilterChoice = { role: [], model: [], effort: [] };

/** The filters the address names, each field's values in the order chosen. */
export const filtersOf = (params: URLSearchParams): FilterChoice => readChoice(params, FILTER_FIELDS);

/** The parameters a read takes for the filters, each value repeated under its field's key. */
export const filterParams = (filters: FilterChoice): Array<[string, string]> => FILTER_FIELDS.flatMap((f) => (filters[f.key] ?? []).map((v): [string, string] => [f.key, v]));

export const activeFilterCount = (filters: FilterChoice) => FILTER_FIELDS.reduce((n, f) => n + (filters[f.key]?.length ?? 0), 0);

/** Each value chosen, in words: "Role: worker". */
export const filterWords = (filters: FilterChoice): string[] => FILTER_FIELDS.flatMap((f) => (filters[f.key] ?? []).map((v) => `${f.label}: ${valueName(f, v)}`));

/** The address's changes that clear every filter. */
export const clearFilterChanges = (): Record<string, null> => Object.fromEntries(FILTER_FIELDS.map((f) => [f.key, null]));

/** A field's options as the menu lists them, from the read's values and run counts. */
export const optionsOf = (field: FilterField, options: InsightFilterOptions | undefined): FacetOption[] =>
  (options?.[field.key as keyof InsightFilterOptions] ?? []).map((o) => {
    const value = o.value ?? NO_VALUE;
    return { value, name: valueName(field, value) + (o.mainSession ? ' (main session)' : ''), count: o.runs };
  });

/**
 * What a card says when the filters in force do not reach its numbers, decided per read from the
 * rows it reads: a closed task and a check run name no agent run.
 */
export const IGNORED_FILTERS = {
  throughput: { note: 'The role, model and effort filters do not apply here: a closed task has no one role, model or effort.', all: true },
  checks: { note: 'The role, model and effort filters do not apply here: a check run names no agent run.', all: true },
  checkPassRate: { note: 'The check pass rate ignores the role, model and effort filters: a check run names no agent run.', all: false },
} as const;
