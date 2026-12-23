// The Insights page's filters: role, and the Model menu's vendor, family, model and effort, each kept
// in the address, the reads taking the same parameters, and which cards cannot apply them.
import { CpuIcon, OrganizationIcon, PersonIcon, StackIcon, ZapIcon } from '@primer/octicons-react';
import type { InsightFilterOption, InsightFilterOptions, SessionsLeftOut } from '../../api/index.ts';
import { byOptionName, type FacetOption, type FilterChoice, type FilterField, NO_VALUE, type QueryChanges, readChoice, valueName } from '../../shared/index.ts';

const noValues = () => [];

/** The read's value for a vendor or family a model's name does not tell. */
const UNKNOWN_GROUP = 'unknown';
const groupName = (value: string) => (value === UNKNOWN_GROUP ? 'Unknown' : value);

export const ROLE_FIELD: FilterField = { key: 'role', label: 'Role', icon: PersonIcon, values: noValues, multi: true, noneLabel: 'No role' };

export interface ModelField extends FilterField {
  /** Several of its values, in words: "vendors". */
  plural: string;
}

/** The Model menu's settings, highest first: a choice in one narrows what the read offers for those after it. */
export const MODEL_FIELDS: readonly ModelField[] = [
  { key: 'vendor', label: 'Vendor', plural: 'vendors', icon: OrganizationIcon, values: noValues, multi: true, name: groupName },
  { key: 'family', label: 'Family', plural: 'families', icon: StackIcon, values: noValues, multi: true, name: groupName },
  { key: 'model', label: 'Model', plural: 'models', icon: CpuIcon, values: noValues, multi: true, noneLabel: 'No model recorded' },
  { key: 'effort', label: 'Effort', plural: 'efforts', icon: ZapIcon, values: noValues, multi: true, noneLabel: 'No effort' },
];

export const FILTER_FIELDS: readonly FilterField[] = [ROLE_FIELD, ...MODEL_FIELDS];

export const NO_FILTERS: FilterChoice = { role: [], vendor: [], family: [], model: [], effort: [] };

/** What is chosen in one setting, in words: its one value's name, or how many when several; null when none is. */
function chosenWords(field: ModelField, chosen: readonly string[]): string | null {
  if (chosen.length === 0) return null;
  if (chosen.length > 1) return `${chosen.length} ${field.plural}`;
  return chosen[0] === UNKNOWN_GROUP && field.name ? `Unknown ${field.label.toLowerCase()}` : valueName(field, chosen[0]!);
}

export const settingWords = (field: ModelField, filters: FilterChoice): string => chosenWords(field, filters[field.key] ?? []) ?? `All ${field.plural}`;

/** The Model button's words: each setting's choice, or "All models". */
export const modelSummary = (filters: FilterChoice): string => MODEL_FIELDS.flatMap((f) => chosenWords(f, filters[f.key] ?? []) ?? []).join(' · ') || 'All models';

/** The address's changes that drop each chosen value the read no longer offers because a higher choice excludes it; null when it offers them all. */
export function excludedChanges(filters: FilterChoice, options: InsightFilterOptions): QueryChanges | null {
  const changes = MODEL_FIELDS.flatMap((field) => {
    const chosen = filters[field.key] ?? [];
    const offered = new Set(optionsOf(field, options).map((o) => o.value));
    const kept = chosen.filter((value) => offered.has(value));
    return kept.length === chosen.length ? [] : [[field.key, kept] as const];
  });
  return changes.length === 0 ? null : Object.fromEntries(changes);
}

/** The filters the address names, each field's values in the order chosen. */
export const filtersOf = (params: URLSearchParams): FilterChoice => readChoice(params, FILTER_FIELDS);

/** The parameters a read takes for the filters, each value repeated under its field's key. */
export const filterParams = (filters: FilterChoice): Array<[string, string]> => FILTER_FIELDS.flatMap((f) => (filters[f.key] ?? []).map((v): [string, string] => [f.key, v]));

export const activeFilterCount = (filters: FilterChoice) => FILTER_FIELDS.reduce((n, f) => n + (filters[f.key]?.length ?? 0), 0);

/** Each value chosen, in words: "Role: worker". */
export const filterWords = (filters: FilterChoice): string[] => FILTER_FIELDS.flatMap((f) => (filters[f.key] ?? []).map((v) => `${f.label}: ${valueName(f, v)}`));

/** The address's changes that clear every filter. */
export const clearFilterChanges = (): Record<string, null> => Object.fromEntries(FILTER_FIELDS.map((f) => [f.key, null]));

/** A field's options as the menu lists them, by name, from the read's values and how many runs and main sessions hold each; only a role is marked as a main session's. */
export const optionsOf = (field: FilterField, options: InsightFilterOptions | undefined): FacetOption[] =>
  ((options as Record<string, InsightFilterOption[] | undefined> | undefined)?.[field.key] ?? [])
    .map((o) => {
      const value = o.value ?? NO_VALUE;
      return { value, name: valueName(field, value) + (field === ROLE_FIELD && o.sessions > 0 ? ' (main session)' : ''), count: o.runs + o.sessions };
    })
    .sort(byOptionName);

/**
 * What a card says when the filters in force do not reach its numbers, decided per read from the
 * rows it reads: a closed task, a check run, a feature branch and an issue name no agent run, and a
 * gate decision may name none.
 */
export const IGNORED_FILTERS = {
  throughput: { note: 'The role, vendor, family, model and effort filters do not apply here: a closed task has no one role, model or effort.', all: true },
  checks: { note: 'The role, vendor, family, model and effort filters do not apply here: a check run names no agent run.', all: true },
  rework: { note: 'The role, vendor, family, model and effort filters do not apply here: a task or a feature branch has no one role, model or effort.', all: true },
  remoteFailures: { note: 'The role, vendor, family, model and effort filters do not apply here: a remote check names no agent run.', all: true },
  rerunTasks: { note: 'The role filter does not apply here: only worker runs are counted.', all: false },
  hostFirstChecks: { note: 'The role filter does not apply here: a task counts by its worker run.', all: false },
  leadTime: { note: 'The role, vendor, family, model and effort filters do not apply here: a feature branch has no one role, model or effort.', all: true },
  waiting: { note: 'The role, vendor, family, model and effort filters do not apply here: what waits on the Human names no agent run.', all: true },
  backlog: { note: 'The role, vendor, family, model and effort filters do not apply here: an issue opened or closed names no agent run.', all: true },
  gateRefusals: { note: 'The role, vendor, family, model and effort filters do not apply here: a gate decision can name no agent run.', all: true },
  summary: { note: 'The role, vendor, family, model and effort filters reach only the two token measures here: a task, a feature branch and what waits on the Human have no one role, model or effort.', all: false },
  checkPassRate: { note: 'The check pass rate ignores the role, vendor, family, model and effort filters: a check run names no agent run.', all: false },
} as const;

const SESSIONS_LEFT_OUT: Record<SessionsLeftOut, string> = {
  repo: "Main sessions are not counted for one repo: a session's own tokens belong to no repo.",
  effort: 'Main sessions are left out while the effort filter is set: a session records no effort.',
};

/** What a token card says when its read left main sessions out; undefined when they are counted. */
export const sessionsLeftOutWords = (reasons: readonly SessionsLeftOut[]): string | undefined => (reasons.length === 0 ? undefined : reasons.map((reason) => SESSIONS_LEFT_OUT[reason]).join(' '));
