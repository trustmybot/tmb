import { useId, useState } from 'react';
import type { LiveProject, LiveProjects } from '../../api/index.ts';
import { LoadMoreOnScroll } from '../../shared/index.ts';
import { Box, CounterLabel, HoverHighlight } from '../../ui/index.ts';
import { type Entry, type Group, groupsOf, togetherWords } from './projectWords.ts';
import { WorkItem } from './WorkItem.tsx';

/** How many rows of a long list are drawn at first, and how many more each time the reader comes near their end. */
const ROWS_AT_ONCE = 30;
/** The most rows that stand whole beside the cards, where a longer group gives up height and scrolls. */
const SHORT_ROWS = 3;

export function WorkItems({ entries, now }: { entries: readonly Entry[]; now: number }) {
  const [drawn, setDrawn] = useState(ROWS_AT_ONCE);
  return (
    <div data-hover-highlight-host="rows" className="tmb-live-rows @container">
      <ul>
        {entries.slice(0, drawn).map((entry) => (
          <WorkItem key={entry.id} entry={entry} now={now} />
        ))}
      </ul>
      {drawn < entries.length && <LoadMoreOnScroll key={drawn} onMore={() => setDrawn(drawn + ROWS_AT_ONCE)} />}
      <HoverHighlight />
    </div>
  );
}

function GroupCard({ group: { key, label, note, empty, entries }, isSearching, now }: { group: Group; isSearching: boolean; now: number }) {
  const headingId = useId();
  return (
    <Box hoverHighlight={false} role="region" aria-labelledby={headingId} className="tmb-live-group min-w-0" data-live-group={key} data-long={entries.length > SHORT_ROWS ? '' : undefined}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-(--tmb-line) px-4 py-2.5">
        <h4 id={headingId} className="text-sm font-semibold text-fg">{label}</h4>
        <CounterLabel>{entries.length}</CounterLabel>
        {note !== null && <span className="text-xs text-fg-muted">{note}</span>}
      </div>
      {entries.length > 0 ? <WorkItems entries={entries} now={now} /> : <p className="px-4 py-3 text-sm text-fg-muted">{isSearching ? 'Nothing here matches the search.' : empty}</p>}
    </Box>
  );
}

type ProjectWorkProps = { project: LiveProject; answer: LiveProjects; isSearching: boolean; isWide: boolean; now: number };

/** The chosen project's work in its four groups, under its name where its card does not stand right above. */
export function ProjectWork({ project, answer, isSearching, isWide, now }: ProjectWorkProps) {
  const together = togetherWords(project, answer);
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="tmb-live-work" data-live-work={project.name} data-tour="live-work">
      <div className={isWide || together !== null ? 'space-y-1' : 'sr-only'}>
        <h3 id={headingId} className={isWide ? 'text-xl font-normal wrap-anywhere text-fg' : 'sr-only'}>{project.name}</h3>
        {together !== null && <p className="text-xs text-fg-muted">{together}</p>}
      </div>
      {groupsOf(project, answer.days).map((group) => (
        <GroupCard key={group.key} group={group} isSearching={isSearching} now={now} />
      ))}
    </section>
  );
}
