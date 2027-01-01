import { FilterIcon, XIcon } from '@primer/octicons-react';
import { Blankslate, HoverHighlight } from '../../ui/index.ts';
import { valueName } from './facets.ts';
import { queryHref } from './hashQuery.ts';
import type { ListQuery } from './useListQuery.ts';

export const CHIP = 'inline-flex max-w-full items-center gap-1 rounded-chip border border-(--tmb-line) bg-(--tmb-field) py-0.5 pr-1 pl-2 text-xs text-fg';
export const CHIP_CLEAR =
  'inline-flex shrink-0 rounded-inner p-0.5 text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';
export const CLEAR_ALL =
  'tmb-plain-link inline-flex items-center gap-1 rounded-inner px-1.5 py-0.5 text-xs text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

/** Each value chosen, in words: "Label: ui". */
export const chosenWords = (list: ListQuery): string[] =>
  list.fields.flatMap((f) => (list.choice[f.key] ?? []).map((v) => `${f.label}: ${valueName(f, v)}`));

/** The empty state of a list its filters leave empty: it names them and offers to clear them. */
export function FilteredEmpty({ list, noun }: { list: ListQuery; noun: string }) {
  const named = [...chosenWords(list), ...(list.needle ? [`search “${list.search.trim()}”`] : [])];
  return (
    <Blankslate
      icon={FilterIcon}
      heading={named.length > 0 ? `No ${noun} match these filters` : `No ${noun} yet`}
      description={named.length > 0 ? `Filters in force: ${named.join(', ')}.` : undefined}
      action={
        named.length > 0 && (
          <a data-hover-highlight-host="" href={queryHref(list.clearChanges)} className="tmb-control inline-flex h-(--tmb-ctl-h) items-center gap-2 px-3 text-[0.8125rem] text-fg hover:border-(--tmb-line-strong)">
            <XIcon size={14} aria-hidden="true" />
            Clear filters
            <HoverHighlight />
          </a>
        )
      }
    />
  );
}
