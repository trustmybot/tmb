// What the issue sidebar offers for an issue, for several selected issues at once: only what the repo of every one of them has.
import type { IssueOptions, Row } from '../../api/index.ts';
import { repoRead, showsRepoMenu, useAccountReads, useRepoFilter } from '../../shared/index.ts';
import type { Choice } from '../../ui/index.ts';
import { remoteUrl } from './remote.tsx';

export type OfferedChoice = Omit<Choice, 'look'>;

export type OfferedField = 'type' | 'labels' | 'milestone' | 'assignees';

const named = (name: string): OfferedChoice => ({ value: name, name });

const MILESTONE_STATES = ['open', 'closed', 'gone'];
const MILESTONE_HINTS: Record<string, string> = { closed: 'Closed', gone: 'Gone from the remote' };

/** The milestones a menu offers, the open ones first; each says why it is not open under its name. */
export function milestoneChoices(milestones: IssueOptions['milestones']): OfferedChoice[] {
  const byState = [...milestones].sort((a, b) => MILESTONE_STATES.indexOf(a.state) - MILESTONE_STATES.indexOf(b.state));
  return byState.map(({ title, state }) => {
    const hint = MILESTONE_HINTS[state] ?? '';
    return { value: title, name: title, hint, ...(hint && { inLine: `${title} (${hint.toLowerCase()})` }) };
  });
}

function offeredBy(options: IssueOptions, field: OfferedField, onRemoteOnly: boolean): OfferedChoice[] {
  if (field === 'type') return options.types.map(named);
  if (field === 'assignees') return options.assignees.map(named);
  if (field === 'labels') return options.label_groups.flatMap((group) => group.labels.map(({ name, description }) => ({ value: name, name, hint: description })));
  return milestoneChoices(options.milestones.filter((milestone) => !onRemoteOnly || milestone.on_remote));
}

/** The choices every repo offers, in the first one's order; `onRemoteOnly` keeps the milestones a mirrored issue takes. */
export function choicesOfAll(repos: readonly IssueOptions[], field: OfferedField, onRemoteOnly: boolean): OfferedChoice[] {
  const [first = [], ...others] = repos.map((options) => offeredBy(options, field, onRemoteOnly));
  return first.filter(({ value }) => others.every((choices) => choices.some((choice) => choice.value === value)));
}

/** The choices of `field` for the `issues`, undefined until they are read, or why they could not be. With every repo shown, each row names its own. */
export function useRepoChoices(field: OfferedField, issues: readonly Row[]): { choices: OfferedChoice[] | undefined; problem: string | undefined } {
  const { repos, chosen, ready } = useRepoFilter();
  const isAcrossRepos = chosen === null && showsRepoMenu(repos);
  const held = isAcrossRepos ? repos.filter((repo) => issues.some((issue) => issue['repo'] === repo)) : [chosen];
  const reads = useAccountReads<IssueOptions>(ready ? held.map((repo) => repoRead('issues/new', repo)) : []);
  const options = reads.flatMap(({ data }) => data ?? []);
  const isRead = ready && options.length === reads.length;
  return {
    choices: isRead ? choicesOfAll(options, field, issues.some((issue) => remoteUrl(issue) !== null)) : undefined,
    problem: reads.find(({ data, error }) => data === undefined && error !== null)?.error?.message,
  };
}
