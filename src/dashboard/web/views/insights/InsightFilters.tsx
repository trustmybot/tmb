// The filters every chart reads: the Role menu, the Model button that folds vendor, family, model and
// effort, how many filters are in force, a named chip per chosen value with its own remove button, and
// Clear filters. A chosen value that a higher choice excludes is dropped from the address.
import { XIcon } from '@primer/octicons-react';
import { useEffect } from 'react';
import { type FilterField, FilterMenu, goQuery, paramValues, queryHref, valueName } from '../../shared/index.ts';
import { activeFilterCount, clearFilterChanges, excludedChanges, FILTER_FIELDS, optionsOf, ROLE_FIELD } from './filters.ts';
import { ModelMenu } from './ModelMenu.tsx';
import { type InsightScope, useFilterOptions } from './reads.ts';

const CHIP = 'inline-flex max-w-full items-center gap-1 rounded-chip border border-(--tmb-line) bg-(--tmb-field) py-0.5 pr-1 pl-2 text-xs text-fg';
const CHIP_CLEAR =
  'inline-flex shrink-0 rounded-inner p-0.5 text-fg-muted hover:bg-(--tmb-surface-hover) hover:text-fg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';
const CLEAR_ALL =
  'inline-flex items-center gap-1 rounded-inner px-1.5 py-0.5 text-xs text-fg-muted hover:text-fg hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

export function InsightFilters({ scope }: { scope: InsightScope }) {
  const q = useFilterOptions(scope);
  const count = activeFilterCount(scope.filters);
  const setValues = (field: FilterField, values: string[]) => goQuery({ [field.key]: paramValues(field, values) });
  const current = q.isPlaceholderData ? undefined : q.data;
  useEffect(() => {
    const changes = current && excludedChanges(scope.filters, current);
    if (changes) window.location.replace(queryHref(changes));
  }, [current, scope.filters]);
  const chips = FILTER_FIELDS.flatMap((f) => (scope.filters[f.key] ?? []).map((value) => ({ field: f, value, words: `${f.label}: ${valueName(f, value)}` })));
  return (
    <div className="min-w-0 space-y-2" data-filter-bar="">
      <div className="flex flex-wrap items-center gap-2">
        <FilterMenu field={ROLE_FIELD} options={optionsOf(ROLE_FIELD, q.data)} chosen={scope.filters[ROLE_FIELD.key] ?? []} onChange={(values) => setValues(ROLE_FIELD, values)} />
        <ModelMenu filters={scope.filters} options={q.data} onChange={setValues} />
        <span className="text-xs text-fg-muted" data-filter-count="">
          {count === 0 ? 'No filters' : count === 1 ? '1 filter' : `${count} filters`}
        </span>
      </div>
      {count > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <ul role="list" aria-label="Filters in force" className="flex flex-wrap items-center gap-2">
            {chips.map(({ field, value, words }) => (
              <li key={`${field.key}=${value}`} className={CHIP} data-filter-chip="">
                <span className="min-w-0 truncate">{words}</span>
                <button
                  type="button"
                  aria-label={`Remove filter ${words}`}
                  className={CHIP_CLEAR}
                  onClick={() => setValues(field, (scope.filters[field.key] ?? []).filter((x) => x !== value))}
                >
                  <XIcon size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          <a href={queryHref(clearFilterChanges())} className={CLEAR_ALL}>
            <XIcon size={12} aria-hidden="true" />
            Clear filters
          </a>
        </div>
      )}
    </div>
  );
}
