import { useState, type ReactNode } from 'react';
import { useApi, useIssueWrite, type IssueOptions, type Row } from '../../api/index.ts';
import { FIELD, repoRead } from '../../shared/index.ts';
import { Button, type Choice, ChoiceMenu } from '../../ui/index.ts';
import { ChangedOnGitHub } from './remote.tsx';
import { None, Section } from './Section.tsx';
import { WriteError } from './WriteError.tsx';

type Field = 'assignees' | 'labels' | 'type' | 'priority' | 'milestone';

export interface EditableFieldProps {
  title: string;
  field: Field;
  issue: Row;
  /** The repo whose values the menu offers; null in a project of one repo. */
  repo: string | null;
  /** The project's values, from what the New issue form offers. */
  choicesOf: (options: IssueOptions) => Choice[];
  /** Several values can be chosen; else one, or none. */
  multi?: boolean;
  /** The caption of a box that takes a name the menu does not have. */
  typedName?: string;
  /** The fields changed on the issue's remote and not here, as the engine refuses them. */
  changedOnRemote: readonly string[];
  /** The values as the sidebar shows them; called only when there are some. */
  children: (values: string[]) => ReactNode;
}

export function valuesOf(issue: Row, field: Field): string[] {
  const value = issue[field];
  if (Array.isArray(value)) return value.map(String);
  return value === null || value === undefined || value === '' ? [] : [String(value)];
}

const same = (a: readonly string[], b: readonly string[]) => JSON.stringify(a) === JSON.stringify(b);

function FieldEditor({ title, field, issue, repo, choicesOf, multi = false, typedName, onDone }: Omit<EditableFieldProps, 'children' | 'changedOnRemote'> & { onDone: () => void }) {
  const [base] = useState(issue);
  const before = valuesOf(base, field);
  const [chosen, setChosen] = useState(before);
  const [typed, setTyped] = useState('');
  const options = useApi<IssueOptions>(repoRead('issues/new', repo));
  const write = useIssueWrite(String(issue['id']), 'edit');

  const name = typed.trim();
  const wanted = name === '' || chosen.includes(name) ? chosen : [...chosen, name];
  const addTyped = () => {
    setChosen(wanted);
    setTyped('');
  };
  const save = () => {
    if (same(wanted, before)) return onDone();
    // A change to another field leaves this choice good; one to this field since the edit began is
    // sent as the older page's, so it is refused as stale and never overwritten unseen.
    const read = same(valuesOf(issue, field), before) ? issue : base;
    write.mutate({ updated_at: read['updated_at'], [field]: multi ? wanted : (wanted[0] ?? '') }, { onSuccess: onDone });
  };

  const offered = options.data ? choicesOf(options.data) : [];
  // A value the project no longer offers can still be seen and taken off.
  const held = [...new Set([...before, ...chosen])].filter((value) => !offered.some((o) => o.value === value)).map((value) => ({ value, name: value }));
  return (
    <Section
      title={title}
      aside={
        <span className="flex gap-1">
          <Button size="small" variant="primary" aria-label={`Save ${title.toLowerCase()}`} disabled={!options.data || write.isPending} onClick={save}>
            Save
          </Button>
          <Button size="small" variant="invisible" aria-label={`Cancel editing ${title.toLowerCase()}`} onClick={onDone}>
            Cancel
          </Button>
        </span>
      }
    >
      <div className="space-y-2">
        <WriteError error={write.error ?? options.error} />
        {options.data ? (
          <>
            {typedName && (
              <input
                className={FIELD}
                aria-label={typedName}
                placeholder={`${typedName}, then Enter`}
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  addTyped();
                }}
              />
            )}
            <ChoiceMenu label={title} none="None" multi={multi} defaultOpen options={[...offered, ...held]} chosen={chosen} onChange={setChosen} />
          </>
        ) : (
          options.isFetching && <p className="text-fg-muted">Loading…</p>
        )}
      </div>
    </Section>
  );
}

/** A sidebar section whose value the Human can change; a refused change says why here and keeps what was chosen. */
export function EditableField({ children, changedOnRemote, ...props }: EditableFieldProps) {
  const [editing, setEditing] = useState<boolean>();
  const here = !changedOnRemote.includes(props.field);
  if (editing && here) return <FieldEditor {...props} onDone={() => setEditing(false)} />;
  const values = valuesOf(props.issue, props.field);
  return (
    <Section
      title={props.title}
      aside={here && (
        // Focus comes back here once an edit is done, not on the page's first showing.
        <Button size="small" variant="invisible" aria-label={`Edit ${props.title.toLowerCase()}`} autoFocus={editing === false} onClick={() => setEditing(true)}>
          Edit
        </Button>
      )}
    >
      {values.length > 0 ? children(values) : <None />}
      {!here && <ChangedOnGitHub row={props.issue} />}
    </Section>
  );
}
