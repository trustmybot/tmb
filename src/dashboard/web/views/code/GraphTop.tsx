import type { ReactNode } from 'react';
import { GraphSearch } from './GraphSearch.tsx';

/** The line every level and the folders start with: where the person is, then what `action` offers there, and the search, the graph's own when none is given. */
export function GraphTop({ repo, action, search, children }: { repo: string | null; action?: ReactNode; search?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {children}
      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
        {action}
        {search ?? <GraphSearch repo={repo} />}
      </div>
    </div>
  );
}
