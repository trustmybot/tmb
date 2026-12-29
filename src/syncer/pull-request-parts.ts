// How far the read of a large pull request's checks came, kept between polls: which commits are still to read, and of those read only what
// can still decide how a failure ended. The commits are read from the newest to the oldest, those pushed meanwhile first.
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
  /** The commits read that still matter, oldest first, by the start of their ids. */
  order: string[];
  /** The passes that still matter, by the check's name: the commit and the time of each. */
  passes: Record<string, [commit: string, at: string][]>;
  /** The remote ids of the failures found, only of a pull request some of whose failures are the base branch's. */
  own?: string[];
  /** Set while smaller requests than the one refused are tried. */
  trial?: SizeTrial;
};

/** What is kept of one pull request. */
export type PartsKept = {
  /** Its head commit and whether it was open, as the record held them at its last read. */
  head: string | null;
  isOpen: boolean;
  /** How many commits a request may hold, kept for a day. */
  size?: SizeKept;
  /** Set while reads of it give no commit at all. */
  retry?: Retry;
  /** The commits that could not be read even alone, with their node ids. */
  unread?: Record<string, Retry & { id: string }>;
  place?: PlaceKept;
};
/** What the record says of a pull request now. */
export type PullRequestNow = Pick<PartsKept, "head" | "isOpen">;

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
        const isOpen = store.mirror.findMirrored("pull_request", id)?.state === "open";
        return isOpen && kept.size !== undefined && isSizeKept(kept.size, now) ? [[id, { head: kept.head, isOpen, size: kept.size }]] : [];
      }),
    ),
  );
}

/** Whether a pull request did not change since its last read and that read has nothing more to do yet. `isWhole`: it is to be read anew once read to its end. */
export function isHeldBack(kept: PartsKept | undefined, { head, isOpen }: PullRequestNow, isWhole: boolean, now: Date): boolean {
  if (kept === undefined || kept.head !== head || kept.isOpen !== isOpen) return false;
  if (kept.retry !== undefined) return !isRetryDue(kept.retry, now);
  return !isWhole && kept.place?.gaps.length === 0 && !Object.values(kept.unread ?? {}).some((unread) => isRetryDue(unread, now));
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

  constructor(kept: PlaceKept | undefined, unended: readonly Unended[], unread: readonly string[]) {
    this.gaps = kept?.gaps ?? [{ before: null, until: null }];
    this.newest = kept?.newest ?? null;
    this.passes = Object.entries(kept?.passes ?? {}).flatMap(([name, passes]) => passes.map(([commit, at]) => ({ name, commit, at })));
    const known = [...unread, ...this.ends(), ...unended.map(({ headCommit }) => headCommit), ...this.passes.map(({ commit }) => commit)];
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

  /** The head commit changed: what is newer than the newest commit read is read first. */
  push(): void {
    if (this.gap?.before !== null) this.gaps.unshift({ before: null, until: this.newest });
  }

  /** Takes the newest commits of the gap, oldest first, as read; the gap goes on `before` there. */
  take(commits: readonly string[], before: string | null, passes: readonly NamedPass[]): void {
    const gap = this.gaps[0]!;
    if (gap.before === null) this.newest = commits.at(-1) ?? this.newest;
    this.order.splice(gap.until === null ? 0 : this.order.indexOf(gap.until) + 1, 0, ...commits);
    this.passes.push(...passes);
    gap.before = before ?? gap.before;
  }

  /** Takes the passes of a commit that could not be read before. */
  takeLate(passes: readonly NamedPass[]): void {
    this.passes.push(...passes);
  }

  /** The gap was read to its end. When its last commit was not there, a rewritten branch no longer holds it nor any older one known, and all it holds now was read. */
  close(isUntilThere: boolean): void {
    const { until } = this.gaps.shift()!;
    if (until === null || isUntilThere) return;
    this.gaps = [];
    this.order = this.order.slice(this.order.indexOf(until) + 1);
    this.passes = this.passes.filter(({ commit }) => this.order.includes(commit));
  }

  /** The passes around a failure once every commit that decides them was read, null until then. A last pass that a commit not read may come after is left out. */
  passesOf(check: Unended, unread: ReadonlySet<string>): Pick<PassesAround, "nextPass" | "lastPass"> | null {
    const isEnd = this.gaps.length === 0;
    const at = this.order.indexOf(check.headCommit);
    const missing = this.order.flatMap((commit, index) => (unread.has(commit) ? [index] : []));
    if (at === -1 ? !isEnd || missing.length > 0 : this.gaps.some(({ until }) => until !== null) || missing.some((index) => index >= at)) return null;
    const { nextPass, lastPass } = passesAround(check, this.passes, this.order);
    const isLastSure = lastPass !== null && !missing.some((index) => index < at && index > this.order.indexOf(lastPass.commit));
    if (!isEnd && (nextPass === null || !isLastSure)) return null;
    return { nextPass, lastPass: isLastSure ? lastPass : null };
  }

  /** What to keep: of the passes, those that are around a failure not ended yet, or can be around one on a commit still to read. */
  kept(unended: readonly Unended[], unread: readonly string[]): PlaceKept {
    const ends = [...new Set([...this.ends(), ...unread.filter((commit) => this.holds(commit))])];
    const toCome = [...new Set(this.passes.map(({ name }) => name))].flatMap((name) => [
      { name, headCommit: "", endedAt: LONG_AGO, createdAt: LONG_AGO },
      ...ends.map((headCommit) => ({ name, headCommit, endedAt: LAST, createdAt: LAST })),
    ]);
    const passes: Record<string, Map<string, [string, string]>> = {};
    for (const check of [...unended, ...toCome]) {
      const { nextPass, lastPass } = passesAround(check, this.passes, this.order);
      for (const pass of [nextPass, lastPass]) if (pass !== null) (passes[check.name] ??= new Map()).set(`${pass.commit} ${pass.at}`, [pass.commit, pass.at]);
    }
    const kept = Object.fromEntries(Object.entries(passes).map(([name, each]) => [name, [...each.values()]]));
    const matter = new Set([...ends, ...unended.map(({ headCommit }) => headCommit), ...Object.values(kept).flatMap((each) => each.map(([commit]) => commit))]);
    return { gaps: this.gaps, newest: this.newest, order: this.order.filter((commit) => matter.has(commit)).map((commit) => commit.slice(0, SHORT_ID)), passes: kept };
  }

  /** The commits read next to which others are still to come. */
  private ends(): string[] {
    return [this.newest, ...this.gaps.map(({ until }) => until)].flatMap((commit) => commit ?? []);
  }
}
