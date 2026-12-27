// What a planner session is told of the user's changes to mirrored issues that GitHub did not take at once: how many wait and for whom,
// each text of theirs that somebody else edited there and that waits for their answer, each tick of somebody else's that holds back an issue's close, and each that an earlier build let give way to GitHub's newer change, once to each session routing.ts delivered it to; and, at a session start, of the posts that were refused or wait as GitHub refuses access. Only the user answers one, on a terminal, so the planner is told to ask.
import { changeLabel, editorName, isAccessRefused, openEdits, type PendingChange, type PendingPost, placeOfEdit, type RemoteEdit, type Store, type StoredEvent, type TextEditor, ticksHoldingClose, type UnconfirmedTick, waitsForAccess } from "../record/index.ts";
import { runningName } from "../platform/index.ts";
import { loginsByRepo } from "../workspace/index.ts";
import { sliceToSize, textSize, type TextUnit } from "./fit.ts";
import { BEFORE_ANY_EVENT, markOutsideChangesTold, untoldNews } from "./outside-changes.ts";
import { hasWithheldTitle, linkTo, quoted, strangerOf, titleOf, TITLES_WITHHELD_LINE } from "./post-author.ts";

export const PENDING_NEWS_HEADING = "## The user's changes GitHub did not take";
/** The most changes that were not applied, and edited texts, named at once; the rest are named the next time, so none is left out. */
export const PENDING_NEWS_MAX = 10;
/** The most posts of each kind of refusal a session start names; the rest are counted. */
const REFUSED_POSTS_NAMED = 3;
/** The most edited texts a session start names; the rest are counted. */
const EDITS_NAMED = 3;
/** The records whose events are pending news. */
const PENDING_KINDS = ["pending_change", "remote_edit"] as const;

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

/** What of somebody else's edits waits: the open ones, and the ticks that hold a close back. */
type WaitingEdits = { open: readonly RemoteEdit[]; ticks: readonly UnconfirmedTick[] };
const waitingEdits = (store: Store): WaitingEdits => ({ open: openEdits(store), ticks: ticksHoldingClose(store) });

/** What these events tell: the user's changes that gave way to GitHub's newer change, those that began a wait that still lasts, the edits of their texts that opened and still wait for their answer, and the ticks of somebody else's a close began to wait for. */
function newsOf(events: readonly StoredEvent[], live: readonly PendingChange[], { open, ticks }: WaitingEdits): { gaveWay: StoredEvent[]; beganToWait: StoredEvent[]; opened: StoredEvent[]; ticked: StoredEvent[] } {
  const openings = events.filter(({ recordKind, recordId, data }) => recordKind === "remote_edit" && data.state === "open" && open.some(({ id }) => id === recordId));
  return {
    gaveWay: events.filter(({ data }) => data.state === "superseded"),
    beganToWait: events.filter(({ recordId, data }) => data.state !== undefined && live.some(({ id }) => id === recordId)),
    // One that opened twice is told as it stands now.
    opened: [...new Map(openings.map((event) => [event.recordId, event])).values()],
    ticked: events.filter(({ recordKind, recordId, data }) => recordKind === "remote_edit" && data.why !== undefined && ticks.some(({ edit }) => edit.id === recordId)),
  };
}

/** The events since `afterId` that a planner session is to be told of, for routing.ts to deliver. */
export function pendingNewsSince(store: Store, afterId: string): StoredEvent[] {
  const events = store.outsideEvents(afterId, PENDING_KINDS);
  if (events.length === 0) return [];
  const { gaveWay, beganToWait, opened, ticked } = newsOf(events, store.pendingChanges.outstanding(null), waitingEdits(store));
  return [...gaveWay, ...beganToWait, ...opened, ...ticked];
}

/**
 * Reads what the session should be told of pending changes, of what was delivered to it, without marking it told yet, so a
 * caller with a budget can fit whole items and mark only what the text sent holds. Reading and
 * marking in two transactions (as a session start does) means a start and a turn of one session at the same moment may
 * tell an item twice and never lose one.
 */
