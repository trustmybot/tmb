import { useState } from 'react';
import { changedElsewhere, keptIn, useIssueWrite, type IssueDetail, type Row } from '../../api/index.ts';
import { FIELD } from '../../shared/index.ts';
import { Button, Flash } from '../../ui/index.ts';
import { WriteError } from './WriteError.tsx';

export function IssueEditor({ id, detail, onRefused, onDone }: { id: string; detail: IssueDetail; onRefused: (error: Error) => void; onDone: () => void }) {
  const [base] = useState(() => detail.issue);
  const title0 = String(base['title'] ?? '');
  const body0 = String(base['body'] ?? '');
  const milestone0 = String(base['milestone'] ?? '');
  const [title, setTitle] = useState(title0);
  const [body, setBody] = useState(body0);
  const [milestone, setMilestone] = useState(milestone0);
  const write = useIssueWrite(id, 'edit', onRefused);

  const save = () => {
    const change: Row = {};
    if (title !== title0) change['title'] = title;
    if (body !== body0) change['body'] = body;
    if (milestone !== milestone0) change['milestone'] = milestone;
    if (Object.keys(change).length === 0) return onDone();
    // A kept edit waits on the issue, so the form has nothing left to hold; any other refusal leaves it as typed.
    write.mutate({ over: base, change }, { onSuccess: onDone, onError: (error) => keptIn(error).length > 0 && onDone() });
  };

  const changed = changedElsewhere(['title', 'body', 'milestone'], base, detail.issue);
  return (
    <form
      className="space-y-3 border-b border-(--borderColor-default) pb-4"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {changed.length > 0 && (
        <div role="status">
          <Flash variant="warning">This issue changed since you started editing ({changed.join(', ')}). Cancel and reopen the editor to see it; a change you make to it here is not saved.</Flash>
        </div>
      )}
      <label className="block space-y-1 text-sm font-semibold">
        <span>Title</span>
        <input className={FIELD} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm font-semibold">
        <span>Body</span>
        <textarea className={`${FIELD} h-40 font-mono`} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <label className="block space-y-1 text-sm font-semibold md:w-1/3">
        <span>Milestone</span>
        <input className={FIELD} list="tmb-milestones" value={milestone} onChange={(e) => setMilestone(e.target.value)} />
        <datalist id="tmb-milestones">
          {detail.milestones.map((m) => <option key={m} value={m} />)}
        </datalist>
      </label>
      <WriteError error={write.error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="small" disabled={write.isPending}>Save</Button>
        <Button size="small" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
