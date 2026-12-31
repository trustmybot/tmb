// The quality read's failed remote checks as the props their card draws: how many passed pull request reviews and
// how many tasks that passed our review had one, how many checks failed, how many of those our own review had passed first, and how each ended.
import type { InsightQuality, ShownEnding } from '../../api/index.ts';
import { endingStatus, endingWord } from '../../shared/index.ts';
import type { RateTileProps, StackedSegment } from '../../ui/index.ts';
import { exactCount, NOT_MEASURED, percentWords, plural, sampleWords, TOO_FEW } from './format.ts';
import { type CardModel, intervalCell, joined, pullRequestName, statusSeries, tileInterval, unboundReviewsNote } from './mappings.ts';
import { grouped } from './measure.ts';
import { dayWords, localToday } from './period.ts';

export type RemoteFailureChoice = 'all' | 'passed_review';
export const REMOTE_FAILURE_CHOICES: readonly { value: RemoteFailureChoice; label: string }[] = [
  { value: 'all', label: 'All failures' },
  { value: 'passed_review', label: 'Passed our review' },
];

/** The endings in the order the bar stacks them; an ending's place is its look, whichever of them a period holds. */
const ENDINGS: readonly ShownEnding[] = ['fixed', 'rerun', 'merged_red', 'open', 'closed', null, 'gone'];

type Rate = InsightQuality['remoteFailures']['tasks']['failedAfter'];

const FAILED_CHECKS = { one: 'failed remote check', many: 'failed remote checks', few: TOO_FEW };
const REVIEWS = 'Passed pull request reviews with a failed remote check';
const REVIEWS_AFTER = 'Passed pull request reviews that a remote check then failed';
const PULL_REQUESTS = 'Pull requests with such a review';
const TASKS = 'Tasks that passed our review, then failed a remote check';
const ESCAPED = 'Failed remote checks that our review had passed';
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

/** A rate as one sentence: its percentage, undefined when it is not measured, and the words after it. */
export interface RateSentence {
  share?: string;
  words: string;
}

/** The failures of one check on a pull request, `url` that of the newest. */
export interface RepeatedCheck {
  name: string;
  times: number;
  url: string | null;
}

/** A pull request our review had passed, with the day of that review and each failed check once. */
export interface Escape {
  id: string;
  url: string;
  title: string;
  reviewed: string;
  checks: RepeatedCheck[];
}

export interface RemoteFailuresModel extends CardModel {
  /** The headline. */
  pullRequestReviews: Record<RemoteFailureChoice, RateTileProps>;
  tasks: RateSentence;
  passedReview: RateSentence;
  endings: Record<RemoteFailureChoice, Endings>;
  /** The pull requests our review had passed first, each with the checks that then failed on it. */
  escapes: { title: string; pullRequests: Escape[] };
  /** How the figures are counted, and what they leave out. */
  counting: string[];
}

const capitalized = (words: string) => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

function rateSentence(rate: Rate, of: string, did: string, minSample: number): RateSentence {
  if (rate.count === null || rate.total === 0) return { words: `${capitalized(of)}: ${NOT_MEASURED}, ${rate.total === 0 ? 'as there are none yet' : NO_CHECK_RESULT}.` };
  return { share: shareWords(rate), words: `of ${of} ${did}: ${exactCount(rate.count)} of ${exactCount(rate.total)}${rate.total < minSample ? `, ${TOO_FEW}` : ''}.` };
}

/** Each failed check's name once; the read lists the newest failure first. */
const repeatedChecks = (checks: InsightQuality['remoteFailures']['escapes'][number]['checks']): RepeatedCheck[] =>
  [...grouped(checks, (check) => check.name)].map(([name, held]) => ({ name, times: held.length, url: held[0]!.url }));

