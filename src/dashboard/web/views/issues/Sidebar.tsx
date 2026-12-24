import { type IssueDetail, type IssueOptions, useApi, useIssueWrite } from '../../api/index.ts';
import { actorText, Avatar, Badge, chosenRepo, ENTITY_LINK, hrefFor, repoRead, useRepoFilter } from '../../shared/index.ts';
import { Label } from '../../ui/index.ts';
import { ChoiceField } from './ChoiceField.tsx';
import { Development } from './Development.tsx';
import { EditableField } from './EditableField.tsx';
import { capitalized, PRIORITIES } from './issueColumns.tsx';
import { milestoneName } from './NewIssue.tsx';
import { Relationships } from './Relationships.tsx';
import { MirroredFrom } from './remote.tsx';
import { None, Section } from './Section.tsx';
import { WriteError } from './WriteError.tsx';

const asChoice = (name: string) => ({ value: name, name });
const PRIORITY_CHOICES = PRIORITIES.map((value) => ({ value, name: capitalized(value) }));

/** People and roles by name, each with its mark. */
function Names({ names }: { names: string[] }) {
  return (
    <ul className="space-y-1.5 text-fg">
      {names.map((name) => (
        <li key={name} className="flex items-center gap-2">
          <Avatar author={name} size="small" />
          <span className="min-w-0 break-words">{name}</span>
        </li>
      ))}
    </ul>
  );
}

export function Sidebar({ detail }: { detail: IssueDetail }) {
  const { issue, comments, tasks } = detail;
  const { repos, ready } = useRepoFilter();
  const repo = chosenRepo(detail.repo, repos);
  const { data: options, error: optionsError } = useApi<IssueOptions>(repoRead('issues/new', repo), { enabled: ready });
  const write = useIssueWrite(String(issue['id']), 'edit');
  const choice = { issue, changedOnRemote: detail.changed_on_remote, write };
  const participants = [...new Set([issue, ...comments].map((row) => String(row['author'] ?? '')).filter((name) => name !== ''))];
  return (
    <aside aria-label="Issue details" className="min-w-0">
      {!options && <WriteError error={optionsError} />}
      <EditableField title="Assignees" field="assignees" issue={issue} repo={repo} changedOnRemote={detail.changed_on_remote} multi typedName="Add a name" choicesOf={(o) => o.assignees.map(asChoice)}>
        {(names) => <Names names={names} />}
      </EditableField>
      <ChoiceField title="Labels" field="labels" {...choice} multi choices={options?.label_groups.flatMap((group) => group.labels.map((l) => ({ ...asChoice(l.name), hint: l.description })))}>
        {(labels) => (
          <span className="flex flex-wrap gap-1">
            {labels.map((label) => <Label key={label}>{label}</Label>)}
          </span>
        )}
      </ChoiceField>
      <ChoiceField title="Type" field="type" {...choice} choices={options?.types.map(asChoice)} />
      <ChoiceField title="Priority" field="priority" {...choice} choices={PRIORITY_CHOICES} />
      <ChoiceField title="Milestone" field="milestone" {...choice} choices={options?.milestones.map((m) => ({ value: m.title, name: milestoneName(m) }))} />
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
      <Development tasks={tasks} pullRequests={detail.pull_requests} />
      <Section title="Participants">{participants.length > 0 ? <Names names={participants} /> : <None />}</Section>
      {issue['remote_url'] ? (
        <Section title="Remote">
          <span className="text-fg">
            <MirroredFrom row={issue} />
          </span>
        </Section>
      ) : null}
      <Section title="Recorded By">
        <span className="text-fg">{actorText(issue['created_by'])}</span>
      </Section>
      <Section title="Id">
        <code className="font-mono break-all text-fg">{String(issue['id'])}</code>
      </Section>
    </aside>
  );
}
