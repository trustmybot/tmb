import { PlusIcon } from '@primer/octicons-react';
import { useState } from 'react';
import { FIELD } from '../../shared/index.ts';
import { Button, Flash } from '../../ui/index.ts';
import { newLabelProblem } from './draft.ts';

export const NEW_LABEL = 'New label';

const BLANK = { name: '', description: '' };

/** Adds a label by its whole name to the draft: into the group before its slash, new or not, or into no group. */
export function NewLabel({ busy, add }: { busy: boolean; add: (name: string, description: string) => void }) {
  const [typed, setTyped] = useState<typeof BLANK | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => {
    setTyped(null);
    setProblem(null);
  };
  if (typed === null) {
    return (
      <div>
        <Button leadingVisual={PlusIcon} disabled={busy} onClick={() => setTyped(BLANK)}>
          {NEW_LABEL}
        </Button>
      </div>
    );
  }
  return (
    <form
      aria-label={NEW_LABEL}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        const found = newLabelProblem(typed.name, typed.description);
        setProblem(found);
        if (found !== null) return;
        add(typed.name.trim(), typed.description.trim());
        close();
      }}
    >
      <label className="block space-y-1">
        <span className="block text-sm font-semibold text-fg">Name</span>
        <input className={FIELD} aria-label="Name of the new label" autoFocus disabled={busy} value={typed.name} onChange={(e) => setTyped({ ...typed, name: e.target.value })} />
        <span className="block text-xs text-fg-muted">A name with a slash, such as theme/speed, goes into the group before the slash, which is made when it is new. A name without one is a label with no group.</span>
      </label>
      <label className="block space-y-1">
        <span className="block text-sm font-semibold text-fg">Description</span>
        <input className={FIELD} aria-label="Description of the new label" disabled={busy} value={typed.description} onChange={(e) => setTyped({ ...typed, description: e.target.value })} />
      </label>
      {problem !== null && <Flash variant="danger">{problem}</Flash>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="small" disabled={busy}>
          Add
        </Button>
        <Button size="small" disabled={busy} onClick={close}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
