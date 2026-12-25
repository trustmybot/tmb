// What the planner is told of the Human's changes to mirrored issues that GitHub did not take at once: how many wait and for whom,
// and each that an earlier build let give way to GitHub's newer change, once. Only the Human answers one, on a terminal, so the planner is told to ask.
import { changeLabel, type PendingChange, type Store } from "../record/index.ts";
import { runningName } from "../platform/index.ts";
import { loginsByRepo } from "../workspace/index.ts";
import { BEFORE_ANY_EVENT } from "./outside-changes.ts";
import { hasWithheldTitle, linkTo, quoted, strangerOf, titleOf, TITLES_WITHHELD_LINE } from "./post-author.ts";

export const PENDING_NEWS_HEADING = "## The user's changes GitHub did not take";
/** The most changes that were not applied named at once; the rest are named the next time, so none is left out. */
export const PENDING_NEWS_MAX = 10;

/**
 * The section, and marks what it says as told; empty when there is nothing to say. `atStart` counts what waits whenever anything
 * does; else it is counted only when one began to wait since the planner was last told. The read and the mark are one
 * transaction, so two sessions name each change that was not applied once. A record never told of any names them all.
 */
export function takePendingNews(store: Store, atStart: boolean): string {
  return store.transaction(() => {
    const told = store.pendingToldThrough() ?? BEFORE_ANY_EVENT;
    const newest = store.newestEventId();
    if (newest === null) return "";
    const live = store.pendingChanges.outstanding(null);
    const events = newest > told ? store.outsideEvents(told, ["pending_change"]) : [];
    const gaveWay = events.filter(({ data }) => data.state === "superseded");
    const changes = gaveWay.map(({ recordId }) => store.pendingChanges.get(recordId)!);
    const named = changes.slice(0, PENDING_NEWS_MAX);
    const beganToWait = events.some(({ recordId, data }) => data.state !== undefined && live.some(({ id }) => id === recordId));
    // With some left for the next time, told only up to the last one named.
    const through = gaveWay.length > named.length ? gaveWay[named.length - 1]!.id : newest;
    if (through > told) store.setPendingToldThrough(through);
    const parts = [...(live.length > 0 && (atStart || beganToWait) ? [waitingLine(live)] : []), ...(named.length === 0 ? [] : [gaveWayPart(store, named, changes.length - named.length)])];
    return parts.length === 0 ? "" : `${PENDING_NEWS_HEADING}\n\n${parts.join("\n\n")}`;
  });
}

/** How many wait for the Human's answer and how many for GitHub, and the command. */
function waitingLine(live: readonly PendingChange[]): string {
  const toAnswer = live.filter(({ state }) => state === "conflict").length;
  const ask = toAnswer === 0 ? "The user can take one back there" : "Ask the user to answer there, in their own terminal";
  return `Waiting for the user's answer: ${toAnswer}. Waiting for GitHub: ${live.length - toAnswer}. \`${runningName()} sync pending\` lists them. ${ask}; you cannot answer or take one back yourself.`;
}

/** Each change that was not applied, by its field and its issue; a stranger's title is withheld. */
function gaveWayPart(store: Store, changes: readonly PendingChange[], left: number): string {
  const logins = loginsByRepo(store);
  const lines = changes.map((change) => {
    const { issueId } = change;
    const issue = store.getIssue(issueId)!;
    // A withheld title comes with the link already.
    const link = strangerOf(store, "issue", issueId, logins) === null ? linkTo(issue.remoteUrl) : "";
    return `- ${changeLabel(change)} of ${issueId} ${titleOf(store, issue, logins, quoted)}${link}`;
  });
  if (left > 0) lines.push(`- and ${left} more, named the next time`);
  const text = lines.join("\n");
  const withheld = hasWithheldTitle(text) ? `\n\n${TITLES_WITHHELD_LINE}` : "";
  return `Not applied, as GitHub's newer change stands. Tell the user each of these edits of theirs was not applied:\n\n${text}${withheld}`;
}
