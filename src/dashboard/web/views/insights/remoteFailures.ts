// The quality read's failed remote checks as the props their card draws: how many passed pull request reviews and
// how many tasks that passed our review had one, how many checks failed, how many of those our own review had passed first, and how each ended.
import type { FailedRemoteCheck, InsightQuality } from '../../api/index.ts';
import { endingStatus, endingWord } from '../../shared/index.ts';
import type { RateTileProps, StackedSegment } from '../../ui/index.ts';
import { exactCount, NOT_MEASURED, percentWords, plural, sampleWords, TOO_FEW } from './format.ts';
import { type CardModel, intervalCell, joined, pullRequestName, statusSeries, tileInterval, unboundReviewsNote } from './mappings.ts';

export type RemoteFailureChoice = 'all' | 'passed_review';
export const REMOTE_FAILURE_CHOICES: readonly { value: RemoteFailureChoice; label: string }[] = [
  { value: 'all', label: 'All failures' },
  { value: 'passed_review', label: 'Passed our review' },
];

/** The endings in the order the bar stacks them; an ending's place is its look, whichever of them a period holds. */
const ENDINGS: readonly FailedRemoteCheck['ending'][] = ['fixed', 'rerun', 'merged_red', 'open', 'closed', null];

type Rate = InsightQuality['remoteFailures']['tasks']['failedAfter'];

const FAILED_CHECKS = { one: 'failed remote check', many: 'failed remote checks', few: TOO_FEW };
const REVIEWS = 'Passed pull request reviews with a failed remote check';
const REVIEWS_AFTER = 'Passed pull request reviews that a remote check then failed';
const PULL_REQUESTS = 'Pull requests with such a review';
const TASKS = 'Tasks that passed our review, then failed a remote check';
const NO_INTERVAL = 'none';
const CHECKS_NOT_MEASURED = 'Remote checks were not measured in this period';
const NO_CHECK_RESULT = 'no remote check result is recorded';
export const checkCount = (value: number) => plural(value, 'check');

interface Endings {
  title: string;
  label: string;
  /** The endings the failures had; one that none had is left out. */
  segments: StackedSegment[];
}

const shareWords = ({ count, total }: Rate) => (count === null || total === 0 ? NOT_MEASURED : percentWords(count / total));
const rateCells = (rate: Rate) => [rate.count ?? NOT_MEASURED, rate.total, shareWords(rate), intervalCell(rate.interval)];

export interface RemoteFailuresModel extends CardModel {
  /** `pullRequests` says how many pull requests the counted reviews are of; undefined when none is counted. */
  pullRequestReviews: Record<RemoteFailureChoice, { rate: RateTileProps; pullRequests?: string }>;
  tasks: RateTileProps;
  /** The task rate as a percentage; undefined when no task is counted. */
  tasksShare?: string;
  /** How many of the counted tasks passed a review of their own and how many one of the whole change they are part of; undefined when none is counted. */
  tasksReviewed?: string;
  /** How many finished tasks the task count leaves out, and why; undefined when it leaves out none. */
  tasksLeftOut?: string;
  passedReview: RateTileProps;
  endings: Record<RemoteFailureChoice, Endings>;
  /** The pull requests our review had passed first, each with the checks that then failed on it. */
  escapes: { title: string; pullRequests: Array<InsightQuality['remoteFailures']['escapes'][number] & { title: string }> };
  remarks: string[];
}

