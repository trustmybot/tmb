// The measure Insights draws its usage in, tokens or an amount of money, and how a figure says both:
// the drawn one as its value, the other in its tooltip and its table, and what the amount covers in
// words. The reads decide which runs an amount covers; these only write it.
import { CircleDollarSign, Coins } from 'lucide-react';
import type { MeasureSummary, UsageAmount, WithTally } from '../../api/index.ts';
import { amountWords, ESTIMATE_MARK, estimatesIn, exactAmountWords, moneyFormat, sumSourceWords } from '../../shared/index.ts';
import { exactCount, plural, shortCount, TOO_FEW } from './format.ts';

export type UsageMeasure = 'tokens' | 'amount';

/** The address's name for the measure drawn. */
export const MEASURE_PARAM = 'measure';
export const MEASURE_CHOICES = [
  { value: 'tokens', label: 'Tokens', icon: Coins },
  { value: 'amount', label: 'Amount', icon: CircleDollarSign },
] as const satisfies readonly { value: UsageMeasure; label: string; icon: unknown }[];
export const DEFAULT_MEASURE: UsageMeasure = 'tokens';

/** The words of a card for the measure drawn. */
export const byMeasure = <T,>(measure: UsageMeasure, words: Record<UsageMeasure, T>): T => words[measure];
/** The rows of each key, in the order the keys are first met. */
export function grouped<T, K>(rows: readonly T[], keyOf: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return groups;
}

export const measureOf = (params: URLSearchParams): UsageMeasure => MEASURE_CHOICES.find((choice) => choice.value === params.get(MEASURE_PARAM))?.value ?? DEFAULT_MEASURE;
/** The address's change for a choice; the default one is left out of it. */
export const measureChange = (measure: UsageMeasure): Record<string, string | null> => ({ [MEASURE_PARAM]: measure === DEFAULT_MEASURE ? null : measure });

/** The smallest value an amount's log axis starts at: a cent. */
export const LEAST_AMOUNT = 0.01;
export const NO_AMOUNT = 'no amount';
/** The table columns that say a figure's amount and what it covers. */
export const AMOUNT_COLUMNS = ['Amount', 'Amount covers'];

/** What an amount covers: "23 of 261 runs priced", or "2 of 4 runs and 1 of 3 main sessions priced". */
export function coverageWords({ runs, priced, sessions, pricedSessions, partial }: UsageAmount): string {
  if (runs + sessions === 0) return 'no runs';
  const parts = [...(runs > 0 ? [`${exactCount(priced)} of ${plural(runs, 'run')}`] : []), ...(sessions > 0 ? [`${exactCount(pricedSessions)} of ${plural(sessions, 'main session')}`] : [])];
  return `${parts.join(' and ')} priced${partial ? ', some of their tokens with no price' : ''}`;
}

/** What an amount covers, saying so when too few of its runs and main sessions are priced. */
export function restsOn(amount: UsageAmount, minSample: number): string {
  const priced = amount.priced + amount.pricedSessions;
  return `${coverageWords(amount)}${priced > 0 && priced < minSample ? `, ${TOO_FEW}` : ''}`;
}

const hasAmount = (amount: UsageAmount) => amount.totals.length > 0;

/** An amount's words, marked when any run or main session in it is an estimate. */
export const marked = (words: string, amount: UsageAmount) => (estimatesIn(amount) > 0 ? `${words} ${ESTIMATE_MARK}` : words);

/** What an amount covers and how many of what it adds up are estimates, for a table or a tile, which has no card's remark to say it. */
export function sourcedCoverage(amount: UsageAmount): string {
  const count = estimatesIn(amount);
  return `${coverageWords(amount)}${count === 0 ? '' : `, ${exactCount(count)} of them ${count === 1 ? 'an estimate' : 'estimates'}`}`;
}

const tipOf = (words: string, amount: UsageAmount) => `${hasAmount(amount) ? `amount ${words}` : NO_AMOUNT}, ${coverageWords(amount)}`;
/** An amount and what it covers, as a tooltip says it: "amount USD 4.85, 5 of 12 runs priced"; for a card whose remark names the source. */
export const amountTip = (amount: UsageAmount) => tipOf(amountWords(amount), amount);
/** The same marked when it is an estimate, where no remark says so. */
export const markedAmountTip = (amount: UsageAmount) => tipOf(marked(amountWords(amount), amount), amount);
export const amountCells = (amount: UsageAmount) => [hasAmount(amount) ? exactAmountWords(amount) : NO_AMOUNT, sourcedCoverage(amount)];

