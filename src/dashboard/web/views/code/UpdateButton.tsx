// The Code Graph's update: the button that starts it while an area or a concept no longer matches the code, what
// stands in its place while it runs, the line that says how it ended, and the request that asks a planner to update
// the outdated entries.
import { AlertIcon, CheckCircleIcon, CheckIcon, CopyIcon, type Icon, SquareFillIcon, XCircleIcon, XIcon } from '@primer/octicons-react';
import { type ReactNode, useId, useRef, useState } from 'react';
import { type GraphUpdate, type RepoList, type UpdateOutcome, useApi, useGraphUpdateStart, useGraphUpdateStop } from '../../api/index.ts';
import { Badge, Dialog, FIELD } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { BORDER2, POPOVER } from './graphStyle.ts';
import { endWords, outputOf, type Stale, staleWords, updateRequest } from './updateWords.ts';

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

/** The update of `repo`: under way, or the button that starts one and the request to copy while something is `stale`, null where the page does not know. */
export function UpdateButton({ update, stale, repo }: { update: GraphUpdate | undefined; stale: Stale | null; repo: string | null }) {
  const words = stale === null ? null : staleWords(stale);
  if (update?.state === 'running') return <Updating update={update} repo={repo} />;
  if (update === undefined || stale === null || words === null) return null;
  return (
    <>
      <StartButton words={words} repo={repo} />
      <CopyRequest stale={stale} repo={repo} />
    </>
  );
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

/** Copies the request that a person gives a planner in their conversation with it, which updates the entries the update leaves outdated. */
function CopyRequest({ stale, repo }: { stale: Stale; repo: string | null }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [isShown, setIsShown] = useState(false);
  const repos = useApi<RepoList>('graph/repos').data?.repos;
  const request = updateRequest(stale, repo ?? repos?.[0] ?? null);
  const isCopied = copied === request;
  const copy = async () => {
    const isDone = navigator.clipboard === undefined ? false : await navigator.clipboard.writeText(request).then(() => true, () => false);
    setCopied(isDone ? request : null);
    setIsShown(!isDone);
  };
  return (
    <div data-copy-request>
      <Button className="h-(--tmb-ctl-h)" leadingVisual={isCopied ? CheckIcon : CopyIcon} title="Copy a request for your conversation with the planner to update these areas and concepts" onClick={() => void copy()}>
        <span aria-live="polite">{isCopied ? 'Copied' : 'Copy request'}</span>
      </Button>
      {isShown && <RequestDialog request={request} onClose={() => setIsShown(false)} />}
    </div>
  );
}

/** The request selected, for a browser that gives the page no clipboard, as over plain http from another device. */
function RequestDialog({ request, onClose }: { request: string; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <Dialog label="Copy the request" onClose={onClose} firstFocus={() => field.current}>
      <p className="mb-2 text-sm text-fg-muted">This browser does not let the page copy. The request is selected: copy it and paste it into your conversation with the planner.</p>
      <textarea ref={field} readOnly aria-label="The request" rows={14} className={`${FIELD} resize-y py-2`} value={request} onFocus={(e) => e.currentTarget.select()} />
    </Dialog>
  );
}

function Updating({ update: { stopping }, repo }: { update: RunningUpdate; repo: string | null }) {
  const tipId = useId();
  const stop = useGraphUpdateStop();
  return (
    <div data-update className="relative flex flex-wrap items-center gap-2">
      <span tabIndex={0} aria-describedby={tipId} className={UPDATING}><Badge value="running" size="medium">Updating</Badge></span>
      <Tip id={tipId}>Bringing the code graph up to date</Tip>
      <Button className="h-(--tmb-ctl-h)" leadingVisual={SquareFillIcon} disabled={stopping || stop.isPending} onClick={() => stop.mutate(repo)}>
        {stopping ? 'Stopping' : 'Stop'}
      </Button>
      <Refused what="Not stopped" error={stop.error} />
    </div>
  );
}

const END_ICON: Record<UpdateOutcome['state'], Icon> = { done: CheckCircleIcon, stopped: SquareFillIcon, failed: XCircleIcon };

/** The line of an update that ended while the page was open, until it is dismissed; one that had ended before does not show. */
export function UpdateEnd({ update }: { update: GraphUpdate | undefined }) {
  const endedAt = update?.state === 'ended' ? update.endedAt : null;
  const [past, setPast] = useState<{ endedAt: string | null } | null>(null);
  if (update !== undefined && past === null) setPast({ endedAt });
  if (update?.state !== 'ended' || past === null || past.endedAt === endedAt) return null;
  return <EndLine key={endedAt} update={update} onDismiss={() => setPast({ endedAt })} />;
}

function EndLine({ update: { outcome }, onDismiss }: { update: EndedUpdate; onDismiss: () => void }) {
  const EndIcon = END_ICON[outcome.state];
  const output = outcome.state === 'failed' ? outputOf(outcome.reason) : null;
  return (
    <div role="status" data-update-end={outcome.state} className="tmb-card px-4 py-2 text-sm text-fg">
      <div className="flex items-center gap-2">
        <EndIcon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">{endWords(outcome)}</span>
        <Button variant="invisible" size="small" className="ml-auto shrink-0" leadingVisual={XIcon} aria-label="Dismiss" title="Dismiss" onClick={onDismiss} />
      </div>
      {output !== null && <pre className="my-2 max-h-48 overflow-auto rounded-inner bg-(--tmb-field) px-3 py-2 font-mono text-xs whitespace-pre-wrap">{output}</pre>}
    </div>
  );
}
