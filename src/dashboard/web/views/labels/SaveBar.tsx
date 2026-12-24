import { useEffect, useRef } from 'react';
import { Button, Flash } from '../../ui/index.ts';
import { type CarriedChange, changeText } from './draft.ts';

export interface SaveBarProps {
  /** What the list is of, such as label. */
  noun: string;
  changed: boolean;
  saved: boolean;
  busy: boolean;
  /** Why the save was not made, when the reason names no entry on the page. */
  refusal: string | null;
  /** The names open issues carry that wait for the Human's yes, or null while nothing waits. */
  confirming: readonly CarriedChange[] | null;
  onSave: () => void;
  onConfirm: () => void;
  onKeepEditing: () => void;
  onDiscard: () => void;
}

/** Held above the dock while there is something to say, so a change to any row of a long page keeps Save in view. */
const BAR = 'sticky bottom-(--tmb-dock-clearance) z-10 flex max-h-[60dvh] flex-col gap-3 overflow-y-auto rounded-card border border-(--tmb-line-strong) bg-(--tmb-popover) p-3 shadow-(--tmb-hl)';

/** On the bar while it holds an edit not yet saved, for what closes around it to ask first. */
export const UNSAVED_MARK = 'data-unsaved';

export function SaveBar({ noun, changed, saved, busy, refusal, confirming, onSave, onConfirm, onKeepEditing, onDiscard }: SaveBarProps) {
  return (
    <div {...(changed ? { [UNSAVED_MARK]: '' } : {})} className={changed || saved || refusal !== null ? BAR : undefined}>
      {refusal !== null && <Flash variant="danger">{refusal}</Flash>}
      {confirming !== null ? (
        <Confirm noun={noun} changes={confirming} busy={busy} onConfirm={onConfirm} onKeepEditing={onKeepEditing} />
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
      <p role="status" className={saved ? 'text-sm text-fg' : 'sr-only'}>
        {saved && `Saved to the project's ${noun}s setting.`}
      </p>
    </div>
  );
}

function Confirm({ noun, changes, busy, onConfirm, onKeepEditing }: { noun: string; changes: readonly CarriedChange[]; busy: boolean; onConfirm: () => void; onKeepEditing: () => void }) {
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
          <p>No issue is rewritten: each keeps the {noun} it has.</p>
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
