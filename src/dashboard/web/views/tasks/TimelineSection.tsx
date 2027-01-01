import { ChecklistIcon, CloudIcon } from '@primer/octicons-react';
import type { ComponentProps, ReactNode } from 'react';
import type { CheckCommand, FailedRemoteCheck, ReviewFinding, Row, TaskAmountTotal, TaskDetail, TaskReview } from '../../api/index.ts';
import { agentAuthor, AmountBreakdown, amountOf, type Author, AuthorChip, AuthorName, authorOf, Badge, branchPlace, durationText, endingStatus, EntryRow, Facts, hasFigure, hasRuns, modelAndApi, isExplained, isPlanner, MARKER, MarkerTile, MissingRequests, pageHref, RUN_COLUMNS, RunAmount, runAuthor, runTokenTotal, runUsage, Sha, statusText, TaskAmount, TaskTokens, TokenFigure, TRAJECTORY_PAGE_NAME, UsageBreakdown } from '../../shared/index.ts';
import { CodeBlock, DescriptionList, Label, Markdown, RelativeTime } from '../../ui/index.ts';
import { RemoteCheckDetails } from './RemoteChecks.tsx';
import { InlineCode, Meta, Muted, Section } from './Section.tsx';
import { agentTime, panelReportName, taskTimeline, type TimelineEntry } from './timeline.ts';

const OUTPUT_LINES = 20;
/** A review's verdict under the status whose word a reader knows. */
const VERDICT_STATUS: Record<string, string> = { pass: 'passed', fail: 'failed' };

const counted = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

function seconds(c: CheckCommand): string | null {
  if (!c.startedAt || !c.endedAt) return null;
  return `${((Date.parse(c.endedAt) - Date.parse(c.startedAt)) / 1000).toFixed(1)}s`;
}

function Command({ c, n }: { c: CheckCommand; n: number }) {
  const elapsed = seconds(c);
  return (
    <li className="space-y-1.5 text-sm" data-check-command>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-xs text-fg-muted">{n}.</span>
        <InlineCode>{c.command}</InlineCode>
        <Badge value={c.status} />
        {c.exitCode !== null && c.exitCode !== undefined && <Meta>exit {c.exitCode}</Meta>}
        {elapsed && <Meta>{elapsed}</Meta>}
      </div>
      {c.reason ? <p className="text-xs text-fg-muted">{c.reason}</p> : null}
      {c.outputTail ? <CodeBlock text={c.outputTail} label={`Output of command ${n}`} maxLines={OUTPUT_LINES} /> : c.status === 'not_run' ? null : <Muted>No output captured.</Muted>}
    </li>
  );
}

const RunsLink = ({ id, children }: { id: unknown; children: string }) => (
  <a href={pageHref('runs', { q: String(id) })} className="inline-block text-xs tmb-link">
    {children}
  </a>
);

/** A run's facts, its amount after its tokens when it has a figure or a gap to explain. */
function runDetails(run: Row): ComponentProps<typeof DescriptionList>['items'] {
  const amount = amountOf(run);
  return RUN_COLUMNS.flatMap((c) => {
    if (c.key !== 'tokens') return [{ term: c.header, detail: c.cell?.(run) ?? String(run[c.key] ?? '—') }];
    const tokens = { term: c.header, detail: <><UsageBreakdown usage={runUsage(run)} /><MissingRequests run={run} /></> };
    return isExplained(amount) ? [tokens, { term: 'Amount', detail: <AmountBreakdown amount={amount} cost={run['cost']} /> }] : [tokens];
  });
}

function RunDetails({ run }: { run: Row }) {
  return (
    <div className="space-y-3">
      <DescriptionList items={runDetails(run)} />
      <RunsLink id={run['id']}>{`Open this run on the ${TRAJECTORY_PAGE_NAME.runs} page`}</RunsLink>
    </div>
  );
}

/** What an entry is drawn from: its marker, its name and status, the short facts after them, the run whose tokens it shows, and what opening it shows. */
type Drawn = { marker: ReactNode; head: ReactNode; facts: ReactNode[]; run?: Row | null; details: ReactNode };

