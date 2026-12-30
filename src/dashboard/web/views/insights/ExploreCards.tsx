// The Explore section: one menu that builds the pivot, kept in the address; and the pivot as a chart, its rows the
// card's table. Series are named in the legend and periods by number, never by colour alone.
import { GitBranchIcon, NumberIcon, StackIcon, TableIcon } from '@primer/octicons-react';
import { Sigma } from 'lucide-react';
import { type InsightExplore, type PivotDimension, useApi } from '../../api/index.ts';
import { type Column, DataTable, goQuery, useListParams, useRepoFilter } from '../../shared/index.ts';
import { BarList, browserTzOffset, ChoiceGroup, ColumnChart, type MenuSetting, SettingsMenu } from '../../ui/index.ts';
import {
  choicesOf,
  groupChange,
  PIVOT_AGGREGATE_PARAM,
  PIVOT_AGGREGATE_WORDS,
  PIVOT_DIMENSION_WORDS,
  PIVOT_MEASURE_PARAM,
  PIVOT_MEASURE_WORDS,
  PIVOT_SPLIT_PARAM,
  pivotModel,
  pivotOfAddress,
  pivotParams,
  pivotTitle,
} from './explore.ts';
import { InsightCard } from './InsightCard.tsx';
import { Wide } from './ModelCards.tsx';
import { type InsightName, insightRead, type InsightScope } from './reads.ts';
import { Remarks } from './Section.tsx';

const NO_SPLIT = 'none';
const MEASURE_CHOICES = Object.entries(PIVOT_MEASURE_WORDS).map(([value, { label }]) => ({ value, label }));
const DIMENSION_CHOICES = choicesOf(PIVOT_DIMENSION_WORDS);

function useExploreRead<T>(name: InsightName, scope: InsightScope, params: Array<[string, string]>) {
  const { chosen, ready } = useRepoFilter();
  return useApi<T>(`${insightRead(name, scope, browserTzOffset(), chosen)}&${new URLSearchParams(params)}`, { enabled: ready });
}

export function PivotMenu() {
  const pivot = pivotOfAddress(useListParams());
  const { measure, aggregate, group, split } = pivot;
  const rows: MenuSetting[] = [
    {
      key: 'pivot-measure',
      label: 'Measure',
      icon: NumberIcon,
      current: PIVOT_MEASURE_WORDS[measure].label,
      choices: <ChoiceGroup label="Measure" choices={MEASURE_CHOICES} value={measure} onPick={(next) => goQuery({ [PIVOT_MEASURE_PARAM]: next })} />,
    },
    ...(measure === 'runs'
      ? []
      : [
          {
            key: 'pivot-aggregate',
            label: 'Aggregate',
            icon: Sigma,
            current: PIVOT_AGGREGATE_WORDS[aggregate],
            choices: <ChoiceGroup label="Aggregate" choices={choicesOf(PIVOT_AGGREGATE_WORDS)} value={aggregate} onPick={(next) => goQuery({ [PIVOT_AGGREGATE_PARAM]: next })} />,
          },
        ]),
    {
      key: 'pivot-group',
      label: 'Group by',
      icon: StackIcon,
      current: PIVOT_DIMENSION_WORDS[group],
      choices: <ChoiceGroup label="Group by" choices={DIMENSION_CHOICES} value={group} onPick={(next) => goQuery(groupChange(next, pivot))} />,
    },
    {
      key: 'pivot-split',
      label: 'Then by',
      icon: GitBranchIcon,
      current: split === null ? 'None' : PIVOT_DIMENSION_WORDS[split],
      choices: <ChoiceGroup<PivotDimension | typeof NO_SPLIT> label="Then by" choices={[{ value: NO_SPLIT, label: 'None' }, ...DIMENSION_CHOICES.filter(({ value }) => value !== group)]} value={split ?? NO_SPLIT} onPick={(next) => goQuery({ [PIVOT_SPLIT_PARAM]: next === NO_SPLIT ? null : next })} />,
    },
  ];
  return <SettingsMenu name="Pivot" icon={TableIcon} summary={pivotTitle(pivot)} rows={rows} />;
}

export function PivotCard({ scope }: { scope: InsightScope }) {
  const pivot = pivotOfAddress(useListParams());
  const q = useExploreRead<InsightExplore>('explore', scope, pivotParams(pivot));
  return (
    <Wide>
      <InsightCard title={pivotTitle(pivot)} subtitle="Over the agent runs; main sessions are not counted" q={q} scope={scope} model={pivotModel} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) =>
          m.items === null ? (
            <ColumnChart label={m.label} series={m.series} categories={m.categories} format={m.format} tipFormat={m.exact} grouped fitLabels fractionalTicks={m.pivot.measure === 'amount' && m.pivot.aggregate !== 'count'} />
          ) : (
            <BarList label={m.label} items={m.items} format={m.format} tipFormat={m.exact} />
          )
        }
      </InsightCard>
    </Wide>
  );
}
