// What the planner is told of the Human's changes to mirrored issues that GitHub did not take at once: how many wait and for whom,
// and each that an earlier build let give way to GitHub's newer change, once; and, at a session start, of the posts that were refused. Only the Human answers one, on a terminal, so the planner is told to ask.
import { changeLabel, type PendingChange, type PendingPost, type Store } from "../record/index.ts";
import { runningName } from "../platform/index.ts";
import { loginsByRepo } from "../workspace/index.ts";
import { sliceToSize, textSize, type TextUnit } from "./fit.ts";
import { BEFORE_ANY_EVENT } from "./outside-changes.ts";
import { hasWithheldTitle, linkTo, quoted, strangerOf, titleOf, TITLES_WITHHELD_LINE } from "./post-author.ts";

export const PENDING_NEWS_HEADING = "## The user's changes GitHub did not take";
/** The most changes that were not applied named at once; the rest are named the next time, so none is left out. */
export const PENDING_NEWS_MAX = 10;
/** The most refused posts a session start names; the rest are counted. */
const REFUSED_POSTS_NAMED = 3;

/** One read of pending news, fitted to any budget without marking items told yet. */
export type PendingNewsPlan = {
  /**
   * The section whose items fit in `budget` (unlimited when omitted), and the event id to mark told;
   * `through` is null when nothing should be marked. With `shorten` true (an empty turn's whole
   * budget), a first item longer than the remaining room is told shortened with the tool that shows
   * the rest so news always moves on.
   */
  fit(budget?: number, unit?: TextUnit, shorten?: boolean): { text: string; through: string | null };
};

/** Marks pending news up to `through` as told, never moving the cursor backwards. */
export function markPendingNewsTold(store: Store, through: string | null): void {
  if (through === null) return;
  const current = store.pendingToldThrough();
  if (current === null || through > current) store.setPendingToldThrough(through);
}

/**
 * Reads what the planner should be told of pending changes without marking them told yet, so a
 * caller with a budget can fit whole items and mark only what the text sent holds. Reading and
 * marking in two transactions (as a session start does) means two starts at the same moment may
 * tell an item twice and never lose one.
 */
export function readPendingNews(store: Store, atStart: boolean): PendingNewsPlan {
  const told = store.pendingToldThrough() ?? BEFORE_ANY_EVENT;
  const newest = store.newestEventId();
  if (newest === null) return { fit: () => ({ text: "", through: null }) };
  const live = store.pendingChanges.outstanding(null);
  const events = newest > told ? store.outsideEvents(told, ["pending_change"]) : [];
  const gaveWay = events.filter(({ data }) => data.state === "superseded");
  const changes = gaveWay.map(({ recordId }) => store.pendingChanges.get(recordId)!);
  const named = changes.slice(0, PENDING_NEWS_MAX);
  const beganToWait = events.some(({ recordId, data }) => data.state !== undefined && live.some(({ id }) => id === recordId));
  const refused = atStart ? store.pendingPosts.live().filter(({ state }) => state === "refused") : [];
  const waiting = [...(live.length > 0 && (atStart || beganToWait) ? [waitingLine(live)] : []), ...(refused.length > 0 ? [refusedLine(store, refused)] : [])].join("\n\n");
  const logins = loginsByRepo(store);
  const lines = named.map((change) => gaveWayLine(store, change, logins));

  const renderLines = (keptLines: readonly string[], left: number, includeWaiting: boolean = true): string => {
    const parts = [...(includeWaiting && waiting !== "" ? [waiting] : []), ...(keptLines.length === 0 ? [] : [gaveWayPart(keptLines, left)])];
    return parts.length === 0 ? "" : `${PENDING_NEWS_HEADING}\n\n${parts.join("\n\n")}`;
  };
  const render = (count: number): string => renderLines(lines.slice(0, count), changes.length - count);
  const throughFor = (count: number): string | null => {
    // With some left for the next time, told only up to the last one named.
    const through = gaveWay.length > count ? (count === 0 ? null : gaveWay[count - 1]!.id) : newest;
    return through !== null && through > told ? through : null;
  };

  return {
    fit(budget?: number, unit: TextUnit = "characters", shorten: boolean = false) {
      if (budget === undefined) return { text: render(named.length), through: throughFor(named.length) };
      for (let count = named.length; count >= 1; count -= 1) {
        const text = render(count);
        if (textSize(text, unit) <= budget) return { text, through: throughFor(count) };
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
          if (textSize(text, unit) <= budget) return { text, through: throughFor(1) };
        }
      }
      if (waiting !== "") {
        const text = render(0);
        if (textSize(text, unit) <= budget) return { text, through: throughFor(0) };
        return { text: "", through: null };
      }
      return { text: "", through: throughFor(0) };
    },
  };
}

/**
 * The section, and marks what it says as told; empty when there is nothing to say. `atStart` counts what waits whenever anything
 * does; else it is counted only when one began to wait since the planner was last told. The read and the mark are one
 * transaction, so two turns at once name each change that was not applied once (two session starts at the same moment read
 * and mark separately, so they may tell an item twice and never lose one). A record never told of any names them all.
 * With `budget`, whole items that fit are returned and marked told; with `shorten` true (an empty turn's whole budget), a
 * first item longer than the budget is told shortened with the tool that shows the rest.
 */
export function takePendingNews(store: Store, atStart: boolean, budget?: number, unit: TextUnit = "characters", shorten: boolean = true): string {
  return store.transaction(() => {
    const { text, through } = readPendingNews(store, atStart).fit(budget, unit, shorten);
    markPendingNewsTold(store, through);
    return text;
  });
}

/** How many wait for the Human's answer and how many for GitHub, and the command. */
function waitingLine(live: readonly PendingChange[]): string {
  const toAnswer = live.filter(({ state }) => state === "conflict").length;
  const ask = toAnswer === 0 ? "The user can take one back there" : "Ask the user to answer there, in their own terminal";
  return `Waiting for the user's answer: ${toAnswer}. Waiting for GitHub: ${live.length - toAnswer}. \`${runningName()} sync pending\` lists them. ${ask}; you cannot answer or take one back yourself.`;
}

/** How many posts were refused, and the first of them by their issue's id, each with why. */
function refusedLine(store: Store, refused: readonly PendingPost[]): string {
  const named = refused.slice(0, REFUSED_POSTS_NAMED).map(({ issueId, commentId, why }) => {
    const comment = commentId === null ? null : store.mirror.rowOf("comment", commentId)!;
    return `${comment === null ? `issue ${issueId}` : `a ${comment.kind} on issue ${comment.issue_id}`}, ${quoted(why ?? "no reason given")}`;
  });
  const more = refused.length > named.length ? `; and ${refused.length - named.length} more` : "";
  return `Issues, notes and decisions refused when posted on GitHub: ${refused.length} (${named.join("; ")}${more}). \`${runningName()} sync pending\` lists them. Tell the user; an edit of a refused issue sends it again.`;
}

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
