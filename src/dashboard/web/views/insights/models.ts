// The models read's answer as the props its cards draw: the share of runs or output tokens by vendor,
// family or model, tokens and time per run by model ID, their averages per run and per task, and each model's change from the
// baseline. The read computes every median, quartile, share and change; these only pick and name.
import type { BasisWords, InsightModels, MeasureChange, MeasureSummary, ModelChange, ModelGroup, RunShare, UsageAmount, WithTally } from '../../api/index.ts';
import { modelValueName } from '../../shared/index.ts';
import { type BarListItem, type BoxPlotRow, changeWords, type ChartLink, OTHER_KEY } from '../../ui/index.ts';
import { changeLook, changeText, NO_CLEAR_DIFFERENCE, periodLabel, periodTitle, seriesOfPeriod, withPeriodColours } from './compare.ts';
import { type DrillScope, runsLink } from './drill.ts';
import { foldFew, tooFewOf } from './few.ts';
import { sessionsLeftOutWords } from './filters.ts';
import { durationWords, exactCount, NO_INTERVAL, percentWords, plural, sampleWords, shortCount, TOO_FEW, NOT_MEASURED, NOT_PRICED, RUNS } from './format.ts';
import { AMOUNT_COLUMNS, amountFigure, coverageWords, DEFAULT_MEASURE, markedFigure, medianAmountTip, medianTokensTip, periodsState, sourcedCoverage, sourcedRemark, type UsageMeasure, usageView } from './measure.ts';
import { type CardModel, notMeasuredNote, unitsNotMeasuredNote } from './mappings.ts';
import { spanWords } from './period.ts';

export const MEASURED_RUNS: BasisWords = { one: 'measured run', many: 'measured runs', few: TOO_FEW };

export type ShareBy = 'vendor' | 'family' | 'model';
/** The address's name for what the share of runs is split by. */
export const SHARE_BY_PARAM = 'share_by';
export const SHARE_BY_CHOICES: readonly { value: ShareBy; label: string }[] = [
  { value: 'model', label: 'Model' },
  { value: 'family', label: 'Family' },
  { value: 'vendor', label: 'Vendor' },
];
const DEFAULT_SHARE_BY: ShareBy = 'model';
export const shareByOf = (params: URLSearchParams): ShareBy => SHARE_BY_CHOICES.find((choice) => choice.value === params.get(SHARE_BY_PARAM))?.value ?? DEFAULT_SHARE_BY;
/** The address's change for a choice; the default one is left out of it. */
export const shareByChange = (by: ShareBy): Record<string, string | null> => ({ [SHARE_BY_PARAM]: by === DEFAULT_SHARE_BY ? null : by });

export type ShareOf = 'runs' | 'tokens';
/** The address's name for what the shares are of. */
export const SHARE_OF_PARAM = 'share_of';
export const SHARE_OF_CHOICES: readonly { value: ShareOf; label: string }[] = [
  { value: 'runs', label: 'Runs' },
  { value: 'tokens', label: 'Output tokens' },
];
const DEFAULT_SHARE_OF: ShareOf = 'runs';
export const shareOfOf = (params: URLSearchParams): ShareOf => SHARE_OF_CHOICES.find((choice) => choice.value === params.get(SHARE_OF_PARAM))?.value ?? DEFAULT_SHARE_OF;
export const shareOfChange = (of: ShareOf): Record<string, string | null> => ({ [SHARE_OF_PARAM]: of === DEFAULT_SHARE_OF ? null : of });
export const SHARE_OF_WORDS: Record<ShareOf, string> = { runs: 'runs', tokens: 'output tokens' };

export const hostName = (host: string | null) => host ?? 'a host not recorded';
export const modelName = (id: string | null) => modelValueName('model_id', id);

interface InRole {
  role: string;
  host: string | null;
}

/** The rows of one role on one host, never drawn on one chart with another's. */
export interface ModelSection<T> {
  key: string;
  title: string;
  rows: T[];
}

