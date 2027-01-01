// The decisions of the change, and the notes that hold a link: each with its text, who decided, and its status with the links that give it.
import type { DecisionStatus, TraceDetail, TracedDecision, TraceRecord } from '../../api/index.ts';
import { Badge, EntryKind, EntryRow, exactCount, Facts, MarkerTile, TraceLink } from '../../shared/index.ts';
import { Markdown, RelativeTime } from '../../ui/index.ts';
import { Muted, Section } from '../tasks/index.ts';
import { FoldedList, Part } from './FoldedList.tsx';
import { ICON, kindWords, LinkWords, OnIssue, RecordLine, RecordLink, recordName } from './records.tsx';

const DECIDED_BY: Readonly<Record<TracedDecision['decided_by'], string>> = { user: 'decided by the user', planner: 'decided by the planner', 'not recorded': 'who decided is not recorded' };
const WRITTEN_BY: Readonly<Record<TracedDecision['decided_by'], string>> = { user: 'written by the user', planner: 'written by the planner', 'not recorded': 'who wrote it is not recorded' };

/** What stands before and after the record that gives a status. */
const CAUSE_WORDS: Readonly<Record<DecisionStatus, readonly [string, string]>> = {
  replaced: ['Replaced by ', ''],
  'in conflict': ['In conflict with ', ''],
  waiting: ['Waits on ', ', which is open'],
  'due another look': ['It waited on ', ', which is closed now'],
  narrowed: ['Narrowed by ', ''],
  'no later link recorded': ['', ''],
};

const LINE = 'text-xs wrap-anywhere text-fg-muted';

function Entry({ decision: { entry, text, at, decided_by: decidedBy, status, because, applies_to: appliesTo }, isStart, rail }: { decision: TracedDecision; isStart: boolean; rail: boolean }) {
  return (
    <EntryRow
      data-decision={entry.id}
      entryId={entry.id}
      oneLine
      rail={rail}
      marker={<MarkerTile icon={ICON[entry.kind]} />}
      summary={
        <span className="flex min-w-0 flex-1 flex-col gap-y-1">
          <span className="line-clamp-2 wrap-anywhere">{recordName(entry)}</span>
          <span data-decision-facts className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
            <EntryKind>{kindWords(entry)}</EntryKind>
            <Badge value={status} />
            <span>
              <Facts facts={[(entry.kind === 'decision' ? DECIDED_BY : WRITTEN_BY)[decidedBy], <RelativeTime value={at} />]} />
            </span>
          </span>
        </span>
      }
      below={
        <>
          {because.map(({ status: each, other, reason }) => (
            <p key={`${each} ${other.id} ${reason}`} className={LINE}>
              {CAUSE_WORDS[each][0]}
              <RecordLink record={other} short className="tmb-link" />
              {`${CAUSE_WORDS[each][1]}: ${reason}`}
            </p>
          ))}
          {appliesTo.map(({ record, reason }) => (
            <p key={record.id} className={LINE}>
              Applies to <RecordLink record={record} short className="tmb-link" />
              {`: ${reason}`}
            </p>
          ))}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
            <OnIssue record={entry} />
            {isStart ? <span>This trace starts here</span> : <TraceLink kind={entry.kind} id={entry.id} />}
          </p>
        </>
      }
    >
      <Markdown>{text}</Markdown>
    </EntryRow>
  );
}

type DecisionsProps = { detail: Pick<TraceDetail, 'start' | 'decisions' | 'linked_entries' | 'without_decision'> };

export function Decisions({ detail: { start, decisions, linked_entries: linked, without_decision: without } }: DecisionsProps) {
  return (
    <Section title="Decisions" total={decisions.length === 0 ? null : `${exactCount(decisions.length)}, newest first`}>
      <div className="space-y-5">
        {decisions.length === 0 ? <Muted>No decision is recorded for this change.</Muted> : <FoldedList name="Decisions" items={decisions} rowOf={(decision, isFollowed) => <Entry key={decision.entry.id} decision={decision} isStart={decision.entry.id === start.id} rail={isFollowed} />} />}
        {without.length > 0 ? (
          <Part title="No Recorded Reason">
            <Muted>These issues have work and no decision.</Muted>
            <FoldedList name="No Recorded Reason" className="space-y-1.5 text-sm" items={without} rowOf={(issue: TraceRecord) => <li key={issue.id}><RecordLine record={issue} /></li>} />
          </Part>
        ) : null}
        {linked.length > 0 ? (
          <Part title="Linked From Other Issues">
            <FoldedList
              name="Linked From Other Issues"
              items={linked}
              rowOf={({ entry, status, link }, isFollowed) => (
                <EntryRow
                  key={`${entry.id} ${link.relation} ${link.from.id} ${link.to.id} ${link.reason}`}
                  rail={isFollowed}
                  marker={<MarkerTile icon={ICON[entry.kind]} />}
                  summary={<><RecordLine record={entry} /><Badge value={status} /></>}
                  below={
                    <>
                      <LinkWords link={link} itself={entry.id} start={start} />
                      <p className={LINE}><OnIssue record={entry} /></p>
                    </>
                  }
                />
              )}
            />
          </Part>
        ) : null}
      </div>
    </Section>
  );
}
