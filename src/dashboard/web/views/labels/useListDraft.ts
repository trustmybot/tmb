// The state of an edit of a list saved whole, the labels or the types: the draft, the rows open as
// fields, and a save that is refused, waits for the user's yes, or was made.
import type { LabelList, ProjectLabels } from '../../api/index.ts';
import { useUnsavedWork } from '../../shared/index.ts';
import { type CarriedChange, carriedChanges, changeText, type Draft, duplicateOf, isChanged, nameOf, refusedEntry, restored, startDraft, withEntry, withNewEntry, withNewLabel, withoutEntry } from './draft.ts';
import type { RowActions } from './LabelGroup.tsx';
import type { SaveBarProps } from './SaveBar.tsx';

/** Why the last save was not made, and the entry it names, null when it names none. */
interface Refusal {
  message: string;
  entry: string | null;
}

export interface Editing {
  /** Null while nothing is edited: the page then shows the list as it is read. */
  draft: Draft | null;
  /** The entries shown as fields. */
  open: readonly string[];
  refusal: Refusal | null;
  confirming: boolean;
  saved: boolean;
}

export const IDLE: Editing = { draft: null, open: [], refusal: null, confirming: false, saved: false };

interface ListDraftOptions {
  /** What the list is of, such as label. */
  noun: string;
  list: LabelList;
  /** What an edit starts from, where that is not the list. */
  start?: LabelList;
  data: Pick<ProjectLabels, 'graph_areas' | 'open_issues'>;
  editing: Editing;
  setEditing: (next: Editing) => void;
  busy: boolean;
  send: (draft: Draft, answer: { onSuccess: () => void; onError: (error: Error) => void }) => void;
}

interface ListDraft {
  draft: Draft;
  open: readonly string[];
  refusal: Refusal | null;
  actions: RowActions;
  saveBar: SaveBarProps;
}

const newId = () => `new ${crypto.randomUUID()}`;

export function useListDraft({ noun, list, start, data, editing, setEditing, busy, send }: ListDraftOptions): ListDraft {
  const draft = editing.draft ?? startDraft(list, start);
  const { open, refusal } = editing;
  useUnsavedWork(editing.draft !== null);
  const edit = (next: Draft, nextOpen: readonly string[] = open) =>
    setEditing({ ...IDLE, draft: isChanged(next) || nextOpen.length > 0 ? next : null, open: nextOpen });
  const closing = (id: string) => open.filter((other) => other !== id);
  const refuse = (message: string, entry: string | null) =>
    setEditing({ ...IDLE, draft, open: entry === null || open.includes(entry) || draft.entries.find((e) => e.id === entry)?.removed ? open : [...open, entry], refusal: { message, entry } });

  const save = () =>
    send(draft, {
      onSuccess: () => setEditing({ ...IDLE, saved: true }),
      onError: (error) => refuse(error.message, refusedEntry(draft, error.message)?.id ?? null),
    });
  const carried: CarriedChange[] = carriedChanges(draft, data);
  const requestSave = () => {
    const duplicate = duplicateOf(draft);
    if (duplicate !== null) refuse(`Two ${noun}s are named ${nameOf(duplicate)}: give this one another name.`, duplicate.id);
    else if (carried.length > 0) setEditing({ ...editing, refusal: null, confirming: true });
    else save();
  };

  const actions: RowActions = {
    change: (id, change) => edit(withEntry(draft, id, change)),
    open: (id) => edit(draft, [...open, id]),
    close: (id) => edit(draft, closing(id)),
    remove: (id) => edit(withoutEntry(draft, id), closing(id)),
    restore: (entry) => edit(restored(draft, entry), closing(entry.id)),
    add: (group) => {
      const id = newId();
      edit(withNewEntry(draft, id, group), [...open, id]);
    },
    addNamed: (name, description) => edit(withNewLabel(draft, newId(), name, description)),
  };

  return {
    draft,
    open,
    refusal,
    actions,
    saveBar: {
      setting: `${noun}s`,
      changed: isChanged(draft),
      saved: editing.saved,
      busy,
      refusal: refusal?.entry === null ? refusal.message : null,
      confirming: editing.confirming ? { lines: carried.map(changeText), note: `No issue is rewritten: each keeps the ${noun} it has.` } : null,
      onSave: requestSave,
      onConfirm: save,
      onKeepEditing: () => setEditing({ ...editing, confirming: false }),
      onDiscard: () => setEditing(IDLE),
    },
  };
}
