// A run, a check run or a failed remote check as a row of a list: its task first, and its other facts quieter below.
import { ChecklistIcon, CloudIcon, CpuIcon, type Icon, PlayIcon, StopIcon, StopwatchIcon, TerminalIcon, ToolsIcon } from '@primer/octicons-react';
import { CircleDollarSign, Coins } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Actor, FailedRemoteCheck, LinkedTask, Row, RunListPage, WorkDelivery } from '../../api/index.ts';
import {
  amountColumn,
  AppName,
  type Author,
  AuthorCell,
  authorName,
  capitalized,
  type Column,
  durationText,
  endingStatus,
  ENTITY_LINK,
  hrefFor,
  MayComeFrom,
  Named,
  namedAuthor,
  PLANNER_COLUMN,
  plannersOf,
  RanOn,
  recorderOf,
  RemoteLink,
  ReviewedDelivery,
  RowFigure,
  RowFigures,
  type RowParts,
  runAmountCell,
  runAuthor,
  runModelText,
  RunTokens,
  shownEnding,
  StatusCircle,
  statusLook,
  statusText,
} from '../../shared/index.ts';
import { relativeText, RelativeTime, saidTime } from '../../ui/index.ts';

export type RunKind = 'run' | 'check' | 'remote_check';

const KIND: Record<RunKind, { name: string; icon: Icon }> = {
  run: { name: 'Agent run', icon: PlayIcon },
  check: { name: 'Check', icon: ChecklistIcon },
  remote_check: { name: 'Remote check', icon: CloudIcon },
};

const actorOf = (r: Row) => (r['created_by'] ?? null) as Actor | null;
const roleOf = (actor: Actor | null) => (actor === null ? null : actor.kind === 'agent' ? actor.role : actor.kind);
const hostOf = (actor: Actor | null) => (actor?.kind === 'agent' ? actor.host : null);
const statusOf = (r: Row, resultKey: string) => (r['ended_at'] ? (r[resultKey] ?? 'ended') : 'running');
const kindOf = (r: Row) => r['kind'] as RunKind;
export const isAgentRun = (r: Row) => kindOf(r) === 'run';
export const isRemoteCheck = (r: Row) => kindOf(r) === 'remote_check';

/**
 * Agent runs, check runs and failed remote checks as one list, each with its kind, role, host and status under the same
 * keys. A remote check is placed by its end, the one time the remote gives, and holds nothing of a run.
 */
export function runsAndChecks(runs: readonly Row[], checks: readonly Row[], remoteChecks: readonly FailedRemoteCheck[] = []): Row[] {
  return [
    ...runs.map((r) => ({ ...r, id: `run:${String(r['id'])}`, kind: 'run', role: r['role'] ?? roleOf(actorOf(r)), host: r['host'] ?? hostOf(actorOf(r)), status: statusOf(r, 'outcome') })),
    ...checks.map((c) => ({ ...c, id: `check:${String(c['id'])}`, kind: 'check', role: roleOf(actorOf(c)), host: hostOf(actorOf(c)), model: null, status: statusOf(c, 'result') })),
    ...remoteChecks.map((c) => ({
      id: `remote_check:${c.id}`,
      kind: 'remote_check',
      task_title: c.name,
      url: c.url,
      pull_request_id: c.pull_request_id,
      pull_request_url: c.pull_request_url,
      ran_on: c.ran_on,
      branch: c.branch,
      head_commit: c.head_commit,
      commit_url: c.commit_url,
      may_come_from: c.may_come_from,
      ending: shownEnding(c.ending, c.ran_on),
      status: endingStatus(c.ending, c.ran_on),
      started_at: c.ended_at,
    })),
  ];
}

/** A row the list's or the pins' read answers, in the list's own shape. */
export const listedRow = (entry: RunListPage['rows'][number]): Row =>
  (entry.kind === 'remote_check' ? runsAndChecks([], [], [entry.row]) : entry.kind === 'run' ? runsAndChecks([entry.row], []) : runsAndChecks([], [entry.row]))[0]!;

/** Who ran the row; null when it names no one. A check's maker is who recorded it. */
function whoRan(r: Row): Author | null {
  if (isRemoteCheck(r) || !r['role']) return null;
  if (isAgentRun(r)) return runAuthor(r);
  return hostOf(actorOf(r)) === null ? namedAuthor(String(r['role'])) : recorderOf(r);
}

function durationOf(r: Row): string | null {
  const ms = Date.parse(String(r['ended_at'] ?? '')) - Date.parse(String(r['started_at'] ?? ''));
  return Number.isNaN(ms) ? null : durationText(ms);
}

function failedCommands(r: Row): string | null {
  const commands = Array.isArray(r['commands']) ? (r['commands'] as Row[]) : [];
  const failed = commands.filter((command) => command['status'] === 'failed').length;
  return failed === 0 ? null : `${failed} of ${commands.length} commands failed`;
}

const STRONG_LINK = `${ENTITY_LINK} font-semibold text-fg`;

function Title({ run }: { run: Row }) {
  if (isRemoteCheck(run)) {
    return (
      <>
        <span className="font-semibold">
          <RemoteLink href={run['url'] as string | null}>{String(run['task_title'])}</RemoteLink>
        </span>
        <span className="text-fg-muted">
          {' on '}
          <RanOn check={run as unknown as FailedRemoteCheck} />
        </span>
      </>
    );
  }
  if (run['delivery']) return <ReviewedDelivery delivery={run['delivery'] as WorkDelivery} />;
  if (!run['task_id']) return <span className="text-fg-muted">No task</span>;
  return (
    <a href={hrefFor('task', run['task_id'])} className={STRONG_LINK} onClick={(e) => e.stopPropagation()}>
      {String(run['task_title'] || run['task_id'])}
    </a>
  );
}

