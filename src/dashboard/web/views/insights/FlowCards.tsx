import { useState } from 'react';
import type { InsightFlow } from '../../api/index.ts';
import { ENTITY_LINK, goQuery, useListParams } from '../../shared/index.ts';
import { BarList, CalendarHeatmap, type Choice, ChoiceMenu, ColumnChart, ColumnPanels, Heatmap, Histogram, LineChart, StackedBar } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { IGNORED_FILTERS } from './filters.ts';
import { burnUp, closesPerDay, milestoneChoices, runHours, statusToday } from './flow.ts';
import { durationWords, exactCount, TOO_FEW } from './format.ts';
import { InsightCard } from './InsightCard.tsx';
import { byMeasure } from './measure.ts';
import { BACKLOG_SPLITS, backlogByMilestone, backlogMilestones, type BacklogSplit, backlogTrend, issueTokens, type LeadTimeModel, leadTimes, waitingOnHuman, type WaitingModel } from './mappings.ts';
import { dayWords, localToday } from './period.ts';
import { BACKLOG_MILESTONE_PARAM, type InsightScope, MILESTONE_PARAM, useInsight } from './reads.ts';
import { More, Remarks } from './Section.tsx';
import { WAITING_ON_YOU } from './summary.ts';

/** The read whatever the milestone: what every card but the burn-up draws, and the milestones there are to pick. */
const useFlow = (scope: InsightScope) => useInsight<InsightFlow>('flow', { ...scope, milestone: null });

const issueNoun = (count: number) => (count === 1 ? 'issue' : 'issues');

