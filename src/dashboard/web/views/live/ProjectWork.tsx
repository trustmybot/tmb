import { useId, useRef, useState } from 'react';
import type { LiveProject, LiveProjects } from '../../api/index.ts';
import { LoadMoreOnScroll } from '../../shared/index.ts';
import { Box, CounterLabel, HoverHighlight, useOverflow } from '../../ui/index.ts';
import { focusedItemId, type OpenItems, useOpenItems } from './keptPlace.ts';
import { type Entry, type Group, groupsOf, togetherWords } from './projectWords.ts';
import { WorkItem } from './WorkItem.tsx';

/** How many rows of a long list are drawn at first, and how many more each time the reader comes near their end. */
const ROWS_AT_ONCE = 30;
/** The most rows that stand whole beside the cards, where a longer group gives up height and scrolls. */
const SHORT_ROWS = 3;

export function WorkItems({ entries, openItems: { isOpen, toggle }, now }: { entries: readonly Entry[]; openItems: OpenItems; now: number }) {
  const [drawn, setDrawn] = useState(ROWS_AT_ONCE);
  const box = useRef<HTMLDivElement>(null);
  const overflow = useOverflow(box, 'y');
  const focused = focusedItemId();
  // A refresh that puts items before the one the reader is at never leaves it undrawn.
  const reached = entries.reduce((last, { id }, at) => (id === focused || isOpen(id) ? at + 1 : last), 0);
  if (reached > drawn) setDrawn(reached);
  return (
    <div ref={box} data-hover-highlight-host="rows" data-more-before={overflow.before ? '' : undefined} data-more-after={overflow.after ? '' : undefined} className="tmb-live-rows @container">
      <ul>
        {entries.slice(0, drawn).map((entry) => (
          <WorkItem key={entry.id} entry={entry} isOpen={isOpen(entry.id)} onToggle={() => toggle(entry.id)} now={now} />
        ))}
      </ul>
      {drawn < entries.length && <LoadMoreOnScroll key={drawn} onMore={() => setDrawn(drawn + ROWS_AT_ONCE)} />}
      <HoverHighlight />
    </div>
  );
}

function GroupCard({ group: { key, label, note, empty, entries }, openItems, isSearching, now }: { group: Group; openItems: OpenItems; isSearching: boolean; now: number }) {
  const headingId = useId();
  return (
    <Box hoverHighlight={false} role="region" aria-labelledby={headingId} className="tmb-live-group min-w-0" data-live-group={key} data-long={entries.length > SHORT_ROWS ? '' : undefined}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-(--tmb-line) px-4 py-2.5">
        <h4 id={headingId} className="text-sm font-semibold text-fg">{label}</h4>
        <CounterLabel>{entries.length}</CounterLabel>
        {note !== null && <span className="text-xs text-fg-muted">{note}</span>}
      </div>
      {entries.length > 0 ? <WorkItems entries={entries} openItems={openItems} now={now} /> : <p className="px-4 py-3 text-sm text-fg-muted">{isSearching ? 'Nothing here matches the search.' : empty}</p>}
    </Box>
  );
}

type ProjectWorkProps = { project: LiveProject; answer: LiveProjects; isSearching: boolean; isWide: boolean; now: number };

/** The chosen project's work in its four groups, under its name where its card does not stand right above. */
export function ProjectWork({ project, answer, isSearching, isWide, now }: ProjectWorkProps) {
  const together = togetherWords(project, answer);
  const headingId = useId();
  const openItems = useOpenItems();
  return (
    <section aria-labelledby={headingId} className="tmb-live-work" data-live-work={project.name} data-tour="live-work">
      <div className={isWide || together !== null ? 'space-y-1' : 'sr-only'}>
        <h3 id={headingId} className={isWide ? 'text-xl font-normal wrap-anywhere text-fg' : 'sr-only'}>{project.name}</h3>
        {together !== null && <p className="text-xs text-fg-muted">{together}</p>}
      </div>
      {groupsOf(project, answer.days).map((group) => (
        <GroupCard key={group.key} group={group} openItems={openItems} isSearching={isSearching} now={now} />
      ))}
    </section>
  );
}
