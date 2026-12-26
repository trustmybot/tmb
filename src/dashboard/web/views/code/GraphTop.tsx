import type { ReactNode } from 'react';
import { GraphSearch } from './GraphSearch.tsx';

/** The line every level and the folders start with: where the person is, and the search. */
export function GraphTop({ repo, children }: { repo: string | null; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {children}
      <GraphSearch repo={repo} />
    </div>
  );
}
