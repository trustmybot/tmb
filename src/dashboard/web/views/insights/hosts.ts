// The hosts read's answer as the props its cards draw: the share of runs, tokens and time per run, and
// the first-time pass rate by host. The read computes every share, median, quartile and interval; these only pick and name.
import type { BasisWords, InsightHosts } from '../../api/index.ts';
import { measuredWords, percentWords, plural, sampleWords, TOO_FEW, CHECKED_TASKS, NOT_MEASURED, NOT_PRICED, RUNS } from './format.ts';
import { foldFew, tooFewOf } from './few.ts';
import { grouped, usageView } from './measure.ts';
import { type CardModel, intervalCell, joined, notMeasuredNote, tileInterval, type TileRate } from './mappings.ts';
import { type DrillScope, runsLink } from './drill.ts';
import { type BoxModel, everyHostNamed, FIGURE_NAMES, figureCell, FIGURES, boxRow, coveredBy, MEASURED_RUNS, nothingMeasured, otherUsageCells, otherUsageColumns, roleShare, type RoleShareModel, type RunMeasure, runMeasure, sampleColumns } from './models.ts';

const NO_HOST = 'No host';
const nameOf = (host: string | null) => host ?? NO_HOST;

const ENDED_RUNS: BasisWords = { one: 'ended run', many: 'ended runs', few: RUNS.few };

export interface HostShareModel extends CardModel {
  roles: RoleShareModel[];
}

/** `scope` is what the card is drawn over, for the links to its runs. */
export function hostShares(read: InsightHosts, scope?: DrillScope): HostShareModel {
  const linkOf = (role: string, { host, runs }: { host: string | null; runs: number }) => (scope && read.roles.every(({ hosts }) => everyHostNamed(hosts)) ? runsLink(scope, runs, { values: { role, host } }) : undefined);
  const { drawn, few } = foldFew(read.roles, ({ runs }) => runs >= read.minSample);
  return {
    ...tooFewOf('runs', few.map(({ role, runs }) => ({ key: role, name: role, restsOn: plural(runs, 'run'), ...(scope && { link: runsLink(scope, runs, { values: { role } }) }) }))),
    roles: drawn.map(({ role, runs, hosts }) => roleShare(role, 'runs', runs, hosts.map(({ host, ...part }) => ({ ...part, value: part.runs, name: nameOf(host), link: linkOf(role, { host, runs: part.runs }) })), sampleWords(runs, RUNS, read.minSample), (count) => plural(count, 'host'))),
    empty: read.runs === 0,
    label: 'Share of runs by host, each role apart',
    table: { columns: ['Role', 'Host', 'Runs', 'Share'], rows: read.roles.flatMap(({ role, hosts }) => hosts.map(({ host, runs, share }) => [role, nameOf(host), runs, percentWords(share)])), rowLinks: read.roles.flatMap(({ role, hosts }) => hosts.map((group) => linkOf(role, group))) },
    basis: measuredWords(read.runs, RUNS, read.minSample),
  };
}

/** The spread of one measure per run, a row per host that has it on enough runs, each role a chart of its own. */
export function hostBoxes(read: InsightHosts, measure: RunMeasure): BoxModel {
  const { words, missing, format, exact } = runMeasure(measure, read.amount);
  const tokens = measure === 'outputTokens';
  const basis = measure === 'durationMs' ? ENDED_RUNS : MEASURED_RUNS;
  const measured = read.roles.flatMap(({ role, hosts }) => hosts.filter((group) => group[measure].count > 0).map((group) => ({ role, group })));
  const { drawn, few } = foldFew(measured, ({ group }) => group[measure].count >= read.minSample);
  const roles = [...grouped(drawn, ({ role }) => role)].map(([role, held]) => ({ role, hosts: held.map(({ group }) => group) }));
  const rowOf = (group: (typeof drawn)[number]['group']) => boxRow(nameOf(group.host), group, measure, plural(group[measure].count, basis.one, basis.many));
  const finding = ({ role, hosts }: (typeof roles)[number]) => {
    const top = hosts.filter((group) => group[measure].count >= read.minSample).sort((a, b) => b[measure].median! - a[measure].median!)[0];
    return top === undefined ? `${role}: no host has enough runs to compare its ${words}.` : `${role}: ${nameOf(top.host)} has the highest median ${words} per run, ${format(top[measure].median!)}, over ${plural(top[measure].count, measure === 'amount' ? 'run' : basis.one, measure === 'amount' ? 'runs' : basis.many)}${coveredBy(top, measure)}.`;
  };
  return {
    format,
    exact,
    sections: roles.map(({ role, hosts }) => ({
      key: role,
      title: `${role} runs`,
      rows: hosts.map(rowOf),
    })),
    ...tooFewOf('runs', few.map(({ role, group }) => ({ key: `${role}: ${nameOf(group.host)}`, name: nameOf(group.host), restsOn: `${role}, ${rowOf(group).basis}` }))),
    empty: roles.length === 0,
    emptyText: nothingMeasured(read, missing),
    label: roles.map(finding).join(' '),
    table: {
      columns: ['Role', 'Host', ...sampleColumns(measure), ...FIGURE_NAMES, ...otherUsageColumns(measure)],
      rows: read.roles.flatMap(({ role, hosts }) => hosts.map((group) => [role, nameOf(group.host), group[measure].count, group[measure].notMeasured, ...FIGURES.map((figure) => figureCell(group[measure], group[measure][figure], exact, measure === 'amount' ? NOT_PRICED : NOT_MEASURED)), ...otherUsageCells(group, measure)])),
    },
    basis: measuredWords(read.runs - (tokens ? read.notMeasured : read.notEnded), basis, read.minSample),
    note: notMeasuredNote(tokens ? read.notMeasured : read.notEnded),
    ...(measure === 'amount' ? usageView('amount', read.amount, read.minSample).state : {}),
  };
}

export interface HostPassRateModel extends CardModel {
  tiles: Array<TileRate & { key: string; title: string }>;
  remarks: string[];
}

export function hostPassRates(read: InsightHosts): HostPassRateModel {
  const { firstChecks, minSample } = read;
  const tasks = firstChecks.reduce((sum, held) => sum + held.tasks, 0);
  return {
    tiles: firstChecks.map(({ host, passed, tasks: of, interval }) => ({ key: nameOf(host), title: nameOf(host), numerator: passed, denominator: of, ...(of < minSample ? { few: TOO_FEW } : {}), ...tileInterval(interval) })),
    empty: tasks === 0,
    label: `First-time pass rate by host: ${firstChecks.map(({ host, passed, tasks: of }) => `${nameOf(host)} ${percentWords(passed / of)} of ${sampleWords(of, CHECKED_TASKS, minSample)}`).join('; ')}.`,
    table: { columns: ['Host', 'Passed', 'Of', 'Percent', '95% interval'], rows: firstChecks.map(({ host, passed, tasks: of, interval }) => [nameOf(host), passed, of, of === 0 ? NOT_MEASURED : percentWords(passed / of), intervalCell(interval)]) },
    basis: measuredWords(tasks, CHECKED_TASKS, minSample),
    note: joined(notMeasuredNote(read.notChecked, 'task'), read.withoutWorker > 0 ? `${plural(read.withoutWorker, 'task')} with no worker run left out` : undefined),
    remarks: ['A task counts once, under the host of the worker run its first check run judged. A first check run that failed on the worktree’s setup did not pass.'],
  };
}
