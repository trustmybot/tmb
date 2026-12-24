import { useEffect, useId, useRef, useState } from 'react';
import { HistoryIcon } from '@primer/octicons-react';
import { Button, Flash } from '../../ui/index.ts';

interface ResetToDefaultsProps {
  /** What the list is of, such as label. */
  noun: string;
  /** The names in the project's own list, or null when it breaks a rule and so cannot be read. */
  names: readonly string[] | null;
  isDefault: boolean;
  /** Whether tmb has a default list of this kind. */
  hasDefaults: boolean;
  /** What is in force once the project's own list is gone. */
  after: string;
  unsaved: boolean;
  busy: boolean;
  reset: (answer: { onSuccess: () => void; onError: (error: Error) => void }) => void;
  onReset: () => void;
}

type Step = { at: 'idle' | 'asking' | 'done' } | { at: 'refused'; message: string };

export function ResetToDefaults({ noun, names, isDefault, hasDefaults, after, unsaved, busy, reset, onReset }: ResetToDefaultsProps) {
  const [step, setStep] = useState<Step>({ at: 'idle' });
  const reasonId = useId();
  const unset = hasDefaults ? `The project already uses tmb's defaults for its ${noun}s.` : 'The project has no list of its own.';
  const reason = isDefault ? unset : unsaved ? 'Save or discard your changes first.' : null;
  const remove = () =>
    reset({
      onSuccess: () => {
        setStep({ at: 'done' });
        onReset();
      },
      onError: (error) => setStep({ at: 'refused', message: error.message }),
    });
  return (
    <div className="space-y-3">
      {step.at === 'refused' && <Flash variant="danger">{step.message}</Flash>}
      {step.at === 'asking' && reason === null ? (
        <Confirm label={hasDefaults ? "Confirm going back to tmb's defaults" : "Confirm removing the project's list"} noun={noun} names={names} after={after} busy={busy} onConfirm={remove} onCancel={() => setStep({ at: 'idle' })} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button data-tour="reset-defaults" leadingVisual={HistoryIcon} disabled={busy || reason !== null} aria-describedby={reason === null ? undefined : reasonId} onClick={() => setStep({ at: 'asking' })}>
            {hasDefaults ? "Back to tmb's defaults" : "Remove the project's list"}
          </Button>
          {reason !== null && (
            <span id={reasonId} className="text-sm text-fg-muted">
              {reason}
            </span>
          )}
        </div>
      )}
      <p role="status" className={step.at === 'done' && isDefault ? 'text-sm text-fg' : 'sr-only'}>
        {step.at === 'done' && isDefault && `The project's own list of ${noun}s was removed. ${after}`}
      </p>
    </div>
  );
}

function Confirm({ label, noun, names, after, busy, onConfirm, onCancel }: { label: string; noun: string; names: readonly string[] | null; after: string; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => region.current?.focus(), []);
  return (
    <div ref={region} tabIndex={-1} role="group" aria-label={label} className="rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)">
      <Flash variant="warning">
        <div className="space-y-3">
          <p className="wrap-anywhere">
            {names === null
              ? `This removes the project's own list of ${noun}s, the one that breaks a rule, from its settings.`
              : `This removes the project's own list of ${names.length} ${noun}${names.length === 1 ? '' : 's'} from its settings${names.length === 0 ? '.' : `: ${names.join(', ')}.`}`}
          </p>
          <p>
            Then {after} No issue is rewritten: each keeps the {noun} it has.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" disabled={busy} onClick={onConfirm}>
              Remove the project's own list
            </Button>
            <Button disabled={busy} onClick={onCancel}>
              Keep the list
            </Button>
          </div>
        </div>
      </Flash>
    </div>
  );
}
