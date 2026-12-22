// The models read's answer as the props its cards draw: the share of runs by vendor or family, tokens
// and time per run by model, their averages per run and per task, and each model's change from the
// baseline. The read computes every median, quartile, share and change; these only pick and name.
import type { BasisWords, InsightModels, MeasureSummary, ModelChange, ModelGroup, RunShare } from '../../api/index.ts';
import { type BarListItem, type BoxPlotRow, changeWords, type DonutSlice, foldValues, MAX_SLICES } from '../../ui/index.ts';
import { changeLook, NO_CLEAR_DIFFERENCE, PERIOD_1, PERIOD_2 } from './compare.ts';
import { sessionsLeftOutWords } from './filters.ts';
import { durationWords, exactCount, NO_INTERVAL, percentWords, plural, sampleWords, shortCount } from './format.ts';
import { type CardModel, notMeasuredNote, unitsNotMeasuredNote } from './mappings.ts';
import { spanWords } from './period.ts';

const FEW_RUNS = 'few runs';
const NOT_MEASURED = 'not measured';
export const RUNS: BasisWords = { one: 'run', many: 'runs', few: FEW_RUNS };
export const MEASURED_RUNS: BasisWords = { one: 'measured run', many: 'measured runs', few: FEW_RUNS };

export type ShareBy = 'vendor' | 'family';
/** The address's name for what the share of runs is split by. */
export const SHARE_BY_PARAM = 'share_by';
export const SHARE_BY_CHOICES: readonly { value: ShareBy; label: string }[] = [
  { value: 'family', label: 'Family' },
  { value: 'vendor', label: 'Vendor' },
];
const DEFAULT_SHARE_BY: ShareBy = 'family';
export const shareByOf = (params: URLSearchParams): ShareBy => SHARE_BY_CHOICES.find((choice) => choice.value === params.get(SHARE_BY_PARAM))?.value ?? DEFAULT_SHARE_BY;
/** The address's change for a choice; the default one is left out of it. */
export const shareByChange = (by: ShareBy): Record<string, string | null> => ({ [SHARE_BY_PARAM]: by === DEFAULT_SHARE_BY ? null : by });

export const hostName = (host: string | null) => host ?? 'a host not recorded';
export const modelName = (name: string | null) => name ?? 'model not recorded';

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
  slices: DonutSlice[];
  items: BarListItem[];
}

export interface ShareModel extends CardModel {
  roles: RoleShareModel[];
  remarks: string[];
}

/** A group's part of one role's runs, most first among its like. */
export interface SharePart {
  name: string;
  slot: number;
  runs: number;
  share: number;
  /** What its bar says after its percent. */
  detail?: string;
}

/** One role's runs as the ring and the bars beside it draw them; `folded` names the parts drawn as one. */
export function roleShare(role: string, runs: number, parts: readonly SharePart[], minSample: number, folded: (count: number) => string): RoleShareModel {
  const slices = parts.map((part) => ({ series: { key: part.name, label: part.name, slot: part.slot }, value: part.runs }));
  const drawn = foldValues(slices, MAX_SLICES);
  const top = parts[0]!;
  const basis = sampleWords(runs, RUNS, minSample);
  return {
    role,
    title: `${role}: ${basis}`,
    label: `${top.name} ran ${percentWords(top.share)} of ${basis} of the ${role} role.`,
    slices,
    items: drawn.map(({ series, value }) => {
      const part = parts.find(({ name }) => name === series.key);
      const detail = part === undefined ? folded(parts.length - drawn.length + 1) : part.detail;
      return { key: series.key, label: part?.name ?? 'other', value, basis: [percentWords(value / runs), detail].filter(Boolean).join(' · ') };
    }),
  };
}

const hostsWords = (hosts: RunShare['hosts']) => `on ${hosts.map(hostName).join(' and ')}`;

export function modelShares(read: InsightModels, by: ShareBy): ShareModel {
  const roles = read.shares.map(({ role, runs, vendors, families }) => ({ role, runs, parts: by === 'vendor' ? vendors : families }));
  const sessions = read.sessionsMeasured + read.sessionsNotMeasured;
  return {
    roles: roles.map(({ role, runs, parts }) =>
      roleShare(role, runs, parts.map((part) => ({ ...part, detail: hostsWords(part.hosts) })), read.minSample, (count) => plural(count, by, by === 'vendor' ? 'vendors' : 'families')),
    ),
    empty: read.runs === 0,
    label: `Share of runs by ${by}, each role apart`,
    table: {
      columns: ['Role', by === 'vendor' ? 'Vendor' : 'Family', 'Runs', 'Share', 'Hosts'],
      rows: roles.flatMap(({ role, parts }) => parts.map((part) => [role, part.name, part.runs, percentWords(part.share), part.hosts.map(hostName).join(', ')])),
    },
    basis: sampleWords(read.runs, RUNS, read.minSample),
    remarks: [
      'Vendor and family are read from how a model’s name begins; a name that tells neither is unknown.',
      ...(sessions > 0 ? [`${plural(sessions, 'main session')} in the period ${sessions === 1 ? 'is' : 'are'} counted apart, in none of these shares.`] : []),
    ],
  };
}

