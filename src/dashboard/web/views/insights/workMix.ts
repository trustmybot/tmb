// The work mix read's answer as the props its cards draw: tokens by label, by type, by area and type,
// and by issue. The read computes every sum, share, median and step; these only pick and name.
import type { BasisWords, InsightTokens, InsightWorkMix, PerIssue, WorkIssue, WorkName, WorkTally } from '../../api/index.ts';
import { hrefFor } from '../../shared/index.ts';
import { groupSeriesIntoOther, groupValuesIntoOther, type HeatmapAxisItem, type HeatmapCell, type TreemapTile } from '../../ui/index.ts';
import { sessionsLeftOutWords } from './filters.ts';
import { AMOUNT_COLUMNS, amountCells, coverageWords as pricedWords, DEFAULT_MEASURE, grouped, mostFirst, stackedTip, type UsageMeasure, type UsageView, usageView, type Viewed } from './measure.ts';
import { bucketCell, countWithExact, durationWords, exactCount, GRANULARITY_NAME, measuredUnitWords, percentWords, plural, sampleWords, TOO_FEW, NOT_MEASURED, NOT_PRICED, RUNS } from './format.ts';
import { type BarListModel, bucketColumn, type CardModel, type ColumnModel, columnRests, notMeasuredNote, perWords, unitsNotMeasuredNote } from './mappings.ts';
import { type InsightPeriod, periodPhrase } from './period.ts';

const UNMEASURED_SHORT = 'n/m';
const UNPRICED_SHORT = 'n/p';
const PULL_REQUEST_REVIEW = 'pull request review';
const NO_ISSUE = 'no issue';
const NO_TYPE = 'no type';
/** The key of the group that has no name: no label or type is empty. */
const UNNAMED = '';

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A label group as the page names it: "Area". */
export const labelGroupName = capitalized;
export const typeName = (type: string | null) => (type === null ? NO_TYPE : capitalized(type));
export const labelName = (label: string | null, group: string) => (label === null ? `no ${group}` : label);
/** A label where its group is already named: "dashboard" for area/dashboard. */
export const markName = (label: string | null, group: string) => (label === null ? `no ${group}` : label.slice(group.length + 1));
const keyOf = (name: string | null) => name ?? UNNAMED;
const isAre = (count: number) => (count === 1 ? 'is' : 'are');

/** What a group's figures rest on: "12 runs on 4 issues", with TOO_FEW under the sample size. */
const restsOn = (tally: WorkTally, minSample: number) => `${plural(tally.runs, 'run')} on ${plural(tally.issues, 'issue')}${tally.runs < minSample ? `, ${TOO_FEW}` : ''}`;
const unmeasuredWords = (tally: WorkTally) => (tally.notMeasured > 0 ? `, ${plural(tally.notMeasured, 'run')} ${NOT_MEASURED}` : '');
const timeWords = (tally: WorkTally) => (tally.durationMs === null ? '' : `, ${durationWords(tally.durationMs)} of run time`);
const shareWords = (view: UsageView, tally: WorkTally) => {
  const share = view.shareOf(tally);
  return share === null ? '' : `, ${percentWords(share)}`;
};
/** The whole a share is of. */
const wholeWords = ({ measure }: UsageView) => (measure === 'tokens' ? 'all run tokens' : 'the amount of all runs');
/** What a tooltip adds after a group's drawn measure: its share, what it rests on, its run time and the other measure. */
const detailWords = (view: UsageView, tally: WorkTally, minSample: number) => {
  const share = view.shareOf(tally);
  return `${share === null ? '' : `${percentWords(share)} of ${wholeWords(view)}, `}${restsOn(tally, minSample)}${view.measure === 'tokens' ? unmeasuredWords(tally) : ''}${timeWords(tally)}, ${view.other(tally)}`;
};

const TALLY_COLUMNS = ['Runs', 'Runs not measured', 'Issues', 'Output tokens', 'Share', 'Total tokens', 'Run time', 'Runs not ended', ...AMOUNT_COLUMNS, 'Share of amount'];
const tallyCells = (tally: WorkTally) => [
  tally.runs,
  tally.notMeasured,
  tally.issues,
  tally.outputTokens ?? NOT_MEASURED,
  tally.share === null ? NOT_MEASURED : percentWords(tally.share),
  tally.totalTokens ?? NOT_MEASURED,
  tally.durationMs === null ? NOT_MEASURED : durationWords(tally.durationMs),
  tally.notEnded,
  ...amountCells(tally.amount),
  tally.amountShare === null ? NOT_PRICED : percentWords(tally.amountShare),
];