function drawnRun(name: ReactNode, marker: ReactNode, run: Row): Drawn {
  return {
    marker,
    head: (
      <>
        <span className="font-semibold">{name}</span>
        <Badge value={run['ended_at'] ? (run['outcome'] ?? 'ended') : 'running'} />
      </>
    ),
    facts: [run['stop_cause'] ? statusText(run['stop_cause']) : null, modelAndApi(run)],
    run,
    details: <RunDetails run={run} />,
  };
}

function findingsText(findings: ReviewFinding[]): string {
  const blocking = findings.filter((f) => f.blocking).length;
  return `${counted(findings.length, 'finding')}${blocking > 0 ? `, ${blocking} blocking` : ''}`;
}

/** Who gave the review: the planner for its ruling on a panel, else a reviewer, by its run. */
function reviewAuthor(review: TaskReview): Author {
  const by = authorOf(review);
  if (by && isPlanner(by)) return by;
  return review.run ? runAuthor(review.run) : agentAuthor({ role: 'reviewer', host: null, session: null, ranOn: null });
}

/** A review by its number and verdict, or a panel reviewer's report or answer, which has neither, as `number` null. */
function drawnReview(number: number | null, review: TaskReview, usageIn: string | null): Drawn {
  const verdict = String(review['verdict']);
  const author = reviewAuthor(review);
  return {
    marker: <AuthorChip author={author} size={MARKER.avatar} />,
    head: (
      <>
        <span className="font-semibold">{number === null ? panelReportName(review) : `Review ${number}`}</span>
        {number === null ? null : <Badge value={VERDICT_STATUS[verdict] ?? verdict} />}
        {isPlanner(author) ? (
          <span>
            by <AuthorName author={author} />
          </span>
        ) : null}
        {review.shared_with === null ? null : <span>review covering {counted(review.shared_with, 'task')}</span>}
      </>
    ),
    facts: [findingsText(review.findings), review['carried_from'] ? 'carried over from an earlier review by a rebase' : null, review.run && modelAndApi(review.run), usageIn && `same run as ${usageIn}, its tokens counted there`],
    run: usageIn === null ? review.run : null,
    details: <ReviewDetails review={review} />,
  };
}

function ReviewDetails({ review }: { review: TaskReview }) {
  return (
    <div className="space-y-4">
      <Meta>
        Judged at commit <Sha sha={review['commit_sha']} />, recorded <RelativeTime value={review['created_at']} />
      </Meta>
      {review.findings.length ? (
        <ol className="space-y-3" aria-label="Findings">
          {review.findings.map((finding, i) => (
            <li key={i} className="space-y-1.5" data-finding>
              <Label variant={finding.blocking ? 'danger' : 'secondary'}>{finding.blocking ? 'Blocking' : 'Not blocking'}</Label>
              <Markdown>{finding.text}</Markdown>
            </li>
          ))}
        </ol>
      ) : (
        <Muted>No findings.</Muted>
      )}
      {review.run ? <RunDetails run={review.run} /> : <Muted>No reviewer run is recorded for this review.</Muted>}
    </div>
  );
}

function CheckDetails({ check }: { check: TaskDetail['check_runs'][number] }) {
  return (
    <div className="space-y-3">
      {check.commands.length ? (
        <ol className="space-y-3">
          {check.commands.map((c, n) => (
            <Command key={n} c={c} n={n + 1} />
          ))}
        </ol>
      ) : (
        <Muted>No commands recorded for this run.</Muted>
      )}
      <RunsLink id={check['id']}>{`Open this check run on the ${TRAJECTORY_PAGE_NAME.runs} page`}</RunsLink>
    </div>
  );
}

function drawnCheck(check: TaskDetail['check_runs'][number]): Drawn {
  const failed = check.commands.filter((c) => c.status === 'failed').length;
  const commands = counted(check.commands.length, 'command');
  return {
    marker: <MarkerTile icon={ChecklistIcon} />,
    head: (
      <>
        <span>Check run</span>
        <Badge value={check['ended_at'] ? check['result'] : 'running'} />
        <span className="text-xs"><Sha sha={check['commit_sha']} /></span>
      </>
    ),
    facts: [failed > 0 ? `${failed} of ${commands} failed` : commands],
    details: <CheckDetails check={check} />,
  };
}

