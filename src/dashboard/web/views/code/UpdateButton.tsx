// The Code Graph's update of its areas and concepts: the button that starts it while one no longer matches the
// code, what stands in its place while an update runs, and the line that says how it ended.
import { AlertIcon, CheckCircleIcon, ChevronDownIcon, ChevronRightIcon, HourglassIcon, type Icon, SquareFillIcon, XCircleIcon, XIcon } from '@primer/octicons-react';
import { type ReactNode, useId, useState } from 'react';
import { type GraphUpdate, type UpdateOutcome, useGraphUpdateStart, useGraphUpdateStop } from '../../api/index.ts';
import { Badge, freshHref, REPO_PARAM } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { BORDER2, POPOVER } from './graphStyle.ts';
import { endWords, namesBehind, outputOf, type Stale, staleWords, stepWords } from './updateWords.ts';

const TIP =
  'pointer-events-none invisible z-20 mt-1 rounded-inner border px-2.5 py-2 text-xs text-fg opacity-0 shadow-(--shadow-floating-small) transition-opacity duration-100 peer-hover:visible peer-hover:opacity-100 peer-focus-visible:visible peer-focus-visible:opacity-100 max-sm:fixed max-sm:inset-x-3 sm:absolute sm:top-full sm:right-0 sm:w-max';

const UPDATING = 'peer inline-flex rounded-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

type RunningUpdate = Extract<GraphUpdate, { state: 'running' }>;
type EndedUpdate = Extract<GraphUpdate, { state: 'ended' }>;

const Tip = ({ id, children }: { id: string; children: ReactNode }) => (
  <div id={id} role="tooltip" className={`${TIP} ${BORDER2} ${POPOVER}`}>
    {children}
  </div>
);

function Refused({ what, error }: { what: string; error: Error | null }) {
  return error === null ? null : <span role="alert" className="text-xs text-fg">{`${what}: ${error.message}`}</span>;
}

/** The update of `repo`: under way, or the button that starts one while something is `stale`, null where the page does not know. */
export function UpdateButton({ update, stale, repo }: { update: GraphUpdate | undefined; stale: Stale | null; repo: string | null }) {
  const words = stale === null ? null : staleWords(stale);
  if (update?.state === 'running') return <Updating update={update} repo={repo} />;
  return update === undefined || words === null ? null : <StartButton words={words} repo={repo} />;
}

function StartButton({ words, repo }: { words: string; repo: string | null }) {
  const tipId = useId();
  const start = useGraphUpdateStart();
  return (
    <div data-update className="relative flex flex-wrap items-center gap-2">
      <Button className="peer h-(--tmb-ctl-h)" leadingVisual={AlertIcon} aria-describedby={tipId} disabled={start.isPending} onClick={() => start.mutate(repo)}>
        Update
      </Button>
      <Tip id={tipId}>{words}</Tip>
      <Refused what="Not started" error={start.error} />
    </div>
  );
}

/** Runs with the run found, for every repo: a curator's run has no task and no feature branch, so it is in none. */
const runHref = (runId: string) => freshHref('runs', { [REPO_PARAM]: null, q: runId });

function Updating({ update: { step, runId, stopping }, repo }: { update: RunningUpdate; repo: string | null }) {
  const tipId = useId();
  const stop = useGraphUpdateStop();
  const badge = <Badge value="running" size="medium">Updating</Badge>;
  return (
    <div data-update className="relative flex flex-wrap items-center gap-2">
      {runId === null ? (
        <span tabIndex={0} aria-describedby={tipId} className={UPDATING}>{badge}</span>
      ) : (
        <a href={runHref(runId)} aria-describedby={tipId} className={UPDATING}>{badge}</a>
      )}
      <Tip id={tipId}>{stepWords(step)}</Tip>
      <Button className="h-(--tmb-ctl-h)" leadingVisual={SquareFillIcon} disabled={stopping || stop.isPending} onClick={() => stop.mutate(repo)}>
        {stopping ? 'Stopping' : 'Stop'}
      </Button>
      <Refused what="Not stopped" error={stop.error} />
    </div>
  );
}

const END_ICON: Record<UpdateOutcome['state'], Icon> = { done: CheckCircleIcon, busy: HourglassIcon, stopped: SquareFillIcon, failed: XCircleIcon };

/** The line of an update that ended while the page was open, until it is dismissed; one that had ended before does not show. */
export function UpdateEnd({ update }: { update: GraphUpdate | undefined }) {
  const endedAt = update?.state === 'ended' ? update.endedAt : null;
  const [past, setPast] = useState<{ endedAt: string | null } | null>(null);
  if (update !== undefined && past === null) setPast({ endedAt });
  if (update?.state !== 'ended' || past === null || past.endedAt === endedAt) return null;
  return <EndLine key={endedAt} update={update} onDismiss={() => setPast({ endedAt })} />;
}

function EndLine({ update: { outcome }, onDismiss }: { update: EndedUpdate; onDismiss: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const namesId = useId();
  const EndIcon = END_ICON[outcome.state];
  const lists = namesBehind(outcome);
  const output = outcome.state === 'failed' ? outputOf(outcome.reason) : null;
  return (
    <div role="status" data-update-end={outcome.state} className="tmb-card px-4 py-2 text-sm text-fg">
      <div className="flex items-center gap-2">
        <EndIcon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">{endWords(outcome)}</span>
        {lists.length > 0 && (
          <Button variant="invisible" size="small" leadingVisual={isOpen ? ChevronDownIcon : ChevronRightIcon} aria-expanded={isOpen} aria-controls={namesId} onClick={() => setIsOpen(!isOpen)}>
            Names
          </Button>
        )}
        <Button variant="invisible" size="small" className="ml-auto shrink-0" leadingVisual={XIcon} aria-label="Dismiss" title="Dismiss" onClick={onDismiss} />
      </div>
      {output !== null && <pre className="my-2 max-h-48 overflow-auto rounded-inner bg-(--tmb-field) px-3 py-2 font-mono text-xs whitespace-pre-wrap">{output}</pre>}
      <dl id={namesId} hidden={!isOpen} className="my-2 space-y-2 text-xs">
        {lists.map(({ heading, names }) => (
          <div key={heading}>
            <dt className="font-semibold">{heading}</dt>
            <dd className="m-0 wrap-anywhere text-fg-muted">{names.join(', ')}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