const apartGroups = (read: InsightWorkMix) => [
  { key: 'apart:pull-request-review', name: PULL_REQUEST_REVIEW, tally: read.pullRequestReviews },
  { key: 'apart:no-issue', name: NO_ISSUE, tally: read.withoutIssue },
].filter(({ tally }) => tally.runs > 0);

/** What the runs counted apart from every issue are and used, in a sentence each. */
const apartWords = (read: InsightWorkMix, view: UsageView): string[] => {
  const { pullRequestReviews: reviews, withoutIssue: none } = read;
  const used = (tally: WorkTally) => {
    const value = view.valueOf(tally);
    if (view.measure === 'amount') return value === null ? `, ${NOT_PRICED}` : `, ${view.format(value)}${shareWords(view, tally)}, ${pricedWords(tally.amount)}`;
    return value === null ? `, tokens ${NOT_MEASURED}` : `, ${view.format(value)} tokens${shareWords(view, tally)}`;
  };
  return [
    ...(reviews.runs > 0 ? [`Counted apart: ${plural(reviews.runs, 'review')} of whole pull requests, with ${plural(reviews.issues, 'issue')} on them${used(reviews)}.`] : []),
    ...(reviews.notInPullRequest > 0 ? [`${exactCount(reviews.notInPullRequest)} of those reviews judged work not in a pull request yet.`] : []),
    ...(none.runs > 0 ? [`${plural(none.runs, 'run')} with no issue${used(none)}.`] : []),
  ];
};

/** How many task runs carry the grouping and how many do not. */
const coverageWords = (read: InsightWorkMix, carried: number, what: string) => {
  const without = read.taskRuns.runs - carried;
  return `${sampleWords(read.taskRuns.runs, RUNS, read.minSample)} on ${plural(read.taskRuns.issues, 'issue')}: ${exactCount(carried)} with ${what}, ${exactCount(without)} without`;
};

const severalWords = (count: number, group: string, parts: string) =>
  count > 0 ? [`${plural(count, 'issue')} with several ${group} labels ${isAre(count)} counted under each, so the ${parts} add up to more than the total.`] : [];

const article = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

const nothingRan = (read: InsightWorkMix) => read.taskRuns.runs + read.pullRequestReviews.runs + read.withoutIssue.runs === 0;
const noneMeasured = (read: InsightWorkMix) => (nothingRan(read) ? undefined : 'No run in this period has its tokens measured');
const allNotMeasured = (read: InsightWorkMix) => notMeasuredNote(read.taskRuns.notMeasured + read.pullRequestReviews.notMeasured + read.withoutIssue.notMeasured);

/** Every sentence a card says under its chart. */
export interface WorkMixModel extends CardModel, Viewed {
  remarks: string[];
}

export interface LabelTokensModel extends WorkMixModel {
  group: string;
  tiles: TreemapTile[];
  apartLabel: string;
  /** The tiles of each group's issues, by the group's tile. */
  issuesOf: Map<string, { name: string; tiles: TreemapTile[] }>;
}

const issueTile = (view: UsageView, issue: WorkIssue, minSample: number): TreemapTile => ({
  key: issue.id,
  label: issue.title,
  value: view.valueOf(issue) ?? 0,
  href: hrefFor('issue', issue.id),
  basis: `${typeName(issue.type)}, ${detailWords(view, issue, minSample)}`,
});

/** Whether a group has the drawn measure and enough runs to lead: every run in tokens, the priced ones in amounts. */
const canLead = (view: UsageView, tally: WorkTally, minSample: number) => view.valueOf(tally) !== null && (view.measure === 'tokens' ? tally.runs : tally.amount.priced) >= minSample;
/** The first group with a name among those most first, with enough runs to lead. */
const leader = <T extends WorkName & WorkTally>(view: UsageView, groups: readonly T[], minSample: number) => groups.find((group) => group.name !== null && canLead(view, group, minSample));
/** What a finding's leader rests on: its runs and issues, and in amounts how many are priced. */
const leaderRests = (view: UsageView, tally: WorkTally, minSample: number) => `over ${restsOn(tally, minSample)}${view.measure === 'tokens' ? '' : `, ${pricedWords(tally.amount)}`}`;
const mostWords = ({ measure }: UsageView) => (measure === 'tokens' ? 'used the most output tokens' : 'had the largest amount');

