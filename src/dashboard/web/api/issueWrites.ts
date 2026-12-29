// The one line every write of an issue's page waits in: a write starts once the one before it is answered and the page has read the issue
// again, so no two race over one `updated_at`. The choices of the sidebar's fields wait here too, one per field. And it knows which values the
// page's own writes left, so a value changed by anybody else since the person was shown it is told apart. It lives in the page's memory only.

/** A record row as the page reads it, or the issue as the answer to a write gives it. */
type Values = Readonly<Record<string, unknown>>;

/** A field of an issue whose value is chosen in the page's sidebar. */
export type ChoiceFieldName = 'assignees' | 'labels' | 'type' | 'priority' | 'milestone';

/** A field of an issue a write replaces the value of; an issue's state and its status are one value, `state`. */
export type IssueFieldName = ChoiceFieldName | 'title' | 'body' | 'state';

const LISTS: readonly string[] = ['assignees', 'labels'] satisfies IssueFieldName[];

/** Whether a field holds a list, whose additions and removals stand beside those made elsewhere. */
export const isListField = (field: IssueFieldName): boolean => LISTS.includes(field);

const FIELD_OF: Readonly<Record<string, IssueFieldName>> = { title: 'title', body: 'body', milestone: 'milestone', labels: 'labels', assignees: 'assignees', type: 'type', priority: 'priority', state: 'state', status: 'state' };

/** The fields of the issue whose value `change` sets. */
export const fieldsSetBy = (change: Values): IssueFieldName[] => [...new Set(Object.keys(change).flatMap((name) => FIELD_OF[name] ?? []))];

/** What a field's writes came to: the values sent and why they were not saved, or null once they were. */
export interface FieldOutcome {
  values: string[];
  error: Error | null;
}

/** A field's choice as the page shows it. */
export interface FieldChoice {
  /** The newest choice not answered yet, being saved or waiting to be; null when there is none. */
  wanted: string[] | null;
  outcome: FieldOutcome | null;
}

/** A choice as it was made. */
export interface Choice {
  values: string[];
  /** What the field's menu showed as chosen then. */
  shown: readonly string[];
  /** The field's value before the person's picks that no send has saved yet: the difference is what is still theirs to send. */
  base: readonly string[];
  /** The issue as the page showed it then. */
  over: Values;
  /** The field holds a list, of which the person added and removed some. */
  isList: boolean;
  /** Whether the menu goes on showing a list that was not saved for this reason, to be put right one value at a time. */
  staysInMenu: (error: Error) => boolean;
  send: (choice: Choice) => Promise<unknown>;
}

/** What a list's choice sends by: the values wanted, and those the additions and removals are told from. */
export type ListChoice = Pick<Choice, 'values' | 'shown' | 'base' | 'isList'>;

/** A write of this page that landed: the `updated_at` it was sent over and the one it left, and the values it replaced and left. */
interface Landing {
  sentOver: string;
  leftAt: string;
  moved: ReadonlyMap<IssueFieldName, { from: readonly string[]; to: readonly string[] }>;
}

interface FieldState {
  running: Choice | null;
  waiting: Choice | null;
  outcome: { choice: Choice; error: Error | null } | null;
}

const IDLE: FieldState = { running: null, waiting: null, outcome: null };

/** What a field of an issue holds, as its menu's values; none for no value. */
export function valuesOf(issue: Values, field: IssueFieldName): string[] {
  if (field === 'state') return [String(issue['state'] ?? ''), String(issue['status'] ?? '')];
  const value = issue[field];
  if (Array.isArray(value)) return value.map(String);
  return value === null || value === undefined || value === '' ? [] : [String(value)];
}

export const sameValues = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/**
 * What a choice sends over `held`, the field's value now: a list keeps what the person did not touch, such as a mark the server added.
 * What they changed since `shown` counts beside what they changed since `base`, as a send that failed may have been saved after all.
 */
