// Each Insights read's answer as the props its charts draw, with the rows of each card's table and
// CSV, the finding in words, and the not-measured count. The reads compute every statistic; these
// only pick, order, sum for a total and name.
import type { InsightChecks, InsightOutcomes, InsightQuality, InsightThroughput, InsightTime, InsightTokens, InsightTools, Spread, StopCause } from '../../api/index.ts';
import { statusLook } from '../../shared/index.ts';
import type { BarListItem, ChartTable, ColumnCategory, HistogramBucket, LegendEntry, Series, StackedSegment, StatusSeries } from '../../ui/index.ts';
import { dayLabel, durationWords, exactCount, percentWords, plural, shortCount } from './format.ts';
import { type InsightPeriod, periodPhrase } from './period.ts';

/** What every card shows besides its chart: its finding, its rows, and whether it has anything to draw. */
export interface CardModel {
  label: string;
  table: ChartTable;
  legend?: LegendEntry[];
  /** "<n> not measured", when the read counted rows it could not measure. */
  note?: string;
  empty: boolean;
}

export interface ColumnModel extends CardModel {
  series: Series[];
  categories: ColumnCategory[];
}

export interface BarListModel extends CardModel {
  items: BarListItem[];
}

export interface StackedModel extends CardModel {
  segments: StackedSegment[];
}

export interface HistogramModel extends CardModel {
  buckets: HistogramBucket[];
  p50: number;
  p95: number;
  max: number;
}

export interface RatesModel extends CardModel {
  firstPass: { numerator: number; denominator: number };
  checks: { numerator: number; denominator: number };
}

/** Models drawn as their own series; the rest are summed into "other models". */
export const TOP_MODELS = 3;
const OTHER_MODELS = 'other models';

export const noDataText = (period: InsightPeriod) => `No data ${periodPhrase(period)}`;

export const notMeasuredNote = (count: number) => (count > 0 ? `${exactCount(count)} not measured` : undefined);

/** A status series with the Badge's icon and word for `status`. */
export const statusSeries = (status: string): StatusSeries => ({ key: status, kind: 'status', ...statusLook(status) });

const sum = (values: readonly number[]) => values.reduce((total, n) => total + n, 0);

/** The day with the most, the earliest of equals; null when every day has none. */
function peakDay<T extends { day: string }>(days: readonly T[], value: (day: T) => number): { day: string; value: number } | null {
  let best: { day: string; value: number } | null = null;
  for (const d of days) {
    const v = value(d);
    if (v > 0 && (best === null || v > best.value)) best = { day: d.day, value: v };
  }
  return best;
}

export const SESSION_SCOPE_NOTE = 'Main session usage is excluded when a repo or effort is selected: sessions have no repo or effort.';

const modelTokens = (m: { input: number; output: number; cacheRead: number; cacheWrite: number }) => m.input + m.output + m.cacheRead + m.cacheWrite;