function Medians({ medians }: { medians: LeadTimeModel['medians'] }) {
  return (
    <dl className="grid gap-3 text-xs sm:grid-cols-2" data-lead-medians="">
      {medians.map(({ title, value, basis, interval }) => (
        <div key={title}>
          <dt className="text-fg-muted">{title}</dt>
          <dd className="text-sm font-semibold text-fg tabular-nums">{value}</dd>
          <dd className="text-fg-muted tabular-nums">{basis}</dd>
          {interval && (
            <dd className="text-fg-muted tabular-nums" data-interval="">
              {interval}
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

/** What waits on the user by kind, each item linking to its page with how long it has waited. */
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
                {item.href === undefined ? (
                  <span className="break-words text-sm text-fg-muted">{item.name}</span>
                ) : (
                  <a href={item.href} className={`${ENTITY_LINK} break-words text-sm`}>
                    {item.name}
                  </a>
                )}
                <p className="text-fg-muted tabular-nums">
                  {item.review && `${item.review} · `}waiting {item.waited}, since {dayWords(localToday(new Date(item.since)))}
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
  const q = useFlow(scope);
  return (
    <InsightCard title="Lead time per pull request" subtitle="First task started to pull request opened, longest first, then to the merge" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.leadTime} model={leadTimes} footer={(m) => <More words={m.more} />}>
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
  const q = useFlow(scope);
  return (
    <InsightCard title={WAITING_ON_YOU} subtitle="What waits now, whatever the period, oldest first" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.waiting} model={waitingOnHuman}>
      {(m) => <WaitingList model={m} />}
    </InsightCard>
  );
}

function MilestoneField({ none, options, chosen, onChange }: { none?: string; options: readonly Choice[]; chosen: string | null; onChange: (id: string | null) => void }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm text-fg-muted">
      <span aria-hidden="true">Milestone</span>
      <div className="min-w-0 flex-1">
        <ChoiceMenu label="Milestone" none={none} options={options} chosen={chosen === null ? [] : [chosen]} onChange={([id]) => onChange(id ?? null)} />
      </div>
    </div>
  );
}

export function BacklogCard({ scope }: { scope: InsightScope }) {
  const q = useFlow(scope);
  const [split, setSplit] = useState<BacklogSplit>('changes');
  const milestone = useListParams().get(BACKLOG_MILESTONE_PARAM);
  const splitControl = <SegmentedControl label="Backlog to show" segments={BACKLOG_SPLITS} value={split} onChange={setSplit} />;
  if (split === 'milestone') {
    return (
      <InsightCard title="Backlog trend" subtitle="Open issues by milestone" q={q} scope={scope} controls={splitControl} ignoredFilters={IGNORED_FILTERS.backlog} model={(data) => backlogByMilestone(data, scope.period)}>
        {(m) => <ColumnPanels panels={m.panels} />}
      </InsightCard>
    );
  }
  const milestones = q.data === undefined ? [] : backlogMilestones(q.data);
  const chosen = milestones.find((m) => m.value === milestone)?.value ?? null;
  const controls = (
    <>
      {splitControl}
      {milestones.length > 0 && <MilestoneField none="All milestones" options={milestones} chosen={chosen} onChange={(id) => goQuery({ [BACKLOG_MILESTONE_PARAM]: id })} />}
    </>
  );
  return (
    <InsightCard title="Backlog trend" subtitle="Issues opened and closed over time, and how many stay open" q={q} scope={scope} controls={controls} ignoredFilters={IGNORED_FILTERS.backlog} model={(data) => backlogTrend(data, scope.period, chosen)}>
      {(m) => (
        <div className="space-y-2">
          <p className="text-xs text-fg-muted">{m.open.title}</p>
          <ColumnChart label={m.open.label} series={m.open.series} categories={m.open.categories} />
          <p className="text-xs text-fg-muted">Opened against closed</p>
          <ColumnChart grouped label={m.label} series={m.series} categories={m.categories} />
        </div>
      )}
    </InsightCard>
  );
}

export function IssueTokensCard({ scope }: { scope: InsightScope }) {
  const q = useFlow(scope);
  return (
    <InsightCard title={byMeasure(scope.measure, { tokens: 'Output tokens per closed issue', amount: 'Amount per closed issue' })} subtitle={byMeasure(scope.measure, { tokens: "Output tokens of the agent runs of each closed issue's tasks, the median marked", amount: "Amount of the priced agent runs of each closed issue's tasks, the median marked" })} q={q} scope={scope} model={(read) => issueTokens(read, scope.measure)}>
      {(m) => <Histogram label={m.label} buckets={m.buckets} markers={m.markers} series={{ key: 'issues', label: 'issues' }} noun={issueNoun} format={m.view.format} />}
    </InsightCard>
  );
}

export function StatusTodayCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="Issues by status today" subtitle="As the record stands now, whatever the period" q={useFlow(scope)} scope={scope} ignoredFilters={IGNORED_FILTERS.backlog} model={statusToday} footer={(m) => <Remarks remarks={m.remarks} />}>
      {(m) => <StackedBar label={m.label} segments={m.segments} />}
    </InsightCard>
  );
}

/** The milestone whose burn-up is drawn, above the card so that it stays while another one loads. */
function MilestoneControl({ scope }: { scope: InsightScope }) {
  const read = useFlow(scope).data?.burnUp;
  if (read === undefined || read.milestones.length === 0) return null;
  const named = read.milestones.find((m) => m.id === scope.milestone) ?? read.milestones.find((m) => m.id === read.chosen);
  return (
    <div data-milestone-picker="">
      <MilestoneField options={milestoneChoices(read.milestones)} chosen={named?.id ?? null} onChange={(id) => goQuery({ [MILESTONE_PARAM]: id === read.chosen ? null : id })} />
    </div>
  );
}

export function BurnUpCard({ scope }: { scope: InsightScope }) {
  const q = useInsight<InsightFlow>('flow', scope);
  return (
    <div className="min-w-0 space-y-2">
      <MilestoneControl scope={scope} />
      <InsightCard title="Milestone burn-up" subtitle="Issues closed against all issues of the milestone" q={q} scope={scope} ignoredFilters={IGNORED_FILTERS.backlog} model={(data) => burnUp(data, scope.period)} footer={(m) => <Remarks remarks={m.remarks} />}>
        {(m) => <LineChart label={m.label} points={m.points} counts={[]} fewLabel={TOO_FEW} format={exactCount} steps={m.steps} overTime name="closed issues" against={m.total} />}
      </InsightCard>
    </div>
  );
}

export function ClosesPerDayCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="Issues closed per day" subtitle="A column per week from Monday; a stronger shade is more issues closed" q={useFlow(scope)} scope={scope} ignoredFilters={IGNORED_FILTERS.backlog} model={(data) => closesPerDay(data, scope.period)}>
      {(m) => <CalendarHeatmap label={m.label} days={m.days} stepLabels={m.stepLabels} />}
    </InsightCard>
  );
}

export function RunHoursCard({ scope }: { scope: InsightScope }) {
  return (
    <InsightCard title="When agents run" subtitle="Agent runs by the weekday and hour they started, in your time zone" q={useFlow(scope)} scope={scope} model={(data) => runHours(data, scope.period)}>
      {(m) => <Heatmap label={m.label} rows={m.rows} columns={m.columns} cells={m.cells} stepLabels={m.stepLabels} fewLabel={TOO_FEW} />}
    </InsightCard>
  );
}
