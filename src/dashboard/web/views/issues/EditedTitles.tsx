// The issue titles somebody else changed on GitHub, answered together: a line above the Issues list, and the dialog with a choice for each.
// Only the dialog's send button sends anything. The titles are strangers': each is drawn as text.
import { AlertIcon, CheckIcon, PencilIcon } from '@primer/octicons-react';
import { useId, useRef, useState } from 'react';
import { type EditedTitle, type RemoteEditAnswer, useEditedTitleAnswers } from '../../api/index.ts';
import { Dialog, ENTITY_LINK, hrefFor, useRepoRead } from '../../shared/index.ts';
import { Button, Flash } from '../../ui/index.ts';
import { EditedBy, keepMineWords, keptWords, useDialogFocusOn } from './RemoteEdits.tsx';
import { refusedWords } from './refusedWords.ts';
import { type Side, SideBySide } from './SideBySide.tsx';

type Keep = RemoteEditAnswer['keep'];

const FEWEST_TOGETHER = 2;
const OWNER: Record<Side, string> = { mine: 'Your title', theirs: "GitHub's title" };
const CHOICE: Record<Side, { keep: Keep; words: string }> = { mine: { keep: 'mine', words: 'Keep mine' }, theirs: { keep: 'remote', words: "Use GitHub's version" } };

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

function issueName({ url, repo }: EditedTitle['on']): string {
  const number = /\/(\d+)$/.exec(url ?? '')?.[1];
  return `${repo === null ? '' : `${repo} `}Issue${number === undefined ? '' : ` #${number}`}`;
}

interface TitleRow extends EditedTitle {
  choice?: Keep;
  /** Why the last answer to it did nothing. */
  refusal?: string;
  /** Settled elsewhere: nothing is left to answer. */
  isOver?: boolean;
}

const takes = ({ edit, isOver }: TitleRow, keep: Keep) => !isOver && edit.state !== 'checking' && (keep === 'remote' || edit.state === 'open');

interface TitleChoiceProps {
  row: TitleRow;
  /** The id of what says what Keep mine does, where that is said once for every row. */
  sharedWordsId: string | null;
  isBusy: boolean;
  onChoose: (keep: Keep) => void;
}