export function tokensChart(read: InsightTokens, period: InsightPeriod): ColumnModel {
  const entries = read.days.flatMap((d) => [
    ...d.models.map((m) => ({ ...m, day: d.day, source: 'Runs', key: `run:${m.model}`, label: `Runs · ${m.model}` })),
    ...d.mainModels.map((m) => ({ ...m, day: d.day, source: `Main session · ${m.role}`, key: `main:${m.role}:${m.model}`, label: `Main session · ${m.role} · ${m.model}` })),
  ]);
  const totals = new Map<string, { label: string; total: number; main: boolean }>();
  for (const e of entries) {
    const held = totals.get(e.key) ?? { label: e.label, total: 0, main: e.source !== 'Runs' };
    held.total += modelTokens(e);
    totals.set(e.key, held);
  }
  const ranked = [...totals].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0]));
  const runs = ranked.filter(([, v]) => !v.main);
  const main = ranked.filter(([, v]) => v.main);
  const shownRuns = runs.length > TOP_MODELS + 1 ? runs.slice(0, TOP_MODELS) : runs;
  const shownMain = main.length > TOP_MODELS + 1 ? main.slice(0, TOP_MODELS) : main;
  const shown = new Set([...shownRuns, ...shownMain].map(([key]) => key));
  const series: Series[] = [...shownRuns, ...shownMain].map(([key, v]) => ({ key, label: v.label }));
  if (shownRuns.length < runs.length) series.push({ key: 'other-runs', label: 'Other run models', other: true });
  if (shownMain.length < main.length) series.push({ key: 'other-main', label: 'Other main session models', other: true });
  const categories = read.days.map((d) => {
    const values: Record<string, number> = {};
    for (const e of entries.filter((e) => e.day === d.day)) {
      const key = shown.has(e.key) ? e.key : e.source === 'Runs' ? 'other-runs' : 'other-main';
      values[key] = (values[key] ?? 0) + modelTokens(e);
    }
    return { day: d.day, key: d.day, label: dayLabel(d.day), values };
  });
  const total = sum(ranked.map(([, v]) => v.total));
  const peak = peakDay(categories, (d) => sum(Object.values(d.values)));
  const legend = series.map((s) => ({ series: s, value: shortCount(sum(categories.map((d) => d.values[s.key] ?? 0))) }));
  const notes = [
    read.notMeasured ? `${exactCount(read.notMeasured)} runs not measured` : '',
    read.mainNotMeasured ? `${exactCount(read.mainNotMeasured)} main sessions not measured` : '',
    read.sessionsInScope ? '' : SESSION_SCOPE_NOTE,
  ].filter(Boolean);
  return {
    series, categories: categories.map(({ key, label, values }) => ({ key, label, values })), legend, empty: total === 0,
    label: peak === null ? `No tokens ${periodPhrase(period)}` : `${shortCount(total)} tokens ${periodPhrase(period)}, most on ${dayLabel(peak.day)} with ${shortCount(peak.value)}.`,
    table: {
      columns: ['Day', 'Source', 'Model', 'Input tokens', 'Output tokens', 'Cache read', 'Cache write', 'Tokens'],
      rows: entries.map((m) => [m.day, m.source, m.model, m.input, m.output, m.cacheRead, m.cacheWrite, modelTokens(m)]),
    },
    note: notes.length ? notes.join(' ') : undefined,
  };
}

export function throughputChart(read: InsightThroughput, period: InsightPeriod): ColumnModel {
  const total = sum(read.days.map((d) => d.closed));
  const peak = peakDay(read.days, (d) => d.closed);
  return {
    series: [{ key: 'closed', label: 'closed tasks' }],
    categories: read.days.map((d) => ({ key: d.day, label: dayLabel(d.day), values: { closed: d.closed } })),
    empty: total === 0,
    label: peak === null ? `No tasks closed ${periodPhrase(period)}` : `${plural(total, 'task')} closed ${periodPhrase(period)}, most on ${dayLabel(peak.day)} with ${exactCount(peak.value)}.`,
    table: { columns: ['Day', 'Closed tasks'], rows: read.days.map((d) => [d.day, d.closed]) },
    note: notMeasuredNote(read.notMeasured),
  };
}

export function toolsChart(read: InsightTools): BarListModel {
  const items: BarListItem[] = read.tools.map((t) => ({ key: `tool:${t.tool}`, label: t.tool, value: t.calls }));
  const otherLabel = `other (${plural(read.other.tools, 'tool')})`;
  if (read.other.calls > 0) items.push({ key: 'other', label: otherLabel, value: read.other.calls });
  const total = sum(items.map((i) => i.value));
  const top = read.tools[0];
  return {
    items,
    empty: total === 0,
    label: top === undefined ? 'No tool calls' : `${top.tool} was called most, ${exactCount(top.calls)} of ${plural(total, 'call')}.`,
    table: { columns: ['Tool', 'Calls'], rows: items.map((i) => [i.label, i.value]) },
    note: notMeasuredNote(read.notMeasured),
  };
}

type Role = InsightTime['roles'][number];

export function durationHistogram(role: Role): HistogramModel {
  const d = role.durationMs;
  const measured = d.count > 0 && d.p50 !== null && d.p95 !== null && d.max !== null;
  return {
    buckets: d.buckets,
    p50: d.p50 ?? 0,
    p95: d.p95 ?? 0,
    max: d.max ?? 0,
    empty: !measured,
    label: measured
      ? `${role.role} runs took ${durationWords(d.p50!)} at the median, ${durationWords(d.p95!)} at p95 and ${durationWords(d.max!)} at most, over ${plural(d.count, 'run')}.`
      : `No ${role.role} run has a duration`,
    table: { columns: ['From', 'To', 'Runs'], rows: d.buckets.map((b) => [durationWords(b.from), durationWords(b.to), b.count]) },
    note: notMeasuredNote(d.notMeasured),
  };
}

