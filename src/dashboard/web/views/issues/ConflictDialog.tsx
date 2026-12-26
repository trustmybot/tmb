// Asks which value to keep where an edit met another value on GitHub. Only its buttons send anything: "Keep mine" the edit with the
// token of the value shown, "Keep GitHub's" the wish to take the edit back. Every value is drawn as text.
import { AlertIcon, CheckIcon } from '@primer/octicons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { conflictsIn, isEditChanged, isStale, type IssueDetail, keptIn, type PendingValue, useIssueWrite } from '../../api/index.ts';
import { Dialog } from '../../shared/index.ts';
import { Button, CopyButton, Flash, Label, RelativeTime } from '../../ui/index.ts';
import { fieldName, itemsOf, valueWords } from './changeWords.ts';
import { agentQuestion, answer, type Asked, askAgain, askedNow, type Question } from './conflicts.ts';
import { diffLines, type DiffLine } from './lineDiff.ts';

type Side = 'mine' | 'theirs';

const OWNER: Record<Side, string> = { mine: 'Your value', theirs: "GitHub's value" };
const KEEP: Record<Side, string> = { mine: 'Keep mine', theirs: "Keep GitHub's" };
const KEEP_ALL: Record<Side, string> = { mine: 'Keep all mine', theirs: "Keep all GitHub's" };
/** How a line that only one side has is marked: a sign, and what it says. */
const ONLY: Record<Side, { sign: string; words: string }> = { mine: { sign: '+', words: 'only in yours' }, theirs: { sign: '−', words: "only in GitHub's" } };

const FIRST_CHOICE = '[data-keep="theirs"][data-open-question]';
const PANE = 'min-w-0 flex-1 text-sm wrap-anywhere';

