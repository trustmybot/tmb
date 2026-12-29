// The filters every chart reads: the Role menu, the Model button that folds vendor, family, model,
// model ID and effort, the Billing and Intent menus, how many filters are in force, a named chip per chosen value with its own remove button, and
// Clear filters. A chosen value that a higher choice excludes is dropped from the address.
import { XIcon } from '@primer/octicons-react';
import { BILLING_FIELD, type FilterChoice, type FilterField, FilterMenu, goChoices, ModelMenu, optionsOf, queryHref, removeChosen, useDropExcluded, valueName, CHIP, CHIP_CLEAR, CLEAR_ALL } from '../../shared/index.ts';
import { HoverHighlight } from '../../ui/index.ts';
import { activeFilterCount, clearFilterChanges, filterFields, ROLE_FIELD } from './filters.ts';
import { type InsightScope, useFilterOptions } from './reads.ts';

export function InsightFilters({ scope }: { scope: InsightScope }) {
  const q = useFilterOptions(scope);
  const count = activeFilterCount(scope.filters);
  const setValues = (field: FilterField, values: string[]) => goChoices([[field, values]]);
  const useOptions = (filters: FilterChoice) => useFilterOptions({ ...scope, filters });
  useDropExcluded(scope.filters, q);
  const fields = filterFields(q.data?.intents);
  const intent = fields.find((f) => f.key === 'intent')!;
  const menuOf = (field: FilterField) => <FilterMenu field={field} options={optionsOf(field, q.data)} chosen={scope.filters[field.key] ?? []} onChange={(values) => setValues(field, values)} />;
  const chips = fields.flatMap((f) => (scope.filters[f.key] ?? []).map((value) => ({ field: f, value, words: `${f.label}: ${valueName(f, value)}` })));
  return (
    <div className="min-w-0 space-y-2" data-filter-bar="">
      <div className="flex flex-wrap items-center gap-2">
        {menuOf(ROLE_FIELD)}
        <ModelMenu filters={scope.filters} useOptions={useOptions} onApply={goChoices} />
        {menuOf(BILLING_FIELD)}
        {menuOf(intent)}
        <span className="text-xs text-fg-muted" data-filter-count="">
          {count === 0 ? 'No filters' : count === 1 ? '1 filter' : `${count} filters`}
        </span>
      </div>
      {count > 0 && (
        <div data-hover-highlight-host="rows" className="flex flex-wrap items-center gap-2">
          <ul role="list" aria-label="Filters in force" className="flex flex-wrap items-center gap-2">
            {chips.map(({ field, value, words }) => (
              <li key={`${field.key}=${value}`} className={CHIP} data-filter-chip="">
                <span className="min-w-0 truncate">{words}</span>
                <button
                  type="button"
                  data-hover-highlight-row=""
                  aria-label={`Remove filter ${words}`}
                  className={CHIP_CLEAR}
                  onClick={() => removeChosen(field, value)}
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
          <HoverHighlight />
        </div>
      )}
    </div>
  );
}
