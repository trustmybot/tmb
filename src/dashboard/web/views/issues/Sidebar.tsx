import { type IssueDetail, type IssueOptions, type RanOn, type Row, useIssueChoices } from '../../api/index.ts';
import { type Author, AuthorLine, authorOf, Avatar, Badge, billedWords, chosenRepo, ENTITY_LINK, hrefFor, isPlanner, listValues, PlannerFact, recorderOf, repoRead, useAccountRead, useRepoFilter } from '../../shared/index.ts';
import { Label } from '../../ui/index.ts';
import { ChoiceField } from './ChoiceField.tsx';
import { Development } from './Development.tsx';
import { capitalized, PRIORITIES } from './issueWords.ts';
import { milestoneName } from './NewIssue.tsx';
import { Projects } from './Projects.tsx';
import { Relationships } from './Relationships.tsx';
import { IssueMessages } from './IssueMessages.tsx';
import { MirroredFrom, SyncStatus } from './remote.tsx';
import { None, Section } from './Section.tsx';
import { WriteError } from './WriteError.tsx';

const asChoice = (name: string) => ({ value: name, name });
const PRIORITY_CHOICES = PRIORITIES.map((value) => ({ value, name: capitalized(value) }));

const Assignee = ({ name }: { name: string }) => (
  <span className="flex items-center gap-2 text-fg">
    <Avatar author={name} size="small" />
    <span className="min-w-0 break-words">{name}</span>
  </span>
);

/** What an agent ran on, as far as its chip shows it. */
const ranOnKey = (ranOn: RanOn | null) => ranOn && [ranOn.maker, billedWords(ranOn)];

/** What tells one participant from another: a planner by its session, or by its app when none is named, a subagent by its role and what it ran on, anyone else by name. */
const participantKey = (author: Author): string => JSON.stringify([author.name, author.agent && (isPlanner(author) ? (author.agent.session ?? author.agent.host) : ranOnKey(author.agent.ranOn))]);

/** Everyone who wrote on the issue, each once, in the order they first did. */
const participantsOf = (rows: readonly Row[]): Map<string, Author> => {
  const found = new Map<string, Author>();
  for (const author of rows.map(authorOf)) {
    if (author !== null && !found.has(participantKey(author))) found.set(participantKey(author), author);
  }
  return found;
};

export function Sidebar({ detail, onRefused }: { detail: IssueDetail; onRefused: (error: Error) => void }) {
  const { issue, comments } = detail;
  const { repos, ready } = useRepoFilter();
  const repo = chosenRepo(detail.repo, repos);
  const { data: options, error: optionsError } = useAccountRead<IssueOptions>(repoRead('issues/new', repo), { enabled: ready });
  const made = useIssueChoices(issue, onRefused);
  const choice = { issue, changedOnRemote: detail.changed_on_remote, made, pending: detail.pending };
  const milestones = issue['remote_url'] ? options?.milestones.filter((m) => m.on_remote) : options?.milestones;
  const closing = new Set(detail.task_groups.flatMap((group) => (group.closes_issue && group.pull_request ? [group.pull_request.id] : [])));
  const participants = participantsOf([issue, ...comments]);
  const recorder = recorderOf(issue);
  return (
    <aside aria-label="Issue details" className="min-w-0">
      {!options && <WriteError error={optionsError} />}
      <ChoiceField title="Assignees" field="assignees" {...choice} multi choices={options?.assignees.map(asChoice)}>
        {(names) => (
          <span className="block space-y-1.5">
            {names.map((name) => <Assignee key={name} name={name} />)}
          </span>
        )}
      </ChoiceField>
      <ChoiceField title="Labels" field="labels" {...choice} multi choices={options?.label_groups.flatMap((group) => group.labels.map((l) => ({ ...asChoice(l.name), hint: l.description })))}>
        {(labels) => (
          <span className="flex flex-wrap gap-1">
            {labels.map((label) => <Label key={label}>{label}</Label>)}
          </span>
        )}
      </ChoiceField>
      <ChoiceField title="Type" field="type" {...choice} choices={options?.types.map(asChoice)} />
      <ChoiceField title="Priority" field="priority" {...choice} choices={PRIORITY_CHOICES} />
      <ChoiceField title="Milestone" field="milestone" {...choice} choices={milestones?.map((m) => ({ value: m.title, name: milestoneName(m) }))} />
      <Projects projects={detail.projects} />
      {detail.intent && (
        <Section title="Intent">
          <span className="flex items-start gap-2">
            <a href={hrefFor('issue', detail.intent.id)} className={`${ENTITY_LINK} min-w-0 flex-1 break-words text-fg`}>
              {detail.intent.title}
            </a>
            <Badge value={detail.intent.state} />
          </span>
        </Section>
      )}
      <Relationships issue={issue} repo={repo} relationships={detail.relationships} />
      <Development pullRequests={detail.pull_requests} closing={closing} branches={listValues('linked_branches')(issue)} />
      <IssueMessages issueId={String(issue['id'])} />
      <Section title="Planner">
        <PlannerFact row={issue} />
      </Section>
      <Section title="Participants">
        {participants.size === 0 ? (
          <None />
        ) : (
          <ul className="space-y-1.5 text-fg">
            {[...participants].map(([key, author]) => (
              <li key={key} className="flex">
                <AuthorLine author={author} />
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Sync">
        <span className="flex flex-col gap-1 text-fg">
          <SyncStatus row={issue} />
          <MirroredFrom row={issue} />
        </span>
      </Section>
      <Section title="Recorded By">
        <span className="text-fg">{recorder === null ? '—' : <AuthorLine author={recorder} inText />}</span>
      </Section>
      <Section title="Id">
        <code className="font-mono break-all text-fg">{String(issue['id'])}</code>
      </Section>
    </aside>
  );
}