export function readPendingNews(store: Store, session: string | null, atStart: boolean): PendingNewsPlan {
  const { events } = untoldNews(store, session, PENDING_KINDS);
  if (events.length === 0 && !atStart) return { fit: () => ({ text: "", told: [] }) };
  const live = store.pendingChanges.outstanding(null);
  const edits = waitingEdits(store);
  const { open, ticks } = edits;
  const { gaveWay, beganToWait, opened, ticked } = newsOf(events, live, edits);
  const logins = loginsByRepo(store);
  // A session start names the first of all that wait instead.
  const news = [
    ...gaveWay.map((event) => ({ event, item: gaveWayItem(store, store.pendingChanges.get(event.recordId)!, logins) })),
    ...(atStart ? [] : opened).map((event) => ({ event, item: editItem("opened", editWords(store, open.find(({ id }) => id === event.recordId)!, logins)) })),
    ...(atStart ? [] : ticked).map((event) => ({ event, item: editItem("ticked", tickWords(store, ticks.find(({ edit }) => edit.id === event.recordId)!, logins)) })),
  ].toSorted((a, b) => (a.event.id < b.event.id ? -1 : 1));
  const named = news.slice(0, PENDING_NEWS_MAX).map(({ item }) => item);
  const posts = atStart ? store.pendingPosts.live() : [];
  const refused = posts.filter(({ state }) => state === "refused");
  // Those GitHub itself refused come before those held back behind them.
  const noAccess = [...posts.filter(isAccessRefused), ...posts.filter((post) => waitsForAccess(post) && !isAccessRefused(post))];
  const waiting = [...(atStart ? editLines(store, edits, logins) : []), ...(live.length > 0 && (atStart || beganToWait.length > 0) ? [waitingLine(live)] : []), ...(refused.length > 0 ? [refusedLine(store, refused)] : []), ...(noAccess.length > 0 ? [noAccessLine(store, noAccess)] : [])].join("\n\n");

  const renderItems = (kept: readonly NewsItem[], left: number, includeWaiting: boolean = true): string => {
    const parts = [...(includeWaiting && waiting !== "" ? [waiting] : []), ...(kept.length === 0 ? [] : [itemsPart(kept, left)])];
    return parts.length === 0 ? "" : `${PENDING_NEWS_HEADING}\n\n${parts.join("\n\n")}`;
  };
  const render = (count: number): string => renderItems(named.slice(0, count), news.length - count);
  const toldWith = (count: number): string[] => {
    // With some left for the next time, told only up to the last one named.
    const through = news.length > count ? (news[count - 1]?.event.id ?? BEFORE_ANY_EVENT) : null;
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
        const withheldExtra = hasWithheldTitle(first.line) ? `\n\n${TITLES_WITHHELD_LINE}` : "";
        for (const includeWaiting of waiting === "" ? [false] : [true, false]) {
          const shell = renderItems([{ ...first, line: "" }], news.length - 1, includeWaiting);
          const limit = budget - textSize(shell, unit) - textSize(withheldExtra, unit);
          if (limit - suffixSize <= 2) continue;
          const source = first.compact !== null && textSize(first.compact, unit) + suffixSize <= limit ? first.compact : first.line;
          const prefix = sliceToSize(source, limit - suffixSize, unit).trimEnd();
          if (prefix === "" || prefix === "-") continue;
          const text = renderItems([{ ...first, line: `${prefix}${suffix}` }], news.length - 1, includeWaiting);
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
  if (!atStart && untoldNews(store, session, PENDING_KINDS).events.length === 0) return "";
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

/** One thing named by a line of its own: a change that was not applied, an edit that opened, or a tick that holds a close back. `compact` leaves out what may be cut and keeps the link; null without one. */
type NewsItem = { kind: "gave_way" | "opened" | "ticked"; line: string; compact: string | null };

type EditWords = { full: string; short: string | null };

/** How many texts wait for the user's answer, how many ticks for a confirmation, and the first of each. */
function editLines(store: Store, { open, ticks }: WaitingEdits, logins: ReturnType<typeof loginsByRepo>): string[] {
  const counted = (what: string, words: readonly EditWords[], then: string): string[] => {
    if (words.length === 0) return [];
    const named = words.slice(0, EDITS_NAMED).map(({ full }) => full);
    const more = words.length > EDITS_NAMED ? `; and ${words.length - EDITS_NAMED} more` : "";
    return [`${what}: ${words.length} (${named.join("; ")}${more}). ${then}${named.some(hasWithheldTitle) ? `\n\n${TITLES_WITHHELD_LINE}` : ""}`];
  };
  return [
    ...counted("Texts of the user's that somebody else edited on GitHub", open.map((edit) => editWords(store, edit, logins)), ASK_ON_EDITS),
    ...counted("Ticks by somebody else that hold back the close of an issue whose work is merged", ticks.map((tick) => tickWords(store, tick, logins)), CHECK_TICKS),
  ];
}

/** What the planner does about an edited text. */
const ASK_ON_EDITS = "The user's text stays in force until they answer. Show them both texts from issue_get, ask which stays, and pass their answer with their words to issue_answer_edits. Do not edit that text on GitHub before they answered: it would pass for the user's own edit.";
/** What the planner does about an outcome somebody else ticked. */
const CHECK_TICKS = "Check the evidence for each outcome in issue_get's ticks_to_confirm, then confirm it with issue_confirm_ticks, or untick it on GitHub.";

/** Who edited which text of what, with its link; never the new text, which is somebody else's. */
function editWords(store: Store, edit: RemoteEdit, logins: ReturnType<typeof loginsByRepo>): EditWords {
  const kind = edit.commentId === null ? null : store.mirror.rowOf("comment", edit.commentId)!.kind;
  return onPlace(store, edit, `${editorsOf(edit)} edited the ${kind === null ? `${edit.field} of` : `text of a ${kind} on`}`, logins);
}

/** Who ticked how many outcomes of which issue, with its link; the outcomes' words are in issue_get. */
const tickWords = (store: Store, { edit, outcomes }: UnconfirmedTick, logins: ReturnType<typeof loginsByRepo>): EditWords =>
  onPlace(store, edit, `${namesOf(outcomes.map((each) => each.tickedBy))} ticked ${outcomes.length} ${outcomes.length === 1 ? "outcome" : "outcomes"} of`, logins);

const editorsOf = ({ editors }: RemoteEdit): string => namesOf((editors ?? []).filter(({ yours }) => !yours));

/** These editors, each once; one the remote does not say is "somebody". */
const namesOf = (editors: readonly (TextEditor | null)[]): string => (editors.length === 0 ? "somebody" : [...new Set(editors.map((editor) => (editor === null ? "somebody" : editor.login === null ? editorName(editor) : quoted(editor.login))))].join(", "));

/** `what` with the issue or pull request it is on, and its link; `short` is without the title, null with no link. A stranger's title is withheld. */
function onPlace(store: Store, edit: RemoteEdit, what: string, logins: ReturnType<typeof loginsByRepo>): EditWords {
  const place = placeOfEdit(store, edit);
  if ("issueId" in place) {
    const issue = store.getIssue(place.issueId)!;
    // A withheld title comes with the link already.
    const link = strangerOf(store, "issue", issue.id, logins) === null ? linkTo(issue.remoteUrl) : "";
    return { full: `${what} ${issue.id} ${titleOf(store, issue, logins, quoted)}${link}`, short: link === "" ? null : `${what} ${issue.id}${link}` };
  }
  const { id, title, url } = store.getPullRequest(place.pullRequestId)!;
  const short = `${what} pull request ${id}${linkTo(url)}`;
  return { full: strangerOf(store, "pull_request", id, logins) === null && title !== null ? `${what} pull request ${id} ${quoted(title)}${linkTo(url)}` : short, short };
}

const editItem = (kind: NewsItem["kind"], { full, short }: EditWords): NewsItem => ({ kind, line: `- ${full}`, compact: short === null ? null : `- ${short}` });

/** One change that was not applied, by its field and its issue; a stranger's title is withheld. */
function gaveWayItem(store: Store, change: PendingChange, logins: ReturnType<typeof loginsByRepo>): NewsItem {
  const { issueId } = change;
  const issue = store.getIssue(issueId)!;
  // A withheld title comes with the link already.
  const link = strangerOf(store, "issue", issueId, logins) === null ? linkTo(issue.remoteUrl) : "";
  const named = `- ${changeLabel(change)} of ${issueId}`;
  return { kind: "gave_way", line: `${named} ${titleOf(store, issue, logins, quoted)}${link}`, compact: link === "" ? null : `${named}${link}` };
}

const LEADS: Record<NewsItem["kind"], string> = {
  gave_way: "Not applied, as GitHub's newer change stands. Tell the user each of these edits of theirs was not applied:",
  opened: `Somebody else edited these texts of the user's on GitHub. ${ASK_ON_EDITS}`,
  ticked: `Somebody else ticked required outcomes on GitHub, and each issue's work is merged. ${CHECK_TICKS}`,
};

/** The items under what each kind of them says, with the count of those left for later. */
function itemsPart(kept: readonly NewsItem[], left: number): string {
  const groups = (["gave_way", "opened", "ticked"] as const).flatMap((kind) => {
    const lines = kept.filter((item) => item.kind === kind).map(({ line }) => line);
    return lines.length === 0 ? [] : [`${LEADS[kind]}\n\n${lines.join("\n")}`];
  });
  const text = `${groups.join("\n\n")}${left > 0 ? `\n- and ${left} more, named the next time` : ""}`;
  return hasWithheldTitle(text) ? `${text}\n\n${TITLES_WITHHELD_LINE}` : text;
}
