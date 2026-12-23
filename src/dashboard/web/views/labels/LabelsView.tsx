import { useState } from 'react';
import { type ProjectLabels, useLabelsSave } from '../../api/index.ts';
import { BackToIssues, Loading, useRepoRead } from '../../shared/index.ts';
import { Flash } from '../../ui/index.ts';
import { carriedChanges, type Draft, duplicateOf, groupNames, isChanged, listOf, nameOf, refusedEntry, restored, startDraft, withEntry, withNewEntry, withoutEntry } from './draft.ts';
import { FollowedList, LabelGroup, type RowActions, UngroupedLabels } from './LabelGroup.tsx';
import { SaveBar } from './SaveBar.tsx';

/** Why the last save was not made, and the entry it names, null when it names none. */
interface Refusal {
  message: string;
  entry: string | null;
}

interface Editing {
  /** Null while nothing is edited: the page then shows the list as it is read. */
  draft: Draft | null;
  /** The entries shown as fields. */
  open: readonly string[];
  refusal: Refusal | null;
  confirming: boolean;
  saved: boolean;
}

const IDLE: Editing = { draft: null, open: [], refusal: null, confirming: false, saved: false };

export function LabelsView() {
  const q = useRepoRead<ProjectLabels>('labels');
  // Held above Loading, which shows only the error while a refetch fails: the draft outlives it.
  const [editing, setEditing] = useState(IDLE);
  return (
    <div className="space-y-4">
      <BackToIssues />
      <h2 className="text-xl font-normal text-fg">Labels</h2>
      <Loading q={q}>{(data) => <LabelsPage data={data} editing={editing} setEditing={setEditing} />}</Loading>
    </div>
  );
}

function LabelsPage({ data, editing, setEditing }: { data: ProjectLabels; editing: Editing; setEditing: (next: Editing) => void }) {
  const save = useLabelsSave();
  const draft = editing.draft ?? startDraft(data.list);
  const { open, refusal } = editing;
  const edit = (next: Draft, nextOpen: readonly string[] = open) =>
    setEditing({ ...IDLE, draft: isChanged(next) || nextOpen.length > 0 ? next : null, open: nextOpen });
  const closing = (id: string) => open.filter((other) => other !== id);
  const refuse = (message: string, entry: string | null) =>
    setEditing({ ...IDLE, draft, open: entry === null || open.includes(entry) || draft.entries.find((e) => e.id === entry)?.removed ? open : [...open, entry], refusal: { message, entry } });

  const send = () =>
    save.mutate(
      { list: listOf(draft), read: draft.read },
      {
        onSuccess: () => setEditing({ ...IDLE, saved: true }),
        onError: (error) => refuse(error.message, refusedEntry(draft, error.message)?.id ?? null),
      },
    );
  const carried = carriedChanges(draft, data);
  const requestSave = () => {
    const duplicate = duplicateOf(draft);
    if (duplicate !== null) refuse(`Two labels are named ${nameOf(duplicate)}: give this one another name.`, duplicate.id);
    else if (carried.length > 0) setEditing({ ...editing, refusal: null, confirming: true });
    else send();
  };

  const actions: RowActions = {
    change: (id, change) => edit(withEntry(draft, id, change)),
    open: (id) => edit(draft, [...open, id]),
    close: (id) => edit(draft, closing(id)),
    remove: (id) => edit(withoutEntry(draft, id), closing(id)),
    restore: (entry) => edit(restored(draft, entry), closing(entry.id)),
    add: (group) => {
      const id = `new ${crypto.randomUUID()}`;
      edit(withNewEntry(draft, id, group), [...open, id]);
    },
  };

  const own = data.own_repos ?? [];
  const theirs = own.length === 0 ? '' : `${own.join(', ')} ${own.length === 1 ? 'has its own list' : 'have their own lists'}: choose a repo to see one.`;
  if (data.remote === 'each') {
    return (
      <p className="max-w-prose text-sm text-fg-muted">
        Each repo follows its own remote. Choose a repo to see its list in force. {theirs}
      </p>
    );
  }
  if (data.remote !== undefined || data.of_repo !== undefined) {
    const whose = data.of_repo === undefined ? 'This list follows the remote' : data.remote === undefined ? `This is ${data.of_repo}'s own list, written in config.toml for that repo` : `${data.of_repo}'s list follows the remote`;
    return (
      <>
        <p className="max-w-prose text-sm text-fg-muted">
          {whose}, so it is read only here.
          {data.remote === 'unread' && " It was not read from the remote yet, so tmb's default list is in force."} {theirs}
        </p>
        {data.problem !== null && <Flash variant="warning">The list breaks a rule, so tmb's default list is in force: {data.problem}</Flash>}
        <FollowedList data={data} />
      </>
    );
  }

  return (
    <>
      <p className="max-w-prose text-sm text-fg-muted">
        {data.default ? "This is tmb's default list. Saving a change here gives the project its own list." : "This is the project's own list, not tmb's default."} {theirs === '' ? 'It is one list for every repo, and a change' : `${theirs} A change`} here changes nothing on GitHub.
      </p>
      {data.problem !== null && (
        <Flash variant="warning">
          The project's own list breaks a rule, so tmb's default list is in force, and saving here replaces the project's own: {data.problem}
        </Flash>
      )}
      {groupNames(draft.read).map((group) => (
        <LabelGroup key={group} group={group} draft={draft} data={data} open={open} refusal={refusal} busy={save.isPending} actions={actions} />
      ))}
      <UngroupedLabels labels={draft.read.other ?? {}} openIssuesBy={data.open_issues} />
      <SaveBar
        changed={isChanged(draft)}
        saved={editing.saved}
        busy={save.isPending}
        refusal={refusal?.entry === null ? refusal.message : null}
        confirming={editing.confirming ? carried : null}
        onSave={requestSave}
        onConfirm={send}
        onKeepEditing={() => setEditing({ ...editing, confirming: false })}
        onDiscard={() => setEditing(IDLE)}
      />
    </>
  );
}
