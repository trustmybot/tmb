// The prompts read's answer as the props its cards draw: one measure of each tmb version, each role a
// chart of its own, versions in order. The read computes every value, interval and change; these only name them.
import type { InsightPrompts, PromptMeasure, PromptValue, PromptVersion, UsageAmount } from '../../api/index.ts';
import { type LinePoint, shortNames } from '../../ui/index.ts';
import { changeLook, NO_CLEAR_DIFFERENCE } from './compare.ts';
import { durationWords, exactCount, intervalWords, NO_INTERVAL, percentWords, plural, sampleWords, shortCount, TOO_FEW, NOT_MEASURED } from './format.ts';
import { amountFigure, coverageWords, medianAmountTip, medianTokensTip, sourcedCoverage, usageView } from './measure.ts';
import { type CardModel, unboundReviewsNote } from './mappings.ts';
import { hostName, modelName } from './models.ts';
import { dayWords } from './period.ts';

const NO_VERSION = 'no version';
export const versionName = (version: string | null) => version ?? NO_VERSION;

interface MeasureWords {
  name: string;
  basis: { one: string; many: string; few: string };
  /** The names of the counts under each point: the runs, and what the measure counts where that is not runs. */
  counts: readonly string[];
  format: (value: number) => string;
  exact: (value: number) => string;
  /** What the period lacks when no version has the measure. */
  missing: string;
}

const twoDecimals = (value: number) => exactCount(Math.round(value * 100) / 100);

const PROMPT_WORDS: Record<Exclude<PromptMeasure, 'amount'>, MeasureWords> = {
  firstPassRate: { name: 'First-time pass rate', basis: { one: 'task', many: 'tasks', few: TOO_FEW }, counts: ['runs', 'tasks'], format: percentWords, exact: percentWords, missing: 'No run in this period began a task that was checked' },
  outputTokens: { name: 'Median output tokens per run', basis: { one: 'measured run', many: 'measured runs', few: TOO_FEW }, counts: ['runs'], format: shortCount, exact: (value) => exactCount(Math.round(value)), missing: 'No run in this period has its tokens measured' },
  durationMs: { name: 'Median run time', basis: { one: 'ended run', many: 'ended runs', few: TOO_FEW }, counts: ['runs'], format: durationWords, exact: durationWords, missing: 'No run in this period has ended' },
  reviews: { name: 'Average reviews until first pass', basis: { one: 'reviewed pull request or task', many: 'reviewed pull requests and tasks', few: TOO_FEW }, counts: ['runs', 'reviewed'], format: twoDecimals, exact: twoDecimals, missing: 'No run in this period began work that was reviewed' },
};

/** How a measure is named and written, an amount in the currency of `whole`. */
function promptWords(measure: PromptMeasure, whole: UsageAmount): MeasureWords {
  if (measure !== 'amount') return PROMPT_WORDS[measure];
  const { format, exact } = usageView('amount', whole);
  return { name: 'Median amount per run', basis: { one: 'priced run', many: 'priced runs', few: TOO_FEW }, counts: ['runs', 'priced'], format, exact, missing: 'No run in this period has a price' };
}

/** What a usage point's tooltip adds: what its amount covers, and the measure not drawn. */
function usageTip(held: PromptVersion, measure: PromptMeasure): string | null {
  if (measure === 'outputTokens') return medianAmountTip({ median: held.amount.value, tally: held.amount.tally });
  return measure === 'amount' ? `${coverageWords(held.amount.tally)}, ${medianTokensTip(held.outputTokens.value)}` : null;
}

export interface PromptSection {
  role: string;
  title: string;
  label: string;
  /** The newest version against the one before it, in words; null without two versions. */
  verdict: string | null;
  points: LinePoint[];
}

export interface PromptModel extends CardModel {
  sections: PromptSection[];
  words: MeasureWords;
  remarks: string[];
}

/** Which way a measure went from the version before, and whether that is better: "up 12 pp, better", "down 20%". */
export function versionChange(value: PromptValue): string | null {
  const { change } = value;
  if (change === null) return null;
  if (change.kind === 'too_few') return TOO_FEW;
  if (change.kind === 'no_clear_difference') return NO_CLEAR_DIFFERENCE;
  const { amount, word } = changeLook(change);
  if (change.kind !== 'change' || word === 'about the same') return word;
  return `${change.direction} ${amount.replace(/^[^\d]+/, '')}${word === 'better' || word === 'worse' ? `, ${word}` : ''}`;
}

const joined = (parts: ReadonlyArray<string | null>) => parts.filter((part) => part !== null).join(', ');

function pointWords(held: PromptVersion, value: PromptValue, { name, basis, exact }: MeasureWords, tip: string | null, minSample: number): string {
  const interval = value.interval === null ? 'no interval, as all are of one issue' : intervalWords(value.interval, exact);
  const change = versionChange(value);
  return `${versionName(held.version)}: ${joined([`${name.toLowerCase()} ${exact(value.value!)}`, interval, `on ${sampleWords(value.basis, basis, minSample)}`, value.basis === held.runs ? null : `of ${plural(held.runs, 'run')}`, tip])}${change === null ? '' : `; against the version before: ${change}`}`;
}

