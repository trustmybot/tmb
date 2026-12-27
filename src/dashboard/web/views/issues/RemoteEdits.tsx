// The edits somebody else made on GitHub of the user's own texts: a mark on each text, and the dialog that shows both texts and asks which
// stays. Only its two buttons send anything, each with the token of the text shown. The texts are strangers': each is drawn as text.
import { AlertIcon, PencilIcon } from '@primer/octicons-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type AnsweredRemoteEdit, type RemoteEditAnswer, type ShownRemoteEdit, type TextEditor, useRemoteEditAnswers } from '../../api/index.ts';
import { Dialog } from '../../shared/index.ts';
import { Button, Flash } from '../../ui/index.ts';
import { EditorsLine } from './EditorsLine.tsx';
import { diffLines } from './lineDiff.ts';
import { ONLY_ON_GITHUB, type Side, SideBySide, type SideWords, TextLines } from './SideBySide.tsx';

const LIST = new Intl.ListFormat('en-GB');
const SAID: SideWords = { owner: { mine: 'Your text', theirs: "GitHub's text" }, only: ONLY_ON_GITHUB };
const TARGET_NAME = { comment: 'Comment', note: 'Note', decision: 'Decision' } as const;

const textName = ({ target: { kind }, field }: ShownRemoteEdit) => (kind !== 'issue' ? TARGET_NAME[kind] : field === 'title' ? 'Title' : 'Description');

function otherEditors(editors: readonly TextEditor[]) {
  const logins = [...new Set(editors.filter(({ yours }) => !yours).map(({ login }) => login))];
  const named = logins.filter((login) => login !== null);
  const hasUnnamed = logins.includes(null);
  return { named, hasUnnamed, names: LIST.format(hasUnnamed ? [...named, 'an account it no longer names'] : named) };
}

function editedByWords(editors: readonly TextEditor[]): string {
  const { hasUnnamed, names } = otherEditors(editors);
  if (names === '') return 'Edited on GitHub by somebody it does not name';
  return hasUnnamed ? `Edited on GitHub by ${names}` : `Edited by ${names} on GitHub`;
}

function ownNewerEditWords(editors: readonly TextEditor[]): string {
  const { named, names } = otherEditors(editors);
  return `You edited GitHub's text after ${named.length === 0 ? 'somebody else' : names}. Keep mine replaces your newer edit too.`;
}

/** The engine's reason as a sentence of its own. */
const sentence = (why: string) => `${why.charAt(0).toUpperCase()}${why.slice(1)}${/[.!?]$/.test(why) ? '' : '.'}`;

function RemoteEditMark({ edit, onCompare }: { edit: ShownRemoteEdit; onCompare: () => void }) {
  const isKept = edit.state === 'kept';
  const MarkIcon = isKept ? AlertIcon : PencilIcon;
  return (
    <div data-remote-edit={edit.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold wrap-anywhere">
        <MarkIcon size={16} aria-hidden="true" className="shrink-0" />
        {isKept ? 'GitHub shows another text' : editedByWords(edit.editors)}
      </span>
      <Button size="small" aria-haspopup="dialog" aria-label={`Compare: ${textName(edit)}`} onClick={onCompare}>
        Compare
      </Button>
    </div>
  );
}

export const keepMineWords = ({ why }: ShownRemoteEdit) =>
  why === null ? "Keep mine puts your text back on GitHub in place of GitHub's version, for everyone who can see it there." : `Keep mine keeps your text in tmb alone. ${sentence(why)}`;

export const keptWords = ({ why }: ShownRemoteEdit) => (why === null ? 'You kept your text. The next sync puts it back on GitHub.' : `You kept your text, and GitHub shows another. ${sentence(why)}`);

/** Why an answer to the text of `token` did nothing. */
export function refusedWords({ why, edit }: AnsweredRemoteEdit, token: string): string {
  if (edit === undefined || edit.token === token) return sentence(why ?? 'nothing was done');
  return `GitHub's text changed again, so nothing was done. The newer text is shown here${edit.state === 'checking' ? '' : ': choose again'}.`;
}

/** Who edited the text and when, or that this is still asked, and the warning where the user's own edit is the newest. */
export function EditedBy({ edit }: { edit: ShownRemoteEdit }) {
  return (
    <>
      {edit.state === 'checking' ? <p className="text-xs text-fg-muted">GitHub is still to say who edited this text. You can answer once the next sync has asked.</p> : <EditorsLine editors={edit.editors} sure={edit.sure} />}
      {edit.note !== undefined && (
        <p data-edit-note className="flex items-start gap-1.5 font-semibold wrap-anywhere">
          <AlertIcon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
          {ownNewerEditWords(edit.editors)}
        </p>
      )}
    </>
  );
}

/** Gives the focus to the dialog around the element of the ref it returns, each time an `outcome` arrives: the button pressed was disabled meanwhile, which drops the focus. */
export function useDialogFocusOn(outcome: unknown) {
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outcome) content.current?.closest<HTMLElement>('[role=dialog]')?.focus({ preventScroll: true });
  }, [outcome]);
  return content;
}

