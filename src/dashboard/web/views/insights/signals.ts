// Summary's signals in words: one sentence that says whether delivery is better, steady or worse than usual, and a
// row per key figure with where to look. It names what changed and never a cause. The read decides every state.
import type { InsightSignals, IntervalValue, Signal, SignalKey, SignalState } from '../../api/index.ts';
import { ANY_VALUE, NAMED_ROWS_PARAM, namedRowsValue, pageHref, queryHref } from '../../shared/index.ts';
import type { ChartLink, SparklineProps } from '../../ui/index.ts';
import { valueWords } from './compare.ts';
import { intervalWords, plural } from './format.ts';
import type { CardModel } from './mappings.ts';
import { markedFigure, sourcedCoverage } from './measure.ts';
import { dayWords, spanWords } from './period.ts';
import { SECTION_PARAM } from './reads.ts';
import { type InsightCardKey, sectionOfCard, sectionPath } from './sections.ts';

/** The card that shows more of each key figure. */
export const SIGNAL_CARD: Record<SignalKey, InsightCardKey> = {
  firstCheckPassed: 'first-checks',
  firstReviewPassed: 'rework-rates',
  remoteFailedAfterReview: 'remote-failures',
  tasksReopened: 'rework-rates',
  timeToMerge: 'lead-time',
  amountPerPullRequest: 'amount-per-pull-request',
};

const LIST_PAGE = { tasks: { path: 'tasks', name: 'Tasks', one: 'task' }, pull_requests: { path: 'pulls', name: 'Pull requests', one: 'pull request' } } as const;

/** What each change says of the project; "than usual" follows the first form, and "Better than usual:" comes before it. */
const CHANGE_WORDS: Record<SignalKey, { better: string; worse: string }> = {
  firstCheckPassed: { better: 'tasks pass their first check more often', worse: 'tasks pass their first check less often' },
  firstReviewPassed: { better: 'pull requests pass their first review more often', worse: 'pull requests pass their first review less often' },
  remoteFailedAfterReview: { better: 'remote checks fail less often after a passed review', worse: 'remote checks fail more often after a passed review' },
  tasksReopened: { better: 'tasks are reopened less often', worse: 'tasks are reopened more often' },
  timeToMerge: { better: 'pull requests take less time to merge', worse: 'pull requests take longer to merge' },
  amountPerPullRequest: { better: 'a merged pull request costs less', worse: 'a merged pull request costs more' },
};

const AMOUNT: SignalKey = 'amountPerPullRequest';
/** The most changes a sentence names one by one. */
const NAMED_CHANGES = 2;

const capital = (words: string) => words.replace(/^\w/, (c) => c.toUpperCase());

function changeWords(keys: readonly SignalKey[], state: 'better' | 'worse', suffix = ''): string {
  const named = keys.slice(0, NAMED_CHANGES).map((key) => CHANGE_WORDS[key][state]);
  const more = keys.length - named.length;
  return `${named.join(' and ')}${suffix}${more === 0 ? '' : `, and ${plural(more, 'more key figure')} ${more === 1 ? 'is' : 'are'} ${state}`}`;
}

export type SignalTone = 'better' | 'steady' | 'worse' | 'trade_off' | 'too_little';
export type Headline = { tone: SignalTone; words: string };

/** What the signals say together, worst first: an amount that is up counts against the results, and with better results it is a trade-off and no alert. */
export function headlineOf({ signals, split }: Pick<InsightSignals, 'signals' | 'split'>): Headline {
  const than = split === null ? 'than usual' : `than before ${dayWords(split.after.from)}`;
  const keysIn = (state: SignalState) => signals.filter((signal) => signal.state === state).map(({ key }) => key);
  const [worse, better] = [keysIn('worse'), keysIn('better')];
  const told = signals.length - keysIn('too_little').length;
  if (told === 0) return { tone: 'too_little', words: 'Too little data to say yet.' };
  const [worseResults, betterResults] = [worse, better].map((keys) => keys.filter((key) => key !== AMOUNT));
  const isCostlier = worse.includes(AMOUNT);
  const alsoBetter = better.length === 0 ? '' : ` Better ${than}: ${changeWords(better, 'better')}.`;
  if (isCostlier && worseResults!.length > 0) return { tone: 'worse', words: `Something is wrong. Costs more and works worse: ${changeWords(worseResults!, 'worse', ` ${than}`)}.${alsoBetter}` };
  if (isCostlier && betterResults!.length > 0) return { tone: 'trade_off', words: `Costs more and works better: ${changeWords(betterResults!, 'better', ` ${than}`)}.` };
  if (worse.length > 0) return { tone: 'worse', words: `Something is wrong. ${capital(changeWords(worse, 'worse', ` ${than}`))}.${alsoBetter}` };
  if (better.length > 0) return { tone: 'better', words: alsoBetter.trim() };
  return { tone: 'steady', words: `Steady. Nothing is worse ${than}${told === signals.length ? '' : ` in the ${told} of ${signals.length} key figures with enough data`}.` };
}

const STATE_NAME: Record<SignalTone, string> = { better: 'Better', steady: 'Steady', worse: 'Worse', trade_off: 'Trade-off', too_little: 'Too little data' };

