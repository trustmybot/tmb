// A change to a mirrored issue, written to its remote before the record takes it (trustmybot/tmb#70).
// The engine asks for it whoever holds the issue permission, the Human on the dashboard or the planner
// through its tool. The answer is what the remote holds afterwards, or why it did not take the
// change, in plain words. No note or decision is sent from here.
import { createHash } from "node:crypto";
import { type BeforeSend, namesKey, PRIORITY_FIELD, priorityIn, readOwnAttribution, type RemoteIssueAnswer, type RemoteIssueConflict, type RemoteIssueEdit, type RemoteIssueField, type RemoteIssueState, type RemoteIssueTarget, type RemoteIssueWriter } from "../engine/index.ts";
import { newestChange } from "./change-accounts.ts";
import { numberInUrl, UNTITLED } from "./fold.ts";
import { ALL_BUT_TIMELINE, githubStatusName, type Repo, remoteName, toIssue } from "./github.ts";
import { readDetails } from "./reader.ts";
import { type Answer, type Ask, askThroughGh, nextPage, type Send, sendThroughGh, waitAsked } from "./transport.ts";
import type { RemoteIssue } from "./types.ts";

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
 * one with DELETE, while its PUT, or the list "Update an issue" takes, would replace them all. Null once GitHub holds the value.
 */
