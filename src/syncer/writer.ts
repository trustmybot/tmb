// A change to a mirrored issue, written to its remote before the record takes it (trustmybot/tmb#70).
// The engine asks for it whoever holds the issue permission, the Human on the dashboard or the planner
// through its tool. The answer is what the remote holds afterwards, or why it did not take the
// change, in plain words. No note or decision is sent from here.
import { isDeepStrictEqual } from "node:util";
import { type BeforeSend, type FieldValue, type JudgeEdits, MERGED_FIELDS, PRIORITY_FIELD, priorityIn, type RemoteIssueAnswer, type RemoteIssueConflict, type RemoteIssueEdit, type RemoteIssueField, type RemoteIssueState, type RemoteIssueTarget, type RemoteIssueWriter, type SendCheck, type StateWithStatus, wantedState, type WrittenValue } from "../engine/index.ts";
import { ALL_BUT_TIMELINE, githubStatusName, type Repo, remoteName, toIssue } from "./github.ts";
import { readDetails } from "./reader.ts";
import { judgeEdit } from "./remote-edits.ts";
import { COLUMN_OF, isStatusUnsaid, keyOf, numberInUrl, textOf, theirsIn, tokenOf, valueIn } from "./remote-values.ts";
import { readTextEdits } from "./text-edits.ts";
import { type Answer, type Ask, askThroughGh, nextPage, type Send, sendThroughGh, waitAsked } from "./transport.ts";
import type { RemoteIssue, TimelineItem } from "./types.ts";

type Sent = Extract<Answer, { sent: true }>;
type Refused = Extract<RemoteIssueAnswer, { ok: false }>;

/** The remote repository a mirrored row names, as host/owner/name; null when it names none. */
function repoOf(remote: string): Repo | null {
  const [host, owner, name, ...rest] = remote.split("/");
  return host && owner && name && rest.length === 0 ? { host, owner, name } : null;
}

const messageOf = (body: string): string => {
  try {
    const said = (JSON.parse(body) as { message?: unknown }).message;
    return typeof said === "string" ? said : "";
  } catch {
    return "";
  }
};

/** Why the remote did not take the change, in plain words; null when it did. */
export function refusalOf(answer: Answer, repo: Repo, now: Date, item: "issue" | "comment" = "issue"): string | null {
  if (!answer.sent) {
    switch (answer.why) {
      case "no_client":
        return "gh, GitHub's command line, is not installed; install it and run `gh auth login`";
      case "no_sign_in":
        return "gh is not signed in to GitHub; run `gh auth login`";
      case "no_network":
        return "GitHub could not be reached; check the network and try again";
      case "failed":
        return `gh failed: ${answer.said}`;
    }
  }
  const { status } = answer;
  if (status >= 200 && status < 300) return null;
  const said = messageOf(answer.body);
  const wait = waitAsked(answer, now);
  if (wait !== null) return `GitHub's rate limit is reached; try again after ${wait}`;
  if (status === 401) return "GitHub refused gh's sign-in; run `gh auth login` again";
  if (status === 403) return `your GitHub account may not change ${item}s in ${repo.owner}/${repo.name}: it has no write access there`;
  if (status === 404) return `GitHub does not show this ${item} to your account: it was deleted, or your account cannot see it`;
  if (status === 410) return `the ${item} was deleted on GitHub`;
  if (status === 301 || status === 307) return `the ${item} moved on GitHub; the next sync finds where it is now, then try again`;
  if (status === 422) return `GitHub refused the change${said === "" ? "" : `: ${said}`}`;
  return `GitHub answered ${status}${said === "" ? "" : `: ${said}`}`;
}

/** What the answer of a call that was refused with `why` says: whether the cause can pass, whether it holds for every issue, and until when the remote asks to wait. The words of `why` are never read for it. */
export function refused(why: string, answer: Answer, now: Date): Refused {
  if (!answer.sent) return { ok: false, why, temporary: true, ...(answer.why === "failed" ? {} : { everyIssue: true }) };
  const waitUntil = waitAsked(answer, now);
  if (waitUntil !== null) return { ok: false, why, temporary: true, everyIssue: true, waitUntil };
  if (answer.status === 401) return { ok: false, why, temporary: true, everyIssue: true };
  const lasting = answer.status >= 400 && answer.status < 500 && answer.status !== 408;
  return lasting ? { ok: false, why } : { ok: false, why, temporary: true };
}

