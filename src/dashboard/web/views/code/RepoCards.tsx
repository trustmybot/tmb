// The Code Graph's first screen in a workspace of several repos: one card per working repo, read from
// its graph as last indexed, each card one link into that repo's graph, its whole face the link's target.
import { AlertIcon, ArrowRightIcon, CircleIcon, CircleSlashIcon, ClockIcon, GitCommitIcon, HistoryIcon, type Icon } from '@primer/octicons-react';
import { useId, type ReactNode } from 'react';
import { buildActive, type GraphBuild, useApi, useGraphBuilds, useGraphStatus } from '../../api/index.ts';
import { HelpToggletip, Loading, Subhead } from '../../shared/index.ts';
import { CountUp, RelativeTime, HoverHighlight } from '../../ui/index.ts';
import { buildOf, BuildButton, BuildState, INDEX_ALL_LABEL, INDEX_LABEL, IndexMenu, REINDEX_LABEL, RETRY_LABEL } from './GraphBuild.tsx';
import { graphQuery, plural } from './navigation.tsx';
import { RebuildBadge } from './RebuildBadge.tsx';
import type { LanguageCount, RepoCard } from './types.ts';

/** The most languages a card names; the rest share one "other" entry. */
export const LEGEND_MAX = 5;

export type LanguageShare = { name: string; files: number; percent: number };

/** A graph's languages by share of its files, in the graph's order (most first), the tail beyond `max` together as "other". */
export function languageShares(counts: readonly LanguageCount[], max: number = LEGEND_MAX): LanguageShare[] {
  const total = counts.reduce((n, c) => n + c.files, 0);
  if (total === 0) return [];
  const named = counts.map((c) => ({ name: c.language ?? 'no language', files: c.files }));
  const shown = named.length > max ? [...named.slice(0, max - 1), { name: 'other', files: named.slice(max - 1).reduce((n, c) => n + c.files, 0) }] : named;
  return shown.map((s) => ({ ...s, percent: (s.files / total) * 100 }));
}

/** A share as a whole percentage; a share that rounds to 0 or to 100 but is neither reads "<1%" or ">99%". */
export function percentText(percent: number): string {
  if (percent > 0 && percent < 0.5) return '<1%';
  if (percent < 100 && percent >= 99.5) return '>99%';
  return `${Math.round(percent)}%`;
}

/**
 * The cards, each linking to `hrefOf` its repo, which carries the repo in the address as the header's
 * Repo filter does, under a button that builds every repo's graph in one run.
 */
export function RepoCards({ hrefOf }: { hrefOf: (repo: string) => string }) {
  const cards = useApi<{ repos: RepoCard[] }>('graph/repo-cards');
  const builds = useGraphBuilds();
  return (
    <section className="space-y-4">
      <Subhead>Code Graph</Subhead>
      <Loading q={cards}>
        {({ repos }) => (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-fg-muted">This workspace has {plural(repos.length, 'repo')}, each with a graph of its own. Pick one.</p>
              <BuildButton repo={null} all label={INDEX_ALL_LABEL} busy={builds?.some(buildActive) === true} size="medium" />
            </div>
            <ul aria-label="Repos" className="grid grid-cols-1 gap-4 min-[768px]:grid-cols-2 min-[1800px]:grid-cols-3">
              {repos.map((card) => (
                <li key={card.repo} className="flex min-w-0">
                  <RepoCardLink card={card} href={hrefOf(card.repo)} build={buildOf(builds, card.repo)} />
                </li>
              ))}
            </ul>
          </>
        )}
      </Loading>
    </section>
  );
}

/**
 * A card's index buttons: Re-index for a graph that is there, with Rebuild from scratch in the menu
 * beside it, Index for one that is not or cannot be read, Retry after a failure; none with no commit.
 */
function CardBuildButton({ card, build, busy }: { card: RepoCard; build: GraphBuild | undefined; busy: boolean }) {
  if (card.state === 'no_commit') return null;
  const label = build?.state === 'failed' ? RETRY_LABEL : card.state === 'indexed' ? REINDEX_LABEL : INDEX_LABEL;
  return (
    <span className="inline-flex items-center gap-1">
      <BuildButton repo={card.repo} label={label} busy={busy} />
      {card.state === 'indexed' && <IndexMenu repo={card.repo} busy={busy} />}
    </span>
  );
}

/** What the graph's symbol count counts, for the card's Symbols toggletip. */
export const SYMBOLS_HELP = { intro: "The symbols in this repo's graph: it counts functions, classes, methods, modules and globals." };

