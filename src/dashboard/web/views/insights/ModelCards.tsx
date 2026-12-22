import type { ReactNode } from 'react';
import type { InsightModels } from '../../api/index.ts';
import { goQuery, useListParams } from '../../shared/index.ts';
import { BarList, BoxPlot, Donut } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { durationWords, exactCount, plural, shortCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { type AverageCell, type AverageRow, modelAverages, modelBoxes, modelChanges, modelShares, type ModelSection, type RoleShareModel, type RunMeasure, SHARE_BY_CHOICES, shareByChange, shareByOf } from './models.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** The times a duration axis may mark: round ones on a clock, not powers of ten in milliseconds. */
const DURATION_TICKS = [1, 10, 100, SECOND, 5 * SECOND, 15 * SECOND, 30 * SECOND, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 5 * HOUR, 10 * HOUR, 24 * HOUR, 100 * HOUR, 1000 * HOUR];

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

/** One ring with its bars per role. */
export const RoleShares = ({ roles }: { roles: readonly RoleShareModel[] }) => (
  <div className="space-y-4">
    {roles.map((role) => (
      <section key={role.role} data-share-role={role.role} className="min-w-0 space-y-2">
        <h4 className="text-xs font-semibold text-fg">{role.title}</h4>
        <div className="grid min-w-0 items-center gap-4 md:grid-cols-2">
          <Donut label={role.label} slices={role.slices} unit="runs" format={exactCount} />
          <BarList label={role.label} items={role.items} series={{ key: 'runs', label: 'runs' }} format={(value) => plural(value, 'run')} />
        </div>
      </section>
    ))}
  </div>
);

export function ModelShareCard({ scope }: { scope: InsightScope }) {
  const by = shareByOf(useListParams());
  return (
    <Wide>
      <SegmentedControl label="Share of runs by" segments={SHARE_BY_CHOICES} value={by} onChange={(next) => goQuery(shareByChange(next))} />
      <InsightCard title={`Share of runs by ${by}`} subtitle="Which models the agent runs used, each role apart" q={useModels(scope)} scope={scope} model={(read) => modelShares(read, by)} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <RoleShares roles={m.roles} />}
      </InsightCard>
    </Wide>
  );
}

/** How a box plot of each measure writes its values and marks its axis. */
export const BOX_CHARTS: Record<RunMeasure, { format: (value: number) => string; tipFormat: (value: number) => string; ticks?: readonly number[] }> = {
  outputTokens: { format: shortCount, tipFormat: (value) => exactCount(Math.round(value)) },
  durationMs: { format: durationWords, tipFormat: durationWords, ticks: DURATION_TICKS },
};

const BOX_CARDS: Record<RunMeasure, { title: string; subtitle: string }> = {
  outputTokens: { title: 'Output tokens per run by model', subtitle: 'How output tokens per run spread, on a log axis' },
  durationMs: { title: 'Run time by model', subtitle: 'How long runs took, on a log axis' },
};

export function ModelBoxCard({ scope, measure }: { scope: InsightScope; measure: RunMeasure }) {
  const { title, subtitle } = BOX_CARDS[measure];
  return (
    <InsightCard title={title} subtitle={subtitle} q={useModels(scope)} scope={scope} model={(read) => modelBoxes(read, measure)}>
      {(m) => <Sections sections={m.sections}>{(section) => <BoxPlot label={`${title}, ${section.title}. ${m.label}`} rows={section.rows} fewLabel="few runs" {...BOX_CHARTS[measure]} />}</Sections>}
    </InsightCard>
  );
}

const CELL = 'whitespace-nowrap px-2 py-1.5 text-right';
const FIGURES = ['Average tokens', 'Median tokens', 'Average time', 'Median time'];

const Figures = ({ cells }: { cells: readonly AverageCell[] }) =>
  cells.map(({ text, few }, i) => (
    <td key={i} className={`${CELL} text-fg`}>
      {text}
      {few && <span className="block text-xs text-fg-muted">{few}</span>}
    </td>
  ));

function AveragesTable({ title, rows }: { title: string; rows: readonly AverageRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm tabular-nums" aria-label={title}>
        <thead className="text-fg-muted">
          <tr>
            <th scope="col" rowSpan={2} className="px-2 py-1.5 text-left align-bottom font-semibold">
              Model
            </th>
            <th scope="colgroup" colSpan={5} className="px-2 pt-1.5 text-center font-semibold">
              Per run
            </th>
            <th scope="colgroup" colSpan={5} className="border-l border-(--tmb-line) px-2 pt-1.5 text-center font-semibold">
              Per task
            </th>
          </tr>
          <tr className="border-b border-(--tmb-line-strong)">
            {['Runs', ...FIGURES, 'Tasks', ...FIGURES].map((name, i) => (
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
                {row.name}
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
      <InsightCard title="Average and median by model" subtitle="Output tokens and time, per run and per task" q={useModels(scope)} scope={scope} model={modelAverages} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <Sections sections={m.sections}>{(section) => <AveragesTable title={section.title} rows={section.rows} />}</Sections>}
      </InsightCard>
    </Wide>
  );
}

/** Drawn only in Compare Periods, where the read has a baseline to measure from. */
export function ModelChangesCard({ scope }: { scope: InsightScope }) {
  return (
    <Wide>
      <InsightCard title="Change in tokens per run by model" subtitle="Median output tokens per run in Period 2 against Period 1" q={useModels(scope)} scope={scope} model={modelChanges} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <Sections sections={m.sections}>{(section) => <BarList diverging reach={m.reach} label={`${section.title}. ${m.label}`} items={section.rows} series={{ key: 'change', label: 'change' }} />}</Sections>}
      </InsightCard>
    </Wide>
  );
}
