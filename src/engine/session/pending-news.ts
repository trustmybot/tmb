// What a planner session is told of the user's changes to mirrored issues that GitHub did not take at once: how many wait and for whom,
// and each that an earlier build let give way to GitHub's newer change, once to each session routing.ts delivered it to; and, at a session start, of the posts that were refused or wait as GitHub refuses access. Only the user answers one, on a terminal, so the planner is told to ask.
import { changeLabel, isAccessRefused, type PendingChange, type PendingPost, type Store, type StoredEvent, waitsForAccess } from "../record/index.ts";
import { runningName } from "../platform/index.ts";
import { loginsByRepo } from "../workspace/index.ts";
import { sliceToSize, textSize, type TextUnit } from "./fit.ts";
import { BEFORE_ANY_EVENT, markOutsideChangesTold, untoldNews } from "./outside-changes.ts";
import { hasWithheldTitle, linkTo, quoted, strangerOf, titleOf, TITLES_WITHHELD_LINE } from "./post-author.ts";

export const PENDING_NEWS_HEADING = "## The user's changes GitHub did not take";
/** The most changes that were not applied named at once; the rest are named the next time, so none is left out. */
export const PENDING_NEWS_MAX = 10;
/** The most posts of each kind of refusal a session start names; the rest are counted. */
const REFUSED_POSTS_NAMED = 3;

/** One read of pending news, fitted to any budget without marking items told yet. */
export type PendingNewsPlan = {
  /**
   * The section whose items fit in `budget` (unlimited when omitted), and the events whose deliveries to mark told,
   * none when nothing should be marked. With `shorten` true (an empty turn's whole
   * budget), a first item longer than the remaining room is told shortened with the tool that shows
   * the rest so news always moves on.
   */
  fit(budget?: number, unit?: TextUnit, shorten?: boolean): { text: string; told: readonly string[] };
};

/** What became of the user's changes, of these events: those that gave way to GitHub's newer change, and those that began a wait that still lasts. */
function newsOf(events: readonly StoredEvent[], live: readonly PendingChange[]): { gaveWay: StoredEvent[]; beganToWait: StoredEvent[] } {
  return {
    gaveWay: events.filter(({ data }) => data.state === "superseded"),
    beganToWait: events.filter(({ recordId, data }) => data.state !== undefined && live.some(({ id }) => id === recordId)),
  };
}

/** The events since `afterId` that a planner session is to be told of, for routing.ts to deliver. */
export function pendingNewsSince(store: Store, afterId: string): StoredEvent[] {
  const events = store.outsideEvents(afterId, ["pending_change"]);
  if (events.length === 0) return [];
  const { gaveWay, beganToWait } = newsOf(events, store.pendingChanges.outstanding(null));
  return [...gaveWay, ...beganToWait];
}

/**
 * Reads what the session should be told of pending changes, of what was delivered to it, without marking it told yet, so a
 * caller with a budget can fit whole items and mark only what the text sent holds. Reading and
 * marking in two transactions (as a session start does) means a start and a turn of one session at the same moment may
 * tell an item twice and never lose one.
 */
export function readPendingNews(store: Store, session: string | null, atStart: boolean): PendingNewsPlan {
  const { events } = untoldNews(store, session, ["pending_change"]);
  if (events.length === 0 && !atStart) return { fit: () => ({ text: "", told: [] }) };
  const live = store.pendingChanges.outstanding(null);
  const { gaveWay, beganToWait } = newsOf(events, live);
  const changes = gaveWay.map(({ recordId }) => store.pendingChanges.get(recordId)!);
  const named = changes.slice(0, PENDING_NEWS_MAX);
  const posts = atStart ? store.pendingPosts.live() : [];
  const refused = posts.filter(({ state }) => state === "refused");
  // Those GitHub itself refused come before those held back behind them.
  const noAccess = [...posts.filter(isAccessRefused), ...posts.filter((post) => waitsForAccess(post) && !isAccessRefused(post))];
  const waiting = [...(live.length > 0 && (atStart || beganToWait.length > 0) ? [waitingLine(live)] : []), ...(refused.length > 0 ? [refusedLine(store, refused)] : []), ...(noAccess.length > 0 ? [noAccessLine(store, noAccess)] : [])].join("\n\n");
  const logins = loginsByRepo(store);
  const lines = named.map((change) => gaveWayLine(store, change, logins));

  const renderLines = (keptLines: readonly string[], left: number, includeWaiting: boolean = true): string => {
    const parts = [...(includeWaiting && waiting !== "" ? [waiting] : []), ...(keptLines.length === 0 ? [] : [gaveWayPart(keptLines, left)])];
    return parts.length === 0 ? "" : `${PENDING_NEWS_HEADING}\n\n${parts.join("\n\n")}`;
  };
  const render = (count: number): string => renderLines(lines.slice(0, count), changes.length - count);
  const toldWith = (count: number): string[] => {
    // With some left for the next time, told only up to the last one named.
    const through = gaveWay.length > count ? (gaveWay[count - 1]?.id ?? BEFORE_ANY_EVENT) : null;
    return events.filter(({ id }) => through === null || id <= through).map(({ id }) => id);
  };

  return {
    fit(budget?: number, unit: TextUnit = "characters", shorten: boolean = false) {
      if (budget === undefined) return { text: render(named.length), told: toldWith(named.length) };
      for (let count = named.length; count >= 1; count -= 1) {
        const text = render(count);
        if (textSize(text, unit) <= budget) return { text, told: toldWith(count) };
      }
      if (shorten && named.length > 0) {
        const suffix = "… (cut to fit; issue_get shows the rest)";
        const suffixSize = textSize(suffix, unit);
        const first = named[0]!;
        const issue = store.getIssue(first.issueId)!;
        const link = strangerOf(store, "issue", first.issueId, logins) === null ? linkTo(issue.remoteUrl) : "";
        const compact = `- ${changeLabel(first)} of ${first.issueId}${link}`;
        const withheldExtra = hasWithheldTitle(lines[0]!) ? `\n\n${TITLES_WITHHELD_LINE}` : "";
        for (const includeWaiting of waiting === "" ? [false] : [true, false]) {
          const shell = renderLines([""], changes.length - 1, includeWaiting);
          const limit = budget - textSize(shell, unit) - textSize(withheldExtra, unit);
          if (limit - suffixSize <= 2) continue;
          const source = link !== "" && textSize(compact, unit) + suffixSize <= limit ? compact : lines[0]!;
          const prefix = sliceToSize(source, limit - suffixSize, unit).trimEnd();
          if (prefix === "" || prefix === "-") continue;
          const text = renderLines([`${prefix}${suffix}`], changes.length - 1, includeWaiting);
          if (textSize(text, unit) <= budget) return { text, told: toldWith(1) };
        }
      }
      if (waiting !== "") {
        const text = render(0);
        if (textSize(text, unit) <= budget) return { text, told: toldWith(0) };
        return { text: "", told: [] };
      }
      return { text: "", told: toldWith(0) };
    },
  };
}