export function labelTokens(read: InsightWorkMix, measure: UsageMeasure = DEFAULT_MEASURE): LabelTokensModel {
  const { labelGroup: group, minSample } = read;
  const view = usageView(measure, read.amount, read.minSample);
  const labels = mostFirst(view, read.labels);
  const top = leader(view, labels, minSample);
  const rows = [...labels.map((label) => ({ key: `label:${keyOf(label.name)}`, name: labelName(label.name, group), mark: markName(label.name, group), apart: label.name === null, tally: label as WorkTally })), ...apartGroups(read).map((apart) => ({ ...apart, mark: apart.name, apart: true }))];
  const issuesOf = new Map(
    read.labels.map((label) => [
      `label:${keyOf(label.name)}`,
      { name: labelName(label.name, group), tiles: read.issues.filter((issue) => (label.name === null ? issue.labels.length === 0 : issue.labels.includes(label.name))).map((issue) => issueTile(view, issue, minSample)) },
    ]),
  );
  const tiles = rows.map(({ key, mark, apart, tally }): TreemapTile => ({ key, label: mark, value: view.valueOf(tally) ?? 0, apart, basis: detailWords(view, tally, minSample) }));
  const topShare = top === undefined ? null : view.shareOf(top);
  return {
    group,
    tiles,
    issuesOf,
    apartLabel: `Dashed: in no ${group}, or counted apart`,
    empty: tiles.every((tile) => tile.value === 0),
    emptyText: noneMeasured(read),
    label: top === undefined ? `${view.title} by ${group}: no ${group} has enough runs to compare.` : `${top.name} ${mostWords(view)} by ${group}, ${view.format(view.valueOf(top)!)}${topShare === null ? '' : `, ${percentWords(topShare)} of ${wholeWords(view)}`}, ${leaderRests(view, top, minSample)}.`,
    table: { columns: [labelGroupName(group), ...TALLY_COLUMNS], rows: rows.map(({ name, tally }) => [name, ...tallyCells(tally)]) },
    basis: coverageWords(read, read.coverage.labelled, `${article(group)} ${group} label`),
    note: allNotMeasured(read),
    remarks: [...severalWords(read.counted.severalLabels, group, 'tiles'), ...apartWords(read, view), "Main sessions are not counted here: a session's tokens belong to no issue."],
    view,
    ...view.state,
  };
}

export interface TypeTokensModel extends BarListModel, WorkMixModel {}

const PER_ISSUE = ['median', 'q1', 'q3', 'mean'] as const satisfies readonly (keyof PerIssue)[];

export function typeTokens(read: InsightWorkMix, measure: UsageMeasure = DEFAULT_MEASURE): TypeTokensModel {
  const { minSample } = read;
  const view = usageView(measure, read.amount, read.minSample);
  const inTokens = measure === 'tokens';
  const types = mostFirst(view, read.types);
  const measured = types.filter((type) => view.valueOf(type) !== null);
  const top = leader(view, types, minSample);
  const perIssueOf = (type: InsightWorkMix['types'][number]) => (inTokens ? type.perIssue : type.perIssueAmount);
  const figure = (value: number | null) => (value === null ? TOO_FEW : inTokens ? Math.round(value) : view.exact(value));
  const restsWords = (type: InsightWorkMix['types'][number]) => {
    const { median } = perIssueOf(type);
    if (median === null) return restsOn(type, minSample);
    return `median ${view.format(median)} per issue · ${plural(type.issues, 'issue')} · ${plural(type.runs, 'run')}`;
  };
  const medianHeader = inTokens ? '' : ', amount';
  return {
    items: measured.map((type) => ({
      key: `type:${keyOf(type.name)}`,
      label: typeName(type.name),
      value: view.valueOf(type)!,
      basis: inTokens ? restsWords(type) : `${pricedWords(type.amount)} · ${restsWords(type)}`,
      tip: view.otherBesideCoverage(type),
    })),
    empty: measured.length === 0,
    emptyText: noneMeasured(read),
    label: top === undefined ? `${view.title} by issue type: no type has enough runs to compare.` : `${typeName(top.name)} issues ${mostWords(view)}, ${view.format(view.valueOf(top)!)}, ${leaderRests(view, top, minSample)}.`,
    table: {
      columns: ['Type', ...TALLY_COLUMNS, inTokens ? 'Issues measured' : 'Issues priced', ...['Median per issue', 'First quartile', 'Third quartile', 'Mean per issue'].map((name) => `${name}${medianHeader}`)],
      rows: [
        ...types.map((type) => [typeName(type.name), ...tallyCells(type), perIssueOf(type).issues, ...PER_ISSUE.map((name) => figure(perIssueOf(type)[name]))]),
        ...apartGroups(read).map(({ name, tally }) => [name, ...tallyCells(tally), ...Array.from({ length: 5 }, () => 'counted apart')]),
      ],
    },
    basis: coverageWords(read, read.coverage.typed, 'a type'),
    note: allNotMeasured(read),
    remarks: apartWords(read, view),
    view,
    ...view.state,
  };
}

