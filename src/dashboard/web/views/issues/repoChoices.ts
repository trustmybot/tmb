// What the issue sidebar offers for an issue, for several selected issues at once: only what the repo of every one of them has.
import type { IssueOptions, Row } from '../../api/index.ts';
import { useApis } from '../../api/index.ts';
import { repoRead, showsRepoMenu, useAccountReads, useRepoFilter } from '../../shared/index.ts';
import { milestoneName } from './NewIssue.tsx';
import { remoteUrl } from './remote.tsx';

export interface OfferedChoice {
  value: string;
  name: string;
  hint?: string;
}

export type OfferedField = 'type' | 'labels' | 'milestone' | 'assignees';

const named = (name: string): OfferedChoice => ({ value: name, name });

function offeredBy(options: IssueOptions, field: OfferedField, onRemoteOnly: boolean): OfferedChoice[] {
  if (field === 'type') return options.types.map(named);
  if (field === 'assignees') return options.assignees.map(named);
  if (field === 'labels') return options.label_groups.flatMap((group) => group.labels.map(({ name, description }) => ({ value: name, name, hint: description })));
  return options.milestones.filter((milestone) => !onRemoteOnly || milestone.on_remote).map((milestone) => ({ value: milestone.title, name: milestoneName(milestone) }));
}

/** The choices every repo offers, in the first one's order; `onRemoteOnly` keeps the milestones a mirrored issue takes. */
export function choicesOfAll(repos: readonly IssueOptions[], field: OfferedField, onRemoteOnly: boolean): OfferedChoice[] {
  const [first = [], ...others] = repos.map((options) => offeredBy(options, field, onRemoteOnly));
  return first.filter(({ value }) => others.every((choices) => choices.some((choice) => choice.value === value)));
}

/** The choices of `field` for the `issues`, undefined until they are read, or why they could not be. A row does not name its repo, so with every repo shown each repo's own list tells which issues are its. */
export function useRepoChoices(field: OfferedField, issues: readonly Row[]): { choices: OfferedChoice[] | undefined; problem: string | undefined } {
  const { repos, chosen, ready } = useRepoFilter();
  const isAcrossRepos = chosen === null && showsRepoMenu(repos);
  const lists = useApis<Row[]>(isAcrossRepos ? repos.map((repo) => repoRead('issues', repo)) : []);
  const isPlaced = ready && lists.every(({ data }) => data !== undefined);
  const ids = new Set(issues.map((issue) => issue['id']));
  const held = isAcrossRepos ? repos.filter((_, at) => lists[at]?.data?.some((row) => ids.has(row['id']))) : [chosen];
  const reads = useAccountReads<IssueOptions>(isPlaced ? held.map((repo) => repoRead('issues/new', repo)) : []);
  const options = reads.flatMap(({ data }) => data ?? []);
  const isRead = isPlaced && options.length === reads.length;
  return {
    choices: isRead ? choicesOfAll(options, field, issues.some((issue) => remoteUrl(issue) !== null)) : undefined,
    problem: [...lists, ...reads].find(({ data, error }) => data === undefined && error !== null)?.error?.message,
  };
}