/**
 * The section, and marks what it says as told; empty when there is nothing to say. `atStart` counts what waits whenever anything
 * does; else it is counted only when one began to wait that this session was not told of yet. The read and the mark are one
 * transaction, so two turns at once name each change that was not applied once.
 * With `budget`, whole items that fit are returned and marked told; with `shorten` true (an empty turn's whole budget), a
 * first item longer than the budget is told shortened with the tool that shows the rest.
 */
export function takePendingNews(store: Store, session: string | null, atStart: boolean, budget?: number, unit: TextUnit = "characters", shorten: boolean = true): string {
  // Most turns have nothing new, and take no write lock to find that out.
  if (!atStart && untoldNews(store, session, ["pending_change"]).events.length === 0) return "";
  return store.transaction(() => {
    const { text, told } = readPendingNews(store, session, atStart).fit(budget, unit, shorten);
    markOutsideChangesTold(store, session, told);
    return text;
  });
}

/** How many wait for the user's answer and how many for GitHub, and the command. */
function waitingLine(live: readonly PendingChange[]): string {
  const toAnswer = live.filter(({ state }) => state === "conflict").length;
  const ask = toAnswer === 0 ? "The user can take one back there" : "Ask the user to answer there, in their own terminal";
  return `Waiting for the user's answer: ${toAnswer}. Waiting for GitHub: ${live.length - toAnswer}. \`${runningName()} sync pending\` lists them. ${ask}; you cannot answer or take one back yourself.`;
}

/** How many posts these are, and the first of them by their issue's id, each with why. */
function countedPosts(store: Store, posts: readonly PendingPost[]): string {
  const named = posts.slice(0, REFUSED_POSTS_NAMED).map(({ issueId, commentId, why }) => {
    const comment = commentId === null ? null : store.mirror.rowOf("comment", commentId)!;
    return `${comment === null ? `issue ${issueId}` : `a ${comment.kind} on issue ${comment.issue_id}`}, ${quoted(why ?? "no reason given")}`;
  });
  const more = posts.length > named.length ? `; and ${posts.length - named.length} more` : "";
  return `${posts.length} (${named.join("; ")}${more}). \`${runningName()} sync pending\` lists them.`;
}

const refusedLine = (store: Store, refused: readonly PendingPost[]): string =>
  `Issues, notes and decisions refused when posted on GitHub: ${countedPosts(store, refused)} Tell the user; an edit of a refused issue sends it again.`;

const noAccessLine = (store: Store, waiting: readonly PendingPost[]): string =>
  `Issues, notes and decisions that wait as GitHub refuses access: ${countedPosts(store, waiting)} Tell the user; each sync tries again.`;

/** One change that was not applied, by its field and its issue; a stranger's title is withheld. */
function gaveWayLine(store: Store, change: PendingChange, logins: ReturnType<typeof loginsByRepo>): string {
  const { issueId } = change;
  const issue = store.getIssue(issueId)!;
  // A withheld title comes with the link already.
  const link = strangerOf(store, "issue", issueId, logins) === null ? linkTo(issue.remoteUrl) : "";
  return `- ${changeLabel(change)} of ${issueId} ${titleOf(store, issue, logins, quoted)}${link}`;
}

/** The rendered lines of changes that were not applied, with the count of those left for later. */
function gaveWayPart(kept: readonly string[], left: number): string {
  const lines = left > 0 ? [...kept, `- and ${left} more, named the next time`] : [...kept];
  const text = lines.join("\n");
  const withheld = hasWithheldTitle(text) ? `\n\n${TITLES_WITHHELD_LINE}` : "";
  return `Not applied, as GitHub's newer change stands. Tell the user each of these edits of theirs was not applied:\n\n${text}${withheld}`;
}