const sectionTitle = ({ role, host }: InRole) => `${role} runs on ${hostName(host)}`;

function sectionsOf<G extends InRole, T>(groups: readonly G[], rowOf: (group: G) => T): ModelSection<T>[] {
  const titles = [...new Set(groups.map(sectionTitle))];
  return titles.map((title) => ({ key: title, title, rows: groups.filter((group) => sectionTitle(group) === title).map(rowOf) }));
}

export const nothingMeasured = (read: { runs: number }, what: string) => (read.runs === 0 ? undefined : `No run in this period has ${what}`);

export interface RoleShareModel {
  role: string;
  title: string;
  label: string;
  of: ShareOf;
  items: BarListItem[];
}

export interface ShareModel extends CardModel {
  roles: RoleShareModel[];
  remarks: string[];
}

/** A group's part of one role's runs or output tokens, most first among its like. */
export interface SharePart {
  name: string;
  value: number;
  share: number;
  /** What its bar says after its percent. */
  detail?: string;
  /** The runs the part counts, as a list. */
  link?: ChartLink;
}

/** How many parts of a whole have a bar before the rest share one. */
const MAX_SHARE_BARS = 5;

/** One role's whole, of `total` runs or output tokens, as the bars of its parts; `basis` says what it rests on and `otherDetail` names the parts drawn as one. */
export function roleShare(role: string, of: ShareOf, total: number, parts: readonly SharePart[], basis: string, otherDetail: (count: number) => string): RoleShareModel {
  const drawn = parts.slice(0, MAX_SHARE_BARS);
  const rest = parts.slice(MAX_SHARE_BARS);
  const restValue = rest.reduce((sum, { value }) => sum + value, 0);
  const basisOf = (value: number, detail?: string) => [percentWords(value / total), detail].filter(Boolean).join(' · ');
  const top = parts[0]!;
  const share = percentWords(top.share);
  return {
    role,
    of,
    title: of === 'runs' ? `${role}: ${basis}` : `${role}: ${shortCount(total)} output tokens, ${basis}`,
    label: of === 'runs' ? `${top.name} ran ${share} of the ${role} role's ${basis}.` : `${top.name} used ${share} of the output tokens of the ${role} role, on ${basis}.`,
    items: [
      ...drawn.map(({ name, value, detail, link }) => ({ key: name, label: name, value, basis: basisOf(value, detail), ...(link && { link }) })),
      ...(rest.length === 0 ? [] : [{ key: OTHER_KEY, label: 'other', value: restValue, basis: basisOf(restValue, otherDetail(rest.length)) }]),
    ],
  };
}

/** Whether a host chosen on Runs & Gates keeps just the runs counted under it: a run that names no host is listed there under the one that recorded it. */
export const everyHostNamed = (groups: readonly { host: string | null }[]) => groups.every(({ host }) => host !== null);

const hostsWords = (hosts: RunShare['hosts']) => `on ${hosts.map(hostName).join(' and ')}`;

type RoleOfShares = InsightModels['shares'][number];
const SHARES_BY = { vendor: 'vendors', family: 'families', model: 'models' } as const satisfies Record<ShareBy, keyof RoleOfShares>;

function sharedBy({ role, runs, measured, outputTokens, ...shares }: RoleOfShares, by: ShareBy, of: ShareOf, minSample: number, scope?: DrillScope): RoleShareModel[] {
  const groups = shares[SHARES_BY[by]];
  const otherDetail = (count: number) => plural(count, by, SHARES_BY[by]);
  if (of === 'runs') return [roleShare(role, of, runs, groups.map((part) => ({ ...part, name: modelValueName(by, part.name), value: part.runs, detail: hostsWords(part.hosts), ...(scope && { link: runsLink(scope, part.runs, { values: { role, [by]: part.name } }) }) })), sampleWords(runs, RUNS, minSample), otherDetail)];
  if (!outputTokens) return [];
  const parts = groups.flatMap((part) => (part.outputTokens ? [{ ...part, name: modelValueName(by, part.name), value: part.outputTokens, share: part.tokenShare!, detail: hostsWords(part.hosts) }] : []));
  return [roleShare(role, of, outputTokens, parts.sort((a, b) => b.value - a.value || a.slot - b.slot), sampleWords(measured, MEASURED_RUNS, minSample), otherDetail)];
}

