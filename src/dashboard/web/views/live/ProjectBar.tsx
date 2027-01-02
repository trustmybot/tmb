import { CheckIcon, PersonIcon, SearchIcon } from '@primer/octicons-react';
import { Button } from '../../ui/index.ts';
import { SEARCH_MAX, showOnlyNeedsYou, useIsOnlyNeedsYou, useTypedSearch } from './projectChoice.ts';

const SEARCH_LABEL = 'Find a goal, a result, a blocker or a decision';
const NEEDS_YOU_LABEL = 'Needs you';

/** The search over every project's work, and the button that leaves only what waits for the user; `needsYou` is how much that is, null until a read says. */
export function ProjectBar({ needsYou }: { needsYou: number | null }) {
  const { typed, type } = useTypedSearch();
  const isOnlyNeedsYou = useIsOnlyNeedsYou();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2.5" data-tour="live-find">
      <div role="search" className="tmb-search-slot tmb-live-search">
        <label className="tmb-search">
          <SearchIcon size={16} aria-hidden="true" className="shrink-0" />
          <input
            type="search"
            aria-label={SEARCH_LABEL}
            title={SEARCH_LABEL}
            placeholder={SEARCH_LABEL}
            maxLength={SEARCH_MAX}
            value={typed}
            onChange={(e) => type(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && type('')}
          />
        </label>
      </div>
      <Button
        className="h-(--tmb-ctl-h)"
        variant={isOnlyNeedsYou ? 'primary' : 'default'}
        leadingVisual={isOnlyNeedsYou ? CheckIcon : PersonIcon}
        aria-pressed={isOnlyNeedsYou}
        onClick={() => showOnlyNeedsYou(!isOnlyNeedsYou)}
      >
        {needsYou === null ? NEEDS_YOU_LABEL : `${NEEDS_YOU_LABEL} (${needsYou})`}
      </Button>
    </div>
  );
}
