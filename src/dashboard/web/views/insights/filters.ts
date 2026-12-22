// The Insights page's filters: role, model and effort, each a field of the shared filter menus kept
// in the address, the reads taking the same parameters, and which cards cannot apply them.
import { CpuIcon, PersonIcon, ZapIcon } from '@primer/octicons-react';
import type { InsightFilterOption, InsightFilterOptions, SessionsLeftOut } from '../../api/index.ts';
import { byOptionName, type FacetOption, type FilterChoice, type FilterField, NO_VALUE, readChoice, valueName } from '../../shared/index.ts';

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

/** A field's options as the menu lists them, by name, from the read's values and how many runs and main sessions hold each. */
export const optionsOf = (field: FilterField, options: InsightFilterOptions | undefined): FacetOption[] =>
  ((options as Record<string, InsightFilterOption[] | undefined> | undefined)?.[field.key] ?? [])
    .map((o) => {
      const value = o.value ?? NO_VALUE;
      return { value, name: valueName(field, value) + (o.sessions > 0 ? ' (main session)' : ''), count: o.runs + o.sessions };
    })
    .sort(byOptionName);

/**
 * What a card says when the filters in force do not reach its numbers, decided per read from the
 * rows it reads: a closed task, a check run, a feature branch and an issue name no agent run, and a
 * gate decision may name none.
 */
export const IGNORED_FILTERS = {
  throughput: { note: 'The role, model and effort filters do not apply here: a closed task has no one role, model or effort.', all: true },
  checks: { note: 'The role, model and effort filters do not apply here: a check run names no agent run.', all: true },
  rework: { note: 'The role, model and effort filters do not apply here: a task or a feature branch has no one role, model or effort.', all: true },
  leadTime: { note: 'The role, model and effort filters do not apply here: a feature branch has no one role, model or effort.', all: true },
  waiting: { note: 'The role, model and effort filters do not apply here: what waits on the Human names no agent run.', all: true },
  backlog: { note: 'The role, model and effort filters do not apply here: an issue opened or closed names no agent run.', all: true },
  gateRefusals: { note: 'The role, model and effort filters do not apply here: a gate decision can name no agent run.', all: true },
  summary: { note: 'The role, model and effort filters reach only the two token measures here: a task, a feature branch and what waits on the Human have no one role, model or effort.', all: false },
  checkPassRate: { note: 'The check pass rate ignores the role, model and effort filters: a check run names no agent run.', all: false },
} as const;

const SESSIONS_LEFT_OUT: Record<SessionsLeftOut, string> = {
  repo: "Main sessions are not counted for one repo: a session's own tokens belong to no repo.",
  effort: 'Main sessions are left out while the effort filter is set: a session records no effort.',
};

/** What a token card says when its read left main sessions out; undefined when they are counted. */
export const sessionsLeftOutWords = (reasons: readonly SessionsLeftOut[]): string | undefined => (reasons.length === 0 ? undefined : reasons.map((reason) => SESSIONS_LEFT_OUT[reason]).join(' '));