/** `scope` is what the card is drawn over, for the links to its runs. */
export function modelShares(read: InsightModels, by: ShareBy, of: ShareOf, scope?: DrillScope): ShareModel {
  const sessions = read.sessionsMeasured + read.sessionsNotMeasured;
  const tokens = of === 'tokens';
  const held = tokens ? read.shares.filter(({ outputTokens }) => outputTokens) : read.shares;
  const { drawn, few } = foldFew(held, ({ runs, measured }) => (tokens ? measured : runs) >= read.minSample);
  const roles = drawn.flatMap((role) => sharedBy(role, by, of, read.minSample, scope));
  return {
    roles,
    ...tooFewOf('runs', few.map(({ role, runs, measured }) => ({ key: role, name: role, restsOn: tokens ? plural(measured, MEASURED_RUNS.one, MEASURED_RUNS.many) : plural(runs, 'run'), ...(scope && !tokens && { link: runsLink(scope, runs, { values: { role } }) }) }))),
    empty: roles.length === 0,
    emptyText: tokens ? nothingMeasured(read, 'output tokens') : undefined,
    label: `Share of ${SHARE_OF_WORDS[of]} by ${by}, each role apart`,
    table: {
      columns: ['Role', SHARE_BY_CHOICES.find(({ value }) => value === by)!.label, 'Runs', 'Share of runs', 'Output tokens', 'Share of output tokens', 'Hosts'],
      rows: read.shares.flatMap(({ role, ...shares }) =>
        shares[SHARES_BY[by]].map((part) => [
          role,
          modelValueName(by, part.name),
          part.runs,
          percentWords(part.share),
          part.outputTokens ?? NOT_MEASURED,
          part.tokenShare === null ? NOT_MEASURED : percentWords(part.tokenShare),
          part.hosts.map(hostName).join(', '),
        ]),
      ),
      ...(scope && { rowLinks: read.shares.flatMap(({ role, ...shares }) => shares[SHARES_BY[by]].map((part) => runsLink(scope, part.runs, { values: { role, [by]: part.name } }))) }),
    },
    basis: tokens ? sampleWords(read.runs - read.notMeasured, MEASURED_RUNS, read.minSample) : sampleWords(read.runs, RUNS, read.minSample),
    note: tokens ? notMeasuredNote(read.notMeasured) : undefined,
    remarks: [
      'The vendor is who served the run; a subscription run with none recorded takes its app’s vendor. The family and the model are read from the record’s list of models; a part the list does not tell is Unknown.',
      ...(sessions > 0 ? [`${plural(sessions, 'main session')} in the period ${sessions === 1 ? 'is' : 'are'} counted apart, in none of these shares.`] : []),
    ],
  };
}

export type RunMeasure = 'outputTokens' | 'amount' | 'durationMs';
/** The measure of a run a card of tokens draws. */
export const usageOfRun = (measure: UsageMeasure): RunMeasure => (measure === 'amount' ? 'amount' : 'outputTokens');

interface RunMeasureWords {
  words: string;
  missing: string;
  format: (value: number) => string;
  exact: (value: number) => string;
}

const MEASURES: Record<Exclude<RunMeasure, 'amount'>, RunMeasureWords> = {
  outputTokens: { words: 'output tokens', missing: 'its tokens measured', format: shortCount, exact: (value) => exactCount(Math.round(value)) },
  durationMs: { words: 'run time', missing: 'ended', format: durationWords, exact: durationWords },
};

/** How a card over the runs of `whole` writes a measure, an amount in its currency. */
export function runMeasure(measure: RunMeasure, whole: UsageAmount): RunMeasureWords {
  if (measure !== 'amount') return MEASURES[measure];
  const { format, exact } = usageView('amount', whole);
  return { words: 'amount', missing: 'a price', format, exact };
}

