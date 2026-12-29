// The Insights page's filters: role, the shared Model menu's vendor, family, model, model ID and effort, billing, and intent, each kept
// in the address, the reads taking the same parameters, and which cards cannot apply them.
import { PersonIcon } from '@primer/octicons-react';
import type { Intent, SessionsLeftOut } from '../../api/index.ts';
import { BILLING_FIELD, fieldParams, type FilterChoice, type FilterField, intentField, MODEL_FIELDS, readChoice, valueName } from '../../shared/index.ts';

export const ROLE_FIELD: FilterField = { key: 'role', label: 'Role', icon: PersonIcon, values: () => [], multi: true, noneLabel: 'No role' };

export const FILTER_FIELDS: readonly FilterField[] = [ROLE_FIELD, ...MODEL_FIELDS, BILLING_FIELD, intentField()];

/** The same, the Intent filter naming `intents`. */
export const filterFields = (intents: readonly Intent[] = []): readonly FilterField[] => FILTER_FIELDS.map((f) => (f.key === 'intent' ? intentField(intents) : f));

export const NO_FILTERS: FilterChoice = { role: [], vendor: [], family: [], model: [], model_id: [], effort: [], billing: [], intent: [] };

/** The filters the address names, each field's values in the order chosen. */
export const filtersOf = (params: URLSearchParams): FilterChoice => readChoice(params, FILTER_FIELDS);

/** The parameters a read takes for the filters, each value repeated under its field's key. */
export const filterParams = (filters: FilterChoice): Array<[string, string]> => fieldParams(FILTER_FIELDS, filters);

const INTENT_FIELDS = FILTER_FIELDS.filter((f) => f.key === 'intent');

/** The parameters of the Intent filter alone, for a page that takes no other of these filters. */
export const intentParams = (filters: FilterChoice): Array<[string, string]> => fieldParams(INTENT_FIELDS, filters);

/** The filters every card applies: the intent, as every row Insights counts belongs to an issue or to none. */
export const intentOnly = (filters: FilterChoice): FilterChoice => ({ ...NO_FILTERS, intent: filters['intent'] ?? [] });

export const activeFilterCount = (filters: FilterChoice) => FILTER_FIELDS.reduce((n, f) => n + (filters[f.key]?.length ?? 0), 0);

/** Whether a filter other than the intent is set, which not every card can apply. */
export const filtersBeyondIntent = (filters: FilterChoice): boolean => activeFilterCount(filters) > activeFilterCount(intentOnly(filters));

/** Each value chosen, in words: "Role: worker"; an intent by its title among `intents`. */
export const filterWords = (filters: FilterChoice, intents?: readonly Intent[]): string[] => filterFields(intents).flatMap((f) => (filters[f.key] ?? []).map((v) => `${f.label}: ${valueName(f, v)}`));

/** The address's changes that clear every filter. */
export const clearFilterChanges = (): Record<string, null> => Object.fromEntries(FILTER_FIELDS.map((f) => [f.key, null]));

/**
 * What a card says when the filters in force, other than the intent, which reaches every card, do not reach its numbers, decided per read from the
 * rows it reads: a closed task, a check run, a pull request and an issue name no agent run, and a
 * gate decision may name none.
 */
export const IGNORED_FILTERS = {
  throughput: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: a closed task has no one role, model, effort or billing.', all: true },
  checks: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: a check run names no agent run.', all: true },
  rework: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: a task or a pull request has no one role, model, effort or billing.', all: true },
  remoteFailures: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: a remote check names no agent run.', all: true },
  rerunTasks: { note: 'The role filter does not apply here: only worker runs are counted.', all: false },
  hostFirstChecks: { note: 'The role filter does not apply here: a task counts by its worker run.', all: false },
  leadTime: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: a pull request has no one role, model, effort or billing.', all: true },
  waiting: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: what waits on the user names no agent run.', all: true },
  backlog: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: an issue opened or closed names no agent run.', all: true },
  gateRefusals: { note: 'The role, vendor, family, model, model ID, effort and billing filters do not apply here: a gate decision can name no agent run.', all: true },
  summary: { note: 'The role, vendor, family, model, model ID, effort and billing filters reach only the two token measures here: a task, a pull request and what waits on the user have no one role, model, effort or billing.', all: false },
  checkPassRate: { note: 'The check pass rate ignores the role, vendor, family, model, model ID, effort and billing filters: a check run names no agent run.', all: false },
  compare: { note: 'Closed tasks and the check pass rate ignore the role, vendor, family, model, model ID, effort and billing filters: a closed task or a check run has no one role, model, effort or billing.', all: false },
} as const;

const SESSIONS_LEFT_OUT: Record<SessionsLeftOut, string> = {
  repo: "Main sessions are not counted for one repo: a session's own tokens belong to no repo.",
  effort: 'Main sessions are left out while the effort filter is set: a session records no effort.',
  intent: 'Main sessions are left out while an intent is chosen: a session records no issue.',
};

/** What a token card says when its read left main sessions out; undefined when they are counted. */
export const sessionsLeftOutWords = (reasons: readonly SessionsLeftOut[]): string | undefined => (reasons.length === 0 ? undefined : reasons.map((reason) => SESSIONS_LEFT_OUT[reason]).join(' '));
