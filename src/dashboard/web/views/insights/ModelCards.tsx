import type { ReactNode } from 'react';
import type { InsightModels } from '../../api/index.ts';
import { goQuery, useListParams } from '../../shared/index.ts';
import { BarList, type BarListProps, BoxPlot, Donut, HOUR_MS, linkWords, MINUTE_MS, SECOND_MS } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { exactCount, plural, shortCount, TOO_FEW } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure, LEAST_AMOUNT } from './measure.ts';
import { type AverageCell, type AverageRow, modelAverages, modelBoxes, modelChanges, modelShares, type ModelSection, type RoleShareModel, type RunMeasure, SHARE_BY_CHOICES, SHARE_OF_CHOICES, SHARE_OF_WORDS, shareByChange, shareByOf, type ShareOf, shareOfChange, shareOfOf, usageOfRun } from './models.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';

/** The times a duration axis may mark: round ones on a clock, not powers of ten in milliseconds. */
const DURATION_TICKS = [1, 10, 100, SECOND_MS, 5 * SECOND_MS, 15 * SECOND_MS, 30 * SECOND_MS, MINUTE_MS, 2 * MINUTE_MS, 5 * MINUTE_MS, 10 * MINUTE_MS, 30 * MINUTE_MS, HOUR_MS, 2 * HOUR_MS, 5 * HOUR_MS, 10 * HOUR_MS, 24 * HOUR_MS, 100 * HOUR_MS, 1000 * HOUR_MS];

const useModels = (scope: InsightScope) => useInsight<InsightModels>('models', scope);

export const Wide = ({ children }: { children: ReactNode }) => <div className="min-w-0 space-y-2 md:col-span-2">{children}</div>;

/** One chart per role and host, each under its own heading. */
export function Sections<T>({ sections, children }: { sections: readonly ModelSection<T>[]; children: (section: ModelSection<T>) => ReactNode }) {
  return (
    <div className="space-y-4">
      {sections.map((section) => (
        <section key={section.key} data-model-section={section.key} className="min-w-0 space-y-2">
          <h4 className="text-xs font-semibold text-fg">{section.title}</h4>
          {children(section)}
        </section>
      ))}
    </div>
  );
}

const SHARE_FORMATS: Record<ShareOf, Pick<BarListProps, 'format' | 'tipFormat'>> = {
  runs: { format: (value) => plural(value, 'run') },
  tokens: { format: shortCount, tipFormat: (value) => plural(value, 'output token') },
};

/** One ring with its bars per role. */
export const RoleShares = ({ roles }: { roles: readonly RoleShareModel[] }) => (
  <div className="space-y-4">
    {roles.map((role) => (
      <section key={role.role} data-share-role={role.role} className="min-w-0 space-y-2">
        <h4 className="text-xs font-semibold text-fg">{role.title}</h4>
        <div className="grid min-w-0 items-center gap-4 md:grid-cols-2">
          <Donut label={role.label} slices={role.slices} unit={SHARE_OF_WORDS[role.of]} format={role.of === 'runs' ? exactCount : shortCount} />
          <BarList label={role.label} items={role.items} series={{ key: role.of, label: SHARE_OF_WORDS[role.of] }} {...SHARE_FORMATS[role.of]} />
        </div>
      </section>
    ))}
  </div>
);

export function ModelShareCard({ scope }: { scope: InsightScope }) {
  const params = useListParams();
  const [by, of] = [shareByOf(params), shareOfOf(params)];
  const title = `Share of ${SHARE_OF_WORDS[of]} by ${by}`;
  return (
    <Wide>
      <div className="flex flex-wrap gap-2">
        <SegmentedControl label="Share by" segments={SHARE_BY_CHOICES} value={by} onChange={(next) => goQuery(shareByChange(next))} />
        <SegmentedControl label="Share of" segments={SHARE_OF_CHOICES} value={of} onChange={(next) => goQuery(shareOfChange(next))} />
      </div>
      <InsightCard title={title} subtitle="Which models the agent runs used, each role apart" q={useModels(scope)} scope={scope} model={(read) => modelShares(read, by, of, scope)} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <RoleShares roles={m.roles} />}
      </InsightCard>
    </Wide>
  );
}

/** How a box plot of each measure marks its axis, and the least value it draws. */
export const BOX_AXES: Record<RunMeasure, { ticks?: readonly number[]; least?: number }> = {
  outputTokens: {},
  amount: { least: LEAST_AMOUNT },
  durationMs: { ticks: DURATION_TICKS },
};