export function valuesToSend({ values, shown, base, isList }: ListChoice, held: readonly string[]): string[] {
  if (!isList) return values;
  const untouched = held.filter((value) => values.includes(value) || !(base.includes(value) || shown.includes(value)));
  const added = values.filter((value) => !held.includes(value) && !(base.includes(value) && shown.includes(value)));
  return [...untouched, ...added];
}

/** The base of a pick made over `pick`, which no send has saved: what `pick` and those before it added and removed is still the person's to send. */
function baseAfter({ values, shown, base }: Choice): string[] {
  const neverAdded = values.filter((value) => base.includes(value) && shown.includes(value));
  const removed = [...new Set([...base, ...shown])].filter((value) => !values.includes(value));
  return [...neverAdded, ...removed];
}

const spelling = (values: readonly string[]) => values.map((value) => value.replace(/\r\n?/g, '\n').trim().toLowerCase());

/** The value a landed write left in a field it set: what the answer holds, but what was sent where the answer holds another single value, which the write did not set, or leaves a text out. */
function valueLeft(field: IssueFieldName, change: Values, after: Values): string[] {
  const held = valuesOf(after, field);
  const sent = valuesOf(change, field);
  return field === 'state' || isListField(field) || sameValues(spelling(sent), spelling(held)) ? held : sent;
}

/** The fields a write of `change` moves: those it sets, and on a local issue the labels with a type or a priority, as the server puts the triage mark right with them. */
function fieldsMovedBy(change: Values, before: Values): IssueFieldName[] {
  const set = fieldsSetBy(change);
  const marksTriage = !before['remote_id'] && (set.includes('type') || set.includes('priority'));
  return marksTriage ? [...new Set<IssueFieldName>([...set, 'labels'])] : set;
}

const askBeforeLeaving = (e: Event) => e.preventDefault();

export class IssueWrites {
  private last: Promise<unknown> = Promise.resolve();
  /** The writes in line that are no field's choice. */
  private others = 0;
  private warns = false;
  private fields: ReadonlyMap<ChoiceFieldName, FieldState> = new Map();
  private readonly listeners = new Set<() => void>();
  private readonly landings: Landing[] = [];

  /** Runs `write` once every write asked for before it has ended, however that ended. */
  run<T>(write: () => Promise<T>): Promise<T> {
    this.others += 1;
    this.warnWhileUnsent();
    return this.inLine(() => {
      this.others -= 1;
      this.warnWhileUnsent();
      return write();
    });
  }

  /** Takes a field's choice: the newest of those that wait replaces the others and keeps their place, and one that leaves nothing to change is not sent. */
  choose(field: ChoiceFieldName, { values, over, isList, staysInMenu, send }: Omit<Choice, 'shown' | 'base'>): void {
    const { running, waiting } = this.state(field);
    const saved = valuesOf(over, field);
    const isNoChange = sameValues(values, running?.values ?? saved);
    const unsaved = running ?? this.refusedInMenu(field);
    const next: Choice = {
      values,
      shown: waiting?.shown ?? this.chosen(field, over),
      base: waiting?.base ?? (unsaved ? baseAfter(unsaved) : saved),
      over: waiting?.over ?? over,
      isList,
      staysInMenu,
      send,
    };
    this.set(field, { running, waiting: isNoChange ? null : next, outcome: null });
    if (!isNoChange && waiting === null) void this.inLine(() => this.sendChoice(field));
  }

  /** `updatedAt` as the page read it, brought forward over this page's own writes since: for a write that replaces no value, as what somebody else changed meanwhile may be behind it. */
  current(updatedAt: string): string {
    return this.landings.reduce((now, { sentOver, leftAt }) => (sentOver === now ? leftAt : now), updatedAt);
  }