/** The most pages of one of the remote's lists that are read, so a list whose pages never end does not hold up a write for ever. */
const LIST_PAGES_MAX = 100;

/** The first item `is` holds for in one of the remote's lists, read page by page until it is found; null when none is. `whyNot` words a refusal of the read. */
async function findListed(ask: Ask, list: { host: string; path: string; apiVersion?: string }, called: string, whyNot: (answer: Answer) => string | null, is: (item: Record<string, any> | null) => boolean, now: Date): Promise<{ found: Record<string, any> | null } | Refused> {
  const read = new Set<string>();
  let path: string | null = list.path;
  while (path !== null) {
    if (read.has(path) || read.size >= LIST_PAGES_MAX) return { ok: false, why: `GitHub's list of ${called} could not be read to its end: its pages go on without one`, temporary: true };
    read.add(path);
    const answer = await ask({ ...list, path });
    const why = whyNot(answer);
    if (why !== null) return refused(why, answer, now);
    const page = answer as Sent;
    let items: unknown;
    try {
      items = JSON.parse(page.body);
    } catch {
      return { ok: false, why: `GitHub's list of ${called} could not be read`, temporary: true };
    }
    const found = Array.isArray(items) ? items.find(is) : undefined;
    if (found !== undefined) return { found };
    path = nextPage(page.headers);
  }
  return { found: null };
}

/** The milestone's number on the remote, found by its id in the remote's list of milestones. */
async function milestoneNumber(ask: Ask, repo: Repo, remoteId: string, now: Date): Promise<{ number: number } | Refused> {
  const path = `repos/${repo.owner}/${repo.name}/milestones?state=all&per_page=100`;
  const listed = await findListed(ask, { host: repo.host, path }, "milestones", (answer) => refusalOf(answer, repo, now), (milestone) => milestone?.node_id === remoteId, now);
  if ("why" in listed) return listed;
  return listed.found === null ? { ok: false, why: "the milestone is gone from GitHub; the next sync brings that in" } : { number: Number(listed.found.number) };
}

/** The first REST version with issue field values; an older one answers them with 404. */
const FIELD_VALUES_VERSION = "2026-03-10";
/** What a write of the priority sends: the field's id on GitHub, and the name of the option to set, null to take the value off. */
type PriorityWrite = { fieldId: number; option: string | null };

/**
 * The field and the option a new priority is written by. To set one, the issue fields of the repository's owner are read, which only an
 * organization has; to take one off, the issue's own answer names the field. What is missing there is said, as tmb makes no field and no option.
 */
