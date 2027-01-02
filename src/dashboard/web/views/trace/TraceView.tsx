// The Trace page: one change followed from a record of it, top to bottom from its goal to what still waits. It shows what the engine's trace answers and works nothing out.
import { Fragment } from 'react';
import { CrossReferenceIcon } from '@primer/octicons-react';
import { type TraceDetail, type TraceRecord, useApi } from '../../api/index.ts';
import { BackButton, EntryKind, Loading, pageHref } from '../../shared/index.ts';
import { Blankslate, DescriptionList } from '../../ui/index.ts';
import { Muted, Section } from '../tasks/index.ts';
import { WhatRestsOnIt } from './Affected.tsx';
import { Decisions } from './Decisions.tsx';
import { kindWords, OnIssue, RecordLink, RecordState } from './records.tsx';
import { LinkedIssues, Waiting } from './Waiting.tsx';
import { Work } from './Work.tsx';

function Start({ start }: { start: TraceRecord }) {
  return (
    <div className="space-y-2 border-b border-(--borderColor-default) pb-4">
      <EntryKind>{`Trace of ${/^[aeiou]/i.test(kindWords(start)) ? 'an' : 'a'} ${kindWords(start).toLowerCase()}`}</EntryKind>
      <h2 className="line-clamp-4 text-2xl leading-tight text-fg md:text-[32px]"><RecordLink record={start} /></h2>
      <p className="flex flex-wrap items-center gap-2 text-sm text-fg-muted empty:hidden">
        <RecordState record={start} />
        <OnIssue record={start} />
      </p>
    </div>
  );
}

type Goal = TraceDetail['goal'][number];

const MilestoneName = ({ milestone }: { milestone: NonNullable<Goal['milestone']> }) =>
  milestone.id === null ? milestone.title : <a href={pageHref(`milestones/${encodeURIComponent(milestone.id)}`)} className="tmb-link">{milestone.title}</a>;

function GoalOf({ goal: { issue, parents, milestone } }: { goal: Goal }) {
  return (
    <DescriptionList
      items={[
        { term: 'Issue', detail: <RecordLink record={issue} className="tmb-link" /> },
        {
          term: 'Part of',
          detail:
            parents.length === 0
              ? 'No parent issue'
              : parents.map((parent, i) => (
                  <Fragment key={parent.id}>
                    {i > 0 ? ', which is part of ' : null}
                    <RecordLink record={parent} className="tmb-link" />
                  </Fragment>
                )),
        },
        { term: 'Milestone', detail: milestone === null ? 'No milestone' : <MilestoneName milestone={milestone} /> },
      ]}
    />
  );
}

export function TracePage({ detail }: { detail: TraceDetail }) {
  const { start, goal, affected } = detail;
  return (
    <div className="space-y-8">
      <Start start={start} />
      <Section title="Goal">
        {goal.length === 0 ? <Muted>This pull request is linked to no issue, so no goal is recorded.</Muted> : <div className="space-y-4">{goal.map((each) => <GoalOf key={each.issue.id} goal={each} />)}</div>}
      </Section>
      {affected === null ? null : <WhatRestsOnIt affected={affected} start={start} />}
      <Decisions detail={detail} />
      <Work tasks={detail.tasks} others={detail.other_pull_requests} />
      <Waiting waiting={detail.waiting} />
      <LinkedIssues links={detail.linked_issues} start={start} />
    </div>
  );
}

function TraceRead({ kind, id }: { kind: string; id: string }) {
  const q = useApi<TraceDetail>(`trace/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`);
  return <Loading q={q}>{(detail) => <TracePage key={id} detail={detail} />}</Loading>;
}

export const TraceView = ({ kind, id }: { kind: string | undefined; id: string | undefined }) => (
  <div className="space-y-6">
    <BackButton page="issues" />
    {kind === undefined || id === undefined ? (
      <Blankslate icon={CrossReferenceIcon} heading="No Record Chosen" description="Press Trace on an issue, a task, a pull request or a decision to follow it." />
    ) : (
      <TraceRead kind={kind} id={id} />
    )}
  </div>
);