  /**
   * Those of `fields` whose value was changed under the person: `now` holds another one than `shown`, the issue as they were shown it,
   * and than what this page's own writes between the two reads left there.
   */
  changedElsewhere(fields: readonly IssueFieldName[], shown: Values, now: Values): IssueFieldName[] {
    const [shownAt, nowAt] = [String(shown['updated_at']), String(now['updated_at'])];
    const between = this.landings.filter(({ leftAt }) => shownAt < leftAt && leftAt <= nowAt);
    return fields.filter((field) => {
      const expected = between.reduce<readonly string[]>((held, { moved }) => {
        const move = moved.get(field);
        return move !== undefined && sameValues(held, move.from) ? move.to : held;
      }, valuesOf(shown, field));
      return !sameValues(expected, valuesOf(now, field));
    });
  }

  /** A write of `change` over `before`, the issue as last read, was answered with `after`, the whole issue: only the fields the write moves are its own. */
  landed(before: Values, change: Values, after: Values): void {
    const moved = fieldsMovedBy(change, before).map((field) => [field, { from: valuesOf(before, field), to: valueLeft(field, change, after) }] as const);
    this.landings.push({ sentOver: String(before['updated_at']), leftAt: String(after['updatedAt']), moved: new Map(moved) });
  }

  /** Drops what the fields' ended writes came to, which the person has seen. */
  forgetOutcomes(): void {
    for (const [field, state] of this.fields) this.set(field, { ...state, outcome: null });
  }

  choice(field: ChoiceFieldName): FieldChoice {
    const { running, waiting, outcome } = this.state(field);
    return { wanted: (waiting ?? running)?.values ?? null, outcome: outcome && { values: outcome.choice.values, error: outcome.error } };
  }

  /** What the field's menu shows as chosen over `issue`, as the page read it last. */
  chosen(field: ChoiceFieldName, issue: Values): string[] {
    return this.choice(field).wanted ?? this.refusedInMenu(field)?.values ?? valuesOf(issue, field);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Another value after each change to a field, and the same one until then. */
  readonly snapshot = () => this.fields;

  private async sendChoice(field: ChoiceFieldName): Promise<void> {
    const { waiting: choice, outcome } = this.state(field);
    if (choice === null) return;
    this.set(field, { running: choice, waiting: null, outcome });
    let error: Error | null = null;
    try {
      await choice.send(choice);
    } catch (thrown) {
      error = thrown instanceof Error ? thrown : new Error(String(thrown));
    }
    const { waiting } = this.state(field);
    this.set(field, { running: null, waiting: waiting && error === null ? { ...waiting, base: choice.values } : waiting, outcome: { choice, error } });
  }

  private refusedInMenu(field: ChoiceFieldName): Choice | null {
    const { outcome } = this.state(field);
    return outcome?.error && outcome.choice.isList && outcome.choice.staysInMenu(outcome.error) ? outcome.choice : null;
  }

  private inLine<T>(write: () => Promise<T>): Promise<T> {
    const turn = this.last.then(write);
    this.last = turn.catch(() => undefined);
    return turn;
  }

  private state(field: ChoiceFieldName): FieldState {
    return this.fields.get(field) ?? IDLE;
  }

  private set(field: ChoiceFieldName, state: FieldState): void {
    this.fields = new Map(this.fields).set(field, state);
    this.warnWhileUnsent();
    for (const listener of this.listeners) listener();
  }

  private warnWhileUnsent(): void {
    const isUnsent = this.others > 0 || [...this.fields.values()].some(({ waiting }) => waiting !== null);
    if (isUnsent === this.warns) return;
    this.warns = isUnsent;
    if (isUnsent) globalThis.addEventListener('beforeunload', askBeforeLeaving);
    else globalThis.removeEventListener('beforeunload', askBeforeLeaving);
  }
}

const lines = new Map<string, IssueWrites>();

/** The line of an issue's page: one for as long as the app is open, so a choice still waiting goes out after the person went to another page of it. */
export function issueWrites(id: string): IssueWrites {
  const line = lines.get(id) ?? new IssueWrites();
  lines.set(id, line);
  return line;
}