export interface AreaTypeModel extends WorkMixModel {
  rows: HeatmapAxisItem[];
  columns: HeatmapAxisItem[];
  cells: HeatmapCell[];
  stepLabels: string[];
}

const AREA = 'area';

export function areaByType(read: InsightWorkMix, measure: UsageMeasure = DEFAULT_MEASURE): AreaTypeModel {
  const { minSample } = read;
  const view = usageView(measure, read.amount, read.minSample);
  const inTokens = measure === 'tokens';
  const { areas, types, cells } = read.areaByType;
  const steps = inTokens ? read.areaByType.steps : read.areaByType.amountSteps;
  const top = mostFirst(view, cells).find((cell) => canLead(view, cell, minSample));
  const missing = inTokens ? NOT_MEASURED : NOT_PRICED;
  const missingShort = inTokens ? UNMEASURED_SHORT : UNPRICED_SHORT;
  const drawnWords = (value: number | null) => (inTokens ? (value === null ? `tokens ${NOT_MEASURED}` : `${countWithExact(value)} output tokens`) : value === null ? NOT_PRICED : view.exact(value));
  const lacks = cells.some((cell) => view.valueOf(cell) === null);
  return {
    rows: areas.map(({ name }) => ({ key: keyOf(name), label: markName(name, AREA) })),
    columns: types.map(({ name }) => ({ key: keyOf(name), label: typeName(name) })),
    cells: cells.map((cell) => {
      const value = view.valueOf(cell);
      return {
        row: keyOf(cell.area),
        column: keyOf(cell.type),
        text: value === null ? missing : view.format(value),
        ...(value === null ? { short: missingShort } : {}),
        note: inTokens ? plural(cell.runs, 'run') : `${exactCount(cell.amount.priced)} of ${plural(cell.runs, 'run')}`,
        detail: `${drawnWords(value)}, ${detailWords(view, cell, minSample)}`,
        step: inTokens ? cell.step : cell.amountStep,
        few: (inTokens ? cell.runs : cell.amount.priced) < minSample,
      };
    }),
    stepLabels: steps.map((upTo, i) => (i === 0 ? `up to ${view.format(upTo)}` : `${view.format(steps[i - 1]!)} to ${view.format(upTo)}`)),
    empty: steps.length === 0,
    emptyText: noneMeasured(read),
    label: top === undefined ? `${view.title} by area and type: no pair has enough runs to compare.` : `${labelName(top.area, AREA)} with ${typeName(top.type)} ${mostWords(view)}, ${view.format(view.valueOf(top)!)}, ${leaderRests(view, top, minSample)}.`,
    table: { columns: ['Area', 'Type', ...TALLY_COLUMNS], rows: cells.map((cell) => [labelName(cell.area, AREA), typeName(cell.type), ...tallyCells(cell)]) },
    basis: coverageWords(read, read.coverage.withArea, 'an area label'),
    note: notMeasuredNote(read.taskRuns.notMeasured),
    remarks: [...(lacks ? [`${missing}, or ${missingShort} in a narrow cell: none of the cell's runs has ${inTokens ? 'its tokens measured' : 'a price'}.`] : []), ...severalWords(read.counted.severalAreas, AREA, 'rows'), ...apartWords(read, view)],
    view,
    ...view.state,
  };
}

export interface TopIssuesModel extends BarListModel, WorkMixModel {}

export function topIssues(read: InsightWorkMix, measure: UsageMeasure = DEFAULT_MEASURE): TopIssuesModel {
  const view = usageView(measure, read.amount, read.minSample);
  const inTokens = measure === 'tokens';
  const { count, share } = inTokens ? read.topIssues : read.topIssuesByAmount;
  const issues = mostFirst(view, read.issues);
  const measured = issues.filter((issue) => view.valueOf(issue) !== null);
  const whole = wholeWords(view);
  const rest = measured.length - count;
  return {
    items: measured.slice(0, count).map((issue) => ({
      key: issue.id,
      label: issue.title,
      value: view.valueOf(issue)!,
      href: hrefFor('issue', issue.id),
      basis: `${[view.shareOf(issue) === null ? null : percentWords(view.shareOf(issue)!), typeName(issue.type), inTokens ? plural(issue.runs, 'run') : pricedWords(issue.amount)].filter(Boolean).join(' · ')}${inTokens ? unmeasuredWords(issue) : ''}`,
      tip: view.otherBesideCoverage(issue),
    })),
    empty: measured.length === 0,
    emptyText: noneMeasured(read),
    label: measured.length === 0 ? 'No issue has a measured run' : `The ${count === 1 ? 'issue' : `${count} issues`} that ${inTokens ? 'used' : 'cost'} the most hold ${share === null ? 'none' : percentWords(share)} of ${whole}; ${measured[0]!.title} leads with ${view.format(view.valueOf(measured[0]!)!)}.`,
    table: { columns: ['Issue', 'Type', ...TALLY_COLUMNS], rows: issues.map((issue) => [issue.title, typeName(issue.type), ...tallyCells(issue)]) },
    basis: `${sampleWords(read.taskRuns.runs, RUNS, read.minSample)} on ${plural(read.taskRuns.issues, 'issue')}`,
    note: notMeasuredNote(read.taskRuns.notMeasured),
    remarks: [...(share === null ? [] : [`${count === 1 ? 'This issue holds' : `These ${count} issues hold`} ${percentWords(share)} of ${whole}${rest > 0 ? `; ${plural(rest, inTokens ? 'more measured issue' : 'more priced issue')} ${isAre(rest)} in the table` : ''}.`]), ...apartWords(read, view)],
    view,
    ...view.state,
  };
}