export function remoteFailures(read: InsightQuality): RemoteFailuresModel {
  const { pullRequestReviews, passedReview, escapes, endings, tasks } = read.remoteFailures;
  const { count, total } = passedReview;
  const held = ENDINGS.flatMap((ending, slot) => {
    const found = endings.find((each) => each.ending === ending);
    return found === undefined ? [] : [{ ...found, series: statusSeries(endingStatus(ending), slot) }];
  });
  const endingsOf = (title: string, value: (each: (typeof held)[number]) => number): Endings => {
    const segments = held.map((each) => ({ series: each.series, value: value(each) })).filter((segment) => segment.value > 0);
    return { title, segments, label: `${title}: ${segments.map((segment) => `${exactCount(segment.value)} ${segment.series.word}`).join(', ')}` };
  };
  const reviewed = tasks.failedAfter;
  const tasksLeftOut = tasks.withoutReview === 0 ? undefined : `${plural(tasks.withoutReview, 'finished task')} left out: no passing review covers ${tasks.withoutReview === 1 ? 'it' : 'them'}`;
  const own = (count: number) => (count === 1 ? 'its' : 'their');
  const tasksReviewed =
    reviewed.total === 0
      ? undefined
      : `Of ${plural(reviewed.total, 'counted task')}, ${exactCount(tasks.reviewedAlone)} passed a review of ${own(tasks.reviewedAlone)} own and ${exactCount(tasks.reviewedTogether)} passed in a review of the whole change ${tasks.reviewedTogether === 1 ? 'it is' : 'they are'} part of`;
  const unboundReviews = unboundReviewsNote(pullRequestReviews.notInPullRequest);
  const { failed, pullRequests, pullRequestsFailed, failedAfter, pullRequestsFailedAfter } = pullRequestReviews;
  const reviewsOf = (title: string, did: string, rate: Rate): RateTileProps => ({
    title,
    numerator: rate.count ?? 0,
    ...(rate.count === null ? { unmeasured: NO_CHECK_RESULT } : {}),
    denominator: rate.total,
    of: 'passed pull request reviews',
    did,
    ...(rate.total > 0 && rate.total < read.minSample ? { few: TOO_FEW } : {}),
    ...tileInterval(rate.interval),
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
      all: reviewsOf(REVIEWS, 'had a failed remote check on the commit they reviewed', failed),
      passed_review: reviewsOf(REVIEWS_AFTER, 'had a remote check fail after they passed the commit', failedAfter),
    },
    tasks: rateSentence(reviewed, 'tasks that passed our review', 'then had a failed remote check or were reopened for one', read.minSample),
    passedReview: rateSentence(passedReview, FAILED_CHECKS.many, 'had passed our review', read.minSample),
    endings: {
      all: endingsOf(unmeasured ? CHECKS_NOT_MEASURED : total === 0 ? 'No remote check failed' : plural(total, FAILED_CHECKS.one), (each) => each.failed),
      passed_review: endingsOf(unmeasured ? CHECKS_NOT_MEASURED : count === 0 ? 'No failed remote check had passed our review' : sampleWords(count, { ...FAILED_CHECKS, one: `${FAILED_CHECKS.one} our review had passed`, many: `${FAILED_CHECKS.many} our review had passed` }, read.minSample), (each) => each.passedReview),
    },
    escapes: {
      title: `Escapes to CI: ${plural(escapes.length, 'pull request')} our local review had passed`,
      pullRequests: escapes.map(({ id, url, name, reviewedAt, checks }) => ({ id, url, title: pullRequestName(name, url), reviewed: dayWords(localToday(new Date(reviewedAt))), checks: repeatedChecks(checks) })),
    },
    empty,
    note: empty ? joined(tasksLeftOut, unboundReviews) : undefined,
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
        [ESCAPED, ...rateCells(passedReview)],
        ...held.map((each) => [`${ESCAPED}: ${endingWord(each.ending)}`, each.passedReview, each.failed, shareWords({ count: each.passedReview, total: each.failed, interval: null }), NO_INTERVAL]),
      ],
    },
    basis: total === 0 ? undefined : sampleWords(total, FAILED_CHECKS, read.minSample),
    counting: [
      'A pull request review counts in the period it passed, whenever a check failed on the commit it reviewed, before the review or after it; under Passed our review, only when it failed after our review had passed. A review of one task is not a pull request review.',
      'The record holds the remote checks that failed, not how many ran, so this counts failures and gives no failure rate.',
      'Passed our review means that the latest review of the failing commit before the check ended was a pass.',
      'A task passed our review when a review of the task passed, or one of the whole change it is part of at a commit that holds the task. One that passed both ways counts under its own review.',
      'A task counts in the period that review passed, whenever the check failed after that. A remote check names no task, so a failed one counts for every task it may come from.',
      ...[tasksReviewed, tasksLeftOut, unboundReviews].flatMap((words) => (words === undefined ? [] : [`${words}.`])),
    ],
  };
}
