import type { ReactNode } from 'react';
import { GraphSearch } from './GraphSearch.tsx';

/** The line every level and the folders start with: where the person is, and the search, the graph's own when none is given. */
export function GraphTop({ repo, search, children }: { repo: string | null; search?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {children}
      {search ?? <GraphSearch repo={repo} />}
    </div>
  );
}
