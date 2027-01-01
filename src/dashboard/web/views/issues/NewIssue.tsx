import { useState, type ReactNode } from 'react';
import { useIssueCreate, type IssueOptions } from '../../api/index.ts';
import { FIELD, hrefFor, repoRead, showsRepoMenu, Subhead, useAccountRead, useRepoFilter, useUnsavedWork } from '../../shared/index.ts';
import { Button, type Choice, ChoiceMenu, Flash } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { CAPTION, FormFields, Required } from './FormFields.tsx';
import { capitalized, PRIORITIES } from './issueWords.ts';
import { type Answers, createRequest, type Draft, saveBlocker, triageNotice } from './draft.ts';
import { milestoneChoices } from './repoChoices.ts';
import { WriteError } from './WriteError.tsx';

/** The menu entry that asks for a value the project does not have yet. */
const NEW = '~new';
const PRIORITY_SEGMENTS = [{ value: '', label: 'None' }, ...PRIORITIES.map((value) => ({ value: value as string, label: capitalized(value) }))];

export function Labelled({ caption, required = false, children }: { caption: string; required?: boolean; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1">
      <span className={CAPTION}>
        {caption}
        {required && <Required />}
      </span>
      {children}
    </div>
  );
}

interface Named {
  value: string;
  /** Typed as a new value, not picked from the ones the project has. */
  typed: boolean;
}

const NOTHING: Named = { value: '', typed: false };

/** The value to send: a typed one without the spaces around it, a picked one exactly as the project has it. */
const spelled = ({ value, typed }: Named) => (typed ? value.trim() : value);

/** One of the values the project has, or a new one typed in its place. */
function PickOrName({ caption, none, options, value, onChange, children }: { caption: string; none: string; options: readonly Choice[]; value: Named; onChange: (value: Named) => void; children?: ReactNode }) {
  const naming = `New ${caption.toLowerCase()}`;
  return (
    <Labelled caption={caption}>
      <ChoiceMenu
        label={caption}
        none={none}
        options={[...options, { value: NEW, name: `${naming}…` }]}
        chosen={value.typed ? [NEW] : value.value ? [value.value] : []}
        onChange={([picked]) => onChange(picked === NEW ? { value: '', typed: true } : { value: picked ?? '', typed: false })}
      />
      {value.typed && <input className={FIELD} aria-label={naming} placeholder={naming} autoFocus value={value.value} onChange={(e) => onChange({ value: e.target.value, typed: true })} />}
      {children}
    </Labelled>
  );
}

/** What saving does with a milestone title typed in: the engine makes a milestone its repo does not have. */
function MilestoneNote({ milestone, options }: { milestone: Named; options: IssueOptions }) {
  const title = spelled(milestone);
  const held = options.milestones.some((m) => m.title === title);
  return (
    <p role="status" className="text-xs text-fg-muted">
      {milestone.typed && title !== '' && (held ? `Uses the milestone ${title}, which the repo already has` : `Saving creates the milestone ${title}`)}
    </p>
  );
}