function drawnRemoteCheck(check: FailedRemoteCheck, taskId: string): Drawn {
  const others = check.may_come_from.filter((task) => task.id !== taskId);
  const place = branchPlace(check);
  return {
    marker: <MarkerTile icon={CloudIcon} />,
    head: (
      <>
        <span>Failed remote check</span>
        <span className="font-semibold wrap-anywhere">{check.name}</span>
        <Badge value={endingStatus(check.ending, check.ran_on)} />
      </>
    ),
    facts: [...(place === null ? [] : [`ran on ${place}`]), others.length === 0 ? 'may come from this task' : `may come from this task or ${counted(others.length, 'other')}`],
    details: <RemoteCheckDetails check={check} others={others} />,
  };
}

function drawn(entry: TimelineEntry, taskId: string): Drawn {
  switch (entry.kind) {
    case 'work':
      return drawnRun(`Work ${entry.number}`, <AuthorChip author={runAuthor(entry.run)} size={MARKER.avatar} />, entry.run);
    case 'review':
      return drawnReview(entry.number, entry.review, entry.usageIn);
    case 'panel_report':
      return drawnReview(null, entry.review, entry.usageIn);
    case 'check':
      return drawnCheck(entry.check);
    case 'remote_check':
      return drawnRemoteCheck(entry.check, taskId);
    case 'run': {
      const author = runAuthor(entry.run);
      return drawnRun(
        <>
          Run by {isPlanner(author) ? null : 'the '}
          <AuthorName author={author} />
        </>,
        <AuthorChip author={author} size={MARKER.avatar} />,
        entry.run,
      );
    }
  }
}

function Entry({ entry, taskId, last }: { entry: TimelineEntry; taskId: string; last: boolean }) {
  const { marker, head, facts, run, details } = drawn(entry, taskId);
  const amount = run ? amountOf(run) : null;
  return (
    <EntryRow
      data-timeline={entry.kind}
      entryId={entry.id}
      marker={marker}
      rail={!last}
      summary={
        <>
          {head}
          <Meta>
            <Facts facts={[...facts, <RelativeTime value={entry.startedAt} />]} />
            {entry.endedAt ? ` · took ${durationText(Date.parse(entry.endedAt) - Date.parse(entry.startedAt))}` : null}
            {run ? <> · <TokenFigure total={runTokenTotal(run)} named /><MissingRequests run={run} /></> : null}
            {amount && hasFigure(amount) ? <> · <RunAmount amount={amount} /></> : null}
          </Meta>
        </>
      }
    >
      {details}
    </EntryRow>
  );
}

/** A task's work, reviews and checks, oldest first, wherever a page opens a task. */
export function TaskEntries({ detail }: { detail: TaskDetail }) {
  const entries = taskTimeline(detail);
  if (entries.length === 0) return <Muted>No work, review or check run is recorded for this task yet.</Muted>;
  return (
    <ol>
      {entries.map((entry, i) => (
        <Entry key={`${entry.kind}:${entry.id}`} entry={entry} taskId={String(detail.task['id'])} last={i === entries.length - 1} />
      ))}
    </ol>
  );
}

/** What the entries come to: the record's own totals of the task, which count each run once. */
function TimelineTotal({ detail }: { detail: TaskDetail }) {
  const { tokens, amount } = detail.task;
  const count = taskTimeline(detail).length;
  const time = agentTime(detail);
  const priced = amount as TaskAmountTotal | undefined;
  return (
    <Facts
      facts={[
        `${count} ${count === 1 ? 'entry' : 'entries'}`,
        hasRuns(tokens) && tokens.total !== null ? <TaskTokens tokens={tokens} named /> : null,
        priced && priced.totals.length > 0 ? <TaskAmount amount={priced} inline /> : null,
        time === null ? null : `agents took ${durationText(time)}`,
      ]}
    />
  );
}

export function TimelineSection({ detail }: { detail: TaskDetail }) {
  return (
    <Section title={TRAJECTORY_PAGE_NAME.runs} tourName="Timeline" total={<TimelineTotal detail={detail} />}>
      <TaskEntries detail={detail} />
    </Section>
  );
}
