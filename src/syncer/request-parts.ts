// What the reads of many commits' checks share, of a base branch and of a pull request: a request the remote refuses is made again for
// half as many commits, and what it refuses even alone is asked for less and less often.
import type { Refusal } from "./reader.ts";

/** Since when something is asked for again and again to no end, and when it last was. */
export type Retry = { since: string; last: string };
/** Whether it is due again: each wait is as long as it has been asked for. */
export const isRetryDue = ({ since, last }: Retry, now: Date): boolean => now.getTime() - Date.parse(last) >= Date.parse(last) - Date.parse(since);

const NO_REMOTE: readonly Refusal["cannot"][] = ["no_client", "no_sign_in", "no_network"];
/** Whether a failure says nothing of how much was asked for, so that asking for less is no use: the remote asked for a wait, or was not reached. */
export const endsAsking = ({ cannot, waitUntil }: Refusal): boolean => waitUntil !== null || NO_REMOTE.includes(cannot);

/** How many commits a request may hold where the remote refused more, and since when. */
export type SizeKept = { commits: number; since: string };
/** How long a size is kept, before the most is tried again. */
const SIZE_KEPT_MS = 24 * 60 * 60_000;
export const isSizeKept = ({ since }: SizeKept, now: Date): boolean => now.getTime() - Date.parse(since) < SIZE_KEPT_MS;

/** A size on trial: how many commits a request holds now, and how many are left of those the refused request asked for. */
export type SizeTrial = { commits: number; left: number };

/** How many commits the next request asks for. */
export class RequestSize {
  /** The size that worked, null while the most is not known to be refused. */
  worked: SizeKept | null;
  current: number;
  private left: number | null;

  constructor(private readonly most: number, kept: SizeKept | undefined, private readonly now: Date, trial?: SizeTrial) {
    this.worked = kept !== undefined && isSizeKept(kept, now) ? kept : null;
    this.current = trial?.commits ?? this.worked?.commits ?? most;
    this.left = trial?.left ?? null;
  }

  get trial(): SizeTrial | null {
    return this.left === null ? null : { commits: this.current, left: this.left };
  }

  /** After a request for this many was refused. */
  halve(asked: number): void {
    this.left ??= asked;
    this.current = Math.floor(asked / 2);
  }

  /** Counts commits as read. Once all that the refused request asked for were, their number was at fault, and the current size is the one that worked. */
  took(commits: number): void {
    if (this.left === null) return;
    this.left -= commits;
    if (this.left <= 0) this.endTrial();
  }

  endTrial(): void {
    if (this.left !== null) this.worked = { commits: this.current, since: this.now.toISOString() };
    this.left = null;
  }

  /** Back to the size before the halving, once one commit was at fault and not how many were asked for. */
  restore(): void {
    this.current = this.worked?.commits ?? this.most;
    this.left = null;
  }

  /** The current size as it is kept, undefined for the most. */
  kept(): SizeKept | undefined {
    if (this.current >= this.most) return undefined;
    return this.current === this.worked?.commits ? this.worked : { commits: this.current, since: this.now.toISOString() };
  }
}
