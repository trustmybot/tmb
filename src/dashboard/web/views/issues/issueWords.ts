import type { Row } from '../../api/index.ts';

export const PRIORITIES = ['urgent', 'high', 'medium', 'low'] as const;

// The engine's STARTED, which the web code may not import (a test keeps the two equal).
export const STARTED_CATEGORY = 'started';

export const capitalized = (v: string) => v.charAt(0).toUpperCase() + v.slice(1);

export const words = (v: string) => capitalized(v.replace(/_/g, ' '));

/** The status an issue shows: its own, or its state when it has none. */
export const shownStatus = (r: Row) => String(r['status'] || (r['state'] === 'open' ? 'open' : 'closed'));
