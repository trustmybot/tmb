// What the conflict dialog asks and what each answer sends. A change goes out only for a field the person chose to keep, with the
// token the server gave for the value on GitHub they were shown, or for one that waited beside it and whose value in the record is still the one it was made over.
import { conflictsIn, type FieldConflict, keptIn, type PendingChange, type PendingValue, type Row } from '../../api/index.ts';

/** One field in conflict, as the dialog shows it. */
export interface Question extends FieldConflict {
  /** What the record held when the edit was made; left out when it had never read it. */
  base?: PendingValue;
  /** The person chose their own value, which GitHub does not have yet. */
  keepsMine: boolean;
  /** GitHub's value is another one than the person was asked about before. */
  asksAgain: boolean;
}

/** What the dialog opens on: the fields in conflict, and those of the same edit that wait beside them. */
export interface Asked {
  questions: Question[];
  beside: string[];
}

function questionsIn(error: unknown): Question[] {
  const kept = keptIn(error);
  return conflictsIn(error).map((conflict) => ({ ...conflict, base: kept.find(({ field }) => field === conflict.field)?.base, keepsMine: false, asksAgain: false }));
}

/** The fields a refused edit left waiting that nobody has to be asked about. */
const besideIn = (error: unknown, questions: readonly Question[]) => keptIn(error).map(({ field }) => field).filter((field) => !questions.some((question) => question.field === field));

/** What a refused edit asks the person; null when it is no conflict. */
export function askedBy(error: unknown): Asked | null {
  const questions = questionsIn(error);
  return questions.length === 0 ? null : { questions, beside: besideIn(error, questions) };
}

/** What a waiting conflict asks; null when there is no value of GitHub's to choose, as when GitHub refused the change for good. */
export function askedOf({ field, value, base, theirs, theirsChangedAt, theirsChangedBy, token }: PendingChange): Asked | null {
  if (token === undefined || theirs === undefined) return null;
  return { questions: [{ field, mine: value, theirs, base, changedAt: theirsChangedAt, changedBy: theirsChangedBy, token, keepsMine: false, asksAgain: false }], beside: [] };
}

/** A value as the edit route takes it: a state with its status as its own fields, and none as an empty text. */
const asInput = (field: string, value: PendingValue): Row => (field === 'state' ? { ...(value as Row) } : { [field]: value ?? '' });

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

/** The changes that waited beside the conflict and may go out with it: a value somebody changed since is not replaced unasked. */
const stillBeside = (beside: readonly string[], issue: Row, pending: readonly PendingChange[]) =>
  pending.filter(({ field, state, value, base }) => beside.includes(field) && state === 'waiting' && value !== undefined && base !== undefined && field !== 'state' && sameValue(base, issue[field]));

export interface Answer {
  body: Row;
  /** The questions as they stand once the answer is refused for a conflict: with this choice kept. */
  chosen: Question[];
  /** The questions still open once the server took or kept the answer. */
  left: Question[];
}

/** What choosing one side for `fields` sends: their own values with every one chosen before, or `take_remote` for GitHub's. */
export function answer({ questions, beside }: Asked, fields: readonly string[], side: 'mine' | 'theirs', issue: Row, pending: readonly PendingChange[]): Answer {
  const isAnswered = ({ field }: Question) => fields.includes(field);
  const chosen = side === 'mine' ? questions.map((question) => (isAnswered(question) ? { ...question, keepsMine: true, asksAgain: false } : question)) : questions.filter((question) => !isAnswered(question));
  const mine = chosen.filter(({ keepsMine }) => keepsMine);
  const body: Row = { updated_at: issue['updated_at'] };
  if (mine.length > 0) {
    for (const { field, value } of stillBeside(beside, issue, pending)) Object.assign(body, asInput(field, value));
    for (const { field, mine: value } of mine) Object.assign(body, asInput(field, value));
    body['replace_remote'] = Object.fromEntries(mine.map(({ field, token }) => [field, token]));
  }
  if (side === 'theirs') body['take_remote'] = [...fields];
  return { body, chosen, left: chosen.filter(({ keepsMine }) => !keepsMine) };
}

/** What to ask after an answer met another conflict: the choices GitHub's value still allows stay, and each other field is asked again with the value it holds now. */
export function askAgain(chosen: readonly Question[], beside: readonly string[], error: unknown): Asked {
  const now = questionsIn(error).map((question) => ({ ...question, asksAgain: true }));
  const before = chosen.map((question) => now.find(({ field }) => field === question.field) ?? question);
  const questions = [...before, ...now.filter(({ field }) => !chosen.some((question) => question.field === field))];
  return { questions, beside: [...new Set([...beside, ...besideIn(error, questions)])].filter((field) => !questions.some((question) => question.field === field)) };
}
