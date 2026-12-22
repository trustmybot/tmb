// The work mix read's answer as the props its cards draw: tokens by label, by type, by area and type,
// and by issue. The read computes every sum, share, median and step; these only pick and name.
import type { BasisWords, InsightTokens, InsightWorkMix, WorkIssue, WorkName, WorkTally } from '../../api/index.ts';
import { hrefFor } from '../../shared/index.ts';
import { foldValues, type HeatmapAxisItem, type HeatmapCell, type TreemapTile } from '../../ui/index.ts';
import { sessionsLeftOutWords } from './filters.ts';
import { bucketCell, countWithExact, durationWords, exactCount, GRANULARITY_NAME, measuredUnitWords, percentWords, plural, sampleWords, shortCount } from './format.ts';
import { type BarListModel, bucketColumn, type CardModel, type ColumnModel, notMeasuredNote, perWords, unitsNotMeasuredNote } from './mappings.ts';
import { type InsightPeriod, periodPhrase } from './period.ts';

const NOT_MEASURED = 'not measured';
const UNMEASURED_SHORT = 'n/m';
const FEW_RUNS = 'few runs';
const RUNS: BasisWords = { one: 'run', many: 'runs', few: FEW_RUNS };
const BRANCH_REVIEW = 'branch review';
const NO_ISSUE = 'no issue';
const NO_TYPE = 'no type';
/** The key of the group that has no name: no label or type is empty. */
const UNNAMED = '';

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** A label group as the page names it: "Area". */
export const labelGroupName = capitalized;
const typeName = (type: string | null) => (type === null ? NO_TYPE : capitalized(type));
const labelName = (label: string | null, group: string) => (label === null ? `no ${group}` : label);
/** A label where its group is already named: "dashboard" for area/dashboard. */
const markName = (label: string | null, group: string) => (label === null ? `no ${group}` : label.slice(group.length + 1));
const keyOf = (name: string | null) => name ?? UNNAMED;
const isAre = (count: number) => (count === 1 ? 'is' : 'are');

/** What a group's figures rest on: "12 runs on 4 issues", with the few words under the sample size. */
const restsOn = (tally: WorkTally, minSample: number) => `${plural(tally.runs, 'run')} on ${plural(tally.issues, 'issue')}${tally.runs < minSample ? `, ${FEW_RUNS}` : ''}`;
const unmeasuredWords = (tally: WorkTally) => (tally.notMeasured > 0 ? `, ${plural(tally.notMeasured, 'run')} ${NOT_MEASURED}` : '');
const timeWords = (tally: WorkTally) => (tally.durationMs === null ? '' : `, ${durationWords(tally.durationMs)} of run time`);
const shareWords = (tally: WorkTally) => (tally.share === null ? '' : `, ${percentWords(tally.share)}`);
/** What a tooltip adds after a group's tokens: its share, what it rests on, and its run time. */
const detailWords = (tally: WorkTally, minSample: number) => `${tally.share === null ? '' : `${percentWords(tally.share)} of all run tokens, `}${restsOn(tally, minSample)}${unmeasuredWords(tally)}${timeWords(tally)}`;

const TALLY_COLUMNS = ['Runs', 'Runs not measured', 'Issues', 'Output tokens', 'Share', 'Total tokens', 'Run time', 'Runs not ended'];
const tallyCells = (tally: WorkTally) => [
  tally.runs,
  tally.notMeasured,
  tally.issues,
  tally.outputTokens ?? NOT_MEASURED,
  tally.share === null ? NOT_MEASURED : percentWords(tally.share),
  tally.totalTokens ?? NOT_MEASURED,
  tally.durationMs === null ? NOT_MEASURED : durationWords(tally.durationMs),
  tally.notEnded,
];

const apartGroups = (read: InsightWorkMix) => [
  { key: 'apart:branch-review', name: BRANCH_REVIEW, tally: read.branchReviews },
  { key: 'apart:no-issue', name: NO_ISSUE, tally: read.withoutIssue },
].filter(({ tally }) => tally.runs > 0);

