import type { InsightFlow } from '../../api/index.ts';
import { ENTITY_LINK } from '../../shared/index.ts';
import { BarList, ColumnChart, Histogram } from '../../ui/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { durationWords, shortCount } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { backlogTrend, issueTokens, type LeadTimeModel, leadTimes, waitingOnHuman, type WaitingModel } from './mappings.ts';
import { dayWords, localToday } from './period.ts';
import { type InsightScope, useInsight } from './reads.ts';
import { More } from './Section.tsx';

const issueNoun = (count: number) => (count === 1 ? 'issue' : 'issues');

function Medians({ medians }: { medians: LeadTimeModel['medians'] }) {
  return (
    <dl className="grid gap-3 text-xs sm:grid-cols-2" data-lead-medians="">
      {medians.map(({ title, value, basis }) => (
        <div key={title}>
          <dt className="text-fg-muted">{title}</dt>
          <dd className="text-sm font-semibold text-fg tabular-nums">{value}</dd>
          <dd className="text-fg-muted tabular-nums">{basis}</dd>
        </div>
      ))}
    </dl>
  );
}

/** What waits on the Human by kind, each item linking to its page with how long it has waited. */
export function WaitingList({ model }: { model: WaitingModel }) {
  return (
    <div className="space-y-3 text-xs" data-waiting="">
      <p className="text-fg-muted">This card shows the present: the period does not apply.</p>
      {model.groups.map((group) => (
        <div key={group.key} className="space-y-1" data-waiting-group={group.key}>
          <h4 className="font-semibold text-fg">
            {group.title}: <span className="tabular-nums">{group.count}</span>
          </h4>
          <ul className="space-y-2">
            {group.items.map((item) => (
              <li key={item.key} className="min-w-0">
                <a href={item.href} className={`${ENTITY_LINK} break-words text-sm`}>
                  {item.name}
                </a>
                <p className="text-fg-muted tabular-nums">
                  waiting {item.waited}, since {dayWords(localToday(new Date(item.since)))}
                </p>
              </li>
            ))}
          </ul>
          <More words={group.more} />
        </div>
      ))}
    </div>
  );
}

export function LeadTimeCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightFlow>('flow', scope);
  return (
    <InsightCard title="Lead time per feature branch" subtitle="First task started to pull request opened, longest first, then to the merge" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.leadTime} model={leadTimes} footer={(m) => <More words={m.more} />}>
      {(m) => (
        <div className="space-y-3">
          <Medians medians={m.medians} />
          {m.items.length > 0 && <BarList label={m.label} items={m.items} series={{ key: 'leadTime', label: 'lead time' }} format={durationWords} />}
        </div>
      )}
    </InsightCard>
  );
}

export function WaitingCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightFlow>('flow', scope);
  return (
    <InsightCard title="Waiting on the Human" subtitle="What waits now, whatever the period, oldest first" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.waiting} model={waitingOnHuman}>
      {(m) => <WaitingList model={m} />}
    </InsightCard>
  );
}

export function BacklogCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightFlow>('flow', scope);
  return (
    <InsightCard title="Backlog trend" subtitle="Issues opened and closed over time, and how many stay open" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.backlog} model={(data) => backlogTrend(data, scope.period)}>
      {(m) => (
        <div className="space-y-2">
          <p className="text-xs text-fg-muted">{m.open.title}</p>
          <ColumnChart label={m.open.label} series={m.open.series} categories={m.open.categories} />
          <p className="text-xs text-fg-muted">Opened and closed</p>
          <ColumnChart label={m.label} series={m.series} categories={m.categories} grouped />
        </div>
      )}
    </InsightCard>
  );
}

export function IssueTokensCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightFlow>('flow', scope);
  return (
    <InsightCard title="Output tokens per closed issue" subtitle="Output tokens of the agent runs of each closed issue's tasks, the median marked" q={q} scope={scope} model={issueTokens}>
      {(m) => <Histogram label={m.label} buckets={m.buckets} markers={m.markers} series={{ key: 'issues', label: 'issues' }} noun={issueNoun} format={shortCount} />}
    </InsightCard>
  );
}
