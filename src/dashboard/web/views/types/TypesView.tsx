import { useState } from 'react';
import { PlusIcon } from '@primer/octicons-react';
import { type LabelList, type ProjectTypes, useTypesSave } from '../../api/index.ts';
import { BackButton, inRepo, Loading, useChosenRepo, useRepoRead } from '../../shared/index.ts';
import { Box, BoxHeader, BoxRow, Button } from '../../ui/index.ts';
import { type Editing, EntryRows, IDLE, IN_USE_SOURCE, InUseHeader, listOf, NO_GROUP, ownListsText, readOnlyReason, ReadOnlyRows, ResetToDefaults, SaveBar, useListDraft } from '../labels/index.ts';

/** The types as the shared draft holds a list: one group, with no name in front of its entries. */
const asGroup = (types: ProjectTypes['list']): LabelList => ({ groups: { [NO_GROUP]: { labels: types } } });
/** Each name as its own meaning, as a remote's type with no description is read. */
const named = (names: readonly string[]): ProjectTypes['list'] => Object.fromEntries(names.map((name) => [name, name]));
const typesOf = (list: LabelList): ProjectTypes['list'] => list.groups[NO_GROUP]!.labels;

const NO_OWN_LIST = 'The project has not saved its own list, so an issue takes any type.';

export function TypesView() {
  const q = useRepoRead<ProjectTypes>('types');
  // Held above Loading, which shows only the error while a refetch fails: the draft outlives it.
  const [editing, setEditing] = useState(IDLE);
  return (
    <div className="space-y-4">
      <BackButton page="issues" />
      <h2 className="text-xl font-normal text-fg">Types</h2>
      <Loading q={q}>{(data) => <TypesPage data={data} editing={editing} setEditing={setEditing} />}</Loading>
    </div>
  );
}

function TypesPage({ data, editing, setEditing }: { data: ProjectTypes; editing: Editing; setEditing: (next: Editing) => void }) {
  const save = useTypesSave();
  const chosen = useChosenRepo();
  const { saveBar, ...rows } = useListDraft({
    noun: 'type',
    list: asGroup(data.list),
    start: data.unset ? asGroup(named(data.in_use)) : undefined,
    data: { graph_areas: [], open_issues: data.open_issues },
    editing,
    setEditing,
    busy: save.isPending,
    send: (draft, answer) => save.mutate({ list: typesOf(listOf(draft)), read: typesOf(draft.read) }, answer),
  });

  const counts = { by: data.issues, filter: 'type' } as const;
  const inUse = data.unset && Object.keys(data.issues).length > 0;
  // The list is every repo's, so an edit starts from the types of all; until then the chosen repo's are shown.
  const draft = data.unset && editing.draft === null ? { ...rows.draft, entries: rows.draft.entries.filter((entry) => entry.value in data.issues) } : rows.draft;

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
          {data.remote === 'unread' && ' No types were read from the remote, so an issue takes any type.'} {theirs}
        </p>
        {!data.unset && (
          <Box>
            <TypesHeader />
            <ReadOnlyRows entries={data.list} counts={counts} />
            {Object.keys(data.list).length === 0 && <NoTypes />}
          </Box>
        )}
        {inUse && (
          <Box>
            <BoxHeader>
              <InUseHeader text={IN_USE_SOURCE} />
            </BoxHeader>
            <ReadOnlyRows entries={named(Object.keys(data.issues))} counts={counts} />
          </Box>
        )}
      </>
    );
  }

  return (
    <>
      <p className="max-w-prose text-sm text-fg-muted">
        {data.unset ? 'Saving a change here gives the project its own list, which starts with the types in use.' : "This is the project's own list."}{' '}
        {theirs === '' ? 'It is one list for every repo, and a change' : `${theirs} A change`} here changes nothing on GitHub.
      </p>
      <Box>
        <BoxHeader className="flex flex-wrap items-center justify-between gap-2">
          {inUse ? <InUseHeader text={`${IN_USE_SOURCE} ${NO_OWN_LIST}`} /> : <TypesTitle />}
          <Button size="small" leadingVisual={PlusIcon} disabled={save.isPending} onClick={() => rows.actions.add(NO_GROUP)}>
            Add a type
          </Button>
        </BoxHeader>
        <EntryRows {...rows} draft={draft} group={NO_GROUP} counts={counts} noun="type" busy={save.isPending} />
        {draft.entries.length === 0 && <NoTypes text={data.unset ? `${inRepo('No issue has a type', chosen)}. ${NO_OWN_LIST}` : undefined} />}
      </Box>
      <SaveBar {...saveBar} />
      <ResetToDefaults
        noun="type"
        names={Object.keys(data.list)}
        isDefault={data.unset}
        hasDefaults={false}
        after="tmb has no list of types by default, so an issue takes any type again."
        unsaved={saveBar.changed}
        busy={save.isPending}
        reset={(answer) => save.mutate({ list: null, read: data.list }, answer)}
        onReset={() => setEditing(IDLE)}
      />
    </>
  );
}

const TypesHeader = () => (
  <BoxHeader>
    <TypesTitle />
  </BoxHeader>
);

const TypesTitle = () => (
  <div>
    <h3 className="text-base font-semibold text-fg">Issue types</h3>
    <p className="text-xs text-fg-muted">An issue has at most one of these.</p>
  </div>
);

const NoTypes = ({ text = 'No types in this list.' }: { text?: string }) => (
  <BoxRow>
    <p className="text-sm text-fg-muted">{text}</p>
  </BoxRow>
);