/** The spreads of a group's runs. */
type RunSpreads = { outputTokens: MeasureSummary; durationMs: MeasureSummary; amount: WithTally<MeasureSummary> };

/** A group's row of a box plot: what it rests on, an amount by how many runs are priced, and, for usage, the measure not drawn. */
export function boxRow(name: string, spreads: RunSpreads, measure: RunMeasure, basis: string): BoxPlotRow {
  const { median, mean, q1, q3, p10, p90, values } = spreads[measure];
  const usage = measure === 'outputTokens' ? medianAmountTip(spreads.amount) : measure === 'amount' ? medianTokensTip(spreads.outputTokens.median) : undefined;
  return { key: name, label: name, median, mean, q1, q3, p10, p90, values, basis: measure === 'amount' ? coverageWords(spreads.amount.tally) : basis, ...(usage === undefined ? {} : { tip: usage }) };
}

/** The table columns that say, beside a usage measure's figures, the other measure. */
export const otherUsageColumns = (measure: RunMeasure) => (measure === 'durationMs' ? [] : [measure === 'amount' ? 'Median output tokens' : 'Median amount', AMOUNT_COLUMNS[1]!]);
export const otherUsageCells = ({ outputTokens, amount }: RunSpreads, measure: RunMeasure) =>
  measure === 'durationMs' ? [] : [measure === 'amount' ? figureCell(outputTokens, outputTokens.median, MEASURES.outputTokens.exact) : amountFigure(amount.median, amount.tally), sourcedCoverage(amount.tally)];

/** What an amount's finding rests on beside its runs. */
export const coveredBy = ({ amount }: RunSpreads, measure: RunMeasure) => (measure === 'amount' ? `, ${coverageWords(amount.tally)}` : '');

export interface BoxModel extends CardModel, Pick<RunMeasureWords, 'format' | 'exact'> {
  sections: ModelSection<BoxPlotRow>[];
}

export const FIGURES = ['median', 'mean', 'q1', 'q3', 'p10', 'p90'] as const;
export const FIGURE_NAMES = ['Median', 'Average', 'First quartile', 'Third quartile', '10th percentile', '90th percentile'];

/** A table's cell for a figure: words where there is none, for want of values or of enough of them. */
export const figureCell = (summary: MeasureSummary, value: number | null, format: (value: number) => string, missing: string = NOT_MEASURED) => (value !== null ? format(value) : summary.count === 0 ? missing : TOO_FEW);
export const sampleColumns = (measure: RunMeasure) => (measure === 'amount' ? ['Runs priced', 'Runs not priced'] : ['Runs measured', 'Runs not measured']);

