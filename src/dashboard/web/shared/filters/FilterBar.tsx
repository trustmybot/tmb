import { FilterIcon, XIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { Blankslate, ExpandingSearch, HoverHighlight } from '../../ui/index.ts';
import { facetOptions, type FilterField, type FilterPair, isNumberField, pairedFields, valueName } from './facets.ts';
import { FilterMenu } from './FilterMenu.tsx';
import { FilterPairMenu } from './FilterPairMenu.tsx';
import { queryHref, removeChosen } from './hashQuery.ts';
import type { ListQuery } from './useListQuery.ts';

export const CHIP = 'inline-flex max-w-full items-center gap-1 rounded-chip border border-(--tmb-line) bg-(--tmb-field) py-0.5 pr-1 pl-2 text-xs text-fg';
const CHIP_CLEAR_SHAPE =
  'inline-flex shrink-0 rounded-inner p-0.5 text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';
/** The same button where no highlight lights it. */
export const CHIP_CLEAR = `${CHIP_CLEAR_SHAPE} hover:bg-(--tmb-surface-hover)`;
export const CLEAR_ALL =
  'tmb-plain-link inline-flex items-center gap-1 rounded-inner px-1.5 py-0.5 text-xs text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

/** Each value chosen, in words: "Label: ui". */
export const chosenWords = (list: ListQuery): string[] =>
  list.fields.flatMap((f) => (list.choice[f.key] ?? []).map((v) => `${f.label}: ${valueName(f, v)}`));

/**
 * The list's search, one menu per field and a removable chip per value chosen, with one Clear filters control.
 * `rows` are the rows the search leaves, which the menus count. `pairs` are the page's declared pairs: each
 * draws its two fields as one button, in the place of whichever comes first in the bar.
 */
export function FilterBar({ list, rows, searchLabel, searchPlaceholder, pairs = [] }: { list: ListQuery; rows: readonly Row[]; searchLabel: string; searchPlaceholder: string; pairs?: readonly FilterPair[] }) {
  const offered = list.fields.filter((f): f is FilterField => !isNumberField(f));
  const paired = pairedFields(offered, pairs);
  const pairOf = (field: FilterField) => paired.find((fields) => fields.some((f) => f === field));
  const chips = list.fields.flatMap((f) =>
    (list.choice[f.key] ?? []).map((v) => ({ field: f, value: v, words: `${f.label}: ${valueName(f, v)}` })),
  );
  return (
    <div className="space-y-2" data-filter-bar="">
      <div className="flex flex-wrap items-center gap-2">
        <ExpandingSearch label={searchLabel} placeholder={searchPlaceholder} value={list.search} onValueChange={list.setSearch} openWidth="24rem" className="min-w-0" />
        {offered.map((f) =>
          pairOf(f) ? (
            f === offered.find((other) => pairOf(other) === pairOf(f)) && <FilterPairMenu key={f.key} fields={pairOf(f)!} rows={rows} narrowing={list.narrowing} choice={list.choice} onApply={list.setChoices} />
          ) : (
            <FilterMenu
              key={f.key}
              field={f}
              options={facetOptions(rows, list.narrowing, list.choice, f)}
              chosen={list.choice[f.key] ?? []}
              onChange={(values) => list.setValues(f, values)}
            />
          ),
        )}
      </div>
      {list.active && (
        <div data-hover-highlight-host="rows" className="flex flex-wrap items-center gap-2">
          {chips.length > 0 && (
            <ul role="list" aria-label="Filters in force" className="flex flex-wrap items-center gap-2">
              {chips.map(({ field, value, words }) => (
                <li key={`${field.key}=${value}`} className={CHIP} data-filter-chip="">
                  <span className="min-w-0 truncate">{words}</span>
                  <button
                    type="button"
                    data-hover-highlight-row=""
                    aria-label={`Remove filter ${words}`}
                    className={CHIP_CLEAR_SHAPE}
                    onClick={() => removeChosen(field, value)}
                  >
                    <XIcon size={12} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <a href={queryHref(list.clearChanges)} className={CLEAR_ALL}>
            <XIcon size={12} aria-hidden="true" />
            Clear filters
          </a>
          <HoverHighlight />
        </div>
      )}
    </div>
  );
}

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
