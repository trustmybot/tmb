// What the Live page's projects say in words: the title and the reason of each piece of work, the counts on a card, and what changed together.
import type { FinishedItem, LiveItem, LiveProject, LiveProjects } from '../../api/index.ts';
import { capitalized, exactCount, hrefFor, sessionWords } from '../../shared/index.ts';

const LEADING_EMOJI = /^(?:[\p{Extended_Pictographic}\p{Emoji_Modifier}\u200d\ufe0f]+\s*)+/u;
const COMMIT_PREFIX = /^(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(?:\([^)]*\))?!?:\s+/i;

/** A title without the emoji and the commit's prefix it starts with; a title that is nothing else stays whole. */
export function plainTitle(title: string): string {
  const bare = title.replace(LEADING_EMOJI, '');
  const subject = bare.replace(COMMIT_PREFIX, '').trim();
  if (subject === '') return title;
  return subject === bare.trim() ? subject : capitalized(subject);
}

const UNTITLED_PULL_REQUEST = 'Pull request with no title';
const pullRequestTitle = (title: string | null): string => (title === null ? UNTITLED_PULL_REQUEST : plainTitle(title));

/** Why a piece of work is in its group: words, then the record they name, if any. */
export type Reason = { words: string; named: { text: string; href: string } | null };

/** One line of a group: `status` picks its icon and tone from the dashboard's one map of them. */
export type Entry = {
  id: string;
  title: string;
  status: string;
  reason: Reason | null;
  priority: string | null;
  milestone: string | null;
  mergedAt: string | null;
  issues: { id: string; title: string }[];
  pullRequestId: string | null;
};

const outcomeWords = ({ ticked, total }: { ticked: number; total: number }): string =>
  total === 0 ? 'Merged, no outcomes listed' : `Merged, ${exactCount(ticked)} of ${exactCount(total)} outcomes confirmed`;

function whyOf(item: LiveItem): { status: string; reason: Reason | null } {
  const said = (status: string, words: string, named: Reason['named'] = null) => ({ status, reason: { words, named } });
  switch (item.reason) {
    case 'task': return said('in_progress', 'Task:', { text: plainTitle(item.detail.title), href: hrefFor('task', item.detail.task_id) });
    case 'pull_request': return said('pr_open', 'Pull request:', { text: pullRequestTitle(item.detail.title), href: hrefFor('pull_request', item.detail.pull_request_id) });
    case 'branch': return said('in_progress', `Branch: ${item.detail.name}`);
    case 'outcomes': return said('outcomes_unmet', outcomeWords(item.detail));
    case 'decision': return said('decision_waits', 'Waits for your decision');
    case 'issue': return said('waiting', 'Waits on:', { text: plainTitle(item.detail.title), href: hrefFor('issue', item.detail.issue_id) });
    case 'review': return said('review_failed', 'Its review did not pass');
    case null: return { status: 'todo', reason: null };
  }
}

export const entryOfIssue = (item: LiveItem): Entry => ({
  id: item.issue_id,
  title: plainTitle(item.title),
  ...whyOf(item),
  priority: item.priority,
  milestone: item.milestone,
  mergedAt: null,
  issues: [{ id: item.issue_id, title: plainTitle(item.title) }],
  pullRequestId: null,
});

export const entryOfPullRequest = (item: FinishedItem): Entry => ({
  id: item.pull_request_id,
  title: pullRequestTitle(item.title),
  status: 'finished',
  reason: null,
  priority: null,
  milestone: null,
  mergedAt: item.merged_at,
  issues: item.issues.map(({ id, title }) => ({ id, title: plainTitle(title) })),
  pullRequestId: item.pull_request_id,
});

export type GroupKey = 'now' | 'blocked' | 'planned' | 'finished';
export type Group = { key: GroupKey; label: string; note: string | null; empty: string; entries: Entry[] };

