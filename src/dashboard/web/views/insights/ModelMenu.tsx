// The filters on a run's model, folded into one button that says the current choice in words and opens
// one setting at a time: Vendor, Family, Model and Effort, each listing the values the read offers under
// the choices above it, with how many runs and main sessions hold each.
import { CpuIcon } from '@primer/octicons-react';
import type { InsightFilterOptions } from '../../api/index.ts';
import type { FilterChoice, FilterField } from '../../shared/index.ts';
import { ChoicesGroup, type MenuSetting, SettingsMenu } from '../../ui/index.ts';
import { MODEL_FIELDS, modelSummary, optionsOf, settingWords } from './filters.ts';

export function ModelMenu({ filters, options, onChange }: { filters: FilterChoice; options: InsightFilterOptions | undefined; onChange: (field: FilterField, values: string[]) => void }) {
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
          choices={optionsOf(field, options).map(({ value, name, count }) => ({ value, label: name, count }))}
          chosen={filters[field.key] ?? []}
          onChange={(values) => onChange(field, values)}
        />
      ),
    }),
  );
  return <SettingsMenu name="Model" icon={CpuIcon} summary={modelSummary(filters)} summaryOnOneLine rows={rows} />;
}