function TextLines({ side, lines }: { side: Side; lines: DiffLine[] }) {
  const { sign, words } = ONLY[side];
  const count = lines.filter(({ only }) => only).length;
  return (
    <>
      <p className="mb-1 text-xs text-fg-muted">
        {count === 0 ? 'No line is only here' : `${count} ${count === 1 ? 'line' : 'lines'} ${words}, marked ${sign}`}
      </p>
      <div tabIndex={0} role="region" aria-label={`${OWNER[side]}, the whole text`} className="max-h-60 overflow-auto rounded-inner border border-(--tmb-line) bg-(--tmb-field) py-1 font-mono text-xs focus-visible:outline-2 focus-visible:outline-(--tmb-teal)">
        {lines.length === 0 && <p className="px-2 text-fg-muted">Empty</p>}
        {lines.map(({ text, only }, at) => (
          <div key={at} data-only={only || undefined} className={`flex gap-2 px-2 whitespace-pre-wrap ${only ? 'bg-(--tmb-surface-hover) font-semibold' : ''}`}>
            <span aria-hidden="true" className="w-2 shrink-0 select-none">
              {only ? sign : ''}
            </span>
            {only && <span className="sr-only">{words}: </span>}
            <span className="min-w-0 wrap-anywhere">{text || '\u00a0'}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** What "Keep mine" does to a text, said without claiming that yours holds GitHub's edits: the page cannot tell whether the two were merged. */
function ReplacesWholeText({ theirs }: { theirs: DiffLine[] }) {
  return (
    <p className="mb-1 text-xs text-fg-muted">
      {KEEP.mine} replaces GitHub's whole text with this one.
      {theirs.some(({ only }) => only) && ` First check the lines marked ${ONLY.theirs.sign} on GitHub's side.`}
    </p>
  );
}

const without = (items: readonly string[], others: readonly string[]) => items.filter((item) => !others.includes(item));

/** What a list adds to and removes from the one the record held, or, where that is not known, what the other side lacks. */
function listChange(items: string[], base: PendingValue | undefined, others: string[]): string {
  if (base === undefined) {
    const own = without(items, others);
    return own.length === 0 ? 'Nothing that is only here' : `Only here: ${own.join(', ')}`;
  }
  const before = itemsOf('', base);
  const [added, removed] = [without(items, before), without(before, items)];
  return [...(added.length > 0 ? [`Added: ${added.join(', ')}`] : []), ...(removed.length > 0 ? [`Removed: ${removed.join(', ')}`] : [])].join('. ') || 'Nothing added or removed';
}

function ListValue({ items, change }: { items: string[]; change: string }) {
  return (
    <>
      {items.length === 0 ? (
        <p className="text-fg-muted">None</p>
      ) : (
        <p className="flex flex-wrap gap-1">
          {items.map((item) => (
            <Label key={item}>{item}</Label>
          ))}
        </p>
      )}
      <p className="mt-1.5 text-xs text-fg-muted">{change}</p>
    </>
  );
}

/** The two values of a field, each drawn as its field needs to be compared. */
function useValues({ field, mine, theirs, base }: Question) {
  return useMemo(() => {
    if (field === 'body') {
      const { left, right } = diffLines(String(mine ?? ''), String(theirs ?? ''));
      const own = (
        <>
          <ReplacesWholeText theirs={right} />
          <TextLines side="mine" lines={left} />
        </>
      );
      return { mine: own, theirs: <TextLines side="theirs" lines={right} /> };
    }
    if (Array.isArray(mine) || Array.isArray(theirs)) {
      const [own, held] = [itemsOf(field, mine), itemsOf(field, theirs)];
      return { mine: <ListValue items={own} change={listChange(own, base, held)} />, theirs: <ListValue items={held} change={listChange(held, base, own)} /> };
    }
    return { mine: <p className="whitespace-pre-wrap">{valueWords(field, mine)}</p>, theirs: <p className="whitespace-pre-wrap">{valueWords(field, theirs)}</p> };
  }, [field, mine, theirs, base]);
}

function QuestionBlock({ question, busy, onKeep }: { question: Question; busy: boolean; onKeep: (side: Side) => void }) {
  const { field, changedAt, changedBy, keepsMine, asksAgain, mineChanged } = question;
  const values = useValues(question);
  const name = fieldName(field);
  return (
    <section data-conflict={field} aria-label={name} className="border-b border-(--tmb-line) py-4 first:pt-0 last:border-b-0 last:pb-0">
      <h3 className="text-base font-semibold">{name}</h3>
      <p className="text-xs text-fg-muted">
        Changed on GitHub
        {changedAt && (
          <>
            {' '}
            <RelativeTime value={changedAt} />
          </>
        )}
        {changedBy && ` by ${changedBy}`}
      </p>
      {mineChanged && (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold">
          <AlertIcon size={16} aria-hidden="true" className="shrink-0" />
          Your edit changed
        </p>
      )}
      {asksAgain && (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold">
          <AlertIcon size={16} aria-hidden="true" className="shrink-0" />
          GitHub's value changed again
        </p>
      )}
      {keepsMine && (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold">
          <CheckIcon size={16} aria-hidden="true" className="shrink-0" />
          You chose to keep yours. It goes out with your next answer here.
        </p>
      )}
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        {(['mine', 'theirs'] as const).map((side) => (
          <div key={side} data-value={side} className="flex min-w-0 flex-col gap-3 rounded-control border border-(--tmb-line) p-3">
            <div className={PANE}>
              <h4 className="mb-1.5 text-xs font-semibold text-fg-muted">{OWNER[side]}</h4>
              {values[side]}
            </div>
            <Button size="small" className="self-start" data-keep={side} data-open-question={keepsMine ? undefined : ''} aria-label={`${KEEP[side]}: ${name}`} disabled={busy} onClick={() => onKeep(side)}>
              {KEEP[side]}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

function AskTheAgent({ question, isOneField }: { question: string; isOneField: boolean }) {
  return (
    <div className="mb-4 text-sm">
      <p className="mb-1.5">{isOneField ? 'Pick one value, or ask the agent:' : 'Pick one value for each, or ask the agent:'}</p>
      <div className="flex items-start gap-2 rounded-control border border-(--tmb-line) bg-(--tmb-field) py-1.5 pr-1.5 pl-3">
        <p data-agent-question className="min-w-0 flex-1 py-1 wrap-anywhere">
          {question}
        </p>
        <CopyButton value={question} label="Copy the question" />
      </div>
    </div>
  );
}

interface ConflictDialogProps {
  id: string;
  /** The issue as the page last read it: a question whose change no longer waits in a newer read was settled elsewhere, and is not asked. */
  detail: IssueDetail;
  asked: Asked;
  onClose: () => void;
  /** What takes the focus after the dialog; `dismissed` when it was closed with a question left open. */
  returnFocus: (dismissed: boolean) => HTMLElement | null;
}

export function ConflictDialog({ id, detail, asked: first, onClose, returnFocus }: ConflictDialogProps) {
  const [asked, setAsked] = useState(first);
  const [readAtOpen] = useState(detail);
  const write = useIssueWrite(id, 'edit');
  const content = useRef<HTMLDivElement>(null);
  const dismissed = useRef(false);
  const busy = write.isPending;
  // While an answer is on its way its change does not wait, so what waits says nothing then.
  const questions = busy ? asked.questions : askedNow(asked.questions, detail.pending, detail !== readAtOpen);
  const shownChanges = questions.map(({ changeId }) => changeId).join();
  const isOver = questions.length === 0;
  const firstChoice = () => content.current?.querySelector<HTMLElement>(FIRST_CHOICE) ?? null;

  useEffect(() => {
    if (isOver) onClose();
  }, [isOver, onClose]);
  // An answer that asks again leaves the focus on the button that changes nothing on GitHub, never on the one pressed.
  useEffect(() => {
    if (!busy) firstChoice()?.focus({ preventScroll: true });
  }, [busy, asked, shownChanges]);

  if (isOver) return null;

  const keep = (fields: readonly string[], side: Side) => {
    if (busy) return;
    const { chosen, left, ...sent } = answer({ ...asked, questions }, fields, side, detail.issue, detail.pending);
    const goOn = () => (left.length === 0 ? onClose() : setAsked({ ...asked, questions: left }));
    // While the answer is on its way the dialog shows what it answers.
    setAsked({ ...asked, questions });
    write.mutate(sent, {
      onSuccess: goOn,
      onError: (error) => {
        if (conflictsIn(error).length > 0) setAsked(askAgain(chosen, asked.beside, error));
        else if (keptIn(error).length > 0) goOn();
      },
    });
  };
  const all = questions.map(({ field }) => field);
  const namesOf = (isNamed: (question: Question) => boolean) => questions.filter(isNamed).map(({ field }) => fieldName(field)).join(', ');
  const again = namesOf(({ asksAgain }) => asksAgain);
  const replaced = namesOf(({ mineChanged }) => mineChanged);
  const news = [replaced && `Your edit changed: ${replaced}`, again && `Asked again, as GitHub's value changed: ${again}`].filter(Boolean).join('. ');
  const problem = write.error && conflictsIn(write.error).length === 0 && keptIn(write.error).length === 0 ? write.error : null;
  return (
    <Dialog
      label="Choose which value to keep"
      onClose={() => {
        dismissed.current = true;
        onClose();
      }}
      firstFocus={firstChoice}
      returnFocus={() => returnFocus(dismissed.current)}
      footer={
        questions.length > 1 && (
          <>
            {(['mine', 'theirs'] as const).map((side) => (
              <Button key={side} data-keep-all={side} disabled={busy} onClick={() => keep(all, side)}>
                {KEEP_ALL[side]}
              </Button>
            ))}
          </>
        )
      }
    >
      <div ref={content}>
        <p className="mb-4 text-sm text-fg-muted">GitHub holds another value than the one you asked for. Closing this dialog sends nothing: your edit stays waiting on the issue.</p>
        <AskTheAgent question={agentQuestion(detail.issue, questions)} isOneField={questions.length === 1} />
        <p role="status" className="sr-only">
          {busy ? 'Sending your choice' : news}
        </p>
        {problem && (
          <div className="mb-4">
            <Flash variant="danger">
              <span className="whitespace-pre-line">{isStale(problem) ? 'The issue changed while this dialog was open, so nothing was sent. Choose again.' : isEditChanged(problem) ? 'Your edit changed while this dialog was open, so nothing was sent. Choose again.' : problem.message}</span>
            </Flash>
          </div>
        )}
        {questions.map((question) => (
          <QuestionBlock key={question.field} question={question} busy={busy} onKeep={(side) => keep([question.field], side)} />
        ))}
      </div>
    </Dialog>
  );
}