/** What the runs counted apart from every issue are and used, in a sentence each. */
const apartWords = (read: InsightWorkMix): string[] => {
  const { branchReviews: reviews, withoutIssue: none } = read;
  const used = (tally: WorkTally) => (tally.outputTokens === null ? `, tokens ${NOT_MEASURED}` : `, ${shortCount(tally.outputTokens)} tokens${shareWords(tally)}`);
  return [
    ...(reviews.runs > 0 ? [`Counted apart: ${plural(reviews.runs, 'review')} of whole feature branches, with ${plural(reviews.issues, 'issue')} on them${used(reviews)}.`] : []),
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

const nothingRan = (read: InsightWorkMix) => read.taskRuns.runs + read.branchReviews.runs + read.withoutIssue.runs === 0;
const noneMeasured = (read: InsightWorkMix) => (nothingRan(read) ? undefined : 'No run in this period has its tokens measured');
const allNotMeasured = (read: InsightWorkMix) => notMeasuredNote(read.taskRuns.notMeasured + read.branchReviews.notMeasured + read.withoutIssue.notMeasured);

/** Every sentence a card says under its chart. */
export interface WorkMixModel extends CardModel {
  remarks: string[];
}

export interface LabelTokensModel extends WorkMixModel {
  group: string;
  tiles: TreemapTile[];
  apartLabel: string;
  /** The tiles of each group's issues, by the group's tile. */
  issuesOf: Map<string, { name: string; tiles: TreemapTile[] }>;
}

const issueTile = (issue: WorkIssue, minSample: number): TreemapTile => ({
  key: issue.id,
  label: issue.title,
  value: issue.outputTokens ?? 0,
  href: hrefFor('issue', issue.id),
  basis: `${typeName(issue.type)}, ${detailWords(issue, minSample)}`,
});

/** The first group with a name among those most first, with enough runs to lead. */
const leader = <T extends WorkName & WorkTally>(groups: readonly T[], minSample: number) => groups.find((group) => group.name !== null && group.outputTokens !== null && group.runs >= minSample);

export function labelTokens(read: InsightWorkMix): LabelTokensModel {
  const { labelGroup: group, minSample } = read;
  const top = leader(read.labels, minSample);
  const rows = [...read.labels.map((label) => ({ key: `label:${keyOf(label.name)}`, name: labelName(label.name, group), mark: markName(label.name, group), apart: label.name === null, tally: label as WorkTally })), ...apartGroups(read).map((apart) => ({ ...apart, mark: apart.name, apart: true }))];
  const issuesOf = new Map(
    read.labels.map((label) => [
      `label:${keyOf(label.name)}`,
      { name: labelName(label.name, group), tiles: read.issues.filter((issue) => (label.name === null ? issue.labels.length === 0 : issue.labels.includes(label.name))).map((issue) => issueTile(issue, minSample)) },
    ]),
  );
  const tiles = rows.map(({ key, mark, apart, tally }): TreemapTile => ({ key, label: mark, value: tally.outputTokens ?? 0, apart, basis: detailWords(tally, minSample) }));
  return {
    group,
    tiles,
    issuesOf,
    apartLabel: `Dashed: in no ${group}, or counted apart`,
    empty: tiles.every((tile) => tile.value === 0),
    emptyText: noneMeasured(read),
    label: top === undefined ? `Output tokens by ${group}: no ${group} has enough runs to compare.` : `${top.name} used the most output tokens by ${group}, ${shortCount(top.outputTokens!)}${top.share === null ? '' : `, ${percentWords(top.share)} of all run tokens`}, over ${restsOn(top, minSample)}.`,
    table: { columns: [labelGroupName(group), ...TALLY_COLUMNS], rows: rows.map(({ name, tally }) => [name, ...tallyCells(tally)]) },
    basis: coverageWords(read, read.coverage.labelled, `${article(group)} ${group} label`),
    note: allNotMeasured(read),
    remarks: [...severalWords(read.counted.severalLabels, group, 'tiles'), ...apartWords(read), "Main sessions are not counted here: a session's tokens belong to no issue."],
  };
}

export interface TypeTokensModel extends BarListModel, WorkMixModel {}

export function typeTokens(read: InsightWorkMix): TypeTokensModel {
  const { minSample } = read;
  const measured = read.types.filter((type) => type.outputTokens !== null);
  const top = leader(read.types, minSample);
  const figure = (value: number | null) => (value === null ? FEW_RUNS : Math.round(value));
  return {
    items: measured.map((type) => ({
      key: `type:${keyOf(type.name)}`,
      label: typeName(type.name),
      value: type.outputTokens!,
      basis: type.perIssue.median === null ? restsOn(type, minSample) : `median ${shortCount(type.perIssue.median)} per issue · ${plural(type.issues, 'issue')} · ${plural(type.runs, 'run')}`,
    })),
    empty: measured.length === 0,
    emptyText: noneMeasured(read),
    label: top === undefined ? 'Output tokens by issue type: no type has enough runs to compare.' : `${typeName(top.name)} issues used the most output tokens, ${shortCount(top.outputTokens!)}, over ${restsOn(top, minSample)}.`,
    table: {
      columns: ['Type', ...TALLY_COLUMNS, 'Issues measured', 'Median per issue', 'First quartile', 'Third quartile', 'Mean per issue'],
      rows: [
        ...read.types.map((type) => [typeName(type.name), ...tallyCells(type), type.perIssue.issues, ...[type.perIssue.median, type.perIssue.q1, type.perIssue.q3, type.perIssue.mean].map(figure)]),
        ...apartGroups(read).map(({ name, tally }) => [name, ...tallyCells(tally), ...Array.from({ length: 5 }, () => 'counted apart')]),
      ],
    },
    basis: coverageWords(read, read.coverage.typed, 'a type'),
    note: allNotMeasured(read),
    remarks: apartWords(read),
  };
}

export interface AreaTypeModel extends WorkMixModel {
  rows: HeatmapAxisItem[];
  columns: HeatmapAxisItem[];
  cells: HeatmapCell[];
  stepLabels: string[];
}

const AREA = 'area';

export function areaByType(read: InsightWorkMix): AreaTypeModel {
  const { minSample } = read;
  const { areas, types, cells, steps } = read.areaByType;
  const top = [...cells].sort((a, b) => (b.outputTokens ?? 0) - (a.outputTokens ?? 0)).find((cell) => cell.runs >= minSample && cell.outputTokens !== null);
  return {
    rows: areas.map(({ name }) => ({ key: keyOf(name), label: markName(name, AREA) })),
    columns: types.map(({ name }) => ({ key: keyOf(name), label: typeName(name) })),
    cells: cells.map((cell) => ({
      row: keyOf(cell.area),
      column: keyOf(cell.type),
      text: cell.outputTokens === null ? NOT_MEASURED : shortCount(cell.outputTokens),
      ...(cell.outputTokens === null ? { short: UNMEASURED_SHORT } : {}),
      note: plural(cell.runs, 'run'),
      detail: `${cell.outputTokens === null ? `tokens ${NOT_MEASURED}` : `${countWithExact(cell.outputTokens)} output tokens`}, ${detailWords(cell, minSample)}`,
      step: cell.step,
      few: cell.runs < minSample,
    })),
    stepLabels: steps.map((upTo, i) => (i === 0 ? `up to ${shortCount(upTo)}` : `${shortCount(steps[i - 1]!)} to ${shortCount(upTo)}`)),
    empty: steps.length === 0,
    emptyText: noneMeasured(read),
    label: top === undefined ? 'Output tokens by area and type: no pair has enough runs to compare.' : `${labelName(top.area, AREA)} with ${typeName(top.type)} used the most output tokens, ${shortCount(top.outputTokens!)}, over ${restsOn(top, minSample)}.`,
    table: { columns: ['Area', 'Type', ...TALLY_COLUMNS], rows: cells.map((cell) => [labelName(cell.area, AREA), typeName(cell.type), ...tallyCells(cell)]) },
    basis: coverageWords(read, read.coverage.withArea, 'an area label'),
    note: notMeasuredNote(read.taskRuns.notMeasured),
    remarks: [...(cells.some((cell) => cell.outputTokens === null) ? [`${UNMEASURED_SHORT}: none of the cell's runs has its tokens measured.`] : []), ...severalWords(read.counted.severalAreas, AREA, 'rows'), ...apartWords(read)],
  };
}

export interface TopIssuesModel extends BarListModel, WorkMixModel {}

export function topIssues(read: InsightWorkMix): TopIssuesModel {
  const { count, share } = read.topIssues;
  const measured = read.issues.filter((issue) => issue.outputTokens !== null);
  const rest = measured.length - count;
  return {
    items: measured.slice(0, count).map((issue) => ({
      key: issue.id,
      label: issue.title,
      value: issue.outputTokens!,
      href: hrefFor('issue', issue.id),
      basis: `${[issue.share === null ? null : percentWords(issue.share), typeName(issue.type), plural(issue.runs, 'run')].filter(Boolean).join(' · ')}${unmeasuredWords(issue)}`,
    })),
    empty: measured.length === 0,
    emptyText: noneMeasured(read),
    label: measured.length === 0 ? 'No issue has a measured run' : `The ${count === 1 ? 'issue' : `${count} issues`} that used the most hold ${share === null ? 'none' : percentWords(share)} of all run tokens; ${measured[0]!.title} leads with ${shortCount(measured[0]!.outputTokens!)}.`,
    table: { columns: ['Issue', 'Type', ...TALLY_COLUMNS], rows: read.issues.map((issue) => [issue.title, typeName(issue.type), ...tallyCells(issue)]) },
    basis: `${sampleWords(read.taskRuns.runs, RUNS, read.minSample)} on ${plural(read.taskRuns.issues, 'issue')}`,
    note: notMeasuredNote(read.taskRuns.notMeasured),
    remarks: [...(share === null ? [] : [`${count === 1 ? 'This issue holds' : `These ${count} issues hold`} ${percentWords(share)} of all run tokens${rest > 0 ? `; ${plural(rest, 'more measured issue')} ${isAre(rest)} in the table` : ''}.`]), ...apartWords(read)],
  };
}

/** Output tokens over time, stacked by role, the one that used the most at the bottom: the runs' and the main sessions', which hold most planning. */
export function roleTokens(read: InsightTokens, period: InsightPeriod): ColumnModel {
  const values = read.roles.map((held) => ({ series: { key: held.role, label: held.role, slot: held.slot }, value: held.outputTokens }));
  const shareOf = (key: string) => read.roles.find((held) => held.role === key)?.share ?? null;
  const top = read.roles[0];
  return {
    series: values.map(({ series }) => series),
    categories: read.buckets.map((bucket) => {
      const measured = bucket.runs + bucket.sessions > 0;
      return {
        ...bucketColumn(bucket),
        values: Object.fromEntries(bucket.roles.map((held) => [held.role, held.outputTokens])),
        ...(measured ? { basis: `column on ${measuredUnitWords(bucket, read.minSample)}` } : bucket.notMeasured + bucket.sessionsNotMeasured > 0 ? { notMeasured: true } : {}),
      };
    }),
    legend: foldValues(values).map(({ series, value }) => {
      const share = shareOf(series.key);
      return { series, value: share === null ? shortCount(value) : `${shortCount(value)}, ${percentWords(share)}` };
    }),
    empty: top === undefined || top.outputTokens === 0,
    emptyText: read.runs + read.sessions > 0 ? `0 output tokens ${periodPhrase(period)}` : undefined,
    subtitle: `Output tokens ${perWords(read.granularity)}, stacked by role`,
    label: top === undefined || top.share === null ? `No output tokens ${periodPhrase(period)}` : `The ${top.role} role used the most output tokens ${periodPhrase(period)}, ${shortCount(top.outputTokens)}, ${percentWords(top.share)} of every role's.`,
    table: {
      columns: [GRANULARITY_NAME[read.granularity], 'Role', 'Runs', 'Main sessions', 'Output tokens', 'Share'],
      rows: read.buckets.flatMap((bucket) => [
        ...bucket.roles.map((held) => [bucketCell(bucket), held.role, held.runs, held.sessions, held.outputTokens, held.share === null ? NOT_MEASURED : percentWords(held.share)]),
        ...(bucket.notMeasured + bucket.sessionsNotMeasured > 0 ? [[bucketCell(bucket), NOT_MEASURED, bucket.notMeasured, bucket.sessionsNotMeasured, NOT_MEASURED, NOT_MEASURED]] : []),
      ]),
    },
    basis: measuredUnitWords(read, read.minSample),
    note: unitsNotMeasuredNote({ runs: read.notMeasured, sessions: read.sessionsNotMeasured }),
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
  };
}
