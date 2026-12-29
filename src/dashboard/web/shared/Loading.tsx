import { createContext, type ReactNode } from 'react';
import { Flash } from '../ui/index.ts';

/** What the read round a list has answered so far, and why its next page could not be read; null when nothing failed. */
export const ReadSoFar = createContext<{ data: unknown; failure: Error | null }>({ data: undefined, failure: null });

interface Read<T> {
  data?: T;
  error: Error | null;
  isFetching?: boolean;
  /** Only a list read page by page has it: whether its next page is what failed. */
  isFetchNextPageError?: boolean;
}

export function Loading<T>({ q, children }: { q: Read<T>; children: (data: T) => ReactNode }) {
  const isPaged = q.isFetchNextPageError !== undefined;
  const failure = q.error && !q.isFetchNextPageError && <Flash variant="danger">{q.error.message}</Flash>;
  if (failure && (!isPaged || q.data === undefined)) return failure;
  if (q.data === undefined) return <p className="text-fg-muted">Loading…</p>;
  // The next page's failure stands at the list's end, and stays the read's error until a refresh answers.
  return (
    <ReadSoFar value={{ data: q.data, failure: q.error }}>
      {!q.isFetching && failure}
      {children(q.data)}
    </ReadSoFar>
  );
}
