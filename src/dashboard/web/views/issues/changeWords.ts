// A field of an issue and a value of it, in words.
import type { PendingValue } from '../../api/index.ts';
import { capitalized, words } from './issueColumns.tsx';

/** The field a state goes under with its status is named by the sidebar's word for both. */
export const fieldName = (field: string): string => (field === 'state' ? 'Status' : capitalized(field));

/** A value as the items it holds, each in words; none for no value. */
export function itemsOf(field: string, value: PendingValue | undefined): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'object') return [value.state, value.status].flatMap((part) => (part ? [words(part)] : []));
  return [field === 'priority' ? capitalized(value) : value];
}

export const valueWords = (field: string, value: PendingValue | undefined): string => itemsOf(field, value).join(', ') || 'None';
