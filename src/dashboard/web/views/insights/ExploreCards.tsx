// The Explore section: one menu that builds the pivot, kept in the address; the pivot as a chart over its sortable
// table; and what each tmb version changed. Series are named in the legend and periods by number, never by colour alone.
import { GitBranchIcon, NumberIcon, StackIcon, TableIcon } from '@primer/octicons-react';
import { Sigma } from 'lucide-react';
import { type InsightChangeImpact, type InsightExplore, type PivotDimension, useApi } from '../../api/index.ts';
import { type Column, DataTable, goQuery, useListParams, useRepoFilter } from '../../shared/index.ts';
import { BarList, browserTzOffset, ChoiceGroup, ColumnChart, type MenuSetting, periodColour, SettingsMenu } from '../../ui/index.ts';
import { periodKey, periodLabel, periodTitle } from './compare.ts';
import {
  choicesOf,
  groupChange,
  type ImpactModel,
  impactModel,
  instantDay,
  PIVOT_AGGREGATE_PARAM,
  PIVOT_AGGREGATE_WORDS,
  PIVOT_DIMENSION_WORDS,
  PIVOT_MEASURE_PARAM,
  PIVOT_MEASURE_WORDS,
  PIVOT_SPLIT_PARAM,
  type PivotModel,
  type PivotRow,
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

const rowOf = (row: Record<string, unknown>) => row.pivotRow as PivotRow;

export function pivotColumns({ pivot: { group, split }, periods, nameOf, valueOf, basisOf, valueName }: PivotModel): Column[] {
  const dimension = (key: 'group' | 'split', of: PivotDimension): Column => ({ key, header: PIVOT_DIMENSION_WORDS[of], sortValue: (r) => (of === 'week' ? rowOf(r)[key] : nameOf(of, rowOf(r)[key])), cell: (r) => nameOf(of, rowOf(r)[key]) });
  const names = [dimension('group', group), ...(split === null ? [] : [dimension('split', split)])];
  if (periods.length === 1) {
    return [
      ...names,
      { key: 'value', header: valueName, align: 'end', emptyLast: true, sortValue: (r) => rowOf(r).cells[0]!.value, cell: (r) => <span className="tabular-nums">{valueOf(rowOf(r).cells[0]!)}</span> },
      { key: 'runs', header: 'Runs', align: 'end', sortValue: (r) => rowOf(r).cells[0]!.measured, cell: (r) => <span className="tabular-nums text-fg-muted">{basisOf(rowOf(r).cells[0]!)}</span> },
    ];
  }
  return [
    ...names,
    ...periods.map((_, place): Column => ({
      key: periodKey(place),
      header: periodLabel(place),
      title: `${valueName}, ${periodTitle(place)}`,
      colour: periodColour(place),
      align: 'end',
      emptyLast: true,
      sortValue: (r) => rowOf(r).cells[place]?.value,
      cell: (r) => {
        const held = rowOf(r).cells[place];
        return held === undefined ? (
          <span className="text-fg-muted">no runs</span>
        ) : (
          <span className="flex flex-col whitespace-normal">
            <span className="tabular-nums text-fg">{valueOf(held)}</span>
            <span className="text-xs text-fg-muted">on {basisOf(held)}</span>
          </span>
        );
      },
    })),
  ];
}

const PivotTable = ({ model }: { model: PivotModel }) => <DataTable rows={model.rows.map((row) => ({ key: row.key, pivotRow: row }))} columns={pivotColumns(model)} filter={false} />;

export function PivotCard({ scope }: { scope: InsightScope }) {
  const pivot = pivotOfAddress(useListParams());
  const q = useExploreRead<InsightExplore>('explore', scope, pivotParams(pivot));
  return (
    <Wide>
      <InsightCard title={pivotTitle(pivot)} subtitle="Over the agent runs; main sessions are not counted" q={q} scope={scope} model={pivotModel} footer={(m) => (
        <div className="space-y-4">
          <Remarks remarks={m.remarks} />
          <PivotTable model={m} />
        </div>
      )}>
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

type Version = ImpactModel['versions'][number];
const versionOf = (row: Record<string, unknown>) => row.held as Version;

function impactColumns({ medianOf, sideBasis, ratioOf }: ImpactModel): Column[] {
  const side = (key: 'before' | 'after', header: string): Column => ({
    key,
    header,
    align: 'end',
    emptyLast: true,
    sortValue: (r) => versionOf(r)[key].median,
    cell: (r) => (
      <span className="flex flex-col">
        <span className="tabular-nums text-fg">{medianOf(versionOf(r)[key])}</span>
        <span className="text-xs text-fg-muted">on {sideBasis(versionOf(r)[key])}</span>
      </span>
    ),
  });
  return [
    { key: 'version', header: 'tmb version', sortValue: (r) => r.order, cell: (r) => <span className="font-mono text-xs">{versionOf(r).version}</span> },
    { key: 'first', header: 'First run', title: 'When its first run in the period started', sortValue: (r) => versionOf(r).firstRunAt, cell: (r) => instantDay(versionOf(r).firstRunAt) },
    side('before', 'Median before'),
    side('after', 'Median after'),
    { key: 'ratio', header: 'After ÷ before', align: 'end', emptyLast: true, sortValue: (r) => versionOf(r).ratio, cell: (r) => <span className="tabular-nums">{ratioOf(versionOf(r))}</span> },
  ];
}

export function ChangeImpactCard({ scope }: { scope: InsightScope }) {
  const { measure } = pivotOfAddress(useListParams());
  const q = useExploreRead<InsightChangeImpact>('change-impact', scope, [[PIVOT_MEASURE_PARAM, measure]]);
  return (
    <Wide>
      <InsightCard title={`Change impact on ${PIVOT_MEASURE_WORDS[measure].label.toLowerCase()} by tmb version`} subtitle="The median per run before each version's first run in the period, and from it on" q={q} scope={scope} model={impactModel}>
        {(m) => <DataTable rows={m.versions.map((held, order) => ({ key: held.version, order, held }))} columns={impactColumns(m)} filter={false} />}
      </InsightCard>
    </Wide>
  );
}
