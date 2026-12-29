// How far the read of a large pull request's checks came, kept between polls: which commits are still to read, and of those read only what
// can still decide how a failure ended. The commits are read from the newest to the oldest. When the pull request changed since the last poll, the
// newest are read again first, with those pushed meanwhile, and what they give replaces what was kept of them.
import { type CheckPass, emptySyncRow, type FailedCheck, type PassesAround, type Store } from "../engine/index.ts";
import type { NamedPass } from "./github.ts";
import { isRetryDue, isSizeKept, type Retry, type SizeKept, type SizeTrial } from "./request-parts.ts";

/** The sync_state row of the pull requests not read in one request: what is kept of each in `resume`, by remote id. */
export const PULL_REQUEST_PARTS_ROW = "failed_checks_parts";

/** Some commits next to each other still to read: those older than the cursor `before`, null for the newest, up to the commit `until`, null for the oldest. */
type Gap = { before: string | null; until: string | null };

/** How far one read came. */
type PlaceKept = {
  /** The newest first. */
  gaps: Gap[];
  /** The newest commit read. */
  newest: string | null;
  /** The commit just older than the newest request's commits, null while it was not read: where a second read of those stops. */
  under: string | null;
  /** The newest commits on which a check still ran when they were read, with their node ids; `isAgain`: read a second time since. */
  running?: Record<string, RunningCommit>;
  /** Set once every commit was read or could not be, while the latter wait. */
  isOver?: boolean;
  /** The commits read that still matter, oldest first, by the start of their ids. */
  order: string[];
  /** The passes that still matter, by the check's name: the commit and the time of each. */
  passes: Record<string, [commit: string, at: string][]>;
  /** The remote ids of the failures found, only of a pull request some of whose failures are the base branch's. */
  own?: string[];
  /** Set while smaller requests than the one refused are tried. */
  trial?: SizeTrial;
};

type RunningCommit = { id: string; isAgain?: boolean };
/** A commit with its node id. */
export type CommitId = { id: string; oid: string };

/** What the record says of a pull request: its head commit, whether it is open, when it changed on the remote and the result of its checks. It changed when any of them did. */
export type PullRequestNow = { head: string | null; isOpen: boolean; changedAt: string | null; checks: string | null };
export const isUnchanged = (a: PullRequestNow, b: PullRequestNow): boolean => a.head === b.head && a.isOpen === b.isOpen && a.changedAt === b.changedAt && a.checks === b.checks;

/** What is kept of one pull request, with what the record said of it at its last read. */
export type PartsKept = PullRequestNow & {
  /** How many commits a request may hold, kept for a day. */
  size?: SizeKept;
  /** Set while reads of it give no commit at all. */
  retry?: Retry;
  /** The commits that could not be read even alone, with their node ids. */
  unread?: Record<string, Retry & { id: string }>;
  place?: PlaceKept;
};

/** The most commits with a running check that are kept to be read a second time, the newest. */
const RUNNING_MAX = 20;

/** Enough of a commit's id to tell it from the others of its pull request. */
const SHORT_ID = 12;

const rowOf = (store: Store, remote: string) => store.mirror.syncRows(remote).find((row) => row.list === PULL_REQUEST_PARTS_ROW);

/** What is kept of the pull requests not read in one request, by remote id; none when the row is missing or unreadable. */
export function partsOf(store: Store, remote: string): Record<string, PartsKept> {
  try {
    const kept = JSON.parse(rowOf(store, remote)?.resume ?? "{}") as unknown;
    return kept !== null && typeof kept === "object" && !Array.isArray(kept) ? (kept as Record<string, PartsKept>) : {};
  } catch {
    return {};
  }
}

function putParts(store: Store, remote: string, change: (parts: Record<string, PartsKept>) => Record<string, PartsKept>): void {
  store.transaction(() => {
    const row = rowOf(store, remote);
    const parts = change(partsOf(store, remote));
    const resume = Object.keys(parts).length === 0 ? null : JSON.stringify(parts);
    if (resume !== (row?.resume ?? null)) store.mirror.putSyncRow({ ...(row ?? emptySyncRow(remote, PULL_REQUEST_PARTS_ROW)), resume });
  });
}

