import { useId, useState } from 'react';
import { type ProjectSync, type SyncPush, useApi, useSyncSave } from '../../api/index.ts';
import { Loading } from '../../shared/index.ts';
import { Box, BoxHeader, BoxRow, Flash } from '../../ui/index.ts';
import { SaveBar } from '../labels/index.ts';
import { ALWAYS_SENT, isSameChoice, KIND_WORDS, offLine, repoLine, saveQuestion, withKind } from './choice.ts';
import { WaitingPosts } from './WaitingPosts.tsx';

interface Editing {
  /** The choice as edited and the one it started from, or null while nothing is edited. */
  draft: { push: readonly SyncPush[]; read: readonly SyncPush[] } | null;
  refusal: string | null;
  confirming: boolean;
  saved: boolean;
}

const IDLE: Editing = { draft: null, refusal: null, confirming: false, saved: false };

export function SyncView() {
  const q = useApi<ProjectSync>('sync');
  // Held above Loading, which shows only the error while a refetch fails: the draft outlives it.
  const [editing, setEditing] = useState(IDLE);
  return (
    <div className="space-y-4">
      <Loading q={q}>{(data) => <SyncPage data={data} editing={editing} setEditing={setEditing} />}</Loading>
    </div>
  );
}

function SyncPage({ data, editing, setEditing }: { data: ProjectSync; editing: Editing; setEditing: (next: Editing) => void }) {
  const save = useSyncSave();
  const { push, read } = editing.draft ?? { push: data.push, read: data.push };
  const question = saveQuestion({ push: [...read], posts: data.posts }, push);
  const off = offLine(data);

  const choose = (kind: SyncPush, on: boolean) => {
    const next = withKind(data.kinds, push, kind, on);
    setEditing({ ...IDLE, draft: isSameChoice(next, read) ? null : { push: next, read } });
  };
  const send = () =>
    save.mutate(
      { push: [...push], read: [...read] },
      { onSuccess: () => setEditing({ ...IDLE, saved: true }), onError: (error) => setEditing({ ...IDLE, draft: editing.draft, refusal: error.message }) },
    );

  return (
    <>
      {off !== null && <Flash>{off}</Flash>}
      <div className="max-w-prose space-y-2 text-sm text-fg-muted">
        <p>This is the project's own choice, for every repo that does not set its own.</p>
        <p>{ALWAYS_SENT}</p>
      </div>
      <Box>
        <BoxHeader>
          <h3 className="text-base font-semibold text-fg">What tmb sends to GitHub</h3>
        </BoxHeader>
        {data.kinds.map((kind) => (
          <KindChoice key={kind} kind={kind} checked={push.includes(kind)} busy={save.isPending} onChange={(on) => choose(kind, on)} />
        ))}
      </Box>
      {data.own_repos.length > 0 && (
        <div className="space-y-1 text-sm text-fg-muted">
          <p>These repos have their own choice, changed in config.toml:</p>
          <ul className="list-disc space-y-1 pl-5">
            {data.own_repos.map((own) => (
              <li key={own.repo} className="wrap-anywhere">
                {repoLine(own)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <SaveBar
        setting="sync"
        changed={editing.draft !== null}
        saved={editing.saved}
        busy={save.isPending}
        refusal={editing.refusal}
        confirming={editing.confirming ? question : null}
        onSave={() => (question === null ? send() : setEditing({ ...editing, refusal: null, confirming: true }))}
        onConfirm={send}
        onKeepEditing={() => setEditing({ ...editing, confirming: false })}
        onDiscard={() => setEditing(IDLE)}
      />
      <WaitingPosts push={data.push} posts={data.posts} />
    </>
  );
}

function KindChoice({ kind, checked, busy, onChange }: { kind: SyncPush; checked: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  const about = useId();
  const { name, sends } = KIND_WORDS[kind];
  return (
    <BoxRow>
      <label className="flex items-start gap-2 text-sm text-fg">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-(--tmb-teal)" aria-label={name} aria-describedby={about} checked={checked} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span>
          <span className="font-medium">{name}</span>
          <span id={about} className="block text-xs text-fg-muted">
            {sends}
          </span>
        </span>
      </label>
    </BoxRow>
  );
}