/** The spread of one measure per run, a row per model that has it on enough runs, each role and host a chart of its own. */
export function modelBoxes(read: InsightModels, measure: RunMeasure): BoxModel {
  const { words, missing, format, exact } = runMeasure(measure, read.amount);
  const measured = read.modelIds.filter((group) => group.perRun[measure].count > 0);
  const top = measured.filter((group) => group.perRun[measure].count >= read.minSample).sort((a, b) => b.perRun[measure].median! - a.perRun[measure].median!)[0];
  const tokens = measure === 'outputTokens';
  const { drawn, few } = foldFew(measured, (group) => group.perRun[measure].count >= read.minSample);
  const rowOf = (group: ModelGroup) => boxRow(modelName(group.name), group.perRun, measure, plural(group.perRun[measure].count, 'run'));
  return {
    format,
    exact,
    sections: sectionsOf(drawn, rowOf),
    ...tooFewOf('runs', few.map((group) => ({ key: `${sectionTitle(group)}: ${modelName(group.name)}`, name: modelName(group.name), restsOn: `${group.role} on ${hostName(group.host)}, ${rowOf(group).basis}` }))),
    empty: measured.length === 0,
    emptyText: nothingMeasured(read, missing),
    label: top === undefined ? `No model has enough runs to compare its ${words}.` : `${sectionTitle(top)}: ${modelName(top.name)} has the highest median ${words} per run, ${format(top.perRun[measure].median!)}, over ${plural(top.perRun[measure].count, 'run')}${coveredBy(top.perRun, measure)}.`,
    table: {
      columns: ['Role', 'Host', 'Model ID', ...sampleColumns(measure), ...FIGURE_NAMES, ...(tokens ? ['Median total tokens', 'Average total tokens'] : []), ...otherUsageColumns(measure)],
      rows: read.modelIds.map((group) => {
        const summary = group.perRun[measure];
        const total = group.perRun.totalTokens;
        return [
          group.role,
          hostName(group.host),
          modelName(group.name),
          summary.count,
          summary.notMeasured,
          ...FIGURES.map((figure) => figureCell(summary, summary[figure], exact, measure === 'amount' ? NOT_PRICED : NOT_MEASURED)),
          ...(tokens ? [figureCell(total, total.median, exact), figureCell(total, total.mean, exact)] : []),
          ...otherUsageCells(group.perRun, measure),
        ];
      }),
    },
    basis: sampleWords(measured.reduce((sum, group) => sum + group.perRun[measure].count, 0), tokens ? MEASURED_RUNS : { one: 'ended run', many: 'ended runs', few: TOO_FEW }, read.minSample),
    note: notMeasuredNote(tokens ? read.notMeasured : read.notEnded),
    ...(measure === 'amount' ? usageView('amount', read.amount, read.minSample).state : {}),
  };
}

export interface AverageCell {
  text: string;
  /** What the figure on too few values is called. */
  few?: string;
  /** A usage figure in both measures. */
  tip?: string;
}

export interface AverageRow {
  key: string;
  name: string;
  runs: number;
  /** Its runs, as a list. */
  link?: ChartLink;
  tasks: number;
  /** Average and median output tokens, or amount, then average and median time. */
  perRun: AverageCell[];
  perTask: AverageCell[];
}

export interface AveragesModel extends CardModel {
  sections: ModelSection<AverageRow>[];
  remarks: string[];
}

const TABLE_MEASURES = [
  { measure: 'outputTokens', name: 'output tokens', format: MEASURES.outputTokens.exact },
  { measure: 'totalTokens', name: 'total tokens', format: MEASURES.outputTokens.exact },
  { measure: 'durationMs', name: 'time', format: durationWords },
] as const;

const TABLE_FIGURES = ['mean', 'median'] as const;
const AVERAGE_NAMES = { mean: 'average', median: 'median' };