/** Keeps this of one pull request, nothing when null. */
export const keepParts = (store: Store, remote: string, id: string, kept: PartsKept | null): void =>
  putParts(store, remote, ({ [id]: _, ...others }) => (kept === null ? others : { ...others, [id]: kept }));

/** Drops what is kept of the pull requests no longer asked for; of an open one the size that worked stays, for its next read. */
export function dropPartsBut(store: Store, remote: string, asked: ReadonlySet<string>, now: Date): void {
  putParts(store, remote, (parts) =>
    Object.fromEntries(
      Object.entries(parts).flatMap(([id, kept]): [string, PartsKept][] => {
        if (asked.has(id)) return [[id, kept]];
        const { place: _place, unread: _unread, retry: _retry, ...rest } = kept;
        const isOpen = store.mirror.findMirrored("pull_request", id)?.state === "open";
        return isOpen && kept.size !== undefined && isSizeKept(kept.size, now) ? [[id, { ...rest, isOpen }]] : [];
      }),
    ),
  );
}

/** Whether a pull request did not change since its last read and that read has nothing more to do yet. `isWhole`: it is to be read anew once read to its end. */
export function isHeldBack(kept: PartsKept | undefined, pullRequest: PullRequestNow, isWhole: boolean, now: Date): boolean {
  if (kept === undefined || !isUnchanged(kept, pullRequest)) return false;
  if (kept.retry !== undefined) return !isRetryDue(kept.retry, now);
  return !isWhole && kept.place?.isOver === true && !Object.values(kept.unread ?? {}).some((unread) => isRetryDue(unread, now));
}

/**
 * The passes of a failure's own check around it: the first that ended after it, and the last before it. A
 * commit's place in the pull request decides, and the time only on one commit, or when the failing commit was
 * pushed away: a pass on an earlier commit that ended late fixes nothing.
 */
export function passesAround(check: Pick<FailedCheck, "name" | "headCommit" | "endedAt" | "createdAt">, passes: readonly NamedPass[], commits: readonly string[]): Pick<PassesAround, "nextPass" | "lastPass"> {
  const place = new Map(commits.map((commit, index) => [commit, index]));
  const failing = place.get(check.headCommit);
  const ended = Date.parse(check.endedAt ?? check.createdAt);
  const isLater = (pass: NamedPass): boolean => {
    const passing = place.get(pass.commit);
    return failing === undefined || passing === undefined || passing === failing ? Date.parse(pass.at) > ended : passing > failing;
  };
  let nextPass: CheckPass | null = null;
  let lastPass: CheckPass | null = null;
  for (const pass of passes) {
    if (pass.name !== check.name) continue;
    const { commit, at } = pass;
    if (isLater(pass)) {
      if (nextPass === null || Date.parse(at) < Date.parse(nextPass.at)) nextPass = { commit, at };
      continue;
    }
    const further = lastPass === null ? 1 : (place.get(commit) ?? 0) - (place.get(lastPass.commit) ?? 0);
    if (lastPass === null || further > 0 || (further === 0 && Date.parse(at) > Date.parse(lastPass.at))) lastPass = { commit, at };
  }
  return { nextPass, lastPass };
}

const LONG_AGO = "0001-01-01T00:00:00Z";
const LAST = "9999-12-31T00:00:00Z";
type Unended = Pick<FailedCheck, "id" | "name" | "headCommit" | "endedAt" | "createdAt">;

/** One read of a pull request's commits in parts, which may take several polls. */
export class PlaceInRead {
  private gaps: Gap[];
  private newest: string | null;
  /** The commits read, oldest first, those that could not be read included; without those that no longer matter. */
  private order: string[];
  private passes: NamedPass[];
  private under: string | null;
  private readonly running: Map<string, RunningCommit>;
  /** Every commit was read or could not be, in this poll. */
  private isOver = false;