export function NewIssue({ onCancel }: { onCancel: () => void }) {
  const filter = useRepoFilter();
  const severalRepos = showsRepoMenu(filter.repos);
  const [repo, setRepo] = useState(filter.chosen);
  const q = useAccountRead<IssueOptions>(repoRead('issues/new', repo), { enabled: filter.ready && (!severalRepos || repo !== null) });
  const options = q.data;
  const forms = options?.forms.filter((form) => form.error === undefined) ?? [];
  // Undefined until the user picks: the repo's first form is then the one shown.
  const [formFile, setFormFile] = useState<string | null>();
  const form = (formFile === undefined ? forms[0] : forms.find((f) => f.file === formFile)) ?? null;
  // Null until the user types: the form's title prefix is then the one shown.
  const [typedTitle, setTypedTitle] = useState<string | null>(null);
  const [body, setBody] = useState('');
  // Kept per repo and form, so going to another form and back loses nothing.
  const [answers, setAnswers] = useState<Record<string, Answers>>({});
  const [type, setType] = useState(NOTHING);
  const [milestone, setMilestone] = useState(NOTHING);
  const [priority, setPriority] = useState('');
  const [labels, setLabels] = useState<string[]>([]);
  const create = useIssueCreate();
  const isAnswered = Object.values(answers).some((form) => Object.values(form).some((answer) => answer.length > 0));
  const isChosen = repo !== filter.chosen || formFile !== undefined || priority !== '' || labels.length > 0 || spelled(type) !== '' || spelled(milestone) !== '';
  useUnsavedWork(isChosen || isAnswered || body !== '');

  const answersKey = `${repo ?? ''}/${form?.file ?? ''}`;
  const draft: Draft = {
    repo,
    form,
    title: typedTitle ?? form?.title ?? '',
    body,
    answers: answers[answersKey] ?? {},
    type: spelled(type),
    priority,
    labels,
    milestone: spelled(milestone),
  };
  const blocker = saveBlocker(draft, severalRepos);
  const triage = options && triageNotice(draft, options);

  const chooseRepo = (next: string | null) => {
    if (next === repo) return;
    setRepo(next);
    setFormFile(undefined);
    // Another repo has its own types, labels and milestones; what was typed is kept.
    if (!type.typed) setType(NOTHING);
    if (!milestone.typed) setMilestone(NOTHING);
    setLabels([]);
  };

  return (
    <form
      aria-label="New issue"
      className="tmb-card space-y-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (blocker === null && options && !create.isPending) create.mutate(createRequest(draft), { onSuccess: (issue) => (window.location.hash = hrefFor('issue', issue['id'])) });
      }}
    >
      <Subhead>New issue</Subhead>
      <div className="grid gap-4 md:grid-cols-2">
        {severalRepos && (
          <Labelled caption="Repo" required>
            <ChoiceMenu label="Repo" none="No repo chosen" options={filter.repos.map((name) => ({ value: name, name }))} chosen={repo === null ? [] : [repo]} onChange={([next]) => chooseRepo(next ?? null)} />
          </Labelled>
        )}
        {forms.length > 0 && (
          <Labelled caption="Issue form">
            <ChoiceMenu
              label="Issue form"
              none="No form, a title and body"
              options={forms.map((f) => ({ value: f.file, name: f.name ?? f.file, hint: f.description ?? undefined }))}
              chosen={form === null ? [] : [form.file]}
              onChange={([file]) => setFormFile(file ?? null)}
            />
          </Labelled>
        )}
      </div>
      <label className="block space-y-1">
        <span className={CAPTION}>
          Title
          <Required />
        </span>
        <input className={FIELD} autoFocus value={draft.title} onChange={(e) => setTypedTitle(e.target.value)} />
      </label>
      {options && (form === null ? (
        <label className="block space-y-1">
          <span className={CAPTION}>Body</span>
          <textarea className={`${FIELD} h-40 font-mono`} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
      ) : (
        <FormFields key={answersKey} form={form} answers={draft.answers} onAnswer={(id, answer) => setAnswers((all) => ({ ...all, [answersKey]: { ...all[answersKey], [id]: answer } }))} />
      ))}
      {options ? (
        <>
          {options.forms_problem && <Flash variant="warning">The repo's issue forms could not be read, so this issue has a title and body: {options.forms_problem}</Flash>}
          {options.forms.filter((f) => f.error !== undefined).map((f) => (
            <Flash key={f.file} variant="warning">
              The issue form {f.file} cannot be used: {f.error}
            </Flash>
          ))}
          <div className="grid gap-4 border-t border-(--tmb-line) pt-4 md:grid-cols-2">
            <PickOrName
              caption="Type"
              none={form?.type ? `${form.type}, from the form` : 'No type'}
              options={options.types.map((name) => ({ value: name, name }))}
              value={type}
              onChange={setType}
            />
            <Labelled caption="Priority">
              <div className="-m-1 overflow-x-auto p-1">
                <SegmentedControl label="Priority" segments={PRIORITY_SEGMENTS} value={priority} onChange={setPriority} />
              </div>
            </Labelled>
            <Labelled caption="Labels">
              <ChoiceMenu
                label="Labels"
                none="No labels"
                multi
                options={options.label_groups.flatMap((group) => group.labels.map((label) => ({ value: label.name, name: label.name, hint: label.description })))}
                chosen={labels}
                onChange={setLabels}
              />
            </Labelled>
            <PickOrName caption="Milestone" none="No milestone" options={milestoneChoices(options.milestones)} value={milestone} onChange={setMilestone}>
              <MilestoneNote milestone={milestone} options={options} />
            </PickOrName>
          </div>
        </>
      ) : (
        <>
          {q.fetchStatus === 'fetching' && <p className="text-sm text-fg-muted">Loading…</p>}
          <WriteError error={q.error} />
        </>
      )}
      <div role="status">{triage && <Flash>{triage}</Flash>}</div>
      <WriteError error={create.error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={blocker !== null || !options || create.isPending}>
          Create issue
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
        {blocker && <span className="text-sm text-fg-muted">{blocker}</span>}
      </div>
    </form>
  );
}
