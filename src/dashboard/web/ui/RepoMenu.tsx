// The header's Repo menu: one glass control of the Theme button's height that names the chosen repo
// in words, and opens a wheel picker of "All repos" and each repo.
import { RepoIcon } from '@primer/octicons-react';
import { HoverHighlight } from './HoverHighlight.tsx';
import { MenuArrow } from './MenuArrow.tsx';
import { WheelMenu } from './WheelMenu.tsx';

export const ALL_REPOS = 'All repos';

const ALL = '';

export function RepoMenu({ repos, chosen, onChoose }: { repos: readonly string[]; chosen: string | null; onChoose: (repo: string | null) => void }) {
  return (
    <WheelMenu
      label="Repo"
      options={[{ value: ALL, name: ALL_REPOS }, ...repos.map((repo) => ({ value: repo, name: repo }))]}
      chosen={{ value: chosen ?? ALL, name: chosen ?? ALL_REPOS }}
      onChoose={(repo) => onChoose(repo === ALL ? null : repo)}
      shrinks
      attributes={{ 'data-repo-menu': '' }}
      trigger={({ open, ...control }) => (
        <button
          {...control}
          type="button"
          data-hover-highlight-host=""
          className="tmb-control flex h-(--tmb-ctl-h) max-w-[min(14rem,100%)] items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) aria-expanded:border-(--tmb-line-strong)"
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <RepoIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
          <span className="sr-only">Repo: </span>
          <span className="min-w-0 truncate" data-repo-chosen="">{chosen ?? ALL_REPOS}</span>
          <MenuArrow open={open} />
          <HoverHighlight />
        </button>
      )}
    />
  );
}