export type SignalFigure = { label: string; value: string; basis: string };
export type SignalRow = {
  key: SignalKey;
  name: string;
  /** The card that shows more of the figure. */
  href: string;
  latest: SignalFigure;
  usual: SignalFigure;
  tone: SignalTone;
  state: string;
  /** Since when, or what the figure lacks to be told. */
  detail: string | null;
  course: SparklineProps | null;
  /** The work behind the latest value; null with none. */
  work: (ChartLink & { words: string }) | null;
};
export type SignalsModel = CardModel & { headline: Headline; rows: SignalRow[]; waiting: { words: string; href: string } };

const cardHref = (card: InsightCardKey) => queryHref({ [SECTION_PARAM]: card }, sectionPath(sectionOfCard(card).key));

const figureWords = ({ value, basis, tally }: IntervalValue & Pick<Signal['latest'], 'tally'>, unit: Signal['unit']) => {
  if (value === null) return basis > 0 ? 'Not measured' : 'No data';
  return tally === undefined ? valueWords(value, unit) : markedFigure(value, tally);
};

function workLink({ list, ids }: Signal): SignalRow['work'] {
  if (ids.length === 0) return null;
  const { path, name, one } = LIST_PAGE[list];
  const words = plural(ids.length, one);
  return { href: pageHref(path, [[NAMED_ROWS_PARAM, namedRowsValue(ids)], ...(list === 'pull_requests' ? [['author', ANY_VALUE] as [string, string]] : [])]), words, name: `Opens ${ids.length === 1 ? 'this' : 'these'} ${words} in ${name}` };
}

function courseOf({ name, unit, basis, course }: Signal): SparklineProps | null {
  const measured = course.filter(({ value }) => value !== null);
  if (measured.length < 2) return null;
  const said = (point: (typeof course)[number]) => valueWords(point.value, unit, point.tally);
  return {
    label: `${name} over time: from ${said(measured[0]!)} to ${said(measured.at(-1)!)}.`,
    points: course.map((point, i) => ({ key: String(i), value: point.value, words: `${spanWords(point.from, point.to)}: ${said(point)} on ${plural(point.basis, basis.one, basis.many)}` })),
  };
}

function detailOf({ state, since, needed, latest, usual, basis }: Signal, isSplit: boolean): string | null {
  if (since !== null) return `Since ${dayWords(since)}`;
  if (state !== 'too_little') return null;
  if (Math.min(latest.basis, usual.basis) >= needed) return 'None is recorded yet';
  return `Needs ${plural(needed, basis.one, basis.many)} ${isSplit ? 'on each side' : 'in each value'}`;
}

export function signalsModel(read: InsightSignals): SignalsModel {
  const { signals, split, waiting } = read;
  const headline = headlineOf(read);
  const labels = split === null ? { latest: 'Latest', usual: 'Usual' } : { latest: 'After', usual: 'Before' };
  const rows = signals.map((signal): SignalRow => {
    const figure = (at: 'latest' | 'usual'): SignalFigure => ({ label: labels[at], value: figureWords(signal[at], signal.unit), basis: `${plural(signal[at].basis, signal.basis.one, signal.basis.many)}` });
    const tone = headline.tone === 'trade_off' && signal.key === AMOUNT ? 'trade_off' : signal.state;
    return { key: signal.key, name: signal.name, href: cardHref(SIGNAL_CARD[signal.key]), latest: figure('latest'), usual: figure('usual'), tone, state: STATE_NAME[tone], detail: detailOf(signal, split !== null), course: courseOf(signal), work: workLink(signal) };
  });
  const interval = (signal: Signal, at: 'latest' | 'usual') => (signal[at].interval === null ? '' : intervalWords(signal[at].interval, (value) => valueWords(value, signal.unit, signal[at].tally)).replace('95% interval ', ''));
  return {
    headline,
    rows,
    waiting: { words: `${waiting === 0 ? 'Nothing waits' : `${plural(waiting, 'item')} ${waiting === 1 ? 'waits' : 'wait'}`} on you, as of now`, href: cardHref('waiting') },
    empty: false,
    subtitle: split === null ? 'Your latest work against the work before it, whatever the period' : `${spanWords(split.after.from, split.after.to)} against ${spanWords(split.before.from, split.before.to)}`,
    label: headline.words,
    ...(signals.find(({ key }) => key === AMOUNT)?.latest.tally && { coverage: `Amounts: ${sourcedCoverage(signals.find(({ key }) => key === AMOUNT)!.latest.tally!)}` }),
    table: {
      columns: ['Key figure', ...[labels.latest, labels.usual].flatMap((label) => [label, `${label} rests on`, `${label} 95% interval`]), 'State', 'Since or missing'],
      rows: signals.map((signal, i) => {
        const { latest, usual, state, detail } = rows[i]!;
        return [signal.name, latest.value, latest.basis, interval(signal, 'latest'), usual.value, usual.basis, interval(signal, 'usual'), state, detail ?? ''];
      }),
    },
  };
}

/** What the help beside the sentence says of the states. */
export const SIGNALS_HELP: readonly string[] = [
  'Each key figure takes your latest tasks or pull requests and the ones right before them, which are the usual value. It is better or worse only when the 95% intervals of the two do not overlap, and did not at the last steps either, so one bad hour raises nothing.',
  'Steady means unchanged, not good: a figure that was always poor is steady. Too little data means there are not yet enough items to tell.',
  'With a date picked under Period, the days after it stand against as many right before it. Every item of both counts, and nothing has to last.',
  'It says what changed and where to look, never why.',
];
