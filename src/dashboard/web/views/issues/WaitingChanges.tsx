// The person's edits of the issue that GitHub has not taken: what each asks for, whether it waits for GitHub or for them, why and since when.
import { useState } from 'react';
import { type IssueDetail, type PendingChange, useIssueWrite } from '../../api/index.ts';
import { Button, Flash, RelativeTime } from '../../ui/index.ts';
import { fieldName, valueWords } from './changeWords.ts';
import { type Asked, askedOf } from './conflicts.ts';
import { SyncStatusLook } from './remote.tsx';
import { WriteError } from './WriteError.tsx';

const statusOf = ({ state }: PendingChange) => (state === 'conflict' ? 'conflict' : 'pending');

/** Beside the control an edit was made with: the edit is kept and not made. */
export function KeptEdit({ change }: { change: PendingChange }) {
  return (
    <p data-kept-edit={change.field} className="mt-2 text-xs wrap-anywhere text-fg-muted">
      <SyncStatusLook status={statusOf(change)} /> {change.state === 'conflict' ? 'GitHub holds another value than yours' : 'Waiting for GitHub'}: {valueWords(change.field, change.value)}
    </p>
  );
}

function WaitingChange({ change, busy, onChoose, onTakeBack }: { change: PendingChange; busy: boolean; onChoose: (asked: Asked) => void; onTakeBack: () => void }) {
  const { field, value, why, askedAt, inDoubt } = change;
  const asked = askedOf(change);
  return (
    <li data-waiting-change={field} className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-(--tmb-line) px-4 py-3 text-sm last:border-b-0">
      <div className="min-w-0 flex-1 basis-60 space-y-1">
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-semibold">{fieldName(field)}</span>
          <SyncStatusLook status={statusOf(change)} />
          <span className="text-xs text-fg-muted">
            since <RelativeTime value={askedAt} />
          </span>
        </p>
        <div tabIndex={field === 'body' ? 0 : undefined} className="max-h-24 overflow-y-auto wrap-anywhere whitespace-pre-wrap">
          {valueWords(field, value)}
        </div>
        <p className="text-xs wrap-anywhere text-fg-muted">{why ?? (change.state === 'conflict' ? 'GitHub holds another value than yours' : 'GitHub has not taken it yet')}</p>
        {inDoubt && <p className="text-xs">GitHub may already hold it</p>}
      </div>
      {asked ? (
        <Button size="small" onClick={() => onChoose(asked)} aria-label={`Choose: ${fieldName(field)}`}>
          Choose
        </Button>
      ) : (
        <Button size="small" disabled={busy} onClick={onTakeBack} aria-label={`Take back: ${fieldName(field)}`}>
          Take back
        </Button>
      )}
    </li>
  );
}

export function WaitingChanges({ id, detail, onChoose }: { id: string; detail: IssueDetail; onChoose: (asked: Asked) => void }) {
  const write = useIssueWrite(id, 'edit');
  const { pending } = detail;
  // What the server says of a change taken back in doubt, which GitHub may hold, outlasts the change itself.
  const [dropped, setDropped] = useState<string | null>(null);
  const takeBack = (change: PendingChange) => {
    setDropped(null);
    write.mutate({ over: detail.issue, change: { take_remote: [change.field] }, answers: [change] }, { onSuccess: (said) => change.inDoubt && setDropped(String(said['dropped'])) });
  };
  if (pending.length === 0 && dropped === null) return null;
  return (
    <section aria-label="Waiting for GitHub" data-waiting="" className="tmb-card mb-4 overflow-hidden">
      <h3 className="border-b border-(--tmb-line) px-4 py-2 text-sm font-semibold">Waiting for GitHub</h3>
      {pending.length > 0 && (
        <ul>
          {pending.map((change) => (
            <WaitingChange key={change.id} change={change} busy={write.isPending} onChoose={onChoose} onTakeBack={() => takeBack(change)} />
          ))}
        </ul>
      )}
      <WriteError error={write.error} />
      {dropped !== null && (
        <div role="status">
          <Flash>{dropped}</Flash>
        </div>
      )}
    </section>
  );
}
