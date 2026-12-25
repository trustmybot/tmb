// A change to a mirrored issue, written to its remote before the record takes it (trustmybot/tmb#70).
// The engine asks for it whoever holds the issue permission, the Human on the dashboard or the planner
// through its tool. The answer is what the remote holds afterwards, or why it did not take the
// change, in plain words. No note or decision is sent from here.
import { type BeforeSend, PRIORITY_FIELD, priorityIn, type RemoteIssueAnswer, type RemoteIssueConflict, type RemoteIssueEdit, type RemoteIssueField, type RemoteIssueState, type RemoteIssueTarget, type RemoteIssueWriter, type UnheardSend } from "../engine/index.ts";
import { fieldChange, newestChange } from "./change-accounts.ts";
import { numberInUrl } from "./fold.ts";
import { ALL_BUT_TIMELINE, githubStatusName, type Repo, remoteName, TIMELINE_PAGE, toIssue } from "./github.ts";
import { readDetails } from "./reader.ts";
import { COLUMN_OF, type FieldValue, keyOf, textOf, tokenOf, valueIn } from "./remote-values.ts";
import { type Answer, type Ask, askThroughGh, nextPage, type Send, sendThroughGh, waitAsked } from "./transport.ts";
import type { RemoteDetails, RemoteIssue } from "./types.ts";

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
export function refusalOf(answer: Answer, repo: Repo, now: Date): string | null {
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
  if (status === 403) return `your GitHub account may not change issues in ${repo.owner}/${repo.name}: it has no write access there`;
  if (status === 404) return "GitHub does not show this issue to your account: it was deleted, or your account cannot see it";
  if (status === 410) return "the issue was deleted on GitHub";
  if (status === 301 || status === 307) return "the issue moved on GitHub; the next sync finds where it is now, then try again";
  if (status === 422) return `GitHub refused the change${said === "" ? "" : `: ${said}`}`;
  return `GitHub answered ${status}${said === "" ? "" : `: ${said}`}`;
}

/** What the answer of a call that was refused with `why` says: whether the cause can pass, and until when the remote asks to wait. The words of `why` are never read for it. */
function refused(why: string, answer: Answer, now: Date): Refused {
  if (!answer.sent) return { ok: false, why, temporary: true };
  const waitUntil = waitAsked(answer, now);
  if (waitUntil !== null) return { ok: false, why, temporary: true, waitUntil };
  const lasting = answer.status >= 400 && answer.status < 500 && answer.status !== 401 && answer.status !== 408;
  return lasting ? { ok: false, why } : { ok: false, why, temporary: true };
}

