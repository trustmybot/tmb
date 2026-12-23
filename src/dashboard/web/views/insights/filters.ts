// The Insights page's filters: role, and the shared Model menu's vendor, family, model and effort, each kept
// in the address, the reads taking the same parameters, and which cards cannot apply them.
import { PersonIcon } from '@primer/octicons-react';
import type { SessionsLeftOut } from '../../api/index.ts';
import { fieldParams, type FilterChoice, type FilterField, MODEL_FIELDS, readChoice, valueName } from '../../shared/index.ts';

export const ROLE_FIELD: FilterField = { key: 'role', label: 'Role', icon: PersonIcon, values: () => [], multi: true, noneLabel: 'No role' };

export const FILTER_FIELDS: readonly FilterField[] = [ROLE_FIELD, ...MODEL_FIELDS];

export const NO_FILTERS: FilterChoice = { role: [], vendor: [], family: [], model: [], effort: [] };

/** The filters the address names, each field's values in the order chosen. */
export const filtersOf = (params: URLSearchParams): FilterChoice => readChoice(params, FILTER_FIELDS);

/** The parameters a read takes for the filters, each value repeated under its field's key. */
export const filterParams = (filters: FilterChoice): Array<[string, string]> => fieldParams(FILTER_FIELDS, filters);

export const activeFilterCount = (filters: FilterChoice) => FILTER_FIELDS.reduce((n, f) => n + (filters[f.key]?.length ?? 0), 0);

/** Each value chosen, in words: "Role: worker". */
export const filterWords = (filters: FilterChoice): string[] => FILTER_FIELDS.flatMap((f) => (filters[f.key] ?? []).map((v) => `${f.label}: ${valueName(f, v)}`));

/** The address's changes that clear every filter. */
export const clearFilterChanges = (): Record<string, null> => Object.fromEntries(FILTER_FIELDS.map((f) => [f.key, null]));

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
