import { ChecklistIcon, CloudIcon, type Icon } from '@primer/octicons-react';
import type { ComponentProps, ReactNode } from 'react';
import type { Actor, CheckCommand, FailedRemoteCheck, ReviewFinding, Row, TaskDetail, TaskReview } from '../../api/index.ts';
import { AmountBreakdown, amountOf, Avatar, Badge, durationText, endingStatus, pageHref, RUN_COLUMNS, RunAmount, runModelText, runTokenTotal, runUsage, Sha, statusText, TokenFigure, UsageBreakdown } from '../../shared/index.ts';
import { CodeBlock, DescriptionList, Disclosure, Label, Markdown, RelativeTime } from '../../ui/index.ts';
import { RemoteCheckDetails } from './RemoteChecks.tsx';
import { InlineCode, Meta, Muted, Section } from './Section.tsx';
import { PANEL_REPORT_NAME, taskTimeline, type TimelineEntry } from './timeline.ts';

const OUTPUT_LINES = 20;
/** A review's verdict under the status whose word a reader knows. */
const VERDICT_STATUS: Record<string, string> = { pass: 'passed', fail: 'failed' };
/** Every entry's marker size: `tile` and `icon` repeat the medium Avatar's, for the marker that is not a role's. */
const MARKER = { avatar: 'medium', tile: 'size-10 rounded-control', icon: 20 } as const;
const RUN_DETAILS = RUN_COLUMNS.filter((c) => c.key !== 'task_title');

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

/** A run's facts, its amount after its tokens when it has a priced line or a gap to explain. */
function runDetails(run: Row): ComponentProps<typeof DescriptionList>['items'] {
  const amount = amountOf(run);
  const explained = amount !== null && amount.totals.length + amount.gaps.length > 0;
  return RUN_DETAILS.flatMap((c) => {
    if (c.key !== 'tokens') return [{ term: c.header, detail: c.cell?.(run) ?? String(run[c.key] ?? '—') }];
    const tokens = { term: c.header, detail: <UsageBreakdown usage={runUsage(run)} /> };
    return explained ? [tokens, { term: 'Amount', detail: <AmountBreakdown amount={amount} cost={run['cost']} /> }] : [tokens];
  });
}

function RunDetails({ run }: { run: Row }) {
  return (
    <div className="space-y-3">
      <DescriptionList items={runDetails(run)} />
      <RunsLink id={run['id']}>Open this run on Runs & Gates</RunsLink>
    </div>
  );
}

/** What an entry is drawn from: its marker, its name and status, the short facts after them, the run whose tokens it shows, and what opening it shows. */
type Drawn = { marker: ReactNode; head: ReactNode; facts: (string | null)[]; run?: Row | null; details: ReactNode };

function hostAndModel(run: Row): (string | null)[] {
  const actor = run['created_by'] as Actor | null | undefined;
  const host = run['host'] ?? (actor?.kind === 'agent' ? actor.host : null);
  return [host ? String(host) : null, runModelText(run['model'], run['requested_model'])];
}

function drawnRun(name: string, marker: ReactNode, run: Row): Drawn {
  return {
    marker,
    head: (
      <>
        <span className="font-semibold">{name}</span>
        <Badge value={run['ended_at'] ? (run['outcome'] ?? 'ended') : 'running'} />
      </>
    ),
    facts: [run['stop_cause'] ? statusText(run['stop_cause']) : null, ...hostAndModel(run)],
    run,
    details: <RunDetails run={run} />,
  };
}

function findingsText(findings: ReviewFinding[]): string {
  const blocking = findings.filter((f) => f.blocking).length;
  return `${counted(findings.length, 'finding')}${blocking > 0 ? `, ${blocking} blocking` : ''}`;
}

