// What the conflict dialog asks and what each answer sends. A change goes out only for a field the person chose to keep, with the
// token the server gave for the value on GitHub they were shown, or for one that waited beside it and whose value in the record is still the one it was made over.
// A conflict with a value saved here has no token and nothing of the save was kept, so its answer sends that whole save again, over the text shown.
import { conflictsIn, type FieldConflict, type IssueWrite, keptIn, type PendingChange, type PendingValue, type Row } from '../../api/index.ts';
import { fieldName } from './changeWords.ts';
import { remoteName, remoteUrl } from './remote.tsx';

const LIST = new Intl.ListFormat('en-GB');

/** One field in conflict, as the dialog shows it. */
export interface Question extends FieldConflict {
  /** The kept change it asks about; left out when the refusal named none. */
  changeId?: string;
  /** What the record held when the edit was made; left out when it had never read it. */
  base?: PendingValue;
  /** The person chose their own value, which GitHub does not have yet. */
  keepsMine: boolean;
  /** GitHub's value is another one than the person was asked about before. */
  asksAgain: boolean;
  /** A newer edit of the person's own, such as one from another tab, took the place of the one they were asked about before. */
  mineChanged: boolean;
}

/** What the dialog opens on: the fields in conflict, and those of the same edit that wait beside them. */
export interface Asked {
  questions: Question[];
  beside: string[];
  /** The refused save itself where nothing of it was written or kept, as in a conflict with a value saved here: each answer sends the rest of it too. */
  unwritten?: IssueWrite;
}

/** Whether the other value of a question was saved here and not on GitHub: on a local issue, or in the person's own waiting edit. */
export const isSavedHere = ({ token }: Pick<Question, 'token'>): boolean => token === undefined;

function questionsIn(error: unknown): Question[] {
  const kept = keptIn(error);
  return conflictsIn(error).map((conflict) => {
    const change = kept.find(({ field }) => field === conflict.field);
    return { ...conflict, changeId: change?.id, base: change?.base, keepsMine: false, asksAgain: false, mineChanged: false };
  });
}

/** The fields a refused edit left waiting that nobody has to be asked about. */
const besideIn = (error: unknown, questions: readonly Question[]) => keptIn(error).map(({ field }) => field).filter((field) => !questions.some((question) => question.field === field));

/** What the refusal of `write` asks the person; null when it is no conflict. */
export function askedBy(error: unknown, write?: IssueWrite): Asked | null {
  const questions = questionsIn(error);
  if (questions.length === 0) return null;
  return { questions, beside: besideIn(error, questions), ...(write !== undefined && questions.some(isSavedHere) ? { unwritten: write } : {}) };
}

/** What a waiting conflict asks; null when there is no value of GitHub's to choose, as when GitHub refused the change for good. */
export function askedOf({ id, field, value, base, theirs, theirsChangedAt, theirsChangedBy, theirsEditors, theirsSure, token }: PendingChange): Asked | null {
  if (token === undefined || theirs === undefined) return null;
  return { questions: [{ changeId: id, field, mine: value, theirs, base, changedAt: theirsChangedAt, changedBy: theirsChangedBy, ...(theirsEditors === undefined ? {} : { editors: theirsEditors, sure: theirsSure === true }), token, keepsMine: false, asksAgain: false, mineChanged: false }], beside: [] };
}

/** A value as the edit route takes it: a state with its status as its own fields, and none as an empty text. */
const asInput = (field: string, value: PendingValue): Row => (field === 'state' ? { ...(value as Row) } : { [field]: value ?? '' });

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

/** The question with who edited its value on GitHub, once a newer read says so. */
const withEditors = (question: Question, { token, theirsEditors, theirsSure }: PendingChange): Question =>
  theirsEditors === undefined || token !== question.token ? question : { ...question, editors: theirsEditors, sure: theirsSure === true };

/**
 * The questions about the changes that wait now. One whose change a newer edit replaced asks about that edit instead, or nothing when it
 * leaves nothing to choose, and one whose change no longer waits was settled elsewhere. A read as old as the questions, `isNewer` false, or
 * one that still holds an older change, ends none. Nor does any read end one about a value saved here, as the save it asks about does not wait.
 */
export function askedNow(questions: readonly Question[], pending: readonly PendingChange[], isNewer: boolean): Question[] {
  return questions.flatMap((question) => {
    if (isSavedHere(question)) return [question];
    const now = pending.find(({ field }) => field === question.field);
    if (now === undefined) return isNewer ? [] : [question];
    if (question.changeId === undefined || now.id <= question.changeId) return [withEditors(question, now)];
    return (askedOf(now)?.questions ?? []).map((newer) => {
      const [mineChanged, asksAgain] = [!sameValue(newer.mine, question.mine), newer.token !== question.token];
      return mineChanged || asksAgain ? { ...newer, mineChanged, asksAgain } : { ...question, changeId: now.id };
    });
  });
}

/** The fields that still need a choice; every one shown when each was chosen already but none could be sent. */
function openFields(questions: readonly Question[]): string[] {
  const open = questions.filter(({ keepsMine }) => !keepsMine);
  return (open.length > 0 ? open : questions).map(({ field }) => field);
}