async function sendPriority(options: { ask: Ask; send: Send }, repo: Repo, path: string, { fieldId, option }: PriorityWrite, now: Date): Promise<Refused | null> {
  const values = { host: repo.host, path: `${path}/issue-field-values`, apiVersion: FIELD_VALUES_VERSION };
  let answer: Answer;
  try {
    answer = await options.send(option === null ? { ...values, path: `${values.path}/${fieldId}`, method: "DELETE", fields: {} } : { ...values, method: "POST", fields: { issue_field_values: [{ field_id: fieldId, value: option }] } });
  } catch (error) {
    return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}`, temporary: true };
  }
  const missing = answer.sent && answer.status === 404;
  // GitHub answers a removal with 404 where no value is set too, so the issue itself says which it was.
  if (missing && option === null) {
    const again = await options.ask({ host: repo.host, path });
    const unread = refusalOf(again, repo, now);
    if (unread !== null) return refused(unread, again, now);
    try {
      const { fields } = toIssue(JSON.parse((again as Sent).body), remoteName(repo));
      if (fields !== null && priorityIn(fields) === null) return null;
    } catch {
      return { ok: false, why: "GitHub's answer could not be read, so it is not known whether the priority was taken off", temporary: true };
    }
  }
  const why = missing ? `GitHub did not find the issue or its field ${PRIORITY_FIELD} to write to: your account may have no write access to ${repo.owner}/${repo.name}` : refusalOf(answer, repo, now);
  if (why !== null) return refused(why, answer, now);
  if (option === null) return null;
  let held: unknown;
  try {
    held = (JSON.parse((answer as Sent).body) as (Record<string, any> | null)[]).find((value) => value?.issue_field_id === fieldId)?.single_select_option?.name;
  } catch {
    held = undefined;
  }
  if (typeof held !== "string") return { ok: false, why: "GitHub's answer does not say what the priority is now; the change may have reached GitHub", temporary: true };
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

/** The row's column the timeline names each field's change by. */
const COLUMN_OF: Partial<Record<RemoteIssueField, string>> = { title: "title", state: "state", milestone: "milestone_id", labels: "labels", assignees: "assignees", priority: "priority" };

/** A field's value as one text, equal for two values that say the same on GitHub: a list in any order and letter case, a body whatever its line endings and trailing white space. */
function keyOf(field: RemoteIssueField, value: string | readonly string[] | null): string {
  if (value === null) return "null";
  if (typeof value !== "string") return namesKey(value);
  switch (field) {
    case "title":
      return JSON.stringify(value.trim() === "" ? UNTITLED : value.trim());
    case "body":
      return JSON.stringify(value.replace(/\r\n?/g, "\n").trimEnd());
    case "type":
    case "priority":
      return JSON.stringify(value.toLowerCase());
    default:
      return JSON.stringify(value);
  }
}

/** The token that stands for one value of one field of the issue at `url`. */
const tokenOf = (url: string, field: RemoteIssueField, key: string): string => createHash("sha256").update(JSON.stringify([url, field, key])).digest("hex").slice(0, 16);

/** A field in conflict, before the timeline says who changed it: `value` is the remote's as `edit` words it. */
type Unseen = Pick<RemoteIssueConflict, "field" | "theirs" | "token"> & { value: unknown };

/**
 * Compares each edited field with what the remote holds now. `write` holds the fields to send: those whose value on the remote is the
 * record's, or the one the person was shown. A field that already holds the value asked for is in neither list.
 */
function compareFields(target: RemoteIssueTarget, edit: RemoteIssueEdit, held: RemoteIssue, milestoneTitle: string | null): { write: Set<RemoteIssueField>; unseen: Unseen[] } {
  const base = target.base ?? {};
  const textOf = (body: string): string => readOwnAttribution({ author: held.author, body }, target.logins ?? null)?.text ?? body;
  const asked: Partial<Record<RemoteIssueField, string | readonly string[] | null>> = {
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
  const write = new Set<RemoteIssueField>();
  const unseen: Unseen[] = [];
  for (const [name, wanted] of Object.entries(asked)) {
    if (wanted === undefined) continue;
    const field = name as RemoteIssueField;
    const value = field === "milestone" ? held.milestoneRemoteId : field === "priority" ? priorityIn(held.fields ?? {}) : held[field];
    if (keyOf(field, value) === keyOf(field, wanted)) continue;
    // A body is held without its attribution line, or with it when it was read before the account was set.
    const stored = field === "body" ? textOf(held.body) : value;
    const now = keyOf(field, stored);
    const known = base[field];
    if (known !== undefined && [now, keyOf(field, value)].includes(keyOf(field, known))) {
      write.add(field);
      continue;
    }
    if (field === "body" && now === keyOf(field, textOf(wanted as string))) continue;
    const token = tokenOf(target.url, field, now);
    if (target.shown !== undefined && Object.hasOwn(target.shown, field) && target.shown[field] === token) write.add(field);
    else unseen.push({ field, theirs: field === "milestone" && value !== null ? (milestoneTitle ?? String(value)) : stored, token, value });
  }
  return { write, unseen };
}

/** When each field in conflict was changed on the remote, and by whom, from the issue's timeline; the issue's update time where that does not say or cannot be read. */
async function datedConflicts(ask: Ask, repo: Repo, target: RemoteIssueTarget, held: RemoteIssue, unseen: readonly Unseen[], now: Date): Promise<RemoteIssueConflict[]> {
  const onTimeline = held.remoteId !== "" && unseen.some(({ field }) => COLUMN_OF[field] !== undefined);
  const timeline = onTimeline ? (await readDetails({ repo, ask, ids: [held.remoteId], now, without: ALL_BUT_TIMELINE })).found.get(held.remoteId)?.timeline : undefined;
  return unseen.map(({ value, ...conflict }) => {
    const column = COLUMN_OF[conflict.field];
    const change = column === undefined ? null : newestChange({ [column]: value }, timeline, target.remoteUpdatedAt, held.remoteUpdatedAt);
    return { ...conflict, changedAt: change?.at ?? held.remoteUpdatedAt, changedBy: change?.account ?? null };
  });
}

/**
 * Writes one change to a mirrored issue on its remote: the fields GitHub's "Update an issue" takes in one request, and then the priority, an
 * issue field, in one of its own. Every field is compared before the first of the two; when only the second is not taken, the answer says so in `left`. With the target's `base` each edited field is compared with the remote, and one
 * in conflict holds the whole change back; a target with no base, no update time and no `onlyFrom` has nothing to compare, so every field
 * that differs is a conflict. With `onlyFrom` it writes nothing for an issue that is closed or shows another status, and answers what the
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
  let write: ReadonlySet<RemoteIssueField> | null = null;
  let remoteUpdatedAtBeforeWrite: RemoteIssueState["remoteUpdatedAt"] | undefined;
  if (edit.onlyFrom !== undefined) {
    remoteUpdatedAtBeforeWrite = held.remoteUpdatedAt;
    if (held.state === "closed" || !edit.onlyFrom.includes(held.status)) return { ok: true, issue: stateOf(held), remoteUpdatedAtBeforeWrite };
  }
  if (target.base !== undefined || (target.remoteUpdatedAt === null && edit.onlyFrom === undefined)) {
    remoteUpdatedAtBeforeWrite = held.remoteUpdatedAt;
    const compared = compareFields(target, edit, held, typeof raw.milestone?.title === "string" ? raw.milestone.title : null);
    if (compared.unseen.length > 0) {
      const conflicts = await datedConflicts(ask, repo, target, held, compared.unseen, now);
      return { ok: false, why: `its ${conflicts.map(({ field }) => field).join(", ")} on GitHub is not what the record last read`, conflicts };
    }
    if (compared.write.size === 0) return { ok: true, issue: stateOf(held), remoteUpdatedAtBeforeWrite };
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
  if (options.beforeSend?.({ remote: held.remote }) === false) return { ok: false, why: "the change was called off before it was sent", stopped: true };
  let issue = stateOf(held);
  if (priority === null || Object.keys(fields).length > 0) {
    let answer: Answer;
    try {
      answer = await send({ host: repo.host, path, method: "PATCH", fields });
    } catch (error) {
      return { ok: false, why: `gh failed: ${error instanceof Error ? error.message : String(error)}`, temporary: true };
    }
    const why = refusalOf(answer, repo, now);
    if (why !== null) return refused(why, answer, now);
    try {
      issue = stateOf(toIssue(JSON.parse((answer as Sent).body), target.remote));
    } catch {
      return { ok: false, why: "GitHub's answer could not be read; the change may have reached GitHub, and the next sync brings in what it holds", temporary: true };
    }
  }
  if (priority === null) return { ok: true, issue, remoteUpdatedAtBeforeWrite };
  const untaken = await sendPriority(options, repo, path, priority, now);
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