function TitleChoice({ row, sharedWordsId, isBusy, onChoose }: TitleChoiceProps) {
  const { on, edit, choice, refusal } = row;
  const name = useId();
  const ownWordsId = useId();
  const action = (side: Side) => {
    const { keep, words } = CHOICE[side];
    if (!takes(row, keep)) return null;
    const isChosen = choice === keep;
    return (
      <div className="space-y-1.5">
        {side === 'mine' && sharedWordsId === null && (
          <p id={ownWordsId} data-keep-mine-words className="text-xs wrap-anywhere text-fg-muted">
            {keepMineWords(edit)}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <label className="inline-flex items-center gap-2 font-medium">
            <input
              type="radio"
              name={name}
              value={keep}
              checked={isChosen}
              disabled={isBusy}
              onChange={() => onChoose(keep)}
              aria-describedby={side === 'mine' ? (sharedWordsId ?? ownWordsId) : undefined}
              className="size-4 shrink-0 accent-(--tmb-teal)"
            />
            {words}
          </label>
          {isChosen && (
            <span data-chosen aria-hidden="true" className="inline-flex items-center gap-1 text-xs font-semibold">
              <CheckIcon size={16} />
              Chosen
            </span>
          )}
        </div>
      </div>
    );
  };
  return (
    <fieldset data-edited-title={edit.id} className="min-w-0 space-y-2 border-t border-(--tmb-line) pt-3">
      <legend className="float-left mb-2 w-full font-semibold wrap-anywhere">
        <a href={hrefFor('issue', on.id)} className={ENTITY_LINK}>
          {issueName(on)}
        </a>
        <span className="sr-only">: {edit.mine}</span>
      </legend>
      <div className="clear-both space-y-2">
        {refusal !== undefined && (
          <p data-refusal className="flex items-start gap-1.5 font-semibold wrap-anywhere">
            <AlertIcon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
            {refusal}
          </p>
        )}
        <EditedBy edit={edit} />
        {edit.state === 'kept' && <p className="wrap-anywhere">{keptWords(edit)}</p>}
        <SideBySide owner={OWNER} values={{ mine: edit.mine, theirs: edit.theirs }} action={action} />
      </div>
    </fieldset>
  );
}

interface EditedTitlesDialogProps {
  /** The titles as they were when the dialog opened. */
  opened: readonly EditedTitle[];
  /** The titles as the page read them last. */
  now: readonly EditedTitle[];
  onClose: () => void;
  returnFocus: () => HTMLElement | null;
}

function EditedTitlesDialog({ opened, now, onClose, returnFocus }: EditedTitlesDialogProps) {
  const write = useEditedTitleAnswers();
  const [held, setHeld] = useState<readonly TitleRow[]>(opened);
  const [outcome, setOutcome] = useState<{ settled: number; refused: number } | null>(null);
  const content = useDialogFocusOn(outcome ?? write.error);
  const sharedId = useId();
  // A newer title never takes the place of the one being read: an answer to that one is refused with the newer.
  const rows = held.map((row) => ({ ...row, edit: now.find(({ edit }) => edit.id === row.edit.id && edit.token === row.edit.token)?.edit ?? row.edit }));
  const chosen = rows.flatMap((row) => (row.choice !== undefined && takes(row, row.choice) ? [{ issueId: row.on.id, answer: { id: row.edit.id, token: row.edit.token, keep: row.choice } }] : []));
  const said = new Set(rows.filter((row) => takes(row, 'mine')).map(({ edit }) => keepMineWords(edit)));
  const sharedWords = said.size === 1 ? [...said][0] : undefined;
  const isBusy = write.isPending;

  const choose = (keep: Keep, id?: string) => setHeld(rows.map((row) => ((id === undefined || row.edit.id === id) && takes(row, keep) ? { ...row, choice: keep } : row)));
  const send = () => {
    setOutcome(null);
    write.mutate(chosen, {
      onSuccess: (answers) => {
        const left = rows.flatMap((row): TitleRow[] => {
          const sent = chosen.find(({ answer }) => answer.id === row.edit.id)?.answer;
          if (sent === undefined) return [row];
          const answer = answers.find(({ id }) => id === row.edit.id);
          if (answer?.result !== 'refused') return [];
          return [{ on: row.on, edit: answer.edit ?? row.edit, refusal: refusedWords(answer, sent.token), isOver: answer.edit === undefined }];
        });
        if (left.length === 0) return onClose();
        const refused = answers.filter(({ result }) => result === 'refused').length;
        setHeld(left);
        setOutcome({ settled: chosen.length - refused, refused });
      },
    });
  };
  const all = (side: Side, label: string) => (
    <Button size="small" data-all={CHOICE[side].keep} disabled={isBusy || !rows.some((row) => takes(row, CHOICE[side].keep))} onClick={() => choose(CHOICE[side].keep)}>
      {label}
    </Button>
  );
  const footer = (
    <Button variant="primary" data-send disabled={isBusy || chosen.length === 0} onClick={send}>
      Send {counted(chosen.length, 'answer')}
    </Button>
  );
  return (
    <Dialog label="Titles somebody else changed on GitHub" onClose={onClose} returnFocus={returnFocus} footer={footer}>
      <div ref={content} className="space-y-3 text-sm">
        <div role="status" className="empty:hidden">
          {isBusy ? (
            <span className="sr-only">Sending your answers</span>
          ) : (
            outcome && (
              <Flash variant={outcome.refused > 0 ? 'warning' : 'success'}>
                {outcome.settled > 0 && `${counted(outcome.settled, 'title')} answered. `}
                {outcome.refused > 0 && `Nothing was done for ${counted(outcome.refused, 'title')}: each one below says why.`}
              </Flash>
            )
          )}
        </div>
        {write.error && <Flash variant="danger">{write.error.message}</Flash>}
        <p className="wrap-anywhere">Your titles stay in force until you answer. A title with no choice is left waiting. Closing this dialog sends nothing.</p>
        {sharedWords !== undefined && (
          <p id={sharedId} data-keep-mine-words className="wrap-anywhere">
            {sharedWords}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {all('mine', 'Keep all mine')}
          {all('theirs', "Use all GitHub's")}
        </div>
        {rows.map((row) => (
          <TitleChoice key={row.edit.id} row={row} sharedWordsId={sharedWords === undefined ? null : sharedId} isBusy={isBusy} onChoose={(keep) => choose(keep, row.edit.id)} />
        ))}
      </div>
    </Dialog>
  );
}

/** Says how many titles wait, with two or more; one alone is answered on its issue. `focusAfter` takes the focus where the line is gone once the dialog closes. */
export function EditedTitles({ focusAfter }: { focusAfter: () => HTMLElement | null }) {
  const titles = useRepoRead<EditedTitle[]>('remote-edits').data ?? [];
  const [opened, setOpened] = useState<readonly EditedTitle[] | null>(null);
  const review = useRef<HTMLDivElement>(null);
  return (
    <>
      {titles.length >= FEWEST_TOGETHER && (
        <div ref={review} data-edited-titles className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold wrap-anywhere">
            <PencilIcon size={16} aria-hidden="true" className="shrink-0" />
            Somebody else changed {titles.length} titles on GitHub
          </span>
          <Button size="small" aria-haspopup="dialog" onClick={() => setOpened(titles)}>
            Review titles
          </Button>
        </div>
      )}
      {opened && <EditedTitlesDialog opened={opened} now={titles} onClose={() => setOpened(null)} returnFocus={() => review.current?.querySelector('button') ?? focusAfter()} />}
    </>
  );
}
