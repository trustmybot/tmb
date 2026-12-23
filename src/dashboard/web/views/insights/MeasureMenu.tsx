// What the whole page draws its usage in, tokens or an amount, collapsed into one button that names the
// current choice with its icon. The other one stays in every tooltip and table.
import { goQuery } from '../../shared/index.ts';
import { ChoiceGroup, SettingsMenu } from '../../ui/index.ts';
import { MEASURE_CHOICES, measureChange, type UsageMeasure } from './measure.ts';

export function MeasureMenu({ measure }: { measure: UsageMeasure }) {
  const { label, icon } = MEASURE_CHOICES.find(({ value }) => value === measure)!;
  const choices = <ChoiceGroup label="Measure" choices={MEASURE_CHOICES} value={measure} onPick={(next) => goQuery(measureChange(next))} />;
  return <SettingsMenu name="Measure" icon={icon} summary={label} rows={[{ key: 'measure', label: 'Measure', icon, current: label, choices }]} />;
}
