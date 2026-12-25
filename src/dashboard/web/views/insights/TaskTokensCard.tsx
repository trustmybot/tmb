import type { InsightTaskTokens } from '../../api/index.ts';
import { useListParams } from '../../shared/index.ts';
import { ColumnChart, ColumnPanels } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { tokensFigureOf } from './mappings.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';
import { taskTokens } from './taskTokens.ts';

/** One column per task that ended, its height the figure the Tokens card's switch names; with Compare Periods on, a strip per period under its name, all on one scale. */
export function TaskTokensCard({ scope }: { scope: InsightScope }) {
  const figure = tokensFigureOf(useListParams());
  return (
    <InsightCard title="Tokens per task" subtitle="Each task that ended, oldest first" q={useInsight<InsightTaskTokens>('task-tokens', scope)} scope={scope} model={(read) => taskTokens(read, scope.period, figure)} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => (m.strips.length === 1 ? <ColumnChart {...m.strips[0]!.chart} max={m.max} /> : <ColumnPanels panels={m.strips.map(({ key, title, chart }) => ({ key, title, ...chart, max: m.max }))} />)}
    </InsightCard>
  );
}