export type RunMeasure = 'outputTokens' | 'durationMs';

export const MEASURES: Record<RunMeasure, { words: string; missing: string; format: (value: number) => string; exact: (value: number) => string }> = {
  outputTokens: { words: 'output tokens', missing: 'its tokens measured', format: shortCount, exact: (value) => exactCount(Math.round(value)) },
  durationMs: { words: 'run time', missing: 'ended', format: durationWords, exact: durationWords },
};

export interface BoxModel extends CardModel {
  sections: ModelSection<BoxPlotRow>[];
}

export const FIGURES = ['median', 'mean', 'q1', 'q3', 'p10', 'p90'] as const;
export const FIGURE_NAMES = ['Median', 'Average', 'First quartile', 'Third quartile', '10th percentile', '90th percentile'];

/** A table's cell for a figure: words where there is none, for want of values or of enough of them. */
export const figureCell = (summary: MeasureSummary, value: number | null, format: (value: number) => string) => (value !== null ? format(value) : summary.count === 0 ? NOT_MEASURED : FEW_RUNS);

/** The spread of one measure per run, a row per model that has it, each role and host a chart of its own. */
export function modelBoxes(read: InsightModels, measure: RunMeasure): BoxModel {
  const { words, missing, format, exact } = MEASURES[measure];
  const measured = read.models.filter((group) => group.perRun[measure].count > 0);
  const top = measured.filter((group) => group.perRun[measure].count >= read.minSample).sort((a, b) => b.perRun[measure].median! - a.perRun[measure].median!)[0];
  const tokens = measure === 'outputTokens';
  return {
    sections: sectionsOf(measured, (group) => {
      const { count, notMeasured: _, ...figures } = group.perRun[measure];
      return { key: modelName(group.name), label: modelName(group.name), ...figures, basis: plural(count, 'run') };
    }),
    empty: measured.length === 0,
    emptyText: nothingMeasured(read, missing),
    label: top === undefined ? `No model has enough runs to compare its ${words}.` : `${sectionTitle(top)}: ${modelName(top.name)} has the highest median ${words} per run, ${format(top.perRun[measure].median!)}, over ${plural(top.perRun[measure].count, 'run')}.`,
    table: {
      columns: ['Role', 'Host', 'Model', 'Runs measured', 'Runs not measured', ...FIGURE_NAMES, ...(tokens ? ['Median total tokens', 'Average total tokens'] : [])],
      rows: read.models.map((group) => {
        const summary = group.perRun[measure];
        const total = group.perRun.totalTokens;
        return [
          group.role,
          hostName(group.host),
          modelName(group.name),
          summary.count,
          summary.notMeasured,
          ...FIGURES.map((figure) => figureCell(summary, summary[figure], exact)),
          ...(tokens ? [figureCell(total, total.median, exact), figureCell(total, total.mean, exact)] : []),
        ];
      }),
    },
    basis: sampleWords(measured.reduce((sum, group) => sum + group.perRun[measure].count, 0), tokens ? MEASURED_RUNS : { one: 'ended run', many: 'ended runs', few: FEW_RUNS }, read.minSample),
    note: notMeasuredNote(tokens ? read.notMeasured : read.notEnded),
  };
}

export interface AverageCell {
  text: string;
  /** What few values the figure rests on, such as "few runs". */
  few?: string;
}