export function RepoCardLink({ card, href, build }: { card: RepoCard; href: string; build?: GraphBuild }) {
  const status = useGraphStatus(graphQuery({}, card.repo));
  const running = build?.state === 'running' ? build : status?.rebuilding === true ? status : null;
  const active = running !== null || build?.state === 'queued';
  const nameId = useId();
  const detailId = useId();
  return (
    <div
      data-repo-card={card.repo}
      data-hover-highlight-host=""
      data-hover-highlight-tone={running !== null ? 'run' : undefined}
      className="tmb-card group relative flex w-full min-w-0 flex-col gap-4 p-5 text-fg has-[a:focus-visible]:outline-(length:--focus-outline-width) has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-(--focus-outline-color)"
    >
      <a
        href={href}
        aria-labelledby={nameId}
        aria-describedby={detailId}
        data-repo-link={card.repo}
        className="flex items-center justify-between gap-2 outline-none after:absolute after:inset-0 after:rounded-card after:content-['']"
      >
        <span id={nameId} className="min-w-0 truncate text-lg font-semibold">
          {card.repo}
        </span>
        <ArrowRightIcon size={16} aria-hidden="true" className="shrink-0 text-fg-muted transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />
      </a>
      <div id={detailId} className="flex flex-1 flex-col gap-4">
        {card.state === 'indexed' ? (
          <>
            <div className="flex gap-8">
              <Count value={card.files} label="Files" />
              <Count value={card.symbols} label="Symbols" help={<HelpToggletip term page="Symbols" help={SYMBOLS_HELP} />} />
            </div>
            <LanguageBar counts={card.languages} />
          </>
        ) : (
          <NoGraph card={card} active={active} />
        )}
        {build?.state === 'failed' && running === null && (
          <p data-build-reason="" className="line-clamp-3 font-mono text-xs whitespace-pre-wrap text-fg-muted" title={build.reason}>
            {build.reason}
          </p>
        )}
        <div className="mt-auto flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
          {running !== null ? (
            <>
              <RebuildBadge since={running.since} />
              {running.target !== null && (
                <span>
                  to <span className="font-mono">{running.target.slice(0, 7)}</span>
                </span>
              )}
            </>
          ) : build !== undefined && build.state !== 'idle' ? (
            <BuildState build={build} />
          ) : (
            card.state === 'indexed' && (
              <>
                <span className="inline-flex items-center gap-1">
                  <GitCommitIcon size={14} aria-hidden="true" />
                  <span className="font-mono">{card.commit.slice(0, 7)}</span>
                </span>
                <span>
                  indexed <RelativeTime value={card.indexedAt} />
                </span>
              </>
            )
          )}
          <span className="ml-auto">
            <CardBuildButton card={card} build={build} busy={active} />
          </span>
        </div>
      </div>
      <HoverHighlight />
    </div>
  );
}

type NoGraphState = Exclude<RepoCard['state'], 'indexed'>;

const NO_GRAPH: Record<NoGraphState, { icon: Icon; title: string }> = {
  not_indexed: { icon: CircleIcon, title: 'Not indexed' },
  old_place: { icon: HistoryIcon, title: 'Older graph found' },
  no_commit: { icon: CircleSlashIcon, title: 'Nothing to index' },
  unreadable: { icon: AlertIcon, title: 'Unreadable graph' },
};

/** In place of a card's numbers: why it has none, as an icon and words, and what to do about it. */
function NoGraph({ card, active }: { card: Extract<RepoCard, { state: NoGraphState }>; active: boolean }) {
  const { icon: StateIcon, title } = active ? { icon: ClockIcon, title: 'No graph yet' } : NO_GRAPH[card.state];
  return (
    <div data-no-graph={active ? 'building' : card.state} className="flex flex-col gap-1 text-sm text-fg-muted">
      <span className="inline-flex items-center gap-1.5 font-semibold text-fg">
        <StateIcon size={16} aria-hidden="true" className="shrink-0" />
        {title}
      </span>
      {active ? (
        <span>Its files and symbols show here once its build is done.</span>
      ) : card.state === 'old_place' ? (
        <span>
          An earlier tmb left this repo's graph at <span className="font-mono text-xs break-all">{card.file}</span>, which is no longer read. Index this repo to build a new one: the areas, concepts and databases written in the old one are copied into it.
        </span>
      ) : card.state === 'not_indexed' ? (
        <span>No graph yet: index it here, or open this repo to index it.</span>
      ) : card.state === 'no_commit' ? (
        <span>No commit on its base branch yet, so there is no code to index.</span>
      ) : (
        <span title={card.reason}>Its graph cannot be read, so there are no numbers to show.</span>
      )}
    </div>
  );
}

function Count({ value, label, help }: { value: number; label: string; help?: ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-2xl font-semibold leading-tight">
        <CountUp value={value} />
      </span>
      <div className="flex items-center gap-1 text-xs text-fg-muted">
        {label}
        {help}
      </div>
    </div>
  );
}

/** The languages by share of files: a bar whose segments follow the legend's order, and the legend naming each with its percentage. */
export function LanguageBar({ counts }: { counts: readonly LanguageCount[] }) {
  const shares = languageShares(counts);
  if (shares.length === 0) return <span className="text-xs text-fg-muted">No files in the graph.</span>;
  return (
    <div className="flex flex-col gap-2">
      <span aria-hidden="true" className="tmb-lang-bar">
        {shares.map((s, i) => (
          <span key={s.name} className={`tmb-lang-${i}`} style={{ flexGrow: s.files }} />
        ))}
      </span>
      <ul aria-label="Languages by share of files" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {shares.map((s, i) => (
          <li key={s.name} data-language={s.name} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className={`tmb-lang-swatch tmb-lang-${i}`} />
            <span className="text-fg">{s.name}</span>
            <span className="tabular-nums">{percentText(s.percent)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
