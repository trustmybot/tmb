// The filters on a run's model, collapsed into one button that says the current choice in words and opens
// one setting at a time: Vendor, Family, Model and Effort, each listing the values the read offers under
// the choices above it, with how many runs and main sessions hold each.
import { CpuIcon } from '@primer/octicons-react';
import type { InsightFilterOptions } from '../../api/index.ts';
import { ChoicesGroup, type MenuSetting, SettingsMenu } from '../../ui/index.ts';
import type { FilterChoice, FilterField } from './facets.ts';
import { MODEL_FIELDS, modelSummary, optionsOf, settingWords } from './modelFilters.ts';

export interface ModelMenuProps {
  filters: FilterChoice;
  options: InsightFilterOptions | undefined;
  onChange: (field: FilterField, values: string[]) => void;
  /** Why the menu cannot be opened, in words, shown as its tooltip; it opens when left out. */
  disabledReason?: string;
}

export function ModelMenu({ filters, options, onChange, disabledReason }: ModelMenuProps) {
  const rows = MODEL_FIELDS.map(
    (field): MenuSetting => ({
      key: field.key,
      label: field.label,
      icon: field.icon,
      current: settingWords(field, filters),
      choices: (
        <ChoicesGroup
          label={field.label}
          allLabel={`All ${field.plural}`}
          choices={optionsOf(field, options).map(({ value, name, count, title }) => ({ value, label: name, count, title }))}
          chosen={filters[field.key] ?? []}
          onChange={(values) => onChange(field, values)}
        />
      ),
    }),
  );
  return <SettingsMenu name="Model" icon={CpuIcon} summary={modelSummary(filters)} summaryOnOneLine rows={rows} disabledReason={disabledReason} />;
}