export interface AverageRow {
  key: string;
  name: string;
  runs: number;
  tasks: number;
  /** Average and median output tokens, then average and median time. */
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

export function modelAverages(read: InsightModels): AveragesModel {
  const { minSample } = read;
  const cells = (measures: ModelGroup['perRun'], few: string): AverageCell[] =>
    (['outputTokens', 'durationMs'] as const).flatMap((measure) => {
      const summary = measures[measure];
      const isFew = summary.count > 0 && summary.count < minSample;
      return [summary.mean, summary.median].map((value) => ({ text: value === null ? NOT_MEASURED : MEASURES[measure].format(value), ...(isFew ? { few } : {}) }));
    });
  const levels = [
    { level: 'Model', groups: read.models as ModelGroup[] },
    { level: 'Family', groups: read.families },
    { level: 'Vendor', groups: read.vendors },
  ];
  const withoutTask = read.models.reduce((sum, group) => sum + group.withoutTask, 0);
  const partTasks = read.models.reduce((sum, group) => sum + group.perTask.outputTokens.notMeasured, 0);
  return {
    sections: sectionsOf(read.models, (group) => ({ key: modelName(group.name), name: modelName(group.name), runs: group.runs, tasks: group.tasks, perRun: cells(group.perRun, FEW_RUNS), perTask: cells(group.perTask, 'few tasks') })),
    empty: read.runs === 0 && read.sessions.length === 0,
    label: 'Average and median output tokens and time by model, per run and per task',
    table: {
      columns: ['Level', 'Name', 'Role', 'Host', 'Runs', 'Tasks', ...(['run', 'task'] as const).flatMap((per) => TABLE_MEASURES.flatMap(({ name }) => [`Average ${name} per ${per}`, `Median ${name} per ${per}`, `${per === 'run' ? 'Runs' : 'Tasks'} behind ${name} per ${per}`]))],
      rows: levels.flatMap(({ level, groups }) =>
        groups.map((group) => [
          level,
          modelName(group.name),
          group.role,
          hostName(group.host),
          group.runs,
          group.tasks,
          ...[group.perRun, group.perTask].flatMap((measures) => TABLE_MEASURES.flatMap(({ measure, format }) => [...[measures[measure].mean, measures[measure].median].map((value) => (value === null ? NOT_MEASURED : format(value))), measures[measure].count])),
        ]),
      ),
    },
    basis: sampleWords(read.runs, RUNS, minSample),
    note: unitsNotMeasuredNote({ runs: read.notMeasured, sessions: read.sessionsNotMeasured }),
    leftOut: sessionsLeftOutWords(read.sessionsLeftOut),
    remarks: [
      'A task’s figure sums the runs of one role by one model on it in the period.',
      ...(withoutTask > 0 ? [`${plural(withoutTask, 'run')} with no task, such as a review of a whole branch, ${withoutTask === 1 ? 'is' : 'are'} in the figures per run alone.`] : []),
      ...(partTasks > 0 ? [`${plural(partTasks, 'task')} with a run not measured ${partTasks === 1 ? 'is' : 'are'} left out of the tokens per task.`] : []),
      ...read.sessions.map(
        ({ role, host, name, sessions, outputTokens }) =>
          `Main sessions, apart from every run: ${role} on ${hostName(host)} with ${name}, ${plural(sessions, 'session')}${sessions < minSample ? ', few sessions' : ''}, average ${shortCount(outputTokens.mean!)} and median ${shortCount(outputTokens.median!)} output tokens per session.`,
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

function changeItem({ name, before, after, change }: ModelChange, minSample: number): BarListItem {
  const counts = `${exactCount(before.basis)} and ${plural(after.basis, MEASURED_RUNS.one, MEASURED_RUNS.many)}${Math.min(before.basis, after.basis) < minSample ? `, ${FEW_RUNS}` : ''}`;
  const item = { key: modelName(name), label: modelName(name), value: change.kind === 'change' ? change.amount : 0 };
  if (change.kind === 'too_few') return { ...item, verdict: NO_CLEAR_DIFFERENCE, basis: counts };
  const basis = `median ${shortCount(before.value!)} to ${shortCount(after.value!)} · ${counts}`;
  if (change.kind === 'no_clear_difference') return { ...item, verdict: NO_CLEAR_DIFFERENCE, basis };
  const { amount, word } = changeLook(change);
  return change.kind === 'change' && (word === 'more' || word === 'fewer') ? { ...item, basis } : { ...item, verdict: [amount, word].filter(Boolean).join(', '), basis };
}

/** Each model's change in median output tokens per run from Period 1 to Period 2. */
export function modelChanges(read: InsightModels): ModelChangesModel {
  const changes = read.baseline?.changes ?? [];
  const clear = changes.flatMap((held) => (held.change.kind === 'change' && held.change.word !== 'about the same' ? [{ ...held, amount: held.change.amount }] : []));
  const top = clear.sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))[0];
  return {
    sections: sectionsOf(changes, (held) => changeItem(held, read.minSample)),
    reach: Math.max(0, ...changes.map(({ change }) => (change.kind === 'change' ? Math.abs(change.amount) : 0))),
    empty: changes.length === 0,
    label: top === undefined ? 'No model used clearly more or fewer output tokens per run than in Period 1.' : `${sectionTitle(top)}: ${modelName(top.name)} changed most, ${changeWords(top.amount)} output tokens per run than in Period 1.`,
    ...(read.baseline === null ? {} : { subtitle: `Median output tokens per run in Period 2 against Period 1, ${spanWords(read.baseline.from, read.baseline.to)}` }),
    table: {
      columns: ['Role', 'Host', 'Model', ...[PERIOD_1, PERIOD_2].flatMap((period) => [`${period} median`, `${period} 95% interval`, `${period} measured runs`]), 'Change'],
      rows: changes.map((held) => {
        const { amount, word } = changeLook(held.change);
        const cell = (value: number | null) => (value === null ? NOT_MEASURED : exactCount(value));
        const cells = ({ value, interval, basis }: ModelChange['before']) => [cell(value), interval === null ? NO_INTERVAL : `${exactCount(interval.low)} to ${exactCount(interval.high)}`, basis];
        return [held.role, hostName(held.host), modelName(held.name), ...cells(held.before), ...cells(held.after), held.change.kind === 'too_few' ? NO_CLEAR_DIFFERENCE : [amount, word].filter(Boolean).join(' ')];
      }),
    },
    remarks: [`A model with fewer than ${read.minSample} measured runs in either period, or whose 95% intervals of the median overlap, shows ${NO_CLEAR_DIFFERENCE}. An interval needs runs of two issues or more. More or fewer tokens is neither better nor worse.`],
    note: notMeasuredNote(read.notMeasured, 'run of Period 2', 'runs of Period 2'),
  };
}
