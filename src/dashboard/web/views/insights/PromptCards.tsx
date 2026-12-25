import type { InsightPrompts, PromptMeasure } from '../../api/index.ts';
import { LineChart } from '../../ui/index.ts';
import { InsightCard } from './InsightCard.tsx';
import { promptIntro, promptPanels } from './prompts.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { Remarks } from './Section.tsx';
import { ROUND_DURATIONS } from './format.ts';

const usePrompts = (scope: InsightScope) => useInsight<InsightPrompts>('prompts', scope);

export function PromptsIntro({ scope }: { scope: InsightScope }) {
  return (
    <p className="text-sm text-fg-muted" data-prompts-intro="">
      {promptIntro(usePrompts(scope).data).join(' ')}
    </p>
  );
}

const PANELS: Record<PromptMeasure, { title: string; subtitle: string; max?: number; steps?: readonly number[] }> = {
  firstPassRate: { title: 'First-time pass rate by version', subtitle: 'Tasks whose first check run passed, by the version that began them', max: 1 },
  outputTokens: { title: 'Output tokens per run by version', subtitle: 'Median output tokens of an agent run' },
  amount: { title: 'Amount per run by version', subtitle: 'Median amount of an agent run' },
  durationMs: { title: 'Run time by version', subtitle: 'Median time from a run\'s start to its end', steps: ROUND_DURATIONS },
  reviews: { title: 'Reviews until first pass by version', subtitle: 'Average over the pull requests and tasks a version began' },
};

export function PromptCard({ scope, measure }: { scope: InsightScope; measure: PromptMeasure }) {
  const { title, subtitle, max, steps } = PANELS[measure];
  return (
    <InsightCard title={title} subtitle={subtitle} q={usePrompts(scope)} scope={scope} model={(read) => promptPanels(read, measure)} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => (
        <div className="space-y-4">
          {m.sections.map((section) => (
            <section key={section.role} data-prompt-role={section.role} className="min-w-0 space-y-2">
              <h4 className="text-xs font-semibold text-fg">{section.title}</h4>
              <LineChart label={section.label} points={section.points} counts={m.words.counts} fewLabel={m.words.basis.few} format={m.words.format} max={max} steps={steps} />
              {section.verdict && (
                <p data-verdict="" className="break-words text-xs text-fg">
                  {section.verdict}
                </p>
              )}
            </section>
          ))}
        </div>
      )}
    </InsightCard>
  );
}