async function priorityWrite(ask: Ask, repo: Repo, raw: Record<string, any>, wanted: string | null, now: Date): Promise<PriorityWrite | Refused> {
  const unusable: Refused = { ok: false, why: `GitHub gives no id for the issue field ${PRIORITY_FIELD}, so tmb cannot write to it` };
  if (wanted === null) {
    const fieldId: unknown = (raw.issue_field_values as (Record<string, any> | null)[]).find((value) => value?.issue_field_name === PRIORITY_FIELD)?.issue_field_id;
    return Number.isInteger(fieldId) ? { fieldId: fieldId as number, option: null } : unusable;
  }
  const scope = "`gh auth refresh -s read:org`";
  const whyNot = (answer: Answer): string | null => {
    if (answer.sent && waitAsked(answer, now) === null) {
      if (answer.status === 404) return `GitHub shows your account no issue fields of ${repo.owner}, so its priority has no field ${PRIORITY_FIELD} to be written to, and tmb makes none: a personal account has none, and reading an organization's needs the token scope read:org (${scope})`;
      if (answer.status === 403) return `your GitHub account may not read the issue fields of ${repo.owner}, which writing a priority needs: it takes the token scope read:org (${scope})`;
    }
    return refusalOf(answer, repo, now);
  };
  const listed = await findListed(ask, { host: repo.host, path: `orgs/${repo.owner}/issue-fields`, apiVersion: FIELD_VALUES_VERSION }, "issue fields", whyNot, (field) => field?.name === PRIORITY_FIELD, now);
  if ("why" in listed) return listed;
  if (listed.found === null) return { ok: false, why: `${repo.owner} has no issue field named ${PRIORITY_FIELD} on GitHub, so its priority has nowhere to be written, and tmb makes none: an owner of the organization adds one in its settings` };
  const { id, options } = listed.found;
  if (!Number.isInteger(id)) return unusable;
  const names = (Array.isArray(options) ? options : []).map((option) => option?.name).filter((name): name is string => typeof name === "string" && name !== "");
  const option = names.find((name) => name.trim().toLowerCase() === wanted.toLowerCase());
  if (option === undefined) return { ok: false, why: `GitHub's issue field ${PRIORITY_FIELD} of ${repo.owner} has no option ${JSON.stringify(wanted)}, and tmb makes none: ${names.length === 0 ? "it has no options" : `its options are ${names.join(", ")}`}` };
  return { fieldId: id, option };
}

/**
 * Sets or takes off the one value of the issue at `path`, with every other field left as it is: GitHub adds a value with POST and removes
 * one with DELETE, while its PUT, or the list "Update an issue" takes, would replace them all. Null once GitHub holds the value.
 */