/** The first item `is` holds for in one of the remote's lists, read page by page until it is found; null when none is. `whyNot` words a refusal of the read. */
async function findListed(ask: Ask, list: { host: string; path: string; apiVersion?: string }, called: string, whyNot: (answer: Answer) => string | null, is: (item: Record<string, any> | null) => boolean, now: Date): Promise<{ found: Record<string, any> | null } | Refused> {
  let path: string | null = list.path;
  while (path !== null) {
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
 * one with DELETE, while its PUT, or the list "Update an issue" takes, would replace them all. Null once GitHub holds the value. `after` is
 * GitHub's own time right before it, given back with an answer that does not say whether GitHub took it.
 */
async function sendPriority(options: { ask: Ask; send: Send }, repo: Repo, path: string, { fieldId, option }: PriorityWrite, after: string, now: Date): Promise<Refused | null> {
  const unheard: UnheardSend = { fields: ["priority"], after };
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
  if (why !== null) return { ...refused(why, answer, now), ...(mayHaveArrived(answer) ? { unheard } : {}) };
  if (option === null) return null;
  let held: unknown;
  try {
    held = (JSON.parse((answer as Sent).body) as (Record<string, any> | null)[]).find((value) => value?.issue_field_id === fieldId)?.single_select_option?.name;
  } catch {
    held = undefined;
  }
  if (typeof held !== "string") return { ok: false, why: "GitHub's answer does not say what the priority is now; the change may have reached GitHub", temporary: true, unheard };
  return held === option ? null : { ok: false, why: `GitHub did not take the priority: it holds ${JSON.stringify(held)}` };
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

/** A field in conflict, or in doubt, before the timeline says who changed it and when: `value` is the remote's as `edit` words it. */
type Unseen = Pick<RemoteIssueConflict, "field" | "theirs" | "token"> & { value: FieldValue };
/** The outcome of comparing an edit: the fields to write, those in conflict, and those to write unless an earlier send of them was already undone. */
type Compared = { write: Set<RemoteIssueField>; unseen: Unseen[]; doubted: (Unseen & { wanted: FieldValue; after: string })[] };

/** Stands for a time of GitHub's that its answer did not give: no event is known to be before or after it, so a send since is in doubt. */
const UNKNOWN_TIME = "unknown";
/** GitHub's own time as it gave this answer, never this machine's. */
function timeOf({ headers }: Sent): string {
  const at = Date.parse(headers.date ?? "");
  return Number.isNaN(at) ? UNKNOWN_TIME : new Date(at).toISOString();
}

/**
 * Compares each edited field with what the remote holds now. The one rule: a field is written only over the value the person was last
 * shown. That is the one their token stands for when they gave one, whatever the record holds; else the record's, and, while a conflict
 * waits for their answer, only where it is also the one that conflict showed. A field that already holds the value asked for is in no
 * list. One an earlier send may have reached unheard is written only once the timeline says nobody changed it since (settleDoubts).
 */
function compareFields(target: RemoteIssueTarget, edit: RemoteIssueEdit, held: RemoteIssue, milestoneTitle: string | null): Compared {
  const base = target.base ?? {};
  const logins = target.logins ?? null;
  const asked: Partial<Record<RemoteIssueField, FieldValue>> = {
    title: edit.title,
    body: edit.body,
    state: edit.state,
    status: edit.status,
    milestone: edit.milestone === null ? null : edit.milestone?.remoteId,
    type: edit.type,
    labels: edit.labels,
    assignees: edit.assignees,
    priority: edit.priority,
  };
  const compared: Compared = { write: new Set(), unseen: [], doubted: [] };
  for (const [name, wanted] of Object.entries(asked)) {
    if (wanted === undefined) continue;
    const field = name as RemoteIssueField;
    const value = valueIn(held, field);
    if (keyOf(field, value) === keyOf(field, wanted)) continue;
    // A body is held without its attribution line, or with it when it was read before the account was set.
    const stored = field === "body" ? textOf(held, held.body, logins) : value;
    const known = base[field];
    const isBase = known !== undefined && [keyOf(field, stored), keyOf(field, value)].includes(keyOf(field, known));
    if (field === "body" && !isBase && keyOf(field, stored) === keyOf(field, textOf(held, wanted as string, logins))) continue;
    const token = tokenOf(target.url, field, stored);
    const given = target.shown !== undefined && Object.hasOwn(target.shown, field);
    const lastShown = target.lastShown?.[field];
    const wasShown = given ? target.shown![field] === token : isBase && (lastShown === undefined || lastShown === token);
    const unseen: Unseen = { field, theirs: field === "milestone" && value !== null ? (milestoneTitle ?? String(value)) : stored, token, value };
    const after = target.sentAfter?.[field];
    if (!wasShown) compared.unseen.push(unseen);
    // An issue GitHub did not update since that send took nothing of it, but for a priority, which does not move the issue's time.
    else if (after !== undefined && (field === "priority" || !(Date.parse(held.remoteUpdatedAt) <= Date.parse(after)))) compared.doubted.push({ ...unseen, wanted, after });
    else compared.write.add(field);
  }
  return compared;
}

/** The issue's timeline, where one of these fields is on it; undefined when none is, or it cannot be read. */
async function timelineFor(ask: Ask, repo: Repo, held: RemoteIssue, fields: readonly Unseen[], now: Date): Promise<RemoteDetails | undefined> {
  if (held.remoteId === "" || fields.every(({ field }) => COLUMN_OF[field] === undefined)) return undefined;
  return (await readDetails({ repo, ask, ids: [held.remoteId], now, without: ALL_BUT_TIMELINE })).found.get(held.remoteId);
}

/** When each field in conflict was changed on the remote, and by whom, from the issue's timeline; the issue's update time where that does not say or cannot be read, but no time for a priority, which does not move it. */
function datedConflicts(target: RemoteIssueTarget, held: RemoteIssue, unseen: readonly Unseen[], details: RemoteDetails | undefined): RemoteIssueConflict[] {
  return unseen.map(({ value, ...conflict }) => {
    if (conflict.field === "priority") return { ...conflict, ...madeBy(value, details) };
    const column = COLUMN_OF[conflict.field];
    const change = column === undefined ? null : newestChange({ [column]: value }, details?.timeline, target.remoteUpdatedAt, held.remoteUpdatedAt);
    return { ...conflict, changedAt: change?.at ?? held.remoteUpdatedAt, changedBy: change?.account ?? null };
  });
}

/** When and by whom the priority GitHub holds was set, by its field's own events; nulls where they do not say. */
function madeBy(value: FieldValue, details: RemoteDetails | undefined): Pick<RemoteIssueConflict, "changedAt" | "changedBy"> {
  const change = fieldChange(PRIORITY_FIELD, value as string | null, details?.timeline);
  return { changedAt: change?.at ?? null, changedBy: change?.account ?? null };
}

/** Whether the timeline holds every change of this field since `after`: it was read, and its newest page reaches back that far. */
function reachesBack(details: RemoteDetails | undefined, field: RemoteIssueField, after: string): boolean {
  if (details?.timeline === undefined || COLUMN_OF[field] === undefined || Number.isNaN(Date.parse(after)) || (field === "priority" && details.fieldTimeline !== true)) return false;
  const page = details.timeline.filter(({ kind }) => kind.startsWith("issue_field_") === (field === "priority"));
  return page.length < TIMELINE_PAGE || Date.parse(page[0]!.at) < Date.parse(after);
}

/**
 * What GitHub's events of the priority's field say of a send started at `after`: the newest since then set the value asked for, so it `arrived`;
 * or another value, a newer change; or there is none, so it never arrived. Events that cannot be read, or do not reach back that far, leave it
 * in doubt. GitHub's times have whole seconds, so an event of the start's own second counts as since.
 */
function judgePriority({ value, wanted, after, ...conflict }: Compared["doubted"][number], details: RemoteDetails | undefined): { arrived: string | null } | "write" | RemoteIssueConflict {
  const newest = details?.timeline?.findLast(({ field, at }) => field === PRIORITY_FIELD && Date.parse(at) >= Math.floor(Date.parse(after) / 1000) * 1000);
  if (newest === undefined) return reachesBack(details, "priority", after) ? "write" : { ...conflict, ...madeBy(value, details), inDoubt: true };
  if (newest.value !== undefined && keyOf("priority", newest.value) === keyOf("priority", wanted)) return { arrived: newest.value };
  return { ...conflict, changedAt: newest.at, changedBy: newest.account };
}

/**
 * Judges the fields whose earlier send may have reached the remote, though it holds the value from before it. A change of the field since
 * then means it was set back, or changed twice, so the write would undo a newer change: a conflict, dated by that change. No change
 * since means the send never arrived: the field is `write`n. A field the timeline does not tell of is a conflict in doubt; but a status,
 * always sent with its state, never arrived where the state did not. A priority goes by its own events (judgePriority); one that `arrived` is
 * neither written nor in conflict, and comes back in `arrived` as GitHub words it.
 */
function settleDoubts(held: RemoteIssue, doubted: Compared["doubted"], details: RemoteDetails | undefined): { write: RemoteIssueField[]; conflicts: RemoteIssueConflict[]; arrived?: string | null } {
  const write = new Set<RemoteIssueField>();
  const conflicts: RemoteIssueConflict[] = [];
  let arrived: string | null | undefined;
  for (const doubt of doubted) {
    const { value, after, wanted: _wanted, ...conflict } = doubt;
    const { field } = conflict;
    if (field === "priority") {
      const judged = judgePriority(doubt, details);
      if (judged === "write") write.add(field);
      else if ("arrived" in judged) arrived = judged.arrived;
      else conflicts.push(judged);
      continue;
    }
    const column = COLUMN_OF[field];
    const change = column === undefined ? null : newestChange({ [column]: value }, details?.timeline, after, held.remoteUpdatedAt);
    if (change !== null) conflicts.push({ ...conflict, changedAt: change.at, changedBy: change.account });
    // `state` comes before `status` in every edit compared.
    else if (reachesBack(details, field, after) || (field === "status" && write.has("state"))) write.add(field);
    else conflicts.push({ ...conflict, changedAt: held.remoteUpdatedAt, changedBy: null, inDoubt: true });
  }
  return { write: [...write], conflicts, arrived };
}

/** Whether a write that got this answer may have reached the remote all the same: it is no answer, or an error of the remote's own. */
const mayHaveArrived = (answer: Answer): boolean => (answer.sent ? answer.status >= 500 || answer.status === 408 : answer.why === "no_network" || answer.why === "failed");

/**
 * Writes one change to a mirrored issue on its remote: the fields GitHub's "Update an issue" takes in one request, and then the priority, an
 * issue field, in one of its own. Every field is compared before the first of the two; when only the second is not taken, the answer says so in `left`. With the target's `base` each edited field is compared with the remote, and one
 * in conflict holds the whole change back; a target with no base, no update time and no `onlyFrom` has nothing to compare, so every field
 * that differs is a conflict. With the target's `sentAfter`, a field an earlier send may have reached is not sent over a change made since. With `onlyFrom` it writes nothing for an issue that is closed or shows another status, and answers what the
 * remote holds. GitHub takes no conditional write of an issue, so a change made there between the read and the write is not seen. `beforeSend` is asked after
 * that read, right before the first write, and never when there is nothing to write. Never throws while it does not.
 */
export async function writeIssue(options: { ask: Ask; send: Send; target: RemoteIssueTarget; edit: RemoteIssueEdit; now?: Date; beforeSend?: BeforeSend }): Promise<RemoteIssueAnswer> {
  const { ask, send, target, edit } = options;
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
  // GitHub takes each of these lists whole, so one its answer leaves out could be replaced unseen.
  const unsaid = (["labels", "assignees"] as const).filter((list) => edit[list] !== undefined && !Array.isArray(raw[list]));
  if (unsaid.length > 0) return { ok: false, why: `GitHub's answer leaves out its ${unsaid.join(" and ")}, so tmb cannot tell what the change would replace; try again`, temporary: true };
  if (edit.priority !== undefined && held.fields === null) return { ok: false, why: `GitHub's answer gives no issue fields for it, so its priority has no field ${PRIORITY_FIELD} to be written to: the repository has none, or its server is too old` };
  const readAt = timeOf(current as Sent);
  let write: ReadonlySet<RemoteIssueField> | null = null;
  // The priority an earlier send proved to have set, null for none, though the issue's answer was read before it.
  let arrived: string | null | undefined;
  const holding = (issue: RemoteIssueState): RemoteIssueState => (arrived === undefined ? issue : withPriority(issue, held.fields!, arrived));
  let remoteUpdatedAtBeforeWrite: RemoteIssueState["remoteUpdatedAt"] | undefined;
  if (edit.onlyFrom !== undefined) {
    remoteUpdatedAtBeforeWrite = held.remoteUpdatedAt;
    if (held.state === "closed" || !edit.onlyFrom.includes(held.status)) return { ok: true, issue: stateOf(held), remoteUpdatedAtBeforeWrite };
  }
  if (target.base !== undefined || (target.remoteUpdatedAt === null && edit.onlyFrom === undefined)) {
    remoteUpdatedAtBeforeWrite = held.remoteUpdatedAt;
    const compared = compareFields(target, edit, held, typeof raw.milestone?.title === "string" ? raw.milestone.title : null);
    const dated = [...compared.unseen, ...compared.doubted];
    const details = dated.length === 0 ? undefined : await timelineFor(ask, repo, held, dated, now);
    const settled = settleDoubts(held, compared.doubted, details);
    const conflicts = [...datedConflicts(target, held, compared.unseen, details), ...settled.conflicts];
    if (conflicts.length > 0) {
      return { ok: false, why: `its ${conflicts.map(({ field }) => field).join(", ")} on GitHub is not what the record last read`, conflicts };
    }
    for (const field of settled.write) compared.write.add(field);
    arrived = settled.arrived;
    if (compared.write.size === 0) return { ok: true, issue: holding(stateOf(held)), remoteUpdatedAtBeforeWrite };
    write = compared.write;
  } else if (target.remoteUpdatedAt !== null && raw.updated_at !== target.remoteUpdatedAt) {
    return { ok: false, why: "the issue changed on GitHub since the last sync; reload after the next sync, then make the change again" };
  }
  const sends = (field: RemoteIssueField): boolean => edit[field] !== undefined && (write === null || write.has(field));
  const fields: Record<string, unknown> = {};
  if (sends("title")) fields.title = edit.title;
  if (sends("body")) fields.body = edit.body;
  if (sends("state")) fields.state = edit.state;
  if (sends("milestone")) fields.milestone = milestone?.number ?? null;
  if (sends("status")) fields.status = githubStatusName(edit.status!);
  // GitHub's "Update an issue" takes each list whole, replacing what the issue held, and the type by its name, null for none.
  if (sends("labels")) fields.labels = [...edit.labels!];
  if (sends("assignees")) fields.assignees = [...edit.assignees!];
  if (sends("type")) fields.type = edit.type;
  let priority: PriorityWrite | null = null;
  if (sends("priority")) {
    const found = await priorityWrite(ask, repo, raw, edit.priority!, now);
    if ("why" in found) return found;
    priority = found;
  }
  if (options.beforeSend?.({ remote: held.remote, updatedAt: held.remoteUpdatedAt, readAt }) === false) return { ok: false, why: "the change was called off before it was sent", stopped: true };
  let issue = stateOf(held);
  if (priority === null || Object.keys(fields).length > 0) {
    const unheard: UnheardSend = { fields: Object.keys(fields) as RemoteIssueField[], after: held.remoteUpdatedAt };
    let answer: Answer;
    try {
      answer = await send({ host: repo.host, path, method: "PATCH", fields });
    } catch (error) {
      return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}`, temporary: true, unheard };
    }
    const why = refusalOf(answer, repo, now);
    if (why !== null) return { ...refused(why, answer, now), ...(mayHaveArrived(answer) ? { unheard } : {}) };
    try {
      issue = stateOf(toIssue(JSON.parse((answer as Sent).body), target.remote));
    } catch {
      return { ok: false, why: "GitHub's answer could not be read; the change may have reached GitHub, and the next sync brings in what it holds", temporary: true, unheard };
    }
  }
  if (priority === null) return { ok: true, issue: holding(issue), remoteUpdatedAtBeforeWrite };
  const untaken = await sendPriority(options, repo, path, priority, readAt, now);
  if (untaken === null) return { ok: true, issue: withPriority(issue, held.fields!, priority.option), remoteUpdatedAtBeforeWrite };
  // With nothing else asked for, the whole change was not taken.
  if (Object.entries(edit).every(([field, value]) => value === undefined || field === "priority")) return untaken;
  const { ok: _ok, ...left } = untaken;
  return { ok: true, issue, remoteUpdatedAtBeforeWrite, left: { field: "priority", ...left } };
}

/** Writes a change to one of the project's mirrored issues through the user's own `gh`. */
export function remoteIssueWriter(projectDir: string): RemoteIssueWriter {
  return (target, edit, beforeSend) => writeIssue({ ask: askThroughGh(projectDir), send: sendThroughGh(projectDir), target, edit, beforeSend });
}