const BOX_CARDS: Record<RunMeasure, { title: string; subtitle: string }> = {
  outputTokens: { title: 'Output tokens per run by model', subtitle: 'How output tokens per run spread, on a log axis' },
  amount: { title: 'Amount per run by model', subtitle: 'How the amount per run spreads, on a log axis' },
  durationMs: { title: 'Run time by model', subtitle: 'How long runs took, on a log axis' },
};

export function ModelBoxCard({ scope, measure }: { scope: InsightScope; measure: RunMeasure }) {
  const { title, subtitle } = BOX_CARDS[measure];
  return (
    <InsightCard title={title} subtitle={subtitle} q={useModels(scope)} scope={scope} model={(read) => modelBoxes(read, measure)}>
      {(m) => <Sections sections={m.sections}>{(section) => <BoxPlot label={`${title}, ${section.title}. ${m.label}`} rows={section.rows} fewLabel={TOO_FEW} format={m.format} tipFormat={m.exact} {...BOX_AXES[measure]} />}</Sections>}
    </InsightCard>
  );
}

const CELL = 'whitespace-nowrap px-2 py-1.5 text-right';
const FIGURES = { tokens: ['Average tokens', 'Median tokens', 'Average time', 'Median time'], amount: ['Average amount', 'Median amount', 'Average time', 'Median time'] };

const Figures = ({ cells }: { cells: readonly AverageCell[] }) =>
  cells.map(({ text, few, tip }, i) => (
    <td key={i} className={`${CELL} text-fg`} title={tip}>
      {text}
      {few && <span className="block text-xs text-fg-muted">{few}</span>}
    </td>
  ));

function AveragesTable({ title, figures, rows }: { title: string; figures: readonly string[]; rows: readonly AverageRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm tabular-nums" aria-label={title}>
        <thead className="text-fg-muted">
          <tr>
            <th scope="col" rowSpan={2} className="px-2 py-1.5 text-left align-bottom font-semibold">
              Model ID
            </th>
            <th scope="colgroup" colSpan={5} className="px-2 pt-1.5 text-center font-semibold">
              Per run
            </th>
            <th scope="colgroup" colSpan={5} className="border-l border-(--tmb-line) px-2 pt-1.5 text-center font-semibold">
              Per task
            </th>
          </tr>
          <tr className="border-b border-(--tmb-line-strong)">
            {['Runs', ...figures, 'Tasks', ...figures].map((name, i) => (
              <th key={i} scope="col" className={`${CELL} font-semibold ${name === 'Tasks' ? 'border-l border-(--tmb-line)' : ''}`}>
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="border-b border-(--tmb-line) last:border-b-0">
              <th scope="row" className="whitespace-nowrap px-2 py-1.5 text-left font-normal text-fg">
                {row.link ? (
                  <a href={row.link.href} aria-label={linkWords(row.name, row.link)} className="tmb-link">
                    {row.name}
                  </a>
                ) : (
                  row.name
                )}
              </th>
              <td className={`${CELL} text-fg`}>{exactCount(row.runs)}</td>
              <Figures cells={row.perRun} />
              <td className={`${CELL} border-l border-(--tmb-line) text-fg`}>{exactCount(row.tasks)}</td>
              <Figures cells={row.perTask} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ModelAveragesCard({ scope }: { scope: InsightScope }) {
  return (
    <Wide>
      <InsightCard title="Average and median by model" subtitle={byMeasure(scope.measure, { tokens: 'Output tokens and time, per run and per task', amount: 'Amount and time, per run and per task' })} q={useModels(scope)} scope={scope} model={(read) => modelAverages(read, scope.measure, scope)} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <Sections sections={m.sections}>{(section) => <AveragesTable title={section.title} figures={byMeasure(scope.measure, FIGURES)} rows={section.rows} />}</Sections>}
      </InsightCard>
    </Wide>
  );
}

/** Drawn only in Compare Periods, where the read has a baseline to measure from. */
export function ModelChangesCard({ scope }: { scope: InsightScope }) {
  return (
    <Wide>
      <InsightCard title={byMeasure(scope.measure, { tokens: 'Change in tokens per run by model', amount: 'Change in amount per run by model' })} subtitle={byMeasure(scope.measure, { tokens: 'Median output tokens per run against Period 1', amount: 'Median amount per run against Period 1' })} q={useModels(scope)} scope={scope} model={(read) => modelChanges(read, scope.measure)} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <Sections sections={m.sections}>{(section) => <BarList diverging reach={m.reach} label={`${section.title}. ${m.label}`} items={section.rows} series={{ key: 'change', label: 'change' }} />}</Sections>}
      </InsightCard>
    </Wide>
  );
}

/** The spread of what a run used, in the measure drawn. */
export const ModelUsageCard = ({ scope }: { scope: InsightScope }) => <ModelBoxCard scope={scope} measure={usageOfRun(scope.measure)} />;