const isRange = ({ totals }: UsageAmount) => totals.some(({ low, high }) => low !== high);

/** A card's words on what its amounts cover, then once for the whole card whether they are estimates. */
export const sourcedRemark = (coverage: string, amount: UsageAmount) => [coverage, sumSourceWords(amount)].filter((words) => words !== null).join('. ');

/** What a card drawn in amounts says of what they cover, and the words it shows instead of a chart when none has a price or they are in several currencies. */
export function amountState(amount: UsageAmount, minSample = 0) {
  const { totals, runs, sessions } = amount;
  const coverage = sourcedRemark(restsOn(amount, minSample), amount);
  if (runs + sessions === 0) return { basis: undefined, note: undefined, empty: true };
  if (totals.length === 0) return { basis: undefined, note: undefined, coverage, empty: true, emptyText: 'No amount to show: nothing here has a price' };
  if (totals.length > 1) {
    return { basis: undefined, note: undefined, coverage: `${amountWords(amount)}; ${coverage}`, empty: true, emptyText: `Amounts in ${totals.map(({ currency }) => currency).join(' and ')} are never added together` };
  }
  return { basis: undefined, note: undefined, coverage: `${coverage}${isRange(amount) ? '. Where more than one price may apply, the lowest amount is drawn' : ''}` };
}

/** A figure in both measures: a sum of output tokens, null when none was measured, and the amount beside it. */
export interface Used {
  outputTokens: number | null;
  share?: number | null;
  amount: UsageAmount;
  amountShare?: number | null;
}

/** A measure of each run, or of each task, in both measures. */
export interface UsedPerRun {
  outputTokens: MeasureSummary;
  amount: WithTally<MeasureSummary>;
}

/** How a card draws and names the chosen measure. */
export interface UsageView {
  measure: UsageMeasure;
  /** The measure's name in the reads. */
  key: 'outputTokens' | 'amount';
  noun: string;
  title: string;
  format: (value: number) => string;
  /** The value as a tooltip writes it. */
  exact: (value: number) => string;
  valueOf: (used: Used) => number | null;
  shareOf: (used: Used) => number | null;
  /** The measure not drawn, and what the amount covers, as a tooltip adds them. */
  other: (used: Used) => string;
  /** The same for a mark whose own words already say what the amount covers. */
  otherBesideCoverage: (used: Used) => string;
  otherPerRun: (used: UsedPerRun) => string;
  /** What the card says of its amounts; nothing in tokens. */
  state: Partial<ReturnType<typeof amountState>>;
}

/** A card's props with how its drawn measure is written. */
export interface Viewed {
  view: UsageView;
}

const wholeCount = (value: number) => exactCount(Math.round(value));
const tokensWords = (tokens: number | null) => (tokens === null ? 'tokens not measured' : `${exactCount(tokens)} output tokens`);

/** The view of the card whose every figure is within `whole`, whose coverage says when it is on fewer than `minSample` rows. */
export function usageView(measure: UsageMeasure, whole: UsageAmount, minSample?: number): UsageView {
  if (measure === 'tokens') {
    return {
      measure,
      key: 'outputTokens',
      noun: 'output tokens',
      title: 'Output tokens',
      format: shortCount,
      exact: wholeCount,
      valueOf: (used) => used.outputTokens,
      shareOf: (used) => used.share ?? null,
      other: (used) => markedAmountTip(used.amount),
      otherBesideCoverage: (used) => markedAmountTip(used.amount),
      otherPerRun: ({ amount }) => medianAmountTip(amount),
      state: {},
    };
  }
  const money = moneyFormat(whole.totals[0]?.currency ?? '');
  const rangeWords = ({ amount }: Used) => (isRange(amount) ? [`from ${amountWords(amount)}`] : []);
  return {
    measure,
    key: 'amount',
    noun: 'amount',
    title: 'Amount',
    format: money,
    exact: money,
    valueOf: ({ amount }) => amount.totals[0]?.low ?? null,
    shareOf: (used) => used.amountShare ?? null,
    other: (used) => [...rangeWords(used), coverageWords(used.amount), tokensWords(used.outputTokens)].join(', '),
    otherBesideCoverage: (used) => [...rangeWords(used), tokensWords(used.outputTokens)].join(', '),
    otherPerRun: ({ outputTokens }) => medianTokensTip(outputTokens.median),
    state: amountState(whole, minSample),
  };
}

