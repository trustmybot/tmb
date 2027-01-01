// What rests on the decision the trace starts from: three confirmed groups, each entry with its reason, and apart from them what only mentions it in text.
import type { TraceDetail, TraceRecord } from '../../api/index.ts';
import { EntryRow, MarkerTile } from '../../shared/index.ts';
import { Muted, Section } from '../tasks/index.ts';
import { FoldedList, Part } from './FoldedList.tsx';
import { ICON, kindWords, LinkWords, OnIssue, PullRequests, RecordLine, RecordLink, RecordState } from './records.tsx';

/** A field of a task's spec is named by its path, such as `spec.intent`. */
const fieldWords = (field: string): string => field.replace(/^spec\./, 'spec, under ').replaceAll('_', ' ');

type Affected = NonNullable<TraceDetail['affected']>;
type Resting = Affected['open_work'][number];

function Group({ title, none, entries, start }: { title: string; none: string; entries: readonly Resting[]; start: TraceRecord }) {
  return (
    <Part title={title}>
      {entries.length === 0 ? (
        <Muted>{none}</Muted>
      ) : (
        <FoldedList
          name={title}
          items={entries}
          rowOf={({ record, pull_requests: pullRequests, because }, isFollowed) => (
            <EntryRow
              key={record.id}
              rail={isFollowed}
              marker={<MarkerTile icon={ICON[record.kind]} />}
              summary={<RecordLine record={record} />}
              below={
                <>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted empty:hidden">
                    <OnIssue record={record} />
                    <PullRequests pullRequests={pullRequests} />
                  </p>
                  {because.map((link) => (
                    <LinkWords key={`${link.relation} ${link.from.id} ${link.to.id} ${link.reason}`} link={link} itself={record.id} start={start} />
                  ))}
                </>
              }
            />
          )}
        />
      )}
    </Part>
  );
}

function PossibleConnections({ possible, start }: { possible: Affected['possible']; start: TraceRecord }) {
  const startWords = kindWords(start).toLowerCase();
  return (
    <Section title="Possible Connections">
      <div data-possible className="space-y-3 rounded-card border border-dashed border-(--tmb-line-strong) px-4 py-3 text-xs text-fg-muted">
        {possible.length === 0 ? (
          <p>{`No other text mentions this ${startWords} or its issue.`}</p>
        ) : (
          <>
            <p>{`These only mention this ${startWords} or its issue in text. No link is recorded, and they may not be related.`}</p>
            <FoldedList
              name="Possible Connections"
              className="space-y-3"
              items={possible}
              rowOf={({ record, where: { names, field, line, mention } }) => (
                <li key={record.id} className="space-y-0.5">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>{kindWords(record)}</span>
                    <RecordLink record={record} />
                    <RecordState record={record} />
                    <OnIssue record={record} />
                  </p>
                  <p className="wrap-anywhere">{`Names ${names === 'decision' ? `this ${startWords}` : 'only its issue'}, as “${mention}”, at line ${line} of its ${fieldWords(field)}.`}</p>
                </li>
              )}
            />
          </>
        )}
      </div>
    </Section>
  );
}

export function WhatRestsOnIt({ affected: { open_work: openWork, merged, follow_ups: followUps, possible }, start }: { affected: Affected; start: TraceRecord }) {
  return (
    <>
      <Section title="What Rests on This">
        <div className="space-y-5">
          <Group title="Open Work" none="No open work rests on it." entries={openWork} start={start} />
          <Group title="Merged, Worth Another Look" none="No merged change rests on it." entries={merged} start={start} />
          <Group title="Follow-ups" none="No other decision, note or blocked issue follows from it." entries={followUps} start={start} />
        </div>
      </Section>
      <PossibleConnections possible={possible} start={start} />
    </>
  );
}