export function remoteFailures(read: InsightQuality): RemoteFailuresModel {
  const { pullRequestReviews, passedReview, escapes, endings, tasks } = read.remoteFailures;
  const { count, total, interval } = passedReview;
  const held = ENDINGS.flatMap((ending, slot) => {
    const found = endings.find((each) => each.ending === ending);
    return found === undefined ? [] : [{ ...found, series: statusSeries(endingStatus(ending), slot) }];
  });
  const endingsOf = (title: string, value: (each: (typeof held)[number]) => number): Endings => {
    const segments = held.map((each) => ({ series: each.series, value: value(each) })).filter((segment) => segment.value > 0);
    return { title, segments, label: `${title}: ${segments.map((segment) => `${exactCount(segment.value)} ${segment.series.word}`).join(', ')}` };
  };
  const few = (rated: number) => (rated > 0 && rated < read.minSample ? { few: TOO_FEW } : {});
  const numeratorOf = (rate: Rate) => ({ numerator: rate.count ?? 0, ...(rate.count === null ? { unmeasured: NO_CHECK_RESULT } : {}) });
  const reviewed = tasks.failedAfter;
  const tasksLeftOut = tasks.withoutReview === 0 ? undefined : `${plural(tasks.withoutReview, 'finished task')} left out: no passing review covers ${tasks.withoutReview === 1 ? 'it' : 'them'}`;
  const own = (count: number) => (count === 1 ? 'its' : 'their');
  const tasksReviewed =
    reviewed.total === 0
      ? undefined
      : `Of ${plural(reviewed.total, 'counted task')}, ${exactCount(tasks.reviewedAlone)} passed a review of ${own(tasks.reviewedAlone)} own and ${exactCount(tasks.reviewedTogether)} passed in a review of the whole change ${tasks.reviewedTogether === 1 ? 'it is' : 'they are'} part of`;
  const { failed, pullRequests, pullRequestsFailed, failedAfter, pullRequestsFailedAfter, notInPullRequest } = pullRequestReviews;
  const reviewsOf = (title: string, did: string, rate: Rate, counted: number) => ({
    rate: { title, ...numeratorOf(rate), denominator: rate.total, of: 'passed pull request reviews', did, ...few(rate.total), ...tileInterval(rate.interval) },
    pullRequests: rate.total === 0 || rate.count === null ? undefined : `${PULL_REQUESTS}: ${exactCount(counted)} of ${exactCount(pullRequests)}`,
  });
  const pullRequestCells = (rate: Rate, held: number) => {
    const count = rate.count === null ? null : held;
    return [count ?? NOT_MEASURED, pullRequests, shareWords({ count, total: pullRequests, interval: null }), NO_INTERVAL];
  };
  const rated = [failed, reviewed].filter((rate) => rate.total > 0);
  const unmeasured = total === 0 && rated.length > 0 && rated.every((rate) => rate.count === null);
  const empty = total === 0 && reviewed.total === 0 && failed.total === 0;
  const pullRequestWords = `${exactCount(pullRequestsFailed)} of ${plural(pullRequests, 'pull request')}`;
  return {
    pullRequestReviews: {
      all: reviewsOf(REVIEWS, 'had a failed remote check on the commit they reviewed', failed, pullRequestsFailed),
      passed_review: reviewsOf(REVIEWS_AFTER, 'had a remote check fail after they passed the commit', failedAfter, pullRequestsFailedAfter),
    },
    tasks: {
      title: TASKS,
      ...numeratorOf(reviewed),
      denominator: reviewed.total,
      of: 'tasks that passed our review',
      did: 'then had a failed remote check or were reopened for one',
      ...few(reviewed.total),
      ...tileInterval(reviewed.interval),
    },
    tasksShare: reviewed.total === 0 ? undefined : shareWords(reviewed),
    tasksReviewed,
    tasksLeftOut,
    passedReview: {
      title: 'Failed remote checks that our review had passed',
      numerator: count,
      denominator: total,
      of: FAILED_CHECKS.many,
      did: 'had passed our review',
      ...few(total),
      ...tileInterval(interval),
    },
    endings: {
      all: endingsOf(unmeasured ? CHECKS_NOT_MEASURED : total === 0 ? 'No remote check failed' : plural(total, FAILED_CHECKS.one), (each) => each.failed),
      passed_review: endingsOf(unmeasured ? CHECKS_NOT_MEASURED : count === 0 ? 'No failed remote check had passed our review' : sampleWords(count, { ...FAILED_CHECKS, one: `${FAILED_CHECKS.one} our review had passed`, many: `${FAILED_CHECKS.many} our review had passed` }, read.minSample), (each) => each.passedReview),
    },
    escapes: { title: `Escapes to CI: ${plural(escapes.length, 'pull request')}`, pullRequests: escapes.map((pull) => ({ ...pull, title: pullRequestName(pull.name, pull.url) })) },
    empty,
    note: joined(empty ? tasksLeftOut : undefined, unboundReviewsNote(notInPullRequest)),
    label: [
      failed.count === null ? `${plural(failed.total, 'passed pull request review')}: ${NOT_MEASURED}, ${NO_CHECK_RESULT}` : `${exactCount(failed.count)} of ${plural(failed.total, 'passed pull request review')}, on ${pullRequestWords}, had a failed remote check on the reviewed commit`,
      `${plural(total, FAILED_CHECKS.one)}, ${exactCount(count)} of them passed by our review first`,
      reviewed.count === null ? `${plural(reviewed.total, 'reviewed task')}: ${NOT_MEASURED}, ${NO_CHECK_RESULT}` : `${exactCount(reviewed.count)} of ${plural(reviewed.total, 'reviewed task')} then failed one`,
    ].join('; '),
    table: {
      columns: ['Figure', 'Count', 'Of', 'Percent', '95% interval'],
      rows: [
        [REVIEWS, ...rateCells(failed)],
        [PULL_REQUESTS, ...pullRequestCells(failed, pullRequestsFailed)],
        [REVIEWS_AFTER, ...rateCells(failedAfter)],
        [PULL_REQUESTS, ...pullRequestCells(failedAfter, pullRequestsFailedAfter)],
        [TASKS, ...rateCells(reviewed)],
        ...held.map((each) => [`Failed remote checks that our review had passed: ${endingWord(each.ending)}`, each.passedReview, each.failed, shareWords({ count: each.passedReview, total: each.failed, interval: null }), NO_INTERVAL]),
      ],
    },
    basis: total === 0 ? undefined : sampleWords(total, FAILED_CHECKS, read.minSample),
    remarks: [
      'A pull request review counts in the period it passed, whenever a check failed on the commit it reviewed, before the review or after it; under Passed our review, only when it failed after our review had passed. A review of one task is not a pull request review.',
      'The record holds the remote checks that failed, not how many ran, so this counts failures and gives no failure rate.',
      'Passed our review means that the latest review of the failing commit before the check ended was a pass.',
      'A task passed our review when a review of the task passed, or one of the whole change it is part of at a commit that holds the task. One that passed both ways counts under its own review.',
      'A task counts in the period that review passed, whenever the check failed after that. A remote check names no task, so a failed one counts for every task it may come from.',
    ],
  };
}
