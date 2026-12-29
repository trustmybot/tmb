import { createContext, type ReactNode } from 'react';
import { Flash } from '../ui/index.ts';

/** What the read round a list has answered so far, and why its next page could not be read; null when nothing failed. */
export const ReadSoFar = createContext<{ data: unknown; failure: Error | null }>({ data: undefined, failure: null });

interface Read<T> {
  data?: T;
  error: Error | null;
  /** Set when only the next page of a list failed: the pages read before it still show. */
  isFetchNextPageError?: boolean;
}

export function Loading<T>({ q, children }: { q: Read<T>; children: (data: T) => ReactNode }) {
  if (q.error && !q.isFetchNextPageError) return <Flash variant="danger">{q.error.message}</Flash>;
  if (q.data === undefined) return <p className="text-fg-muted">Loading…</p>;
  return <ReadSoFar value={{ data: q.data, failure: q.error }}>{children(q.data)}</ReadSoFar>;
}
