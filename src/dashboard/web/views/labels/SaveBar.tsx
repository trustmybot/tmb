import { useEffect, useRef } from 'react';
import { Button, Flash } from '../../ui/index.ts';
import { type CarriedChange, changeText } from './draft.ts';

interface Props {
  changed: boolean;
  saved: boolean;
  busy: boolean;
  /** Why the save was not made, when the reason names no label on the page. */
  refusal: string | null;
  /** The labels open issues carry that wait for the Human's yes, or null while nothing waits. */
  confirming: readonly CarriedChange[] | null;
  onSave: () => void;
  onConfirm: () => void;
  onKeepEditing: () => void;
  onDiscard: () => void;
}

export function SaveBar({ changed, saved, busy, refusal, confirming, onSave, onConfirm, onKeepEditing, onDiscard }: Props) {
  return (
    <div className="space-y-3">
      {refusal !== null && <Flash variant="danger">{refusal}</Flash>}
      {confirming !== null ? (
        <Confirm changes={confirming} busy={busy} onConfirm={onConfirm} onKeepEditing={onKeepEditing} />
      ) : (
        changed && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={busy} onClick={onSave}>
              Save
            </Button>
            <Button disabled={busy} onClick={onDiscard}>
              Discard
            </Button>
            <span className="text-sm text-fg-muted">You have unsaved changes.</span>
          </div>
        )
      )}
      <p role="status" className="text-sm text-fg-muted">
        {saved && "Saved to the project's labels setting."}
      </p>
    </div>
  );
}

function Confirm({ changes, busy, onConfirm, onKeepEditing }: { changes: readonly CarriedChange[]; busy: boolean; onConfirm: () => void; onKeepEditing: () => void }) {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => region.current?.focus(), []);
  return (
    <div ref={region} tabIndex={-1} role="group" aria-label="Confirm the save" className="rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)">
      <Flash variant="warning">
        <div className="space-y-3">
          <ul className="space-y-1">
            {changes.map((change) => (
              <li key={change.name} className="wrap-anywhere">
                {changeText(change)}
              </li>
            ))}
          </ul>
          <p>No issue is rewritten: each keeps the label it has.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={onConfirm}>
              Save anyway
            </Button>
            <Button disabled={busy} onClick={onKeepEditing}>
              Keep editing
            </Button>
          </div>
        </div>
      </Flash>
    </div>
  );
}
