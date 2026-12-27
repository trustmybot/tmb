// Asks which value to keep where an edit met another value on GitHub. Only its buttons send anything: "Keep mine" the edit with the
// token of the value shown, "Keep GitHub's" the wish to take the edit back. The
// other value may also be a text saved here meanwhile, and nothing of the refused save was kept then. Every value is drawn as text.
import { AlertIcon, CheckIcon } from '@primer/octicons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { conflictsIn, isEditChanged, isStale, type IssueDetail, keptIn, type PendingValue, useIssueWrite } from '../../api/index.ts';
import { Dialog } from '../../shared/index.ts';
import { Button, CopyButton, Flash, Label, RelativeTime } from '../../ui/index.ts';
import { fieldName, itemsOf, valueWords } from './changeWords.ts';
import { agentQuestion, answer, type Asked, askAgain, askedNow, isSavedHere, type Question } from './conflicts.ts';
import { EditorsLine } from './EditorsLine.tsx';
import { diffLines, type DiffLine } from './lineDiff.ts';
import { ONLY_ON_GITHUB, type Side, SideBySide, type SideWords, TextLines } from './SideBySide.tsx';

/** What the dialog calls each side, by where the other value is. */
interface Words extends SideWords {
  intro: string;
  keep: Record<Side, string>;
  keepAll: Record<Side, string>;
  changed: string;
  changedAgain: string;
  /** What "Keep mine" does to a text, and where to look first. */
  replaces: string;
  checkFirst: string;
  /** Why an answer was not sent, where the issue moved on. */
  stale: string;
}

const ON_GITHUB: Words = {
  intro: 'GitHub holds another value than the one you asked for. Closing this dialog sends nothing: your edit stays waiting on the issue.',
  owner: { mine: 'Your value', theirs: "GitHub's value" },
  keep: { mine: 'Keep mine', theirs: "Keep GitHub's" },
  keepAll: { mine: 'Keep all mine', theirs: "Keep all GitHub's" },
  only: ONLY_ON_GITHUB,
  changed: 'Changed on GitHub',
  changedAgain: "GitHub's value changed again",
  replaces: "Keep mine replaces GitHub's whole text with this one.",
  checkFirst: "First check the lines marked − on GitHub's side.",
  stale: 'The issue changed while this dialog was open, so nothing was sent. Choose again.',
};

const SAVED_HERE: Words = {
  intro: 'Another text was saved here meanwhile, and only one of the two can be kept. Closing this dialog saves nothing: the form keeps what you typed.',
  owner: { mine: 'Your text', theirs: 'The text saved here meanwhile' },
  keep: { mine: 'Keep mine', theirs: 'Keep the saved text' },
  keepAll: { mine: 'Keep all mine', theirs: 'Keep all saved texts' },
  only: { mine: { sign: '+', words: 'only in yours' }, theirs: { sign: '−', words: 'only in the saved text' } },
  changed: 'Changed here',
  changedAgain: 'The saved text changed again',
  replaces: 'Keep mine replaces the whole saved text with this one.',
  checkFirst: 'First check the lines marked − in the saved text.',
  stale: 'The issue changed elsewhere, so nothing was saved. Choose again, or close this dialog: the form keeps what you typed and names what changed.',
};

const wordsFor = (question: Question): Words => (isSavedHere(question) ? SAVED_HERE : ON_GITHUB);

const FIRST_CHOICE = '[data-keep="theirs"][data-open-question]';

