// What the planner is told of the Human's changes to mirrored issues that GitHub did not take at once: how many wait and for whom,
// and each that gave way to GitHub's newer change, once. Only the Human answers one, on a terminal, so the planner is told to ask.
import { changeUnit, type PendingChange, pendingGroups, type Store } from "../record/index.ts";
import { runningName } from "../platform/index.ts";
import { loginsByRepo } from "../workspace/index.ts";
import { BEFORE_ANY_EVENT } from "./outside-changes.ts";
import { hasWithheldTitle, linkTo, quoted, strangerOf, titleOf, TITLES_WITHHELD_LINE } from "./post-author.ts";

export const PENDING_NEWS_HEADING = "## The Human's changes GitHub did not take";
/** The most changes that were not applied named at once, but that a state and its status are never parted; the rest are named the next time, so none is left out. */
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
    const live = store.pendingChanges.allLive();
    const events = newest > told ? store.outsideEvents(told, ["pending_change"]) : [];
    const gaveWay = events.filter(({ data }) => data.state === "superseded");
    const changes = gaveWay.map(({ recordId }) => store.pendingChanges.get(recordId)!);
    const named = changes.slice(0, wholeUnits(changes, PENDING_NEWS_MAX));
    const beganToWait = events.some(({ recordId, data }) => data.state !== undefined && live.some(({ id }) => id === recordId));
    // With some left for the next time, told only up to the last one named.
    const through = gaveWay.length > named.length ? gaveWay[named.length - 1]!.id : newest;
    if (through > told) store.setPendingToldThrough(through);
    const parts = [...(live.length > 0 && (atStart || beganToWait) ? [waitingLine(live)] : []), ...(named.length === 0 ? [] : [gaveWayPart(store, named, pendingGroups(changes.slice(named.length)).length)])];
    return parts.length === 0 ? "" : `${PENDING_NEWS_HEADING}\n\n${parts.join("\n\n")}`;
  });
}

/** How many of these changes to name when `max` are due: as many more as keep each state with its status. */
function wholeUnits(changes: readonly PendingChange[], max: number): number {
  const unitOf = ({ issueId, field }: PendingChange) => `${issueId} ${changeUnit(field)}`;
  let end = Math.min(max, changes.length);
  for (let at = 0; at < end; at += 1) end = Math.max(end, changes.findLastIndex((change) => unitOf(change) === unitOf(changes[at]!)) + 1);
  return end;
}

/** How many wait for the Human's answer and how many for GitHub, and the command. */
function waitingLine(live: readonly PendingChange[]): string {
  const groups = pendingGroups(live);
  const toAnswer = groups.filter((group) => group.some(({ state }) => state === "conflict")).length;
  const ask = toAnswer === 0 ? "The Human can take one back there" : "Ask the Human to answer there, in their own terminal";
  return `Waiting for the Human's answer: ${toAnswer}. Waiting for GitHub: ${groups.length - toAnswer}. \`${runningName()} sync pending\` lists them. ${ask}; you cannot answer or take one back yourself.`;
}

/** Each change that was not applied, by its field and its issue; a stranger's title is withheld. */
function gaveWayPart(store: Store, changes: readonly PendingChange[], left: number): string {
  const logins = loginsByRepo(store);
  const lines = pendingGroups(changes).map((group) => {
    const { issueId } = group[0]!;
    const issue = store.getIssue(issueId)!;
    // A withheld title comes with the link already.
    const link = strangerOf(store, "issue", issueId, logins) === null ? linkTo(issue.remoteUrl) : "";
    return `- ${group.map(({ field }) => field).join(", ")} of ${issueId} ${titleOf(store, issue, logins, quoted)}${link}`;
  });
  if (left > 0) lines.push(`- and ${left} more, named the next time`);
  const text = lines.join("\n");
  const withheld = hasWithheldTitle(text) ? `\n\n${TITLES_WITHHELD_LINE}` : "";
  return `Not applied, as GitHub's newer change stands. Tell the Human each of these edits of theirs was not applied:\n\n${text}${withheld}`;
}
