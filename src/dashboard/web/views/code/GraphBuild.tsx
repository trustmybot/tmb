// Code graph builds started from the page: the buttons that start them, each build's state as an
// icon and a word, and what a repo's page says in place of a graph it cannot show.
import { PlayIcon, SyncIcon } from '@primer/octicons-react';
import { ApiError, buildActive, type GraphBuild, useGraphBuild } from '../../api/index.ts';
import { Badge } from '../../shared/index.ts';
import { Button, RelativeTime } from '../../ui/index.ts';
import { RebuildBadge } from './RebuildBadge.tsx';

/** The labels of the buttons that start a build. */
export const BUILD_LABEL = 'Build code graph';
export const REBUILD_LABEL = 'Rebuild';
export const BUILD_ALL_LABEL = 'Build all code graphs';
export const RETRY_LABEL = 'Retry build';

/** The build of `repo` in the builds' answer; null names the project's one repo. */
export const buildOf = (builds: readonly GraphBuild[] | undefined, repo: string | null) => builds?.find((b) => b.repo === repo);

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
          The code graph build failed <RelativeTime value={build.endedAt} />. Its last output:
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

/** What each problem means, in words. */
export const PROBLEM_TEXT: Record<GraphProblem, string> = {
  not_indexed: 'This repo has no code graph yet.',
  no_commit: 'This repo has no commit on its base branch yet, so there is no code to build a graph from. Its first commit makes it buildable.',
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
      {problem !== 'no_commit' && problem !== 'building' && !busy && build?.state !== 'failed' && <BuildButton repo={repo} label={BUILD_LABEL} busy={busy} size="medium" />}
      {busy && <BuildState build={build} />}
    </div>
  );
}