/** `scope` is what the card is drawn over, for the links to its runs. */
export function modelAverages(read: InsightModels, usage: UsageMeasure = DEFAULT_MEASURE, scope?: DrillScope): AveragesModel {
  const { minSample } = read;
  const inTokens = usage === 'tokens';
  const cells = (measures: ModelGroup['perRun']): AverageCell[] => {
    const { outputTokens, amount, durationMs } = measures;
    const fewOf = ({ count }: MeasureSummary) => (count > 0 && count < minSample ? { few: TOO_FEW } : {});
    const tokensText = (value: number | null) => (value === null ? NOT_MEASURED : MEASURES.outputTokens.exact(value));
    return [
      ...TABLE_FIGURES.map((figure) => {
        const [tokens, money] = [tokensText(outputTokens[figure]), (inTokens ? markedFigure : amountFigure)(amount[figure], amount.tally)];
        const tip = `${AVERAGE_NAMES[figure]} ${tokens}${outputTokens[figure] === null ? '' : ' output tokens'}, ${money}, ${coverageWords(amount.tally)}`;
        return inTokens ? { text: outputTokens[figure] === null ? NOT_MEASURED : MEASURES.outputTokens.format(outputTokens[figure]!), tip, ...fewOf(outputTokens) } : { text: money, tip, ...fewOf(amount) };
      }),
      ...TABLE_FIGURES.map((figure) => ({ text: durationMs[figure] === null ? NOT_MEASURED : durationWords(durationMs[figure]!), ...fewOf(durationMs) })),
    ];
  };
  const levels = [
    { level: 'Model ID', field: 'model_id', groups: read.modelIds },
    { level: 'Model', field: 'model', groups: read.models },
    { level: 'Family', field: 'family', groups: read.families },
    { level: 'Vendor', field: 'vendor', groups: read.vendors },
  ] as const;
  const hostsNamed = everyHostNamed(read.modelIds);
  const linkOf = (group: ModelGroup, field: (typeof levels)[number]['field']) => (scope && hostsNamed ? runsLink(scope, group.runs, { values: { role: group.role, host: group.host, [field]: group.name } }) : undefined);
  const withoutTask = read.modelIds.reduce((sum, group) => sum + group.withoutTask, 0);
  const partTasks = read.modelIds.reduce((sum, group) => sum + group.perTask[inTokens ? 'outputTokens' : 'amount'].notMeasured, 0);
  return {
    sections: sectionsOf(read.modelIds, (group) => ({ key: modelName(group.name), name: modelName(group.name), runs: group.runs, link: linkOf(group, 'model_id'), tasks: group.tasks, perRun: cells(group.perRun), perTask: cells(group.perTask) })),
    empty: read.runs === 0 && read.sessions.length === 0,
    label: `Average and median ${inTokens ? 'output tokens' : 'amount'} and time by model, per run and per task`,
    table: {
      columns: ['Level', 'Name', 'Role', 'Host', 'Runs', 'Tasks', ...(['run', 'task'] as const).flatMap((per) => TABLE_MEASURES.flatMap(({ name }) => [`Average ${name} per ${per}`, `Median ${name} per ${per}`, `${per === 'run' ? 'Runs' : 'Tasks'} behind ${name} per ${per}`]).concat([`Average amount per ${per}`, `Median amount per ${per}`, `${per === 'run' ? 'Runs' : 'Tasks'} behind amount per ${per}`, `Amount per ${per} covers`]))],
      rows: levels.flatMap(({ level, field, groups }) =>
        groups.map((group) => [
          level,
          modelValueName(field, group.name),
          group.role,
          hostName(group.host),
          group.runs,
          group.tasks,
          ...[group.perRun, group.perTask].flatMap((measures) => [
            ...TABLE_MEASURES.flatMap(({ measure, format }) => [...TABLE_FIGURES.map((figure) => measures[measure][figure]).map((value) => (value === null ? NOT_MEASURED : format(value))), measures[measure].count]),
            ...TABLE_FIGURES.map((figure) => amountFigure(measures.amount[figure], measures.amount.tally)),
            measures.amount.count,
            sourcedCoverage(measures.amount.tally),
          ]),
        ]),
      ),
      rowLinks: levels.flatMap(({ field, groups }) => groups.map((group) => linkOf(group, field))),
    },
    basis: sampleWords(read.runs, RUNS, minSample),
    ...(inTokens ? {} : { coverage: sourcedRemark(coverageWords(read.amount), read.amount) }),
    note: unitsNotMeasuredNote({ runs: read.notMeasured, sessions: read.sessionsNotMeasured }),
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
    remarks: [
      'A task’s figure sums the runs of one role by one model on it in the period.',
      ...(withoutTask > 0 ? [`${plural(withoutTask, 'run')} with no task, such as a review of a whole pull request, ${withoutTask === 1 ? 'is' : 'are'} in the figures per run alone.`] : []),
      ...(partTasks > 0 ? [`${plural(partTasks, 'task')} with a run ${inTokens ? 'not measured' : 'that has no price'} ${partTasks === 1 ? 'is' : 'are'} left out of the ${inTokens ? 'tokens' : 'amount'} per task.`] : []),
      ...read.sessions.map(
        ({ role, host, name, sessions, outputTokens, amount }) =>
          `Main sessions, apart from every run: ${role} on ${hostName(host)} with ${name}, ${plural(sessions, 'session')}${sessions < minSample ? `, ${TOO_FEW}` : ''}, average ${shortCount(outputTokens.mean!)} and median ${shortCount(outputTokens.median!)} output tokens per session, ${medianAmountTip(amount)}.`,
      ),
    ],
  };
}

