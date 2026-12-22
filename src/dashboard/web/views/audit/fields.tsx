import type { ReactNode } from 'react';

/** A JSON key in words: `base_branch` and `baseBranch` both read "base branch". */
export const keyWords = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
    .toLowerCase();

/**
 * A setting's value as the Audit page shows it: a word, number or list as text, an object as its
 * fields, each labelled by its key in words; never raw JSON.
 */
export function ValueFields({ value }: { value: unknown }): ReactNode {
  if (value === null || value === undefined) return '—';
  if (Array.isArray(value)) {
    if (value.every((item) => item === null || typeof item !== 'object')) return value.length === 0 ? 'none' : value.map((item) => String(item)).join(', ');
    return (
      <ul className="space-y-1">
        {value.map((item, i) => (
          <li key={i}>
            <ValueFields value={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return 'none';
    return (
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2">
        {entries.map(([key, field]) => (
          <div key={key} className="contents">
            <dt className="text-fg-muted">{keyWords(key)}</dt>
            <dd>
              <ValueFields value={field} />
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return String(value);
}