/** The duration card when no role ran in the period. */
export const noRoleDurations = (read: InsightTime): CardModel => ({
  label: 'No runs',
  empty: true,
  table: { columns: ['From', 'To', 'Runs'], rows: [] },
  note: notMeasuredNote(read.notMeasured),
});

export type RoleMeasure = 'toolCalls' | 'outputTokens' | 'cacheHitShare';

const MEASURE_WORDS: Record<RoleMeasure, string> = { toolCalls: 'tool calls', outputTokens: 'output tokens', cacheHitShare: 'cache-hit share' };

/** One bar per role that has the measure: its p95, with its p50 marked. */
export function roleMeasureBars(read: InsightTime, measure: RoleMeasure, format: (value: number) => string): BarListModel {
  const measured = read.roles.map((r) => ({ role: r.role, spread: r[measure] })).filter((r): r is { role: string; spread: Spread & { p50: number; p95: number; max: number } } => r.spread.count > 0 && r.spread.p50 !== null && r.spread.p95 !== null && r.spread.max !== null);
  const items = measured.map(({ role, spread }) => ({ key: role, label: role, value: spread.p95, marker: { label: 'p50', value: spread.p50 } }));
  const highest = [...measured].sort((a, b) => b.spread.p95 - a.spread.p95)[0];
  return {
    items,
    empty: items.length === 0,
    label: highest === undefined ? `No run has ${MEASURE_WORDS[measure]}` : `${highest.role} runs have the highest p95 ${MEASURE_WORDS[measure]}, ${format(highest.spread.p95)}, with a p50 of ${format(highest.spread.p50)}.`,
    table: { columns: ['Role', 'Runs measured', 'p50', 'p95', 'Max'], rows: measured.map(({ role, spread }) => [role, spread.count, format(spread.p50), format(spread.p95), format(spread.max)]) },
    note: notMeasuredNote(sum(read.roles.map((r) => r[measure].notMeasured))),
  };
}

export const RATE_WORDS = {
  firstPass: { title: 'First-pass rate', of: 'reviewed branches and tasks', did: 'passed their first review' },
  checks: { title: 'Check pass rate', of: 'check runs', did: 'passed' },
} as const;

export function qualityRates(read: InsightQuality): RatesModel {
  const firstPass = { numerator: read.passedFirst, denominator: read.reviewed };
  const checks = { numerator: read.checksPassed, denominator: read.checkRuns };
  const words = (rate: number | null, title: string) => (rate === null ? `${title} not measured` : `${title} ${percentWords(rate)}`);
  return {
    firstPass,
    checks,
    empty: read.reviewed === 0 && read.checkRuns === 0,
    label: `${words(read.firstPassRate, RATE_WORDS.firstPass.title)}; ${words(read.checkPassRate, RATE_WORDS.checks.title).toLowerCase()}.`,
    table: {
      columns: ['Rate', 'Passed', 'Of', 'Percent'],
      rows: [
        [RATE_WORDS.firstPass.title, read.passedFirst, read.reviewed, read.firstPassRate === null ? 'not measured' : percentWords(read.firstPassRate)],
        [RATE_WORDS.checks.title, read.checksPassed, read.checkRuns, read.checkPassRate === null ? 'not measured' : percentWords(read.checkPassRate)],
      ],
    },
    note: notMeasuredNote(read.notMeasured),
  };
}

export function verdictMix(read: InsightQuality): StackedModel {
  const { pass, fail } = read.verdicts;
  const total = pass + fail;
  return {
    segments: [
      { series: statusSeries('pass'), value: pass },
      { series: statusSeries('fail'), value: fail },
    ],
    empty: total === 0,
    label: total === 0 ? 'No review verdicts' : `${exactCount(pass)} of ${plural(total, 'review')} passed and ${exactCount(fail)} failed.`,
    table: { columns: ['Verdict', 'Reviews'], rows: [['pass', pass], ['fail', fail]] },
  };
}