interface RemoteEditDialogProps {
  /** The issue or the pull request whose page this is. */
  pageId: string;
  /** The edit as it was when the dialog opened. */
  opened: ShownRemoteEdit;
  /** The same edit as the page read it last; undefined once it is settled. */
  now: ShownRemoteEdit | undefined;
  onClose: () => void;
  returnFocus: (isTaken: boolean) => HTMLElement | null;
}

function RemoteEditDialog({ pageId, opened, now, onClose, returnFocus }: RemoteEditDialogProps) {
  const write = useRemoteEditAnswers(pageId);
  const [compared, setCompared] = useState(opened);
  const [refusal, setRefusal] = useState<{ words: string; isOver: boolean } | null>(null);
  const isTaken = useRef(false);
  const content = useDialogFocusOn(refusal ?? write.error);
  const keepMineId = useId();
  // A newer text never takes the place of the one being read: an answer to that one is refused with the newer.
  const edit = now?.token === compared.token ? now : compared;
  const { mine, theirs } = edit;
  const values = useMemo(() => {
    const { left, right } = diffLines(mine, theirs);
    return { mine: <TextLines side="mine" lines={left} said={SAID} />, theirs: <TextLines side="theirs" lines={right} said={SAID} /> };
  }, [mine, theirs]);

  const busy = write.isPending;
  const answer = (keep: RemoteEditAnswer['keep']) => {
    setRefusal(null);
    write.mutate([{ id: edit.id, token: edit.token, keep }], {
      onSuccess: ([settled]) => {
        if (settled === undefined || settled.result !== 'refused') {
          isTaken.current = settled?.result === 'taken';
          onClose();
          return;
        }
        const newer = settled.edit;
        if (newer !== undefined) setCompared(newer);
        setRefusal({ words: refusedWords(settled, edit.token), isOver: newer === undefined });
      },
    });
  };
  const isLocked = busy || refusal?.isOver === true || edit.state === 'checking';
  const action = (side: Side) => {
    if (side === 'theirs') {
      return (
        <Button size="small" className="self-start" data-answer="remote" disabled={isLocked} onClick={() => answer('remote')}>
          Use GitHub's version
        </Button>
      );
    }
    if (edit.state === 'kept') return null;
    return (
      <div className="space-y-1.5">
        <p id={keepMineId} data-keep-mine-words className="text-xs wrap-anywhere text-fg-muted">
          {keepMineWords(edit)}
        </p>
        <Button size="small" data-answer="mine" aria-describedby={keepMineId} disabled={isLocked} onClick={() => answer('mine')}>
          Keep mine
        </Button>
      </div>
    );
  };
  return (
    <Dialog label={`${textName(edit)}: compare the two texts`} onClose={onClose} returnFocus={() => returnFocus(isTaken.current)}>
      <div ref={content} className="space-y-3 text-sm">
        <div role="status" className="empty:hidden">
          {busy ? <span className="sr-only">Sending your answer</span> : refusal && <Flash variant="warning">{refusal.words}</Flash>}
        </div>
        {write.error && <Flash variant="danger">{write.error.message}</Flash>}
        <EditedBy edit={edit} />
        <p className="wrap-anywhere">{edit.state === 'kept' ? keptWords(edit) : 'Your text stays in force until you answer. Closing this dialog sends nothing.'}</p>
        <SideBySide owner={SAID.owner} values={values} action={action} />
      </div>
    </Dialog>
  );
}

/**
 * The marks of a page's texts, by what each is on, and the dialog its page draws once: a mark is gone as soon as its edit is settled, and
 * the dialog may still have to say so. `afterTaken` takes the focus where the mark's button is gone.
 */
export function useRemoteEdits(pageId: string, edits: readonly ShownRemoteEdit[], afterTaken: () => HTMLElement | null): { markOn: (targetId: string, field?: ShownRemoteEdit['field']) => ReactNode; dialog: ReactNode } {
  const [opened, setOpened] = useState<ShownRemoteEdit | null>(null);
  const markOn = (targetId: string, field: ShownRemoteEdit['field'] = 'body') => {
    const edit = edits.find(({ target, field: edited }) => target.id === targetId && edited === field);
    return edit === undefined ? null : <RemoteEditMark edit={edit} onCompare={() => setOpened(edit)} />;
  };
  const dialog = opened && (
    <RemoteEditDialog
      pageId={pageId}
      opened={opened}
      now={edits.find(({ id }) => id === opened.id)}
      onClose={() => setOpened(null)}
      returnFocus={(isTaken) => (isTaken ? null : document.querySelector<HTMLElement>(`[data-remote-edit="${opened.id}"] button`)) ?? afterTaken()}
    />
  );
  return { markOn, dialog };
}
