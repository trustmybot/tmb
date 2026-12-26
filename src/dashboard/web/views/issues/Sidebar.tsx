import { type IssueDetail, type IssueOptions, useIssueChoices } from '../../api/index.ts';
import { actorText, authorName, Avatar, Badge, chosenRepo, ENTITY_LINK, hrefFor, listValues, repoRead, useAccountRead, useRepoFilter } from '../../shared/index.ts';
import { Label } from '../../ui/index.ts';
import { ChoiceField } from './ChoiceField.tsx';
import { Development } from './Development.tsx';
import { capitalized, PRIORITIES } from './issueColumns.tsx';
import { milestoneName } from './NewIssue.tsx';
import { Relationships } from './Relationships.tsx';
import { IssueMessages } from './IssueMessages.tsx';
import { MirroredFrom, SyncStatus } from './remote.tsx';
import { None, Section } from './Section.tsx';
import { WriteError } from './WriteError.tsx';

const asChoice = (name: string) => ({ value: name, name });
const PRIORITY_CHOICES = PRIORITIES.map((value) => ({ value, name: capitalized(value) }));

function Person({ name, shown = name }: { name: string; shown?: string }) {
  return (
    <span className="flex items-center gap-2 text-fg">
      <Avatar author={name} size="small" />
      <span className="min-w-0 break-words">{shown}</span>
    </span>
  );
}

/** People and roles by name, each with its mark. */
function Names({ names }: { names: string[] }) {
  return (
    <ul className="space-y-1.5">
      {names.map((name) => (
        <li key={name}>
          <Person name={name} shown={authorName(name)} />
        </li>
      ))}
    </ul>
  );
}

export function Sidebar({ detail, onRefused }: { detail: IssueDetail; onRefused: (error: Error) => void }) {
  const { issue, comments } = detail;
  const { repos, ready } = useRepoFilter();
  const repo = chosenRepo(detail.repo, repos);
  const { data: options, error: optionsError } = useAccountRead<IssueOptions>(repoRead('issues/new', repo), { enabled: ready });
  const made = useIssueChoices(issue, onRefused);
  const choice = { issue, changedOnRemote: detail.changed_on_remote, made, pending: detail.pending };
  const milestones = issue['remote_url'] ? options?.milestones.filter((m) => m.on_remote) : options?.milestones;
  const closing = new Set(detail.task_groups.flatMap((group) => (group.closes_issue && group.pull_request ? [group.pull_request.id] : [])));
  const participants = [...new Set([issue, ...comments].map((row) => String(row['author'] ?? '')).filter((name) => name !== ''))];
  return (
    <aside aria-label="Issue details" className="min-w-0">
      {!options && <WriteError error={optionsError} />}
      <ChoiceField title="Assignees" field="assignees" {...choice} multi choices={options?.assignees.map(asChoice)}>
        {(names) => (
          <span className="block space-y-1.5">
            {names.map((name) => <Person key={name} name={name} />)}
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
      <Section title="Participants">{participants.length > 0 ? <Names names={participants} /> : <None />}</Section>
      <Section title="Sync">
        <span className="flex flex-col gap-1 text-fg">
          <SyncStatus row={issue} />
          <MirroredFrom row={issue} />
        </span>
      </Section>
      <Section title="Recorded By">
        <span className="text-fg">{actorText(issue['created_by'])}</span>
      </Section>
      <Section title="Id">
        <code className="font-mono break-all text-fg">{String(issue['id'])}</code>
      </Section>
    </aside>
  );
}
