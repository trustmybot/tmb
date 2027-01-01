// What still waits on the change: its open tasks and its required outcomes not ticked, then the issues linked to it.
import type { TraceDetail, TraceLink, TraceRecord } from '../../api/index.ts';
import { EntryKind } from '../../shared/index.ts';
import { Markdown } from '../../ui/index.ts';
import { Muted, Section } from '../tasks/index.ts';
import { FoldedList, Part } from './FoldedList.tsx';
import { LinkWords, RecordLine, RecordLink } from './records.tsx';

const ROWS = 'space-y-2 text-sm';
const OUTCOME_WORDS: Readonly<Record<string, string>> = { unmet: 'Not ticked', blocked: 'Blocked' };

export function Waiting({ waiting: { tasks, issues } }: { waiting: TraceDetail['waiting'] }) {
  const outcomes = issues.flatMap(({ issue, outcomes }) => outcomes.map((outcome) => ({ issue, ...outcome })));
  return (
    <Section title="Waiting">
      <div className="space-y-5">
        <Part title="Open Tasks">
          {tasks.length === 0 ? <Muted>No task is open.</Muted> : <FoldedList name="Open Tasks" className={ROWS} items={tasks} rowOf={(task) => <li key={task.id}><RecordLine record={task} /></li>} />}
        </Part>
        <Part title="Outcomes Not Ticked">
          {outcomes.length === 0 ? (
            <Muted>No required outcome waits to be ticked.</Muted>
          ) : (
            <FoldedList
              name="Outcomes Not Ticked"
              className={ROWS}
              items={outcomes.map((outcome, place) => ({ ...outcome, place }))}
              rowOf={({ issue, status, evidence, place }) => (
                <li key={place} className="space-y-0.5">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <EntryKind>{OUTCOME_WORDS[status] ?? status}</EntryKind>
                    <Markdown inline className="min-w-0 wrap-anywhere">{evidence}</Markdown>
                  </p>
                  <p className="text-xs text-fg-muted">on <RecordLink record={issue} short /></p>
                </li>
              )}
            />
          )}
        </Part>
      </div>
    </Section>
  );
}

export function LinkedIssues({ links, start }: { links: readonly TraceLink[]; start: TraceRecord }) {
  return (
    <Section title="Linked Issues">
      {links.length === 0 ? <Muted>No other issue is linked.</Muted> : <FoldedList name="Linked Issues" className={ROWS} items={links} rowOf={(link) => <li key={`${link.relation} ${link.from.id} ${link.to.id}`}><LinkWords link={link} start={start} /></li>} />}
    </Section>
  );
}