/** What "Keep mine" does to a text, said without claiming that yours holds the other side's edits: the page cannot tell whether the two were merged. */
function ReplacesWholeText({ theirs, said }: { theirs: DiffLine[]; said: Words }) {
  return (
    <p className="mb-1 text-xs text-fg-muted">
      {said.replaces}
      {theirs.some(({ only }) => only) && ` ${said.checkFirst}`}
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
function useValues({ field, mine, theirs, base }: Question, said: Words) {
  return useMemo(() => {
    if (field === 'body') {
      const { left, right } = diffLines(String(mine ?? ''), String(theirs ?? ''));
      const own = (
        <>
          <ReplacesWholeText theirs={right} said={said} />
          <TextLines side="mine" lines={left} said={said} />
        </>
      );
      return { mine: own, theirs: <TextLines side="theirs" lines={right} said={said} /> };
    }
    if (Array.isArray(mine) || Array.isArray(theirs)) {
      const [own, held] = [itemsOf(field, mine), itemsOf(field, theirs)];
      return { mine: <ListValue items={own} change={listChange(own, base, held)} />, theirs: <ListValue items={held} change={listChange(held, base, own)} /> };
    }
    return { mine: <p className="whitespace-pre-wrap">{valueWords(field, mine)}</p>, theirs: <p className="whitespace-pre-wrap">{valueWords(field, theirs)}</p> };
  }, [field, mine, theirs, base, said]);
}

function QuestionBlock({ question, busy, onKeep }: { question: Question; busy: boolean; onKeep: (side: Side) => void }) {
  const { field, changedAt, changedBy, editors, sure, keepsMine, asksAgain, mineChanged } = question;
  const said = wordsFor(question);
  const values = useValues(question, said);
  const name = fieldName(field);
  return (
    <section data-conflict={field} aria-label={name} className="border-b border-(--tmb-line) py-4 first:pt-0 last:border-b-0 last:pb-0">
      <h3 className="text-base font-semibold">{name}</h3>
      {editors === undefined ? (
        <p className="text-xs text-fg-muted">
          {said.changed}
          {changedAt && (
            <>
              {' '}
              <RelativeTime value={changedAt} />
            </>
          )}
          {changedBy && ` by ${changedBy}`}
        </p>
      ) : (
        <EditorsLine editors={editors} sure={sure === true} changedAt={changedAt} />
      )}
      {mineChanged && (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold">
          <AlertIcon size={16} aria-hidden="true" className="shrink-0" />
          Your edit changed
        </p>
      )}
      {asksAgain && (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold">
          <AlertIcon size={16} aria-hidden="true" className="shrink-0" />
          {said.changedAgain}
        </p>
      )}
      {keepsMine && (
        <p className="mt-2 flex items-center gap-1.5 text-sm font-semibold">
          <CheckIcon size={16} aria-hidden="true" className="shrink-0" />
          You chose to keep yours. It goes out with your next answer here.
        </p>
      )}
      <SideBySide
        owner={said.owner}
        values={values}
        action={(side) => (
          <Button size="small" className="self-start" data-keep={side} data-open-question={keepsMine ? undefined : ''} aria-label={`${said.keep[side]}: ${name}`} disabled={busy} onClick={() => onKeep(side)}>
            {said.keep[side]}
          </Button>
        )}
      />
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
  /** Told when an answer goes out, and once it has ended, after what became of it; told also after the dialog was closed. */
  onSending: (isSending: boolean) => void;
  /** Closes it once every question was answered, or left nothing to send; told also when the dialog was closed before the answer came. */
  onAnswered: () => void;
  /** Told when an answer that asks again was kept, though nothing of the save it opened on was: that save now waits on the issue. Told also after the dialog was closed. */
  onKept: () => void;
  /** What takes the focus after the dialog; `dismissed` when it was closed with a question left open. */
  returnFocus: (dismissed: boolean) => HTMLElement | null;
}

export function ConflictDialog({ id, detail, asked: first, onClose, onSending, onAnswered, onKept, returnFocus }: ConflictDialogProps) {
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
  const said = wordsFor(questions[0]!);

  const keep = (fields: readonly string[], side: Side) => {
    if (busy) return;
    const { chosen, left, ...sent } = answer({ ...asked, questions }, fields, side, detail.issue, detail.pending);
    const goOn = () => (left.length === 0 ? onAnswered() : setAsked({ ...asked, questions: left }));
    // While the answer is on its way the dialog shows what it answers.
    setAsked({ ...asked, questions });
    if (Object.keys(sent.change).length === 0) return goOn();
    const onRefused = (error: unknown) => {
      const isKept = keptIn(error).length > 0;
      if (conflictsIn(error).length > 0) {
        setAsked({ ...askAgain(chosen, asked.beside, error), unwritten: isKept ? undefined : asked.unwritten });
        if (isKept && asked.unwritten) onKept();
      } else if (isKept) goOn();
    };
    // The callbacks of `mutate` would not run once the dialog is closed, and the page must still learn what became of the save.
    onSending(true);
    void write.mutateAsync(sent).then(goOn, onRefused).finally(() => onSending(false));
  };
  const all = questions.map(({ field }) => field);
  const namesOf = (isNamed: (question: Question) => boolean) => questions.filter(isNamed).map(({ field }) => fieldName(field)).join(', ');
  const again = namesOf(({ asksAgain }) => asksAgain);
  const replaced = namesOf(({ mineChanged }) => mineChanged);
  const news = [replaced && `Your edit changed: ${replaced}`, again && `${said.changedAgain}, so you are asked again: ${again}`].filter(Boolean).join('. ');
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
                {said.keepAll[side]}
              </Button>
            ))}
          </>
        )
      }
    >
      <div ref={content}>
        <p className="mb-4 text-sm text-fg-muted">{said.intro}</p>
        {!questions.some(isSavedHere) && <AskTheAgent question={agentQuestion(detail.issue, questions)} isOneField={questions.length === 1} />}
        <p role="status" className="sr-only">
          {busy ? 'Sending your choice' : news}
        </p>
        {problem && (
          <div className="mb-4">
            <Flash variant="danger">
              <span className="whitespace-pre-line">{isStale(problem) ? said.stale : isEditChanged(problem) ? 'Your edit changed while this dialog was open, so nothing was sent. Choose again.' : problem.message}</span>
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