  constructor(kept: PlaceKept | undefined, unended: readonly Unended[], unread: readonly string[]) {
    this.gaps = kept?.gaps ?? [{ before: null, until: null }];
    this.newest = kept?.newest ?? null;
    this.under = kept?.under ?? null;
    this.running = new Map(Object.entries(kept?.running ?? {}));
    this.passes = Object.entries(kept?.passes ?? {}).flatMap(([name, passes]) => passes.map(([commit, at]) => ({ name, commit, at })));
    const known = [...unread, ...this.running.keys(), ...this.ends(), ...unended.map(({ headCommit }) => headCommit), ...this.passes.map(({ commit }) => commit)];
    const byShortId = new Map(known.map((commit) => [commit.slice(0, SHORT_ID), commit]));
    this.order = (kept?.order ?? []).flatMap((short) => byShortId.get(short) ?? []);
  }

  /** The commits to read next, null once all were. */
  get gap(): Gap | null {
    return this.gaps[0] ?? null;
  }

  get hasBegun(): boolean {
    return this.newest !== null;
  }

  holds(commit: string): boolean {
    return this.order.includes(commit);
  }

  /**
   * The pull request changed: the commits of the newest request count as not read, so they are read again first, with those pushed since.
   * Only that one request's, so however often it changes, each poll also comes to older ones.
   */
  lookAgain(): void {
    const [gap] = this.gaps;
    if (gap?.before === null) return;
    if (this.under !== null) this.gaps.unshift({ before: null, until: this.under });
    else if (gap === undefined) this.gaps.push({ before: null, until: null });
    else gap.before = null;
    this.newest = this.gaps[0]!.until;
    this.under = null;
    this.order = this.newest === null ? [] : this.order.slice(0, this.order.indexOf(this.newest) + 1);
    this.passes = this.passes.filter(({ commit }) => this.order.includes(commit));
    for (const commit of this.running.keys()) if (!this.order.includes(commit)) this.running.delete(commit);
  }

  /** Takes the newest commits of the gap, oldest first, as read; the gap goes on `before` there. */
  take(commits: readonly string[], before: string | null, passes: readonly NamedPass[]): void {
    const gap = this.gaps[0]!;
    if (gap.before === null) this.newest = commits.at(-1) ?? this.newest;
    else this.under ??= commits.at(-1) ?? null;
    this.order.splice(gap.until === null ? 0 : this.order.indexOf(gap.until) + 1, 0, ...commits);
    this.passes.push(...passes);
    gap.before = before ?? gap.before;
  }

  /** Takes the passes of commits read by themselves, in place of those known of them. */
  takeLate(commits: readonly string[], passes: readonly NamedPass[]): void {
    this.passes = [...this.passes.filter(({ commit }) => !commits.includes(commit)), ...passes];
  }

  /** Notes on which of the commits just taken a check still runs. */
  noteRunning(commits: readonly CommitId[]): void {
    for (const { id, oid } of commits) this.running.set(oid, { id });
    const newest = this.order.filter((commit) => this.running.has(commit)).slice(-RUNNING_MAX);
    for (const commit of this.running.keys()) if (!newest.includes(commit)) this.running.delete(commit);
  }

  /** The commits on which a check still ran, not read a second time, the newest first. */
  get runningToRead(): CommitId[] {
    return this.order.toReversed().flatMap((oid) => {
      const commit = this.running.get(oid);
      return commit === undefined || commit.isAgain === true ? [] : [{ id: commit.id, oid }];
    });
  }

  /** The commits were read a second time: those of `stillRunning` are kept in case the read waits for others. */
  readAgain(commits: readonly CommitId[], stillRunning: readonly CommitId[]): void {
    for (const { oid } of commits) this.running.delete(oid);
    for (const { id, oid } of stillRunning) this.running.set(oid, { id, isAgain: true });
  }

  /** Whether a failure with no later pass may still get one, as a check still ran. */
  get isAnyRunning(): boolean {
    return this.running.size > 0;
  }

  /** Every commit was read or could not be, so what still runs is as it would be had all been read now. */
  end(isWaiting: boolean): void {
    this.isOver = isWaiting;
    if (!isWaiting) this.running.clear();
    for (const [oid, { id }] of this.running) this.running.set(oid, { id });
  }

