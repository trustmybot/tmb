// The filter by intent every list and Insights share: the top-level parent issue of the issue a row belongs to.
import { GoalIcon } from '@primer/octicons-react';
import type { Intent, Row } from '../../api/index.ts';
import type { FilterField } from './facets.ts';

export const NO_INTENT = 'No intent';

/** An intent by its title, a closed one marked with the word. */
export const intentName = ({ title, state }: Intent): string => (state === 'closed' ? `${title} (Closed)` : title);

const intentsOf = (row: Row) => (Array.isArray(row['intents']) ? (row['intents'] as Intent[]) : []);

/** The intents the rows belong to, for the filter to name. */
export const intentsIn = (rows: readonly Row[]): Intent[] => rows.flatMap(intentsOf);

/** The Intent filter, which names `intents`: a row can belong to several, and any one chosen keeps it. */
export function intentField(intents: readonly Intent[] = []): FilterField {
  const names = new Map(intents.map((intent) => [intent.id, intentName(intent)]));
  return { key: 'intent', label: 'Intent', icon: GoalIcon, values: (row) => intentsOf(row).map(({ id }) => id), multi: 'any', name: (id) => names.get(id) ?? id, noneLabel: NO_INTENT };
}