async function sendPriority(options: { ask: Ask; send: Send }, repo: Repo, path: string, { fieldId, option }: PriorityWrite, now: Date): Promise<Refused | null> {
  const unheard = true;
  const values = { host: repo.host, path: `${path}/issue-field-values`, apiVersion: FIELD_VALUES_VERSION };
  let answer: Answer;
  try {
    answer = await options.send(option === null ? { ...values, path: `${values.path}/${fieldId}`, method: "DELETE", fields: {} } : { ...values, method: "POST", fields: { issue_field_values: [{ field_id: fieldId, value: option }] } });
  } catch (error) {
    return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}`, temporary: true, unheard };
  }
  const missing = answer.sent && answer.status === 404;
  // GitHub answers a removal with 404 where no value is set too, so the issue itself says which it was.
  if (missing && option === null) {
    const again = await options.ask({ host: repo.host, path });
    const unread = refusalOf(again, repo, now);
    if (unread !== null) return { ...refused(unread, again, now), unheard };
    try {
      const { fields } = toIssue(JSON.parse((again as Sent).body), remoteName(repo));
      if (fields !== null && priorityIn(fields) === null) return null;
    } catch {
      return { ok: false, why: "GitHub's answer could not be read, so it is not known whether the priority was taken off", temporary: true, unheard };
    }
  }
  const why = missing ? `GitHub did not find the issue or its field ${PRIORITY_FIELD} to write to: your account may have no write access to ${repo.owner}/${repo.name}` : refusalOf(answer, repo, now);
  if (why !== null) return { ...refused(why, answer, now), ...unheardOf(answer) };
  if (option === null) return null;
  let held: unknown;
  try {
    held = (JSON.parse((answer as Sent).body) as (Record<string, any> | null)[]).find((value) => value?.issue_field_id === fieldId)?.single_select_option?.name;
  } catch {
    held = undefined;
  }
  if (typeof held !== "string") return { ok: false, why: "GitHub's answer does not say what the priority is now; the change may have reached GitHub", temporary: true, unheard };
  return held === option ? null : { ok: false, why: `GitHub did not take the priority: it holds ${JSON.stringify(held)}`, named: true };
}

/** What the remote holds of an issue, in the columns the syncer folds. */
const stateOf = (issue: ReturnType<typeof toIssue>): RemoteIssueState => ({
  title: issue.title,
  body: issue.body,
  author: issue.author,
  state: issue.state,
  stateReason: issue.stateReason,
  status: issue.status,
  statusCategory: issue.statusCategory,
  ...(issue.statusLeftOut ? { statusLeftOut: true as const } : {}),
  milestoneRemoteId: issue.milestoneRemoteId,
  type: issue.type,
  labels: issue.labels,
  assignees: issue.assignees,
  ...(issue.fields === null ? {} : { fields: issue.fields }),
  remoteUpdatedAt: issue.remoteUpdatedAt,
});

/** The same state once GitHub took a priority: `option` is its value there, null for none. `before` holds the fields when the answer of the other write leaves them out. */
function withPriority(state: RemoteIssueState, before: Readonly<Record<string, string>>, option: string | null): RemoteIssueState {
  const { [PRIORITY_FIELD]: _replaced, ...others } = state.fields ?? before;
  return { ...state, fields: option === null ? others : { ...others, [PRIORITY_FIELD]: option } };
}

/** An edited field whose value on the remote is not the one asked for, and what the write would replace it over. */
type Differing = SendCheck["differing"][number];

/**
 * Compares each edited field with what the remote holds now, a state with its status as one; a field that already holds the value asked
 * for is left out. One is written over the value whose token was given, whatever the record holds, else over the record's own; over
 * any other it is a conflict, as is a field of `inConflict`, whose merge left one. One of `underWay`, which another write of tmb's is about to
 * replace, is never held already. `beforeSend` has the last word, by the guards.
 */
function compareFields(target: RemoteIssueTarget, edit: RemoteIssueEdit, held: RemoteIssue, { inConflict, underWay }: Pick<Awaited<ReturnType<typeof rebased>>, "inConflict" | "underWay">): Differing[] {
  const logins = target.logins ?? null;
  const { title, body, type, labels, assignees, priority } = edit;
  const milestone = edit.milestone === null ? null : edit.milestone?.remoteId;
  const asked: Partial<Record<RemoteIssueField, FieldValue>> = { title, body, state: wantedState(edit), milestone, type, labels, assignees, priority };
  return Object.entries(asked).flatMap(([name, wanted]): Differing[] => {
    if (wanted === undefined) return [];
    const field = name as RemoteIssueField;
    const value = valueIn(held, field);
    // A state asked for with no status is held whatever the status is.
    if (underWay.includes(field)) return [{ field, over: null }];
    if (keyOf(field, field === "state" ? { ...(value as StateWithStatus), ...(wanted as StateWithStatus) } : wanted) === keyOf(field, value)) return [];
    // A body is held without its attribution line, or with it when it was read before the account was set.
    const stored = field === "body" ? textOf(held, held.body, logins) : value;
    const read = target.base?.[field as keyof typeof target.base];
    // A status the remote never named is none there, as its answer says by leaving it out.
    const known = field === "state" && target.isStatusRead === false && isStatusUnsaid(held, (read as StateWithStatus | null | undefined)?.status) ? { ...(read as StateWithStatus), status: null } : read;
    const isBase = known !== undefined && [keyOf(field, stored), keyOf(field, value)].includes(keyOf(field, known));
    if (field === "body" && !isBase && keyOf(field, stored) === keyOf(field, textOf(held, wanted as string, logins))) return [];
    if (inConflict.includes(field)) return [{ field, over: null }];
    if (target.shown !== undefined && Object.hasOwn(target.shown, field)) return [{ field, over: target.shown[field] === tokenOf(target.url, field, stored) ? "token" : null }];
    return [{ field, over: isBase ? "base" : null }];
  });
}

/** Asks who made edits of this issue's texts (`JudgeEdits`). */
const judgeOn = (ask: Ask, repo: Repo, remoteId: string, now: Date): JudgeEdits => async (arrived) => {
  const said = remoteId === "" ? undefined : (await readTextEdits({ repo, ask, ids: [remoteId], now })).edits.get(remoteId);
  return arrived.map(({ edit, inForce, logins }) => judgeEdit(edit, inForce, said?.[edit.field], logins));
};

/** The target and the edit once each list and body of it is merged with what the remote holds (`HumanEditTarget.rebase`), and the fields that merge left in conflict. */
async function rebased(target: RemoteIssueTarget, edit: RemoteIssueEdit, held: RemoteIssue, judge: JudgeEdits): Promise<{ target: RemoteIssueTarget; edit: RemoteIssueEdit; inConflict: readonly RemoteIssueField[]; underWay: readonly RemoteIssueField[] }> {
  const fields = MERGED_FIELDS.filter((field) => edit[field] !== undefined);
  if (target.rebase === undefined || (fields.length === 0 && edit.title === undefined)) return { target, edit, inConflict: [], underWay: [] };
  const valueOf = (field: RemoteIssueField) => (field === "body" ? textOf(held, held.body, target.logins) : valueIn(held, field));
  const values = Object.fromEntries(fields.map((field) => [field, { value: valueOf(field), token: tokenOf(target.url, field, valueOf(field)) }]));
  const merged = await target.rebase(values, stateOf(held), judge);
  return { target: { ...target, base: { ...target.base, ...merged.base }, shown: merged.shown }, edit: { ...edit, ...merged.edit }, inConflict: merged.inConflict, underWay: merged.underWay };
}

/** What the remote holds since of each field sent, taken whole, in part or not at all, with the value it held before. */
function writtenValues(target: RemoteIssueTarget, sent: readonly RemoteIssueField[], before: RemoteIssue, after: RemoteIssue): WrittenValue[] {
  const valueOf = (held: RemoteIssue, field: RemoteIssueField) => {
    const value = field === "body" ? textOf(held, held.body, target.logins ?? null) : valueIn(held, field);
    return { value, token: tokenOf(target.url, field, value) };
  };
  return sent.map((field) => ({ field, before: valueOf(before, field), after: valueOf(after, field) }));
}

/** The issue's timeline, where one of these fields is on it; undefined when none is, or it cannot be read. */
async function timelineFor(ask: Ask, repo: Repo, held: RemoteIssue, fields: readonly RemoteIssueField[], now: Date): Promise<readonly TimelineItem[] | undefined> {
  if (held.remoteId === "" || fields.every((field) => COLUMN_OF[field] === undefined)) return undefined;
  return (await readDetails({ repo, ask, ids: [held.remoteId], now, without: ALL_BUT_TIMELINE })).found.get(held.remoteId)?.timeline;
}

/**
 * The issue's update time once tmb wrote its priority, read anew; null when it cannot be read, or when anything else of the issue is not as
 * tmb's own writes left it: somebody then changed it meanwhile, which the next sync is to read. `after` is the answer to the write of the
 * other fields, `sent` the columns of it; a column that write did not send may read as before it, as an answer can leave some out.
 */
async function timeOfOwnWrite(ask: Ask, repo: Repo, path: string, { before, after, sent }: { before: RemoteIssue; after: RemoteIssue; sent: readonly string[] }, option: string | null): Promise<string | null> {
  try {
    const answer = await ask({ host: repo.host, path });
    if (!answer.sent || answer.status !== 200) return null;
    const now = toIssue(JSON.parse(answer.body), remoteName(repo));
    const { [PRIORITY_FIELD]: priority, ...others } = now.fields ?? {};
    const { [PRIORITY_FIELD]: _before, ...othersBefore } = before.fields ?? {};
    if ((priority ?? null) !== option || !isDeepStrictEqual(others, othersBefore)) return null;
    const isOwn = (Object.keys(now) as (keyof RemoteIssue)[]).every((column) => {
      if (column === "fields" || column === "remoteUpdatedAt" || column === "remote") return true;
      return isDeepStrictEqual(now[column], after[column]) || (!sent.includes(COLUMN_SENT[column] ?? column) && isDeepStrictEqual(now[column], before[column]));
    });
    return isOwn ? now.remoteUpdatedAt : null;
  } catch {
    return null;
  }
}
/** The fields GitHub answers, and takes, as a whole list. */
const LISTS = ["labels", "assignees"] as const;
const isList = (field: string): boolean => (LISTS as readonly string[]).includes(field);
/** The name a column of an issue is sent under, where it is another. */
const COLUMN_SENT: Partial<Record<keyof RemoteIssue, string>> = { milestoneRemoteId: "milestone" };

/** That a write which got this answer may have reached the remote all the same, where it is no answer, or an error of the remote's own. */
const unheardOf = (answer: Answer): { unheard?: true } => ((answer.sent ? answer.status >= 500 || answer.status === 408 : answer.why === "no_network" || answer.why === "failed") ? { unheard: true } : {});

/**
 * Writes one change to a mirrored issue on its remote: the fields GitHub's "Update an issue" takes in one request, and then the priority, an
 * issue field, in one of its own. A list or a body is merged with what the remote holds first (`rebased`), a text of the user's once it is known who made it (`judgeOn`). Every field is compared before the first of the two; when only the second is not taken, the answer says so in `left`. With the target's `base` each edited field is compared with the remote, and one
 * in conflict holds the whole change back; a target with no base, no update time and no `onlyFrom` has nothing to compare, so every field
 * that differs is a conflict. With `onlyFrom` it writes nothing for an issue that is closed or shows another status, and answers what the
 * remote holds. GitHub takes no conditional write of an issue, so a change made there between the read and the write is not seen. `beforeSend` is asked after
 * that read, right before each of the two writes, and never when there is nothing to write. Never throws while it does not.
 */
export async function writeIssue(options: { ask: Ask; send: Send; target: RemoteIssueTarget; edit: RemoteIssueEdit; now?: Date; beforeSend?: BeforeSend }): Promise<RemoteIssueAnswer> {
  const { ask, send } = options;
  let { target, edit } = options;
  const now = options.now ?? new Date();
  const repo = repoOf(target.remote);
  const number = numberInUrl(target.url);
  if (repo === null || number === null) return { ok: false, why: "the record holds no address for it on the remote" };
  // Found before the issue is read, so no request comes between that read and the write.
  let milestone: { number: number } | null = null;
  if (edit.milestone != null) {
    const found = await milestoneNumber(ask, repo, edit.milestone.remoteId, now);
    if ("why" in found) return found;
    milestone = found;
  }
  const path = `repos/${repo.owner}/${repo.name}/issues/${number}`;
  const current = await ask({ host: repo.host, path });
  const unread = refusalOf(current, repo, now);
  if (unread !== null) return refused(unread, current, now);
  let raw: Record<string, any>;
  let held: RemoteIssue;
  try {
    raw = JSON.parse((current as Sent).body) as Record<string, any>;
    held = toIssue(raw, target.remote);
  } catch {
    return { ok: false, why: "GitHub's answer could not be read, so it is not known whether the issue changed there; try again", temporary: true };
  }
  // GitHub takes each of these lists whole, so one its answer leaves out could be replaced unseen. So could a type, but where the record
  // read none: a server with no types never names one.
  const isTypeUnsaid = edit.type !== undefined && raw.type === undefined && (edit.type === null || target.base === undefined || target.base.type !== null);
  const unsaid = [...LISTS.filter((list) => edit[list] !== undefined && !Array.isArray(raw[list])), ...(isTypeUnsaid ? ["type"] : [])];
  if (unsaid.length > 0) return { ok: false, why: `GitHub's answer leaves out its ${unsaid.join(" and ")}, so tmb cannot tell what the change would replace; try again`, temporary: true };
  // The state and its status are one value, so one whose status is not said could be replaced unseen; but none is, where the remote never named one.
  const statusRead = [target.base?.state, target.shownState].map((value) => (value as StateWithStatus | null | undefined)?.status).find((status) => typeof status === "string");
  const asksState = edit.status !== undefined || (edit.state !== undefined && edit.state !== held.state);
  if (asksState && target.isStatusRead !== false && isStatusUnsaid(held, statusRead)) return { ok: false, why: "GitHub's answer leaves out its status, so tmb cannot tell what the change would replace; try again", temporary: true };
  if (edit.priority !== undefined && held.fields === null) return { ok: false, why: `GitHub's answer gives no issue fields for it, so its priority has no field ${PRIORITY_FIELD} to be written to: the repository has none, or its server is too old` };
  let differing: Differing[] | null = null;
  let remoteUpdatedAtBeforeWrite: RemoteIssueState["remoteUpdatedAt"] | undefined;
  if (edit.onlyFrom !== undefined) {
    remoteUpdatedAtBeforeWrite = held.remoteUpdatedAt;
    if (held.state === "closed" || held.statusLeftOut || !edit.onlyFrom.includes(held.status)) return { ok: true, issue: stateOf(held), remoteUpdatedAtBeforeWrite, wrote: [] };
  }
  if (target.base !== undefined || (target.remoteUpdatedAt === null && edit.onlyFrom === undefined)) {
    remoteUpdatedAtBeforeWrite = held.remoteUpdatedAt;
    const merged = await rebased(target, edit, held, judgeOn(ask, repo, held.remoteId, now));
    ({ target, edit } = merged);
    differing = compareFields(target, edit, held, merged);
    if (differing.length === 0) return { ok: true, issue: stateOf(held), remoteUpdatedAtBeforeWrite, wrote: [] };
  } else if (target.remoteUpdatedAt !== null && raw.updated_at !== target.remoteUpdatedAt) {
    return { ok: false, why: "the issue changed on GitHub since the last sync; reload after the next sync, then make the change again" };
  } else if (edit.state === held.state && Object.keys(edit).length === 1) {
    // Sent again, a state would carry tmb's reason in place of the one it was set with.
    return { ok: true, issue: stateOf(held), wrote: [], unsent: true };
  }
  /** Asks whether these fields may be sent now: null when they may, else why nothing is sent. */
  const check = async (sending: RemoteIssueField[]): Promise<Refused | null> => {
    const asked = (differing ?? sending.map((field): Differing => ({ field, over: "base" }))).filter(({ field }) => sending.length === 0 || sending.includes(field));
    const inConflict = options.beforeSend === undefined ? asked.filter(({ over }) => over === null).map(({ field }) => field) : options.beforeSend({ remote: held.remote, differing: asked, sending, body: held.body });
    if (inConflict === false) return { ok: false, why: "the change was called off before it was sent", stopped: true };
    if (inConflict.length === 0) return null;
    const timeline = await timelineFor(ask, repo, held, inConflict, now);
    const title = typeof raw.milestone?.title === "string" ? raw.milestone.title : null;
    // Where GitHub holds the value to be replaced, only an earlier send that may have arrived makes it a conflict: what stood there before is then what was sent.
    const replacedState = (over: Differing["over"]) => (over === null ? (target.shownState ?? target.base?.state) : wantedState(edit));
    const conflicts = asked.filter(({ field }) => inConflict.includes(field)).map(({ field, over }): RemoteIssueConflict => ({ field, ...theirsIn(target.url, held, field, title, target.logins ?? null, timeline, target.remoteUpdatedAt, replacedState(over)), ...(over === "base" ? { asRead: true } : {}) }));
    return { ok: false, why: `its ${inConflict.join(", ")} on GitHub is not what the record last read`, conflicts };
  };
  const differs = (field: RemoteIssueField): boolean => differing === null || differing.some((each) => each.field === field);
  const sends = (field: Exclude<RemoteIssueField, "state" | "status">): boolean => edit[field] !== undefined && differs(field);
  const fields: Record<string, unknown> = {};
  if (sends("title")) fields.title = edit.title;
  if (sends("body")) fields.body = edit.body;
  if (differs("state")) {
    const state = differing === null ? edit.state : wantedState(edit)?.state;
    if (state !== undefined && (differing === null || state !== held.state)) fields.state = state;
    if (edit.status !== undefined) fields.status = githubStatusName(edit.status);
  }
  if (sends("milestone")) fields.milestone = milestone?.number ?? null;
  // GitHub's "Update an issue" takes each list whole, replacing what the issue held, and the type by its name, null for none.
  if (sends("labels")) fields.labels = [...edit.labels!];
  if (sends("assignees")) fields.assignees = [...edit.assignees!];
  if (sends("type")) fields.type = edit.type;
  let priority: PriorityWrite | null = null;
  if (sends("priority")) {
    // A conflict comes before what the write of the priority needs.
    const heldUp = await check([]);
    if (heldUp !== null) return heldUp;
    const found = await priorityWrite(ask, repo, raw, edit.priority!, now);
    if ("why" in found) return found;
    priority = found;
  }
  let issue = stateOf(held);
  let wrote: WrittenValue[] = [];
  /** The whole issue as the remote last answered it. */
  let last = held;
  const sentFields = Object.keys(fields);
  if (priority === null || Object.keys(fields).length > 0) {
    const sending = [...new Set(Object.keys(fields).map((field) => (field === "status" ? "state" : field) as RemoteIssueField))];
    const heldUp = await check(sending);
    if (heldUp !== null) return heldUp;
    let answer: Answer;
    try {
      answer = await send({ host: repo.host, path, method: "PATCH", fields });
    } catch (error) {
      return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}`, temporary: true, unheard: true };
    }
    const why = refusalOf(answer, repo, now);
    if (why !== null) return { ...refused(why, answer, now), ...unheardOf(answer) };
    try {
      const said = JSON.parse((answer as Sent).body) as Record<string, unknown>;
      const unsaid = sending.filter((field) => (isList(field) ? !Array.isArray(said[field]) : !(field in said)));
      const after = toIssue(said, target.remote);
      // A remote that named no status before the write either has none, so the status was not taken.
      const isStatusLost = after.statusLeftOut === true && !held.statusLeftOut;
      const unknown = [...unsaid.filter((field) => field !== "type" && !isList(field)), ...(isStatusLost && "status" in fields ? ["status"] : [])];
      if (unknown.length > 0) return { ok: false, why: `GitHub's answer leaves out its ${unknown.join(", ")}; the change may have reached GitHub, and the next sync brings in what it holds`, temporary: true, unheard: true };
      issue = Object.fromEntries(Object.entries(stateOf(after)).filter(([field]) => !(unsaid as string[]).includes(field))) as RemoteIssueState;
      // Of a field its answer leaves out nothing is known.
      wrote = writtenValues(target, sending.filter((field) => !unsaid.includes(field) && !(field === "state" && isStatusLost)), held, after);
      last = after;
    } catch {
      return { ok: false, why: "GitHub's answer could not be read; the change may have reached GitHub, and the next sync brings in what it holds", temporary: true, unheard: true };
    }
  }
  if (priority === null) return { ok: true, issue, remoteUpdatedAtBeforeWrite, wrote };
  const heldUp = await check(["priority"]);
  const untaken = heldUp ?? (await sendPriority(options, repo, path, priority, now));
  if (untaken === null) {
    issue = withPriority(issue, held.fields!, priority.option);
    // That answer names no update time, and with the one from before it the issue would look as if somebody changed it since. Only tmb's own close, which a new body can lead to, needs to know at once.
    if (sentFields.includes("body")) issue.remoteUpdatedAt = (await timeOfOwnWrite(ask, repo, path, { before: held, after: last, sent: sentFields }, priority.option)) ?? issue.remoteUpdatedAt;
    return { ok: true, issue, remoteUpdatedAtBeforeWrite, wrote: [...wrote, ...writtenValues(target, ["priority"], held, { ...held, fields: issue.fields! })] };
  }
  // With nothing else asked for, the whole change was not taken.
  if (Object.entries(edit).every(([field, value]) => value === undefined || field === "priority")) return untaken;
  // One held up since the first write is judged anew by the next sync.
  const { ok: _ok, ...left } = heldUp === null ? untaken : { ok: false, why: heldUp.why, temporary: true as const };
  return { ok: true, issue, remoteUpdatedAtBeforeWrite, wrote, left: { field: "priority", ...left } };
}

/** Writes a change to one of the project's mirrored issues through the user's own `gh`. */
export function remoteIssueWriter(projectDir: string): RemoteIssueWriter {
  return (target, edit, beforeSend) => writeIssue({ ask: askThroughGh(projectDir), send: sendThroughGh(projectDir), target, edit, beforeSend });
}