export interface ModelChangesModel extends CardModel {
  sections: ModelSection<BarListItem>[];
  /** The largest change of any section, which all their axes reach. */
  reach: number;
  remarks: string[];
}

const PRICED_RUNS: BasisWords = { one: 'priced run', many: 'priced runs', few: TOO_FEW };

/** A model's change in the measure drawn: its two values as their words, their basis, and what else the bar's tooltip says. */
function changeOf(held: ModelChange, usage: UsageMeasure, place = 1) {
  const { amount } = held;
  const tokensOf = ({ value }: ModelChange['before'], format: (value: number) => string) => (value === null ? NOT_MEASURED : format(value));
  const amountsOf = ({ value, tally }: ModelChange['amount']['before']) => amountFigure(value, tally);
  const covers = `Period 1 ${coverageWords(amount.before.tally)}, ${periodLabel(place)} ${coverageWords(amount.after.tally)}`;
  return usage === 'tokens'
    ? { ...held, words: MEASURED_RUNS, shown: [tokensOf(held.before, shortCount), tokensOf(held.after, shortCount)], tip: `median amount ${markedFigure(amount.before.value, amount.before.tally)} to ${markedFigure(amount.after.value, amount.after.tally)}, ${covers}` }
    : { ...amount, words: PRICED_RUNS, shown: [amountsOf(amount.before), amountsOf(amount.after)], tip: `${covers}, median ${tokensOf(held.before, exactCount)} to ${tokensOf(held.after, exactCount)} output tokens` };
}

/** The bar of a model's change to the period at `place`, whose number and colour it takes when `several` periods are set against Period 1. */
function changeItem(held: ModelChange, usage: UsageMeasure, minSample: number, { place, span, several }: { place: number; span: { from: string; to: string }; several: boolean }): BarListItem {
  const { before, after, change, words, shown, tip } = changeOf(held, usage, place);
  const counts = `${exactCount(before.basis)} and ${plural(after.basis, words.one, words.many)}${change.kind !== 'too_few' && Math.min(before.basis, after.basis) < minSample ? `, ${TOO_FEW}` : ''}`;
  const name = modelName(held.name);
  const item = { ...(several ? { key: `${name}, ${periodLabel(place)}`, label: `${periodLabel(place)}, ${name}`, series: seriesOfPeriod(span, place) } : { key: name, label: name }), value: change.kind === 'change' ? change.amount : 0, tip };
  if (change.kind === 'too_few') return { ...item, verdict: TOO_FEW, basis: counts };
  const basis = `median ${shown[0]} to ${shown[1]} · ${counts}`;
  if (change.kind === 'no_clear_difference') return { ...item, verdict: NO_CLEAR_DIFFERENCE, basis };
  const { amount, word } = changeLook(change, place);
  return change.kind === 'change' && (word === 'more' || word === 'fewer') ? { ...item, basis } : { ...item, verdict: [amount, word].filter(Boolean).join(change.kind === 'change' && word === 'less' ? ' ' : ', '), basis };
}

