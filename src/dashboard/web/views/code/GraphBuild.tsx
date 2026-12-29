// Code graph builds on the page: the buttons that start them, each build's state as an icon and a
// word, and what a repo's page says in place of a graph it cannot show.
import { KebabHorizontalIcon, PlayIcon, SyncIcon } from '@primer/octicons-react';
import { createContext, type KeyboardEvent, type ReactNode, useContext, useEffect, useId, useRef, useState } from 'react';
import { type ActiveBuild, ApiError, buildActive, type GraphBuild, useGraphBuild } from '../../api/index.ts';
import { Badge, Loading } from '../../shared/index.ts';
import { Button, buttonClass, HoverHighlight, RelativeTime } from '../../ui/index.ts';
import { RebuildBadge } from './RebuildBadge.tsx';

/**
 * The labels of the buttons that start a build: Index for a repo with no graph, Re-index for one
 * with a graph, which reuses the files already parsed, Rebuild from scratch, which parses every file
 * again and sits only in the small menu beside Re-index, and Index all repos.
 */
export const INDEX_LABEL = 'Index';
export const REINDEX_LABEL = 'Re-index';
export const REBUILD_LABEL = 'Rebuild from scratch';
export const INDEX_ALL_LABEL = 'Index all repos';
export const RETRY_LABEL = 'Retry';
const MENU_LABEL = 'More index options';

/** What the builds' or the updates' answer holds of `repo`; null names the only repo, which a workspace of one repo gives by its name. */
export const ofRepo = <T extends { repo: string | null }>(rows: readonly T[] | undefined, repo: string | null) => (repo === null && rows?.length === 1 ? rows[0] : rows?.find((row) => row.repo === repo));

/**
 * A button that starts a build: of `repo`, of every repo with `all`. Disabled while that build is
 * queued or running, or while the request is on its way; a refused request says why in words.
 */
export function BuildButton({
  repo,
  all = false,
  rebuild = false,
  label,
  busy,
  size = 'small',
}: {
  repo: string | null;
  all?: boolean;
  rebuild?: boolean;
  label: string;
  busy: boolean;
  size?: 'small' | 'medium';
}) {
  const build = useGraphBuild();
  const refused = build.error instanceof Error ? build.error.message : null;
  return (
    <span className="relative z-10 inline-flex flex-wrap items-center gap-2">
      <Button
        size={size}
        variant={all ? 'primary' : 'default'}
        leadingVisual={rebuild ? SyncIcon : PlayIcon}
        disabled={busy || build.isPending}
        data-tour={all ? undefined : 'index'}
        data-build-button={all ? '*' : (repo ?? '.')}
        onClick={() => build.mutate(all ? { all: true } : { ...(repo === null ? {} : { repo }), ...(rebuild ? { rebuild: true } : {}) })}
      >
        {label}
      </Button>
      {refused !== null && (
        <span role="alert" className="text-xs text-fg">
          Not started: {refused}
        </span>
      )}
    </span>
  );
}

const MENU_ITEM =
  'flex w-full items-center gap-2 rounded-inner px-2.5 py-1.5 text-left text-[0.8125rem] whitespace-nowrap text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal) disabled:cursor-not-allowed disabled:opacity-50';

/** The small menu beside Re-index: its one item rebuilds `repo`'s graph from scratch. */
export function IndexMenu({ repo, busy }: { repo: string | null; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const build = useGraphBuild();
  const disabled = busy || build.isPending;
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const closeOutside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') setOpen(false);
  };
  return (
    <span ref={root} className="relative z-10 inline-flex" data-index-menu={repo ?? '.'}>
      <button ref={trigger} type="button" data-hover-highlight-host="" className={buttonClass('default', 'small')} aria-label={MENU_LABEL} aria-haspopup="menu" aria-expanded={open} aria-controls={id} disabled={disabled} onClick={() => setOpen(!open)}>
        <KebabHorizontalIcon size={16} aria-hidden="true" />
        <HoverHighlight />
      </button>
      <div id={id} role="menu" data-hover-highlight-host="rows" aria-label={MENU_LABEL} hidden={!open} onKeyDown={onMenuKey} className="absolute top-full right-0 z-50 mt-1.5 rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) p-1 shadow-(--shadow-floating-small)">
        <button
          type="button"
          role="menuitem"
          data-hover-highlight-row=""
          tabIndex={-1}
          className={MENU_ITEM}
          disabled={disabled}
          onClick={() => {
            close();
            build.mutate({ ...(repo === null ? {} : { repo }), rebuild: true });
          }}
        >
          <SyncIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
          <span>{REBUILD_LABEL}</span>
        </button>
        {open && <HoverHighlight />}
      </div>
    </span>
  );
}