/** Output tokens, or the amount, over time, stacked by role, the one that used the most at the bottom: the runs' and the main sessions', which hold most planning. */
export function roleTokens(read: InsightTokens, period: InsightPeriod, measure: UsageMeasure = DEFAULT_MEASURE): ColumnModel & Viewed {
  const view = usageView(measure, read.amount, read.minSample);
  const inTokens = measure === 'tokens';
  const roles = mostFirst(view, read.roles).filter((held) => view.valueOf(held) !== null);
  const values = roles.map((held) => ({ series: { key: held.role, label: held.role, slot: held.slot }, value: view.valueOf(held) ?? 0 }));
  const { series, drawnKey } = groupSeriesIntoOther(values.map((held) => held.series));
  const shareOf = (key: string) => {
    const held = roles.find(({ role }) => role === key);
    return held === undefined ? null : view.shareOf(held);
  };
  const top = roles[0];
  const topShare = top === undefined ? null : view.shareOf(top);
  return {
    series,
    categories: read.buckets.map((bucket) => {
      const drawn = [...grouped(bucket.roles.filter((held) => view.valueOf(held) !== null), (held) => drawnKey(held.role))];
      return {
        ...bucketColumn(bucket),
        values: Object.fromEntries(drawn.map(([key, held]) => [key, held.reduce((sum, role) => sum + (view.valueOf(role) ?? 0), 0)])),
        tips: Object.fromEntries(drawn.map(([key, held]) => [key, stackedTip(view, held, bucket.amount)])),
        ...columnRests(view, bucket, read.minSample),
      };
    }),
    legend: groupValuesIntoOther(values).map(({ series, value }) => {
      const share = shareOf(series.key);
      return { series, value: share === null ? view.format(value) : `${view.format(value)}, ${percentWords(share)}` };
    }),
    empty: top === undefined || !view.valueOf(top),
    emptyText: read.runs + read.sessions > 0 ? `0 ${view.noun} ${periodPhrase(period)}` : undefined,
    subtitle: `${view.title} ${perWords(read.granularity)}, stacked by role`,
    label:
      top === undefined || topShare === null
        ? `No ${view.noun} ${periodPhrase(period)}`
        : `The ${top.role} role ${mostWords(view)} ${periodPhrase(period)}, ${view.format(view.valueOf(top)!)}, ${percentWords(topShare)} of every role's${inTokens ? '' : `, ${pricedWords(top.amount)}`}.`,
    table: {
      columns: [GRANULARITY_NAME[read.granularity], 'Role', 'Runs', 'Main sessions', 'Output tokens', 'Share', ...AMOUNT_COLUMNS, 'Share of amount'],
      rows: read.buckets.flatMap((bucket) => [
        ...bucket.roles.map((held) => [bucketCell(bucket), held.role, held.runs, held.sessions, held.outputTokens, held.share === null ? NOT_MEASURED : percentWords(held.share), ...amountCells(held.amount), held.amountShare === null ? NOT_PRICED : percentWords(held.amountShare)]),
        ...(bucket.notMeasured + bucket.sessionsNotMeasured > 0 ? [[bucketCell(bucket), NOT_MEASURED, bucket.notMeasured, bucket.sessionsNotMeasured, ...Array.from({ length: 5 }, () => NOT_MEASURED)]] : []),
      ]),
    },
    basis: measuredUnitWords(read, read.minSample),
    note: unitsNotMeasuredNote({ runs: read.notMeasured, sessions: read.sessionsNotMeasured }),
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
    view,
    ...view.state,
  };
}
