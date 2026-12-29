// What the Code page's searches share: the results below the box in groups, and the keys that move through
// them and open one.
import type { Icon } from '@primer/octicons-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from 'react';
import { EntryKind } from '../../shared/index.ts';
import { HoverHighlight } from '../../ui/index.ts';

export const SHORTEST_SEARCH = 2;

export type Entry = { key: string; href: string; icon: Icon; kind?: string; name: string; detail?: string };
/** A group of results; `first` is its first entry's place among all that the arrow keys move through, and `more` says that others match. */
export type Group = { label: string; first: number; entries: Entry[]; more?: string };

export function placed(groups: Omit<Group, 'first'>[]): Group[] {
  let first = 0;
  return groups
    .filter((group) => group.entries.length > 0)
    .map((group) => {
      const at = { ...group, first };
      first += group.entries.length;
      return at;
    });
}

type OptionProps = (index: number) => { id: string; role: string; 'aria-selected': boolean; href: string; onClick: () => void };

/**
 * The result a person moved to and the keys that move it. It holds while the results around it change,
 * and is forgotten when `within`, what the search looks in, changes: each repo's graph has ids of its own.
 */
export function useResultList({ groups, within, onOpen }: { groups: Group[] | null; within: string; onOpen: () => void }) {
  const [movedTo, setMovedTo] = useState<string | null>(null);
  const [movedIn, setMovedIn] = useState(within);
  if (movedIn !== within) {
    setMovedIn(within);
    setMovedTo(null);
  }
  const listId = useId();
  const results = groups?.flatMap(({ label, entries }) => entries.map(({ key, href }) => ({ key: `${label} ${key}`, href }))) ?? [];
  const at = results.findIndex(({ key }) => key === movedTo);
  const optionId = (index: number) => `${listId}-${index}`;
  const activeId = at === -1 ? undefined : optionId(at);

  useEffect(() => {
    if (activeId !== undefined) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' });
  }, [activeId]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing || results.length === 0) return;
    if (e.key === 'ArrowDown') setMovedTo(results[(at + 1) % results.length]!.key);
    else if (e.key === 'ArrowUp') setMovedTo(results.at(at <= 0 ? -1 : at - 1)!.key);
    else if (e.key === 'Enter' && results[at] !== undefined) {
      window.location.hash = results[at].href;
      onOpen();
    } else return;
    e.preventDefault();
  };
  const optionProps: OptionProps = (index) => ({ id: optionId(index), role: 'option', 'aria-selected': index === at, href: results[index]!.href, onClick: onOpen });

  return {
    forget: () => setMovedTo(null),
    inputProps: { role: 'combobox', autoComplete: 'off', 'aria-autocomplete': 'list', 'aria-expanded': results.length > 0, 'aria-controls': listId, 'aria-activedescendant': activeId, onKeyDown } as const,
    listProps: { id: listId, optionProps },
  };
}

export const ResultPanel = ({ children }: { children: ReactNode }) => (
  <div data-search-results data-hover-highlight-host="rows" className="absolute top-full left-0 z-10 mt-1 max-h-[min(36rem,70vh)] w-full overflow-auto rounded-control border border-(--tmb-line-strong) bg-(--tmb-popover) text-sm shadow-(--shadow-floating-small)">
    {children}
    <HoverHighlight />
  </div>
);

export const Said = ({ children }: { children: ReactNode }) => <p role="status" className="px-3 py-2 text-fg-muted wrap-anywhere">{children}</p>;

const OPTION = 'block min-w-0 px-3 py-1.5 aria-selected:outline-2 aria-selected:-outline-offset-2 aria-selected:outline-(--tmb-teal)';

export const Results = ({ id, groups, isEarlier = false, optionProps }: { id: string; groups: Group[]; isEarlier?: boolean; optionProps: OptionProps }) => (
  <div id={id} role="listbox" aria-label="Search results" data-earlier-results={isEarlier || undefined} className={isEarlier ? 'opacity-60' : undefined}>
    {groups.map(({ label, first, entries, more }) => (
      <div key={label} role="group" aria-label={label} data-search-group={label} className="border-t border-(--tmb-line) py-1 first:border-t-0">
        <div aria-hidden="true" className="px-3 py-1 text-xs font-semibold text-fg-muted">{label}</div>
        {entries.map((entry, i) => (
          <a key={entry.key} data-search-entry data-hover-highlight-row="" className={OPTION} {...optionProps(first + i)}>
            <span className="flex min-w-0 items-center gap-2">
              <entry.icon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
              {entry.kind === undefined ? null : <EntryKind>{entry.kind}</EntryKind>}
              <span title={entry.name} className="min-w-0 truncate font-semibold text-fg">{entry.name}</span>
            </span>
            {entry.detail === undefined ? null : <span className="block truncate pl-6 text-xs text-fg-muted">{entry.detail}</span>}
          </a>
        ))}
        {more === undefined ? null : <p className="m-0 px-3 py-1 pl-9 text-xs text-fg-muted">{more}</p>}
      </div>
    ))}
  </div>
);