const onOneLine = (title: string) => title.replace(/\s+/g, ' ').trim().replaceAll('"', "'");

/** What a person can ask their agent about the conflict, on one line. It names the fields and never their values, which may be anyone's text. */
export function agentQuestion(issue: Row, questions: readonly Question[]): string {
  const fields = LIST.format(openFields(questions).map((field) => `the ${fieldName(field).toLowerCase()}`));
  const url = remoteUrl(issue);
  return `@bro What is the conflict on ${fields} of "${onOneLine(String(issue['title'] ?? ''))}"${url === null ? '' : ` (${remoteName(url)})`}?`;
}

/** The changes that waited beside the conflict and may go out with it: a value somebody changed since is not replaced unasked. */
const stillBeside = (beside: readonly string[], issue: Row, pending: readonly PendingChange[]) =>
  pending.filter(({ field, state, value, base }) => beside.includes(field) && state === 'waiting' && value !== undefined && base !== undefined && field !== 'state' && sameValue(base, issue[field]));

export interface Answer extends Required<Omit<IssueWrite, 'opened'>>, Pick<IssueWrite, 'opened'> {
  /** The questions as they stand once the answer is refused for a conflict: with this choice kept. */
  chosen: Question[];
  /** The questions still open once the server took or kept the answer. */
  left: Question[];
}

/** The refused save again without the fields still asked about, and with those the person keeps edited from the value shown. */
function saveAgain({ over, opened, change }: IssueWrite, questions: readonly Question[], mine: readonly Question[], issue: Row): Pick<Answer, 'over' | 'opened' | 'change'> {
  const { base: _, ...sent } = change;
  const rest = Object.fromEntries(Object.entries(sent).filter(([field]) => !questions.some((question) => question.field === field)));
  const kept = Object.assign({}, ...mine.map(({ field, mine: value }) => asInput(field, value))) as Row;
  const base = Object.fromEntries(mine.map(({ field, theirs }) => [field, theirs]));
  return { over: over ?? issue, ...(opened === undefined ? {} : { opened }), change: { ...rest, ...kept, ...(mine.length > 0 ? { base } : {}) } };
}

/** What choosing one side for `fields` sends: their own values with every one chosen before, or `take_remote` for GitHub's; of a save nothing was kept of, the rest of it with either. */
export function answer({ questions, beside, unwritten }: Asked, fields: readonly string[], side: 'mine' | 'theirs', issue: Row, pending: readonly PendingChange[]): Answer {
  const isAnswered = ({ field }: Question) => fields.includes(field);
  const chosen = side === 'mine' ? questions.map((question) => (isAnswered(question) ? { ...question, keepsMine: true, asksAgain: false, mineChanged: false } : question)) : questions.filter((question) => !isAnswered(question));
  const mine = chosen.filter(({ keepsMine }) => keepsMine);
  const left = chosen.filter(({ keepsMine }) => !keepsMine);
  if (unwritten !== undefined) return { ...saveAgain(unwritten, questions, mine, issue), answers: [], chosen, left };
  const besideMine = mine.length > 0 ? stillBeside(beside, issue, pending) : [];
  const change: Row = {};
  if (mine.length > 0) {
    for (const { field, value } of besideMine) Object.assign(change, asInput(field, value));
    for (const { field, mine: value } of mine) Object.assign(change, asInput(field, value));
    change['replace_remote'] = Object.fromEntries(mine.map(({ field, token }) => [field, token]));
  }
  if (side === 'theirs') change['take_remote'] = [...fields];
  const asked = [...mine, ...(side === 'theirs' ? questions.filter(isAnswered) : [])];
  const answers = [...asked.flatMap(({ changeId, field }) => (changeId === undefined ? [] : [{ id: changeId, field }])), ...besideMine];
  return { over: issue, change, answers, chosen, left };
}

/** What to ask after an answer met another conflict: the choices GitHub's value still allows stay, and each other field is asked again with the value it holds now. */
export function askAgain(chosen: readonly Question[], beside: readonly string[], error: unknown): Asked {
  const now = questionsIn(error).map((question) => ({ ...question, asksAgain: true }));
  // The refused answer was kept too, so a choice that stays is about that change from here on.
  const kept = keptIn(error);
  const names = (changes: readonly { field: string }[], { field }: Question) => changes.some((change) => change.field === field);
  // A value saved here is replaced once the answer is kept, which then only waits beside the rest.
  const stillAsked = chosen.filter((question) => names(now, question) || !isSavedHere(question) || !names(kept, question));
  const before = stillAsked.map((question) => now.find(({ field }) => field === question.field) ?? { ...question, changeId: kept.find(({ field }) => field === question.field)?.id ?? question.changeId });
  const questions = [...before, ...now.filter(({ field }) => !stillAsked.some((question) => question.field === field))];
  return { questions, beside: [...new Set([...beside, ...besideIn(error, questions)])].filter((field) => !questions.some((question) => question.field === field)) };
}