/** Each model's change in median output tokens, or amount, per run from Period 1 to every later period. */
export function modelChanges(read: InsightModels, usage: UsageMeasure = DEFAULT_MEASURE): ModelChangesModel {
  const inTokens = usage === 'tokens';
  const after = read.compared;
  const several = after.length > 1;
  const models = (after[0]?.changes ?? []).map((_, i) => after.map(({ changes }) => changes[i]!));
  const changes = models.flatMap((ofPeriods) => ofPeriods.map((held, i) => ({ ...held, place: i + 1 })));
  const drawn = changes.map((held) => ({ ...held, change: changeOf(held, usage).change }));
  const clear = drawn.flatMap((held) => (held.change.kind === 'change' && held.change.word !== 'about the same' ? [{ ...held, by: held.change.amount, look: changeLook(held.change) }] : []));
  const top = clear.sort((a, b) => Math.abs(b.by) - Math.abs(a.by))[0];
  const noun = inTokens ? 'output tokens' : 'amount';
  const titles = [0, ...after.map((_, i) => i + 1)].map(periodTitle);
  const changeTitles = (title: string) => (several ? after.map((_, i) => `${title}, ${periodLabel(i + 1)}`) : [title]);
  return {
    sections: sectionsOf(changes, (held) => changeItem(held, usage, read.minSample, { place: held.place, span: after[held.place - 1]!, several })),
    reach: Math.max(0, ...drawn.map(({ change }) => (change.kind === 'change' ? Math.abs(change.amount) : 0))),
    empty: changes.length === 0,
    label:
      top === undefined
        ? `No model ${inTokens ? 'used clearly more or fewer output tokens' : 'cost clearly more or less'} per run than in Period 1.`
        : `${sectionTitle(top)}: ${modelName(top.name)} changed most, ${several ? `in ${periodLabel(top.place)}, ` : ''}${inTokens ? `${changeWords(top.by)} output tokens` : `${top.look.amount} ${top.look.word}`} per run than in Period 1.`,
    ...(read.baseline === null ? {} : { subtitle: `Median ${noun} per run in ${after.map((_, i) => periodLabel(i + 1)).join(', ')} against Period 1, ${spanWords(read.baseline.from, read.baseline.to)}` }),
    ...(several ? { legend: after.map((span, i) => ({ series: seriesOfPeriod(span, i + 1) })) } : {}),
    table: withPeriodColours({
      columns: [
        'Role', 'Host', 'Model ID',
        ...titles.flatMap((period) => [`${period} median`, `${period} 95% interval`, `${period} measured runs`]), ...changeTitles('Change'),
        ...titles.flatMap((period) => [`${period} median amount`, `${period} amount 95% interval`, `${period} amount covers`]), ...changeTitles('Change in amount'),
      ],
      rows: models.map((ofPeriods) => {
        const held = ofPeriods[0]!;
        const cell = (value: number | null) => (value === null ? NOT_MEASURED : exactCount(value));
        const cells = ({ value, interval, basis }: ModelChange['before']) => [cell(value), interval === null ? NO_INTERVAL : `${exactCount(interval.low)} to ${exactCount(interval.high)}`, basis];
        const amountCells = ({ value, interval, tally }: ModelChange['amount']['before']) => [amountFigure(value, tally), interval === null ? NO_INTERVAL : `${amountFigure(interval.low, tally)} to ${amountFigure(interval.high, tally)}`, sourcedCoverage(tally)];
        return [held.role, hostName(held.host), modelName(held.name), ...cells(held.before), ...ofPeriods.flatMap(({ after }) => cells(after)), ...ofPeriods.map(({ change }, i) => changeText(change, i + 1)), ...amountCells(held.amount.before), ...ofPeriods.flatMap(({ amount }) => amountCells(amount.after)), ...ofPeriods.map(({ amount }, i) => changeText(amount.change, i + 1))];
      }),
    }),
    remarks: [`A model with fewer than ${read.minSample} ${inTokens ? 'measured' : 'priced'} runs in ${several ? 'Period 1 or the period compared' : 'either period'} shows ${TOO_FEW}; one whose 95% intervals of the median overlap shows ${NO_CLEAR_DIFFERENCE}. An interval needs runs of two issues or more. ${inTokens ? 'More or fewer tokens' : 'A larger or smaller amount'} is neither better nor worse.`],
    note: notMeasuredNote(read.notMeasured, 'run of Period 2', 'runs of Period 2'),
    ...(inTokens || read.baseline === null ? {} : periodsState([read.baseline.amount, ...after.map(({ amount }) => amount)])),
  };
}
