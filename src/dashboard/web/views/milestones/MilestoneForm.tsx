import { type ReactNode, useState } from 'react';
import { isStale, type Milestone, useMilestoneCreate, useMilestoneWrite } from '../../api/index.ts';
import { FIELD, showsRepoMenu, Subhead, useRepoFilter } from '../../shared/index.ts';
import { Button, ChoiceMenu, Flash } from '../../ui/index.ts';
import { CAPTION, Labelled, Required, WriteError } from '../issues/index.ts';

interface Draft {
  title: string;
  /** A day as YYYY-MM-DD, "" for none. */
  due_on: string;
  description: string;
}

const EMPTY: Draft = { title: '', due_on: '', description: '' };
const FIELD_WORDS: Readonly<Record<keyof Draft, string>> = { title: 'title', due_on: 'due date', description: 'description' };
const LAST_DAY = '9999-12-31';

const draftOf = ({ title, due_on, description }: Milestone): Draft => ({ title, due_on: due_on ?? '', description });
const differing = (a: Draft, b: Draft) => (Object.keys(FIELD_WORDS) as (keyof Draft)[]).filter((field) => a[field] !== b[field]);

interface FormProps {
  name: string;
  className?: string;
  draft: Draft;
  onChange: (change: Partial<Draft>) => void;
  /** Why the form cannot be saved yet, or null. */
  blocker: string | null;
  error: Error | null;
  busy: boolean;
  saveLabel: string;
  onSave: () => void;
  onCancel: () => void;
  /** What stands above the fields. */
  children?: ReactNode;
}

function MilestoneForm({ name, className = '', draft, onChange, blocker, error, busy, saveLabel, onSave, onCancel, children }: FormProps) {
  return (
    <form
      aria-label={name}
      className={`space-y-4 ${className}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (blocker === null && !busy) onSave();
      }}
    >
      {children}
      <div className="@container">
        <div className="grid gap-4 @md:grid-cols-[minmax(0,1fr)_14rem]">
          <label className="block space-y-1">
            <span className={CAPTION}>
              Title
              <Required />
            </span>
            <input className={FIELD} autoFocus value={draft.title} onChange={(e) => onChange({ title: e.target.value })} />
          </label>
          <label className="block space-y-1">
            <span className={CAPTION}>Due date (optional)</span>
            <input type="date" max={LAST_DAY} className={FIELD} value={draft.due_on} onChange={(e) => onChange({ due_on: e.target.value })} />
          </label>
        </div>
      </div>
      <label className="block space-y-1">
        <span className={CAPTION}>Description (optional)</span>
        <textarea className={`${FIELD} h-28 resize-y`} value={draft.description} onChange={(e) => onChange({ description: e.target.value })} />
      </label>
      <WriteError error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={blocker !== null || busy}>
          {saveLabel}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
        {blocker && <span className="text-sm text-fg-muted">{blocker}</span>}
      </div>
    </form>
  );
}

const titleBlocker = (draft: Draft) => (draft.title.trim() === '' ? 'Give the milestone a title to save it.' : null);

export function NewMilestone({ onCreated, onCancel }: { onCreated: (title: string) => void; onCancel: () => void }) {
  const { repos, chosen } = useRepoFilter();
  const [picked, setPicked] = useState<string | null>(null);
  const [draft, setDraft] = useState(EMPTY);
  const create = useMilestoneCreate();
  const asksRepo = showsRepoMenu(repos) && chosen === null;
  const repo = chosen ?? picked;
  const title = draft.title.trim();
  return (
    <MilestoneForm
      name="New milestone"
      className="tmb-card p-4"
      draft={draft}
      onChange={(change) => setDraft((held) => ({ ...held, ...change }))}
      blocker={asksRepo && repo === null ? 'Choose the repo to save this milestone in.' : titleBlocker(draft)}
      error={create.error}
      busy={create.isPending}
      saveLabel="Create milestone"
      onSave={() => create.mutate({ ...draft, title, ...(repo === null ? {} : { repo }) }, { onSuccess: () => onCreated(title) })}
      onCancel={onCancel}
    >
      <Subhead>New milestone</Subhead>
      {asksRepo && (
        <Labelled caption="Repo" required>
          <ChoiceMenu label="Repo" none="No repo chosen" options={repos.map((name) => ({ value: name, name }))} chosen={repo === null ? [] : [repo]} onChange={([next]) => setPicked(next ?? null)} />
        </Labelled>
      )}
    </MilestoneForm>
  );
}

/** Edits a milestone from the version read when the form opened. After a stale answer it goes on from the newer version, with what was typed kept. */
export function EditMilestone({ milestone, onDone }: { milestone: Milestone; onDone: () => void }) {
  const [base, setBase] = useState(milestone);
  const [changedElsewhere, setChangedElsewhere] = useState<readonly (keyof Draft)[]>([]);
  const [typed, setTyped] = useState<Partial<Draft>>({});
  const write = useMilestoneWrite();
  const stale = isStale(write.error);
  if (stale && milestone.updated_at !== base.updated_at) {
    setChangedElsewhere([...new Set([...changedElsewhere, ...differing(draftOf(base), draftOf(milestone))])]);
    setBase(milestone);
  }
  const held = draftOf(base);
  const draft = { ...held, ...typed };

  const save = () => {
    const wanted = { ...draft, title: draft.title.trim() };
    const changed = differing(wanted, held);
    if (changed.length === 0) return onDone();
    write.mutate({ id: base.id, updated_at: base.updated_at, action: 'edit', fields: Object.fromEntries(changed.map((field) => [field, wanted[field]])) }, { onSuccess: onDone });
  };

  return (
    <MilestoneForm
      name={`Edit ${held.title}`}
      draft={draft}
      onChange={(change) => setTyped((before) => ({ ...before, ...change }))}
      blocker={titleBlocker(draft)}
      error={stale ? null : write.error}
      busy={write.isPending}
      saveLabel="Save changes"
      onSave={save}
      onCancel={onDone}
    >
      <div role="status">
        {stale && (
          <Flash variant="warning">
            This milestone changed elsewhere{changedElsewhere.length > 0 && ` (${changedElsewhere.map((field) => FIELD_WORDS[field]).join(', ')})`}, so your edit was not saved. The form now holds the newer version, with what
            you typed kept. Save to put your edit over it, or cancel to leave it as it is.
          </Flash>
        )}
      </div>
    </MilestoneForm>
  );
}