/** A review by its number and verdict, or a panel reviewer's report, which has neither, as `number` null. */
function drawnReview(number: number | null, review: TaskReview, usageIn: string | null): Drawn {
  const verdict = String(review['verdict']);
  return {
    marker: <Avatar author="reviewer" size={MARKER.avatar} />,
    head: (
      <>
        <span className="font-semibold">{number === null ? PANEL_REPORT_NAME : `Review ${number}`}</span>
        {number === null ? null : <Badge value={VERDICT_STATUS[verdict] ?? verdict} />}
        {review.shared_with === null ? null : <span>branch review, shared with {review.shared_with} {review.shared_with === 1 ? 'task' : 'tasks'}</span>}
      </>
    ),
    facts: [findingsText(review.findings), review['carried_from'] ? 'carried over from an earlier review by a rebase' : null, ...(review.run ? hostAndModel(review.run) : []), usageIn && `same run as ${usageIn}, its tokens counted there`],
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
      <RunsLink id={check['id']}>Open this check run on Runs & Gates</RunsLink>
    </div>
  );
}

const CheckMarker = ({ icon: MarkerIcon }: { icon: Icon }) => (
  <span className={`grid shrink-0 place-items-center tmb-control text-fg-muted ${MARKER.tile}`}>
    <MarkerIcon size={MARKER.icon} aria-hidden="true" />
  </span>
);

function drawnCheck(check: TaskDetail['check_runs'][number]): Drawn {
  const failed = check.commands.filter((c) => c.status === 'failed').length;
  const commands = counted(check.commands.length, 'command');
  return {
    marker: <CheckMarker icon={ChecklistIcon} />,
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
  return {
    marker: <CheckMarker icon={CloudIcon} />,
    head: (
      <>
        <span>Failed remote check</span>
        <span className="font-semibold wrap-anywhere">{check.name}</span>
        <Badge value={endingStatus(check.ending)} />
      </>
    ),
    facts: [others.length === 0 ? 'may come from this task' : `may come from this task or ${counted(others.length, 'other')}`],
    details: <RemoteCheckDetails check={check} others={others} />,
  };
}

function drawn(entry: TimelineEntry, taskId: string): Drawn {
  switch (entry.kind) {
    case 'work':
      return drawnRun(`Work ${entry.number}`, <Avatar author="worker" size={MARKER.avatar} />, entry.run);
    case 'review':
      return drawnReview(entry.number, entry.review, entry.usageIn);
    case 'panel_report':
      return drawnReview(null, entry.review, entry.usageIn);
    case 'check':
      return drawnCheck(entry.check);
    case 'remote_check':
      return drawnRemoteCheck(entry.check, taskId);
    case 'run': {
      const role = String(entry.run['role']);
      return drawnRun(`Run by the ${role}`, <Avatar author={role} size={MARKER.avatar} />, entry.run);
    }
  }
}

function Entry({ entry, taskId, last }: { entry: TimelineEntry; taskId: string; last: boolean }) {
  const { marker, head, facts, run, details } = drawn(entry, taskId);
  const amount = run ? amountOf(run) : null;
  return (
    <li className="flex gap-3" data-timeline={entry.kind}>
      <div className="flex w-10 shrink-0 flex-col items-center">
        {marker}
        {last ? null : <span aria-hidden="true" className="w-0.5 flex-1 bg-(--tmb-line)" />}
      </div>
      <div className={`min-w-0 flex-1 ${last ? '' : 'pb-3'}`}>
        <Disclosure
          summary={
            <>
              {head}
              <Meta>
                {facts.filter((fact) => fact !== null).map((fact) => `${fact} · `)}
                <RelativeTime value={entry.startedAt} />
                {entry.endedAt ? ` · took ${durationText(Date.parse(entry.endedAt) - Date.parse(entry.startedAt))}` : null}
                {run ? <> · <TokenFigure total={runTokenTotal(run)} named /></> : null}
                {amount && amount.totals.length > 0 ? <> · <RunAmount amount={amount} /></> : null}
              </Meta>
            </>
          }
        >
          {details}
        </Disclosure>
      </div>
    </li>
  );
}

export function TimelineSection({ detail }: { detail: TaskDetail }) {
  const entries = taskTimeline(detail);
  return (
    <Section title="Timeline">
      {entries.length ? (
        <ol>
          {entries.map((entry, i) => (
            <Entry key={`${entry.kind}:${entry.id}`} entry={entry} taskId={String(detail.task['id'])} last={i === entries.length - 1} />
          ))}
        </ol>
      ) : (
        <Muted>No work, review or check run is recorded for this task yet.</Muted>
      )}
    </Section>
  );
}