/** A build's state as an icon and a word: queued, running with its hours and minutes, done, or failed. */
export function BuildState({ build }: { build: GraphBuild | undefined }) {
  if (build === undefined || build.state === 'idle') return null;
  if (build.state === 'running') return <RebuildBadge since={build.since} />;
  if (build.state === 'queued') return <span data-build-state="queued"><Badge value="pending">queued</Badge></span>;
  if (build.state === 'succeeded') {
    return (
      <span data-build-state="done" className="inline-flex items-center gap-2 text-xs text-fg-muted">
        <Badge value="done" />
        <span>
          built <RelativeTime value={build.endedAt} />
        </span>
      </span>
    );
  }
  return <span data-build-state="failed"><Badge value="failed" /></span>;
}

/** A failed build: the word, the reason the build printed, and a button that runs it again. */
export function BuildFailure({ build, repo }: { build: Extract<GraphBuild, { state: 'failed' }>; repo: string | null }) {
  return (
    <div data-build-failure="" className="tmb-card flex flex-col gap-3 px-4 py-3 text-sm text-fg">
      <div className="flex flex-wrap items-center gap-3">
        <BuildState build={build} />
        <span>
          The code graph index failed <RelativeTime value={build.endedAt} />. Its last output:
        </span>
      </div>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-inner bg-(--tmb-field) px-3 py-2 font-mono text-xs">{build.reason}</pre>
      <div>
        <BuildButton repo={repo} label={RETRY_LABEL} busy={false} />
      </div>
    </div>
  );
}

/** Why a graph read has no graph to show, as its failed answer's `error` names it. */
export type GraphProblem = 'not_indexed' | 'no_commit' | 'unreadable' | 'building';

const PROBLEMS: readonly GraphProblem[] = ['not_indexed', 'no_commit', 'unreadable', 'building'];

/** The problem a failed graph read names; null for any other failure, which shows as it is. */
export function problemOf(error: Error | null): GraphProblem | null {
  if (!(error instanceof ApiError)) return null;
  const code = error.body['error'];
  return PROBLEMS.find((p) => p === code) ?? null;
}

/** The build a read with no graph to answer from waits for, as its failed answer holds it. */
const awaitedBuild = (error: Error | null) => (error instanceof ApiError ? (error.body['build'] as ActiveBuild | undefined) : undefined);

/** What each problem means, in words. */
export const PROBLEM_TEXT: Record<GraphProblem, string> = {
  not_indexed: 'This repo has no code graph yet.',
  no_commit: 'This repo has no commit on its base branch yet, so there is no code to index. Its first commit makes it indexable.',
  unreadable: 'The code graph file of this repo cannot be read.',
  building: 'The code graph of this repo is being built.',
};

/**
 * In place of a graph a repo's page cannot show: the reason in words and, unless there is nothing
 * to build or a build runs, a button that builds it. A failed build shows its own reason above.
 */
export function GraphProblemPanel({ problem, detail, repo, build }: { problem: GraphProblem; detail: string; repo: string | null; build: GraphBuild | undefined }) {
  const busy = buildActive(build);
  return (
    <div data-graph-problem={problem} className="tmb-card flex flex-col items-start gap-3 px-5 py-4 text-sm text-fg">
      <p>{PROBLEM_TEXT[problem]}</p>
      {problem === 'unreadable' && <p className="text-xs text-fg-muted">{detail}</p>}
      {problem !== 'no_commit' && problem !== 'building' && !busy && build?.state !== 'failed' && <BuildButton repo={repo} label={INDEX_LABEL} busy={busy} size="medium" />}
      {busy && <BuildState build={build} />}
    </div>
  );
}

/** The repo a graph part shows, its last build, and whether the part already says above its reads that one is under way. */
export const PartBuild = createContext<{ repo: string | null; build: GraphBuild | undefined; underWay: boolean }>({ repo: null, build: undefined, underWay: false });

/**
 * A graph read's answer. A read with no graph to answer from says why in words, with a button that
 * builds it, or shows the build it waits for; while the part above says that itself, nothing more.
 */
export function GraphLoading<T>({ q, children }: { q: { data?: T; error: Error | null }; children: (data: T) => ReactNode }) {
  const { repo, build, underWay } = useContext(PartBuild);
  const problem = problemOf(q.error);
  if (underWay && q.data === undefined && (!q.error || problem !== null)) return null;
  if (problem !== null && q.data === undefined) {
    return <GraphProblemPanel problem={problem} detail={q.error?.message ?? ''} repo={repo} build={buildActive(build) ? build : (awaitedBuild(q.error) ?? build)} />;
  }
  return <Loading q={q}>{children}</Loading>;
}
