// Which of the items a whole read brings in are old, so that the planner is told of them in a count and not one by
// one. The rule is here alone: the fold asks it of each new row, and what a poll leaves for a later one carries `lastPoll`.
// docs/architecture/TRAJECTORY.md, "Which items of a whole read are old", says it in words.

/**
 * How long before the last poll an item must have last changed to be old. The day covers the ways an earlier poll can have
 * run and still not seen a change as news: the account's teams are read once an hour, this machine's clock may be ahead of
 * the remote's, and a poll may have been cut short.
 */
export const OLD_MARGIN_MS = 24 * 60 * 60_000;

/** On what a poll left for a later one: when the last poll before the whole read that noted it began. Left out when an ordinary poll noted it, which makes it news. */
export type Noted = { lastPoll?: string };

/** Two notes of one thing as one: news when either is, else as the earlier says. */
export function mergeNoted(a: Noted, b: Noted): Noted {
  if (a.lastPoll === undefined || b.lastPoll === undefined) return {};
  return { lastPoll: a.lastPoll < b.lastPoll ? a.lastPoll : b.lastPoll };
}

type ItemKind = "issue" | "pull_request";

/**
 * The rule, for one poll. An item is old when a whole read brings it in, the remote last changed it more than
 * OLD_MARGIN_MS before the last poll began, and no earlier poll had noted it as waiting. A comment is judged so by its own
 * last change and its item's note. One that waits from an earlier whole read is still judged by the poll before that read.
 */
export class OldItems {
  private readonly noted = new Map<string, Noted>();
  /** The note of the searches for reviews that wait: which pull requests they would have found is not known, so a whole read judges every one by it. */
  private search: Noted | null = null;

  /** `lastPoll`: when the last poll before the whole read that this poll makes, or goes on with, began; null for an ordinary poll, or when that is not known. */
  constructor(private readonly lastPoll: string | null) {}

  /** Notes an item that waits, by its number or its remote id. */
  note(kind: ItemKind, key: number | string, noted: Noted): void {
    const before = this.noted.get(`${kind} ${key}`);
    this.noted.set(`${kind} ${key}`, before === undefined ? noted : mergeNoted(before, noted));
  }

  /** Notes that a search for reviews waits from before this poll. */
  noteSearch(noted: Noted): void {
    this.search = this.search === null ? noted : mergeNoted(this.search, noted);
  }

  /** What to keep with an item of these keys that this poll leaves for a later one; with no key, with a search for reviews. */
  noteFor(kind: ItemKind, ...keys: (number | string)[]): Noted {
    const waited = keys.flatMap((key) => this.noted.get(`${kind} ${key}`) ?? []);
    if (this.lastPoll !== null && kind === "pull_request" && this.search !== null) waited.push(this.search);
    if (waited.length > 0) return waited.reduce(mergeNoted);
    return this.lastPoll === null ? {} : { lastPoll: this.lastPoll };
  }

  /** Whether what the remote last changed at `changedAt`, an item of these keys or a comment on it, is old. */
  isOld(changedAt: string, kind: ItemKind, ...keys: (number | string)[]): boolean {
    const { lastPoll } = this.noteFor(kind, ...keys);
    return lastPoll !== undefined && Date.parse(changedAt) < Date.parse(lastPoll) - OLD_MARGIN_MS;
  }
}
