import { ArrowLeftIcon } from '@primer/octicons-react';
import { useState } from 'react';
import type { InsightTokens, InsightWorkMix } from '../../api/index.ts';
import { goQuery } from '../../shared/index.ts';
import { BarList, Button, ColumnChart, Heatmap, Treemap } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure } from './measure.ts';
import { type InsightScope, LABEL_GROUP_PARAM, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';
import { areaByType, labelGroupName, labelTokens, type LabelTokensModel, roleTokens, topIssues, typeTokens } from './workMix.ts';

/** The read whatever the label group: what every card but the label one draws, and the groups there are to pick. */
const useWorkMix = (scope: InsightScope) => useInsight<InsightWorkMix>('work-mix', { ...scope, labelGroup: null });

/** The groups of labels to split the tokens by, above the card so that it stays while a group loads. */
function LabelGroupControl({ scope }: { scope: InsightScope }) {
  const read = useWorkMix(scope).data;
  if (read === undefined) return null;
  const chosen = scope.labelGroup ?? read.labelGroup;
  const groups = [...new Set([...read.labelGroups, chosen])];
  return (
    <div className="max-w-full overflow-x-auto p-1">
      <SegmentedControl label={byMeasure(scope.measure, { tokens: 'Tokens by label group', amount: 'Amount by label group' })} segments={groups.map((group) => ({ value: group, label: labelGroupName(group) }))} value={chosen} onChange={(group) => goQuery({ [LABEL_GROUP_PARAM]: group === read.labelGroup ? null : group })} />
    </div>
  );
}

/** The label group's tiles, or, once one is opened, the tiles of its issues. */
export function LabelTiles({ model }: { model: LabelTokensModel }) {
  const [openedKey, setOpened] = useState<string | null>(null);
  const opened = openedKey === null ? undefined : model.issuesOf.get(openedKey);
  if (opened !== undefined) {
    return (
      <div className="space-y-2" data-opened-label="">
        <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
          <Button size="small" leadingVisual={ArrowLeftIcon} autoFocus onClick={() => setOpened(null)}>
            All {model.group} labels
          </Button>
          <span>Issues of {opened.name}; each tile opens its issue.</span>
        </div>
        <Treemap label={`${model.view.title} of the issues of ${opened.name}`} tiles={opened.tiles} format={model.view.format} tipFormat={model.view.exact} />
      </div>
    );
  }
  const tiles = model.tiles.map((tile) => (model.issuesOf.has(tile.key) ? { ...tile, onOpen: () => setOpened(tile.key) } : tile));
  return (
    <div className="space-y-2">
      <p className="text-xs text-fg-muted">Press a tile to see its issues.</p>
      <Treemap label={model.label} tiles={tiles} apartLabel={model.apartLabel} format={model.view.format} tipFormat={model.view.exact} />
    </div>
  );
}

export function LabelTokensCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightWorkMix>('work-mix', scope);
  return (
    <div className="min-w-0 space-y-2 md:col-span-2">
      <LabelGroupControl scope={scope} />
      <InsightCard title={byMeasure(scope.measure, { tokens: 'Output tokens by label', amount: 'Amount by label' })} subtitle="Agent runs by the labels their issue has now" q={q} scope={scope} model={(read) => labelTokens(read, scope.measure)} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <LabelTiles key={m.group} model={m} />}
      </InsightCard>
    </div>
  );
}

export function TypeTokensCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title={byMeasure(scope.measure, { tokens: 'Output tokens by issue type', amount: 'Amount by issue type' })} subtitle={byMeasure(scope.measure, { tokens: "Agent runs by their issue's type now, most first", amount: "Agent runs by their issue's type now, the largest amount first" })} q={useWorkMix(scope)} scope={scope} model={(read) => typeTokens(read, scope.measure)} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: m.view.key, label: m.view.noun }} format={m.view.format} tipFormat={m.view.exact} />}
    </InsightCard>
  );
}

export function RoleTokensCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightTokens>('tokens', scope);
  return (
    <InsightCard title={byMeasure(scope.measure, { tokens: 'Tokens by role over time', amount: 'Amount by role over time' })} subtitle={byMeasure(scope.measure, { tokens: 'Output tokens over time, stacked by role', amount: 'Amount over time, stacked by role' })} q={q} scope={scope} model={(read) => roleTokens(read, scope.period, scope.measure)}>
      {(m) => <ColumnChart label={m.label} series={m.series} categories={m.categories} format={m.view.format} tipFormat={m.view.exact} />}
    </InsightCard>
  );
}

export function AreaByTypeCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title={byMeasure(scope.measure, { tokens: 'Output tokens by area and type', amount: 'Amount by area and type' })} subtitle={byMeasure(scope.measure, { tokens: 'Each cell prints its tokens and runs; a stronger shade is more tokens', amount: 'Each cell prints its amount and how many runs are priced; a stronger shade is a larger amount' })} q={useWorkMix(scope)} scope={scope} model={(read) => areaByType(read, scope.measure)} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <Heatmap label={m.label} rows={m.rows} columns={m.columns} cells={m.cells} stepLabels={m.stepLabels} fewLabel={byMeasure(scope.measure, { tokens: 'hatched edge: few runs', amount: 'hatched edge: few priced runs' })} />}
    </InsightCard>
  );
}

export function TopIssuesCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title={byMeasure(scope.measure, { tokens: 'Issues that used the most', amount: 'Issues that cost the most' })} subtitle={byMeasure(scope.measure, { tokens: "Output tokens of each issue's agent runs, with its share", amount: "Amount of each issue's agent runs, with its share" })} q={useWorkMix(scope)} scope={scope} model={(read) => topIssues(read, scope.measure)} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <BarList label={m.label} items={m.items} series={{ key: m.view.key, label: m.view.noun }} format={m.view.format} tipFormat={m.view.exact} />}
    </InsightCard>
  );
}