/** A project's four groups, in the order the page shows them. */
export const groupsOf = (project: LiveProject, days: number): Group[] => [
  { key: 'now', label: 'Now', note: null, empty: 'No work is under way.', entries: project.now.map(entryOfIssue) },
  { key: 'blocked', label: 'Blocked', note: null, empty: 'Nothing is blocked.', entries: project.blocked.map(entryOfIssue) },
  { key: 'planned', label: 'Planned', note: 'To do first, then by priority', empty: 'Nothing is planned.', entries: project.planned.map(entryOfIssue) },
  { key: 'finished', label: 'Finished', note: `In the last ${days} days`, empty: 'Nothing was finished.', entries: project.finished.map(entryOfPullRequest) },
];

const isDecision = ({ reason }: LiveProject['blocked'][number]): boolean => reason === 'decision';

/** The counts of what a project's groups list, which a search narrows. */
function listedCounts({ blocked, planned, finished }: LiveProject): Omit<LiveProject['counts'], 'now'> {
  const needsYou = blocked.filter(isDecision).length;
  return { needs_you: needsYou, waiting: blocked.length - needsYou, planned: planned.length, finished: finished.length };
}

/** A card's counts, each a status and its words: the whole project's, or during a search what its groups list. What needs the user and what waits are left out at 0. */
export function chipsOf(project: LiveProject, isSearching: boolean): { status: string; words: string }[] {
  const counts = isSearching ? listedCounts(project) : project.counts;
  return [
    ...(counts.needs_you > 0 ? [{ status: 'decision_waits', words: `${exactCount(counts.needs_you)} ${counts.needs_you === 1 ? 'needs' : 'need'} you` }] : []),
    ...(counts.waiting > 0 ? [{ status: 'waiting', words: `${exactCount(counts.waiting)} waiting` }] : []),
    { status: 'finished', words: `${exactCount(counts.finished)} finished` },
    { status: 'todo', words: `${exactCount(counts.planned)} planned` },
  ];
}

const times = (count: number) => `${exactCount(count)} ${count === 1 ? 'time' : 'times'}`;
const AND = new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' });

/** Which projects changed together with this one, and how often, the most often first; null with none. */
export function togetherWords({ name, kind }: LiveProject, { links, days }: Pick<LiveProjects, 'links' | 'days'>): string | null {
  const others = kind === 'area' ? links.filter(({ a, b }) => a === name || b === name).sort((x, y) => y.count - x.count) : [];
  return others.length === 0 ? null : `Changed together with ${AND.format(others.map(({ a, b, count }) => `${a === name ? b : a} ${times(count)}`))} in ${days} days`;
}

/** The blocked work that waits for the user's decision, each project with its own. */
export const decisionsOf = (projects: readonly LiveProject[]): { project: LiveProject; entries: Entry[] }[] =>
  projects.flatMap((project) => {
    const entries = project.blocked.filter(isDecision).map(entryOfIssue);
    return entries.length === 0 ? [] : [{ project, entries }];
  });

/** How many issues wait for the user's decision, one of two projects counted once. */
export const needsYouCount = (projects: readonly LiveProject[]): number => new Set(decisionsOf(projects).flatMap(({ entries }) => entries.map(({ id }) => id))).size;

/** The name of the project's conversation, null when it is the project's own. */
export const conversationName = ({ name, conversation }: Pick<LiveProject, 'name' | 'conversation'>): string | null => {
  const words = conversation === null ? null : sessionWords(conversation);
  return words === name ? null : words;
};

const OUTCOMES_HEADING = /^##[ \t]+Required outcomes\b/im;
const GOAL_HEADING = /^\s*#{1,6}[ \t]+Goal[ \t]*$/im;

/** An issue's goal: its body up to its required outcomes, without a heading that only says Goal; empty when it has none. */
export function goalOf(body: string): string {
  const goal = body.slice(0, OUTCOMES_HEADING.exec(body)?.index ?? body.length).trim();
  const heading = GOAL_HEADING.exec(goal);
  return heading?.index === 0 ? goal.slice(heading[0].length).trim() : goal;
}