export function promptPanels(read: InsightPrompts, measure: PromptMeasure): PromptModel {
  const words = promptWords(measure, read.amount);
  const usage = measure === 'outputTokens' || measure === 'amount';
  const missingCell = measure === 'amount' ? 'not priced' : NOT_MEASURED;
  const measured = read.roles.filter((role) => role.versions.some((held) => held[measure].value !== null));
  const unmeasured = read.roles.filter((role) => !measured.includes(role));
  const sections = measured.map(({ role, runs, versions }): PromptSection => {
    const shorts = shortNames(versions.filter((held) => held.ordered).map((held) => held.version!));
    const shown = versions.filter((held) => held[measure].change !== null).at(-1);
    const before = shown === undefined ? undefined : versions[versions.indexOf(shown) - 1];
    const verdict = shown === undefined || before === undefined ? null : `${versionName(shown.version)} against ${versionName(before.version)}: ${versionChange(shown[measure])}.`;
    return {
      role,
      title: `${role}: ${plural(runs, 'run')} on ${plural(versions.length, 'version')}`,
      label: `${words.name} of the ${role} role by tmb version. ${verdict ?? 'One version, so nothing to compare.'}`,
      verdict,
      points: versions.map((held, i) => {
        const value = held[measure];
        return {
          key: versionName(held.version),
          label: versionName(held.version),
          short: shorts[i],
          value: value.value,
          interval: value.interval,
          counts: words.counts.length === 1 ? [value.basis] : [held.runs, value.basis],
          few: value.basis < read.minSample,
          words: value.value === null ? '' : pointWords(held, value, words, usageTip(held, measure), read.minSample),
        };
      }),
    };
  });
  const basisOf = ({ role, versions }: InsightPrompts['roles'][number]) => `${sampleWords(versions.reduce((sum, held) => sum + held[measure].basis, 0), words.basis, read.minSample)} (${role})`;
  return {
    sections,
    words,
    empty: sections.length === 0,
    emptyText: read.runs === 0 ? undefined : words.missing,
    label: sections.map((section) => section.label).join(' '),
    table: {
      columns: ['Role', 'tmb version', 'Runs', words.basis.many.replace(/^\w/, (c) => c.toUpperCase()), words.name, '95% interval', 'Against the version before', ...(usage ? [measure === 'amount' ? 'Median output tokens per run' : 'Median amount per run', 'Amount covers'] : []), 'Hosts', 'Models'],
      rows: read.roles.flatMap(({ role, versions }) =>
        versions.map((held) => {
          const { value, interval, basis: count } = held[measure];
          const cell = value === null ? missingCell : `${words.exact(value)}${count < read.minSample ? ` (${words.basis.few})` : ''}`;
          return [role, versionName(held.version), held.runs, count, cell, value === null ? missingCell : interval === null ? NO_INTERVAL : `${words.exact(interval.low)} to ${words.exact(interval.high)}`, versionChange(held[measure]) ?? 'none before it', ...(usage ? [measure === 'amount' ? (held.outputTokens.value === null ? NOT_MEASURED : exactCount(Math.round(held.outputTokens.value))) : amountFigure(held.amount.value, held.amount.tally), sourcedCoverage(held.amount.tally)] : []), held.hosts.map(hostName).join(', '), held.models.map(modelName).join(', ')];
        }),
      ),
    },
    basis: measured.map(basisOf).join('; ') || undefined,
    ...(measure === 'reviews' ? { note: unboundReviewsNote(read.notInPullRequest) } : {}),
    remarks: unmeasured.map(({ role }) => `${role}: ${missingCell}, as ${words.missing.replace('No run in this period', 'no run of this role')}.`),
    ...(measure === 'amount' ? usageView('amount', read.amount, read.minSample).state : {}),
  };
}

/** What stands above the panels: what a version stands for, what else changed with it, and since when. */
export function promptIntro(read: InsightPrompts | undefined): string[] {
  const standsFor = 'Each point is one tmb version. A version stands for its prompts and skills, because the record keeps no prompt version yet.';
  if (read === undefined || read.runs === 0) return [standsFor];
  const mixed = read.hosts > 1 || read.models > 1;
  const span = `these runs are on ${plural(read.hosts, 'host')} and ${plural(read.models, 'model')}`;
  return [
    standsFor,
    mixed ? `Host and model changed over the same time: ${span}, so a difference between versions may come from those and not from the prompts.` : `Host and model can change over the same time too; ${span}.`,
    ...(read.historyFrom === null ? [] : [`The history starts on ${dayWords(read.historyFrom)}, with the first run in the record.`]),
  ];
}
