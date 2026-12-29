import type { Row } from '../../api/index.ts';
import type { TableSort } from '../../shared/index.ts';

export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

// The engine's ISSUE_STATUSES, in its order: the dashboard's web code may not import the engine (a test keeps the two equal).
export const ISSUE_STATUS_ORDER = ['draft', 'backlog', 'todo', 'in_progress', 'in_review', 'done', 'not_planned', 'duplicate'] as const;

// The engine's STARTED, which the web code may not import (a test keeps the two equal).
export const STARTED_CATEGORY = 'started';

export const capitalized = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

export const words = (v: string) => capitalized(v.replace(/_/g, ' '));

/** The status an issue shows: its own, or its state when it has none. */
export const shownStatus = (r: Row) => String(r['status'] || (r['state'] === 'open' ? 'open' : 'closed'));

export const NEWEST_FIRST: TableSort = { key: 'opened_at', desc: true };
