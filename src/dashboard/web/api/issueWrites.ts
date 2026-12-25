// The one line every write of an issue's page waits in: a write starts once the one before it is answered and the page has read the issue
// again, so no two race over one `updated_at`. The choices of the sidebar's fields wait here too, one per field. It lives in the page's memory only.

/** A field of an issue whose value is chosen in the page's sidebar. */
export type ChoiceFieldName = 'assignees' | 'labels' | 'type' | 'priority' | 'milestone';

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

interface Choice {
  values: string[];
  /** What the page showed as chosen when it was made: the difference is what the person changed. */
  from: readonly string[];
  /** What the record held then, brought forward over this page's own writes. */
  over: readonly string[];
  /** The field holds a list, of which the person added and removed some. */
  isList: boolean;
  send: (choice: Choice) => Promise<unknown>;
}

interface FieldState {
  running: Choice | null;
  waiting: Choice | null;
  outcome: FieldOutcome | null;
}

const IDLE: FieldState = { running: null, waiting: null, outcome: null };

/** What a field of an issue holds, as its menu's values; none for no value. */
export function valuesOf(issue: Readonly<Record<string, unknown>>, field: ChoiceFieldName): string[] {
  const value = issue[field];
  if (Array.isArray(value)) return value.map(String);
  return value === null || value === undefined || value === '' ? [] : [String(value)];
}

export const sameValues = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((value) => b.includes(value));

/** The choice as made over `held`, the field's value once a write of this page landed: a list keeps what the person did not touch, such as a mark the server added. */
function madeOver(choice: Choice, held: string[]): Choice {
  const { values, from, isList } = choice;
  const untouched = held.filter((value) => values.includes(value) || !from.includes(value));
  const added = values.filter((value) => !from.includes(value) && !held.includes(value));
  return { ...choice, values: isList ? [...untouched, ...added] : values, from: held, over: held };
}

const askBeforeLeaving = (e: Event) => e.preventDefault();

export class IssueWrites {
  private last: Promise<unknown> = Promise.resolve();
  /** The writes in line that are no field's choice. */
  private others = 0;
  private warns = false;
  private fields: ReadonlyMap<ChoiceFieldName, FieldState> = new Map();
  private readonly listeners = new Set<() => void>();
  /** Each `updated_at` a write of this page replaced, with the one it left. */
  private readonly successors = new Map<string, string>();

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
  choose(field: ChoiceFieldName, { values, saved, isList, send }: { values: string[]; saved: readonly string[] } & Pick<Choice, 'isList' | 'send'>): void {
    const { running, waiting } = this.state(field);
    const isNoChange = sameValues(values, running?.values ?? saved);
    this.set(field, { running, waiting: isNoChange ? null : { values, from: waiting?.from ?? running?.values ?? saved, over: waiting?.over ?? saved, isList, send }, outcome: null });
    if (!isNoChange && waiting === null) void this.inLine(() => this.sendChoice(field));
  }

  /** `updatedAt` as the page read it, brought forward over this page's own writes since: a change made elsewhere still makes it stale. */
  current(updatedAt: string): string {
    let now = updatedAt;
    for (let next = this.successors.get(now); next !== undefined; next = this.successors.get(now)) now = next;
    return now;
  }

  /** A write of this page over `updatedAt` left the issue as `after`; `before` is the issue as it was read then, left out when no read of that time is held. */
  landed(updatedAt: string, before: Readonly<Record<string, unknown>> | undefined, after: Readonly<Record<string, unknown>>): void {
    const leftAt = String(after['updatedAt']);
    if (leftAt !== updatedAt) this.successors.set(updatedAt, leftAt);
    if (before === undefined) return;
    for (const [field, state] of this.fields) {
      const { waiting } = state;
      if (waiting !== null && sameValues(waiting.over, valuesOf(before, field))) this.set(field, { ...state, waiting: madeOver(waiting, valuesOf(after, field)) });
    }
  }

  /** Drops what the fields' ended writes came to, which the person has seen. */
  forgetOutcomes(): void {
    for (const [field, state] of this.fields) this.set(field, { ...state, outcome: null });
  }

  choice(field: ChoiceFieldName): FieldChoice {
    const { running, waiting, outcome } = this.state(field);
    return { wanted: (waiting ?? running)?.values ?? null, outcome };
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
    this.set(field, { running: null, waiting: this.state(field).waiting, outcome: { values: choice.values, error } });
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