/** A fact whose words do not say what it is: its icon does, named on hover and to a screen reader. */
const Fact = ({ name, icon: FactIcon, children }: { name: string; icon: Icon; children: ReactNode }) => (
  <span title={name} className="inline-flex min-w-0 items-center gap-1">
    <FactIcon size={14} aria-hidden="true" className="shrink-0" />
    <span className="sr-only">{name}: </span>
    <span className="min-w-0 wrap-anywhere">{children}</span>
  </span>
);

const TOKENS: Column = { key: 'tokens', header: 'Tokens', title: 'Tokens of every kind the agent run used' };
const AMOUNT = amountColumn({ title: "What an agent run's tokens cost at the vendors' list prices", cell: runAmountCell });

/** What an agent run used. A press on its amount opens the prices, and never selects the row. */
const Usage = ({ run }: { run: Row }) => (
  <RowFigures>
    <RowFigure of={TOKENS} icon={Coins}>
      <RunTokens run={run} />
    </RowFigure>
    <RowFigure of={AMOUNT} icon={CircleDollarSign}>
      <span title={AMOUNT.title} onClick={(e) => e.stopPropagation()}>
        {AMOUNT.cell!(run)}
      </span>
    </RowFigure>
  </RowFigures>
);

/** Whether the run's end reads the same as its start, such as "8 hours ago"; its row then says both on the start's hover. */
function endsAsStarted(run: Row): boolean {
  if (durationOf(run) === null) return false;
  const now = new Date();
  const [started, ended] = [run['started_at'], run['ended_at']].map((at) => relativeText(new Date(String(at)), now));
  return started === ended;
}

/** What Overview says of a run besides. A runner named as the run's role is left out, since the row says the role. */
const Details = ({ run }: { run: Row }) => (
  <>
    {run['ended_at'] && !endsAsStarted(run) ? (
      <span>
        ended <RelativeTime value={run['ended_at']} />
      </span>
    ) : null}
    {run['runner'] && run['runner'] !== run['role'] ? (
      <Fact name="Runner" icon={TerminalIcon}>
        {String(run['runner'])}
      </Fact>
    ) : null}
    {typeof run['tool_calls'] === 'number' && (
      <Fact name="Tool calls" icon={ToolsIcon}>
        {run['tool_calls'].toLocaleString()}
      </Fact>
    )}
  </>
);

function Facts({ run, isDetailed }: { run: Row; isDetailed: boolean }) {
  const { name, icon: KindIcon } = KIND[kindOf(run)];
  const author = whoRan(run);
  const model = isAgentRun(run) ? runModelText(run) : null;
  const failed = failedCommands(run);
  const duration = durationOf(run);
  const candidates = (run['may_come_from'] ?? []) as LinkedTask[];
  return (
    <>
      <span className="inline-flex items-center gap-1">
        <KindIcon size={14} aria-hidden="true" className="shrink-0" />
        {name}
      </span>
      {author !== null && <AuthorCell author={author} />}
      {run['stop_cause'] ? (
        <Fact name="Why it stopped" icon={StopIcon}>
          {statusText(run['stop_cause'])}
        </Fact>
      ) : null}
      {failed !== null && <span>{failed}</span>}
      {model !== null && (
        <Fact name="Model" icon={CpuIcon}>
          {model}
        </Fact>
      )}
      {run['host'] ? (
        <span title="Host">
          <AppName host={String(run['host'])} />
        </span>
      ) : null}
      {duration !== null && (
        <Fact name="Duration" icon={StopwatchIcon}>
          {duration}
        </Fact>
      )}
      {run['started_at'] ? <RelativeTime value={run['started_at']} event={isRemoteCheck(run) ? 'Ended' : 'Started'} more={isDetailed && endsAsStarted(run) ? `ended ${saidTime(new Date(String(run['ended_at'])))}` : undefined} /> : null}
      {isDetailed && <Details run={run} />}
      {candidates.length > 0 && (
        <div className="min-w-0 basis-full">
          <MayComeFrom tasks={candidates} />
        </div>
      )}
    </>
  );
}

/** On a narrow card the planner is its logo alone, its name cut away for the eye. */
const PLANNER_ROOM = 'w-6.5 overflow-x-clip @min-[40rem]:w-auto @min-[40rem]:overflow-x-visible';

/** An agent run's side has its two parts even with no planner, as a parted side places them by their order. */
function sideOf(run: Row): ReactNode {
  const planner = plannersOf(run).length > 0 && <div className={PLANNER_ROOM}>{PLANNER_COLUMN.cell!(run)}</div>;
  if (!isAgentRun(run)) return planner || null;
  return (
    <>
      <Usage run={run} />
      <div>{planner}</div>
    </>
  );
}

const nameOf = (r: Row) => `${KIND[kindOf(r)].name} of ${String(r['task_title'] || authorName(String(r['role'] ?? '')) || 'no task')}, started ${String(r['started_at'] ?? 'at no time')}`;

/** The list's row for a run, a check run or a remote check, as listedRow shapes it. It opens no page: its links do. `isDetailed` adds when it ended, its runner and its tool calls. */
export const runRow = (run: Row, { isDetailed = false }: { isDetailed?: boolean } = {}): RowParts => {
  const { tone, word } = statusLook(run['status']);
  return {
    mark: (
      <Named name={capitalized(word)} data-run-status={String(run['status'])}>
        <StatusCircle status={run['status']} />
      </Named>
    ),
    title: <Title run={run} />,
    facts: <Facts run={run} isDetailed={isDetailed} />,
    side: sideOf(run),
    isSideParted: isAgentRun(run),
    tone,
    name: nameOf(run),
  };
};
