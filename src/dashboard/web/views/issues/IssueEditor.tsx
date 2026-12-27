import { useState } from 'react';
import { changedSinceShown, type IssueWrite, keptIn, useIssueWrite, type IssueDetail, type Row } from '../../api/index.ts';
import { FIELD } from '../../shared/index.ts';
import { Button, Flash } from '../../ui/index.ts';
import { fieldName } from './changeWords.ts';
import { WriteError } from './WriteError.tsx';

const EDITED = ['title', 'body', 'milestone'] as const;

/** What the form opens on: the issue as read, and the same with the user's own edits that wait in place of what they are to replace. */
function openedOn({ issue, pending }: IssueDetail) {
  const waiting = pending.filter(({ field, value }) => value !== undefined && EDITED.some((edited) => edited === field));
  return { over: issue, opened: { ...issue, ...Object.fromEntries(waiting.map(({ field, value }) => [field, value])) } as Row, waiting: waiting.map(({ field }) => field) };
}

const namesOf = (fields: readonly string[]) => fields.map((field) => fieldName(field).toLowerCase()).join(', ');

interface IssueEditorProps {
  id: string;
  detail: IssueDetail;
  /** An answer in the conflict dialog is sending this form's save again. */
  isAnswering: boolean;
  onRefused: (error: Error, write: IssueWrite) => void;
  onDone: () => void;
}

export function IssueEditor({ id, detail, isAnswering, onRefused, onDone }: IssueEditorProps) {
  const [{ over, opened, waiting }] = useState(() => openedOn(detail));
  const title0 = String(opened['title'] ?? '');
  const body0 = String(opened['body'] ?? '');
  const milestone0 = String(opened['milestone'] ?? '');
  const [title, setTitle] = useState(title0);
  const [body, setBody] = useState(body0);
  const [milestone, setMilestone] = useState(milestone0);
  const write = useIssueWrite(id, 'edit', onRefused);
  // The form closes once its save is made, and would take with it what was typed meanwhile.
  const isSaving = write.isPending || isAnswering;

  const save = () => {
    if (isSaving) return;
    const change: Row = {};
    if (title !== title0) change['title'] = title;
    if (body !== body0) Object.assign(change, { body, base: { body: body0 } });
    if (milestone !== milestone0) change['milestone'] = milestone;
    if (Object.keys(change).length === 0) return onDone();
    // A kept edit waits on the issue, so the form has nothing left to hold; any other refusal leaves it as typed.
    write.mutate({ over, opened, change }, { onSuccess: onDone, onError: (error) => keptIn(error).length > 0 && onDone() });
  };

  const changed = changedSinceShown(['title', 'milestone'], { over, opened }, detail);
  const isBodyChanged = changedSinceShown(['body'], { over, opened }, { issue: detail.issue, pending: [] }).length > 0;
  return (
    <form
      className="space-y-3 border-b border-(--borderColor-default) pb-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {waiting.length > 0 && <p data-opened-on-waiting="" className="text-sm text-fg-muted">This form opened on your own edits that GitHub has not taken yet ({namesOf(waiting)}).</p>}
      {isBodyChanged && (
        <div role="status">
          <Flash>The body changed elsewhere since you started editing. When you save, your edit is merged with that change, and nothing you typed is lost.</Flash>
        </div>
      )}
      {changed.length > 0 && (
        <div role="status">
          <Flash variant="warning">This issue changed since you started editing ({changed.join(', ')}). Cancel and reopen the editor to see it; a change you make to it here is not saved.</Flash>
        </div>
      )}
      <label className="block space-y-1 text-sm font-semibold">
        <span>Title</span>
        <input className={FIELD} readOnly={isSaving} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm font-semibold">
        <span>Body</span>
        <textarea data-edit-body="" className={`${FIELD} h-40 font-mono`} readOnly={isSaving} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm font-semibold md:w-1/3">
        <span>Milestone</span>
        <input className={FIELD} readOnly={isSaving} list="tmb-milestones" value={milestone} onChange={(e) => setMilestone(e.target.value)} />
        <datalist id="tmb-milestones">
          {detail.milestones.map((m) => <option key={m} value={m} />)}
        </datalist>
      </label>
      {!isSaving && <WriteError error={write.error} />}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" size="small" disabled={isSaving}>Save</Button>
        <Button size="small" onClick={onDone}>Cancel</Button>
        {isSaving && <span role="status" className="text-sm text-fg-muted">Saving…</span>}
      </div>
    </form>
  );
}