/** A median of output tokens as a tooltip says it. */
export const medianTokensTip = (median: number | null) => (median === null ? 'tokens not measured' : `median ${wholeCount(median)} output tokens`);

/** What a card over several periods says of their amounts: each period's, since a run can be in more than one, and what it shows instead of a chart. */
export function periodsState(amounts: readonly UsageAmount[]): Partial<ReturnType<typeof amountState>> {
  const all = addedUp(amounts);
  return { ...amountState(all), coverage: amounts.map((amount, i) => `Period ${i + 1}: ${markedAmountTip(amount)}`).join('; ') };
}

/** A median amount per run and what it covers, as a tooltip says it. */
export function medianAmountTip({ median, tally }: { median: number | null; tally: UsageAmount }): string {
  if (median !== null) return `median amount ${markedFigure(median, tally)}, ${coverageWords(tally)}`;
  return `${noFigure(tally)}, ${coverageWords(tally)}`;
}

const noFigure = ({ totals }: UsageAmount) => (totals.length > 1 ? 'several currencies' : NO_AMOUNT);

/** A statistic of an amount, in its currency; words where there is none. */
export const amountFigure = (value: number | null, tally: UsageAmount) => (value === null ? noFigure(tally) : moneyFormat(tally.totals[0]!.currency)(value));

/** The same marked when it is an estimate, where no remark says so. */
export const markedFigure = (value: number | null, tally: UsageAmount) => (value === null ? amountFigure(value, tally) : marked(amountFigure(value, tally), tally));

/** The amounts of several figures added per currency, for a mark that stands for all of them; it covers what its column does, since a run can be in more than one. */
function addedTotals(all: readonly UsageAmount[]): UsageAmount['totals'] {
  const byCurrency = grouped(all.flatMap(({ totals }) => totals), ({ currency }) => currency);
  return [...byCurrency].map(([currency, held]) => ({ currency, low: held.reduce((sum, { low }) => sum + low, 0), high: held.reduce((sum, { high }) => sum + high, 0) }));
}

/** Several figures as one: what a run in more than one of them covers counts in each. */
function addedUp(amounts: readonly UsageAmount[]): UsageAmount {
  const sum = (key: 'runs' | 'priced' | 'estimates' | 'sessions' | 'pricedSessions' | 'estimatedSessions') => amounts.reduce((total, amount) => total + amount[key], 0);
  return { totals: addedTotals(amounts), partial: amounts.some(({ partial }) => partial), runs: sum('runs'), priced: sum('priced'), estimates: sum('estimates'), sessions: sum('sessions'), pricedSessions: sum('pricedSessions'), estimatedSessions: sum('estimatedSessions') };
}

/** What a stacked mark that stands for `parts` adds to its tooltip, `column` being what its whole column covers. */
export function stackedTip(view: UsageView, parts: readonly Used[], column: UsageAmount): string {
  if (parts.length === 1) return view.other(parts[0]!);
  const tokens = parts.reduce((sum, part) => sum + (part.outputTokens ?? 0), 0);
  const covers = `column ${coverageWords(column)}`;
  const all = addedUp(parts.map(({ amount }) => amount));
  return view.measure === 'tokens' ? `${hasAmount(all) ? `amount ${marked(amountWords(all), all)}` : NO_AMOUNT}, ${covers}` : `${covers}, ${tokensWords(tokens)}`;
}

/** Figures by the measure drawn, most first, those without it last and every other order kept. */
export const mostFirst = <T extends Used>(view: UsageView, rows: readonly T[]): T[] => [...rows].sort((a, b) => (view.valueOf(b) ?? -1) - (view.valueOf(a) ?? -1));
