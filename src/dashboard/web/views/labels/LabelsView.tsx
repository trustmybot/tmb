import { useState } from 'react';
import { type ProjectLabels, useLabelsSave } from '../../api/index.ts';
import { BackButton, Loading, useRepoRead } from '../../shared/index.ts';
import { Flash } from '../../ui/index.ts';
import { draftGroups, labelNames, listOf } from './draft.ts';
import { FollowedList, LabelGroup, LabelsInUse, UngroupedEntries } from './LabelGroup.tsx';
import { NewLabel } from './NewLabel.tsx';
import { ownListsText, readOnlyReason } from './listSource.ts';
import { ResetToDefaults } from './ResetToDefaults.tsx';
import { SaveBar } from './SaveBar.tsx';
import { type Editing, IDLE, useListDraft } from './useListDraft.ts';

export function LabelsView() {
  const q = useRepoRead<ProjectLabels>('labels');
  // Held above Loading, which shows only the error while a refetch fails: the draft outlives it.
  const [editing, setEditing] = useState(IDLE);
  return (
    <div className="space-y-4">
      <BackButton page="issues" />
      <h2 className="text-xl font-normal text-fg">Labels</h2>
      <Loading q={q}>{(data) => <LabelsPage data={data} editing={editing} setEditing={setEditing} />}</Loading>
    </div>
  );
}

function LabelsPage({ data, editing, setEditing }: { data: ProjectLabels; editing: Editing; setEditing: (next: Editing) => void }) {
  const save = useLabelsSave();
  const { draft, open, refusal, actions, saveBar } = useListDraft({
    noun: 'label',
    list: data.list,
    data,
    editing,
    setEditing,
    busy: save.isPending,
    send: (next, answer) => save.mutate({ list: listOf(next), read: next.read }, answer),
  });

  const theirs = ownListsText(data);
  const readOnly = readOnlyReason(data);
  if (data.remote === 'each') {
    return (
      <p className="max-w-prose text-sm text-fg-muted">
        Each repo follows its own remote. Choose a repo to see its list in force. {theirs}
      </p>
    );
  }
  if (readOnly !== null) {
    return (
      <>
        <p className="max-w-prose text-sm text-fg-muted">
          {readOnly}
          {data.remote === 'unread' && " It was not read from the remote yet, so tmb's default list is in force."} {theirs}
        </p>
        {data.problem !== null && <Flash variant="warning">The list breaks a rule, so tmb's default list is in force: {data.problem}</Flash>}
        <FollowedList data={data} />
        <LabelsInUse data={data} />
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
      <NewLabel busy={save.isPending} add={actions.addNamed} />
      {draftGroups(draft).map((group) => (
        <LabelGroup key={group} group={group} draft={draft} data={data} open={open} refusal={refusal} busy={save.isPending} actions={actions} />
      ))}
      <UngroupedEntries draft={draft} data={data} open={open} refusal={refusal} busy={save.isPending} actions={actions} />
      <LabelsInUse data={data} />
      <SaveBar {...saveBar} />
      <ResetToDefaults
        noun="label"
        names={data.problem === null ? labelNames(data.list) : null}
        isDefault={data.default && data.problem === null}
        hasDefaults
        after="tmb's default labels are in force again. If the remote has issue lists of its own, the next session start asks again which to use, the remote's or tmb's."
        unsaved={saveBar.changed}
        busy={save.isPending}
        reset={(answer) => save.mutate({ list: null, read: data.list }, answer)}
        onReset={() => setEditing(IDLE)}
      />
    </>
  );
}
