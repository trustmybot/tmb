// The quality read's failed remote checks as the props their card draws: how many failed, how many of
// those our own review had passed first, and how each ended.
import type { FailedRemoteCheck, InsightQuality } from '../../api/index.ts';
import { endingStatus, endingWord } from '../../shared/index.ts';
import type { RateTileProps, StackedSegment } from '../../ui/index.ts';
import { exactCount, plural, sampleWords } from './format.ts';
import { type CardModel, statusSeries, tileInterval, TOO_FEW } from './mappings.ts';

export type RemoteFailureChoice = 'all' | 'passed_review';
export const REMOTE_FAILURE_CHOICES: readonly { value: RemoteFailureChoice; label: string }[] = [
  { value: 'all', label: 'All failures' },
  { value: 'passed_review', label: 'Passed our review' },
];

/** The endings in the order the bar stacks them; an ending's place is its look, whichever of them a period holds. */
const ENDINGS: readonly FailedRemoteCheck['ending'][] = ['fixed', 'rerun', 'merged_red', 'open', 'closed', null];

const FAILED_CHECKS = { one: 'failed remote check', many: 'failed remote checks', few: TOO_FEW };
export const checkCount = (value: number) => plural(value, 'check');

interface Endings {
  title: string;
  label: string;
  /** The endings the failures had; one that none had is left out. */
  segments: StackedSegment[];
}

export interface RemoteFailuresModel extends CardModel {
  passedReview: RateTileProps;
  endings: Record<RemoteFailureChoice, Endings>;
  remarks: string[];
}

export function remoteFailures(read: InsightQuality): RemoteFailuresModel {
  const { passedReview, endings } = read.remoteFailures;
  const { count, total, interval } = passedReview;
  const held = ENDINGS.flatMap((ending, slot) => {
    const found = endings.find((each) => each.ending === ending);
    return found === undefined ? [] : [{ ...found, series: statusSeries(endingStatus(ending), slot) }];
  });
  const endingsOf = (title: string, value: (each: (typeof held)[number]) => number): Endings => {
    const segments = held.map((each) => ({ series: each.series, value: value(each) })).filter((segment) => segment.value > 0);
    return { title, segments, label: `${title}: ${segments.map((segment) => `${exactCount(segment.value)} ${segment.series.word}`).join(', ')}` };
  };
  return {
    passedReview: {
      title: 'Passed our review, then failed a remote check',
      numerator: count,
      denominator: total,
      of: FAILED_CHECKS.many,
      did: 'had passed our review',
      ...(total > 0 && total < read.minSample ? { few: TOO_FEW } : {}),
      ...tileInterval(interval),
    },
    endings: {
      all: endingsOf(plural(total, FAILED_CHECKS.one), (each) => each.failed),
      passed_review: endingsOf(count === 0 ? 'No failed remote check had passed our review' : `${plural(count, FAILED_CHECKS.one)} our review had passed`, (each) => each.passedReview),
    },
    empty: total === 0,
    label: `${plural(total, FAILED_CHECKS.one)}, ${exactCount(count)} of them passed by our review first`,
    table: { columns: ['How it ended', 'Failed remote checks', 'Of those, passed our review'], rows: held.map(({ ending, failed, passedReview: passed }) => [endingWord(ending), failed, passed]) },
    basis: total === 0 ? undefined : sampleWords(total, FAILED_CHECKS, read.minSample),
    remarks: [
      'The record holds the remote checks that failed, not how many ran, so this counts failures and gives no failure rate.',
      'Passed our review means that the latest review of the failing commit before the check ended was a pass.',
    ],
  };
}