  /** The gap was read to its end. When its last commit was not there, a rewritten branch no longer holds it nor any older one known, and all it holds now was read. */
  close(isUntilThere: boolean): void {
    const { until } = this.gaps.shift()!;
    if (isUntilThere) this.under ??= until;
    if (until === null || isUntilThere) return;
    this.gaps = [];
    this.under = null;
    this.order = this.order.slice(this.order.indexOf(until) + 1);
    this.passes = this.passes.filter(({ commit }) => this.order.includes(commit));
  }

  /** The passes around a failure once every commit that decides them was read, null until then. A last pass that a commit not read may come after is left out. */
  passesOf(check: Unended, unread: ReadonlySet<string>): Pick<PassesAround, "nextPass" | "lastPass"> | null {
    const isEnd = this.gaps.length === 0;
    const at = this.order.indexOf(check.headCommit);
    const toReadAgain = this.isOver ? [] : [...this.running.keys()];
    const missing = this.order.flatMap((commit, index) => (unread.has(commit) || toReadAgain.includes(commit) ? [index] : []));
    if (at === -1 ? !isEnd || missing.length > 0 : this.gaps.some(({ until }) => until !== null) || missing.some((index) => index >= at)) return null;
    const { nextPass, lastPass } = passesAround(check, this.passes, this.order);
    const isLastSure = lastPass !== null && !missing.some((index) => index < at && index > this.order.indexOf(lastPass.commit));
    if ((!isEnd || toReadAgain.length > 0) && (nextPass === null || !isLastSure)) return null;
    return { nextPass, lastPass: isLastSure ? lastPass : null };
  }

  /** What to keep: of the passes, those that are around a failure not ended yet, or can be around one on a commit still to read. */
  kept(unended: readonly Unended[], unread: readonly string[]): PlaceKept {
    const ends = [...new Set([...this.ends(), ...[...unread, ...this.running.keys()].filter((commit) => this.holds(commit))])];
    // Those of the newest request's commits and of those with a running check may be read again, and then others count.
    const steadyTo = this.order.indexOf(this.under ?? this.gap?.until ?? "");
    const steady = this.passes.filter(({ commit }) => !this.running.has(commit) && this.order.indexOf(commit) <= steadyTo);
    const toCome = [...new Set(this.passes.map(({ name }) => name))].flatMap((name) => [
      { name, headCommit: "", endedAt: LONG_AGO, createdAt: LONG_AGO },
      ...ends.map((headCommit) => ({ name, headCommit, endedAt: LAST, createdAt: LAST })),
    ]);
    const passes: Record<string, Map<string, [string, string]>> = {};
    const keep = (name: string, { commit, at }: CheckPass): void => void (passes[name] ??= new Map()).set(`${commit} ${at}`, [commit, at]);
    for (const known of [this.passes, steady])
      for (const check of [...unended, ...toCome]) {
        const { nextPass, lastPass } = passesAround(check, known, this.order);
        for (const pass of [nextPass, lastPass]) if (pass !== null) keep(check.name, pass);
      }
    for (const pass of this.passes) if (this.running.has(pass.commit)) keep(pass.name, pass);
    const kept = Object.fromEntries(Object.entries(passes).map(([name, each]) => [name, [...each.values()]]));
    const matter = new Set([...ends, ...unended.map(({ headCommit }) => headCommit), ...Object.values(kept).flatMap((each) => each.map(([commit]) => commit))]);
    const running = this.running.size === 0 ? {} : { running: Object.fromEntries(this.running) };
    return { gaps: this.gaps, newest: this.newest, under: this.under, ...running, ...(this.isOver ? { isOver: true } : {}), order: this.order.filter((commit) => matter.has(commit)).map((commit) => commit.slice(0, SHORT_ID)), passes: kept };
  }

  /** The commits read next to which others are still to come. */
  private ends(): string[] {
    return [this.newest, this.under, ...this.gaps.map(({ until }) => until)].flatMap((commit) => commit ?? []);
  }
}