const KIND_WORD = { feature: 'feature branch', task: 'task' } as const;

export function reviewAttempts(read: InsightQuality): BarListModel {
  const items = read.attempts.map((a) => ({ key: `${a.kind}:${a.id}`, label: a.passed ? a.name : `${a.name} (no pass yet)`, value: a.attempts }));
  const first = read.attempts.filter((a) => a.passed && a.attempts === 1).length;
  return {
    items,
    empty: items.length === 0,
    label: items.length === 0 ? 'No reviews' : `${exactCount(first)} of ${plural(items.length, 'reviewed branch or task', 'reviewed branches and tasks')} passed on the first review.`,
    table: { columns: ['Kind', 'Name', 'Reviews until first pass', 'Passed'], rows: read.attempts.map((a) => [KIND_WORD[a.kind], a.name, a.attempts, a.passed ? 'yes' : 'no']) },
  };
}

export function outcomesPerDay(read: InsightOutcomes, period: InsightPeriod): ColumnModel {
  const finished = sum(read.days.map((d) => d.finished));
  const stopped = sum(read.days.map((d) => d.stopped));
  const series = [statusSeries('finished'), statusSeries('stopped')];
  return {
    series,
    categories: read.days.map((d) => ({ key: d.day, label: dayLabel(d.day), values: { finished: d.finished, stopped: d.stopped } })),
    legend: [
      { series: series[0]!, value: exactCount(finished) },
      { series: series[1]!, value: exactCount(stopped) },
    ],
    empty: finished + stopped === 0,
    label: finished + stopped === 0 ? `No run ended ${periodPhrase(period)}` : `${plural(finished + stopped, 'run')} ended ${periodPhrase(period)}: ${exactCount(finished)} finished and ${exactCount(stopped)} stopped.`,
    table: { columns: ['Day', 'Finished', 'Stopped'], rows: read.days.map((d) => [d.day, d.finished, d.stopped]) },
    note: notMeasuredNote(read.notMeasured),
  };
}

/** Stop causes the status map names, which take their status's tone, icon and word. */
const STATUS_CAUSES: ReadonlySet<StopCause> = new Set(['failed']);

export const causeWord = (cause: string) => cause.replace(/_/g, ' ');

const causeSeries = (cause: StopCause): Series => (STATUS_CAUSES.has(cause) ? statusSeries(cause) : { key: cause, label: causeWord(cause) });

export function stopCauses(read: InsightOutcomes): StackedModel {
  const totals = read.causes.map((cause) => ({ cause, value: sum(read.days.map((d) => d.stopCauses[cause] ?? 0)) }));
  const named = totals.filter((t) => t.value > 0);
  const total = sum(named.map((t) => t.value));
  const top = [...named].sort((a, b) => b.value - a.value)[0];
  return {
    segments: named.map((t) => ({ series: causeSeries(t.cause), value: t.value })),
    empty: total === 0,
    label: top === undefined ? 'No stopped run names its cause' : `${plural(total, 'stopped run')} named a cause; the most common was ${causeWord(top.cause)}, ${exactCount(top.value)}.`,
    table: { columns: ['Cause', 'Runs'], rows: totals.map((t) => [causeWord(t.cause), t.value]) },
    note: notMeasuredNote(read.stopCauseNotMeasured),
  };
}

export function slowestChecks(read: InsightChecks): BarListModel {
  const items = read.commands.map((c) => ({ key: c.command, label: c.command, value: c.p95Ms, marker: { label: 'p50', value: c.p50Ms } }));
  const slowest = read.commands[0];
  return {
    items,
    empty: items.length === 0,
    label: slowest === undefined ? 'No timed check command' : `${slowest.command} is the slowest check command, ${durationWords(slowest.p95Ms)} at p95 over ${plural(slowest.runs, 'run')}.`,
    table: { columns: ['Command', 'Runs', 'p50', 'p95'], rows: read.commands.map((c) => [c.command, c.runs, durationWords(c.p50Ms), durationWords(c.p95Ms)]) },
    note: notMeasuredNote(read.notMeasured),
  };
}
