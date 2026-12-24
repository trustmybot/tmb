// GitHub's answers turned into the reader's plain values. Everything GitHub-shaped stays in this
// file and in the paths below; nothing past it names the vendor.
import { CATEGORY_OF_STATUS, ISSUE_STATUSES, type IssueStatus, type CheckPass, MARK_CONTEXT, type NewFailedCheck } from "../engine/index.ts";
import type { ListName, Reactions, RemoteComment, RemoteDetails, RemoteIssue, RemoteItem, RemoteMilestone, RemotePullRequest, ReviewPlace } from "./types.ts";

type Json = Record<string, any>;

export type Repo = { host: string; owner: string; name: string };

/**
 * The one string that names a remote repository, and the value the record's `remote` column
 * holds: host, owner and name as origin gives them, joined by slashes. A rename on the remote
 * changes this address and never an item's `remoteId`.
 */
export const remoteName = (repo: Repo): string => `${repo.host}/${repo.owner}/${repo.name}`;

/** GitHub itself, or a host of its cloud. Any other host is GitHub only if it answers like it. */
export const isGithubHost = (host: string): boolean => /^(.+\.)?github\.com$|\.ghe\.com$/i.test(host);

const PAGE = 100;

/**
 * Each list's first page, newest change first where the remote can sort so. Its address never
 * changes, so the tag kept for it asks "has anything changed?". `openOnly` asks for the open
 * issues alone, as an import does when the Human chose only the open ones.
 */
export function firstPage(repo: Repo, list: ListName, openOnly = false): string {
  const root = `repos/${repo.owner}/${repo.name}`;
  switch (list) {
    case "issues":
      return `${root}/issues?state=${openOnly ? "open" : "all"}&sort=updated&direction=desc&per_page=${PAGE}`;
    case "comments":
      return `${root}/issues/comments?sort=updated&direction=desc&per_page=${PAGE}`;
    case "review_comments":
      return `${root}/pulls/comments?sort=updated&direction=desc&per_page=${PAGE}`;
    case "pull_requests":
      return `${root}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE}`;
    case "milestones":
      return `${root}/milestones?state=all&per_page=${PAGE}`;
  }
}

/** A later page of a list, by its number. */
export const laterPage = (repo: Repo, list: ListName, page: number): string => `${firstPage(repo, list)}&page=${page}`;

/** The lists that take "updated since", oldest change first, so a long read can resume. */
export function sincePage(repo: Repo, list: ListName, since: string | null, openOnly = false): string | null {
  if (list !== "issues" && list !== "comments" && list !== "review_comments") return null;
  const asked = firstPage(repo, list, openOnly).replace("direction=desc", "direction=asc");
  return since === null ? asked : `${asked}&since=${encodeURIComponent(since)}`;
}

/** Whether the list comes newest change first, so a read can stop at the kept time. */
export const newestFirst = (list: ListName): boolean => list !== "milestones";

export type ItemKind = "issue" | "pull_request" | "milestone" | "comment" | "review_comment";

/** One item's own address: by its number, or for a comment by the number the remote gave it. */
export function itemPath(repo: Repo, kind: ItemKind, number: number): string {
  const root = `repos/${repo.owner}/${repo.name}`;
  const under = { issue: "issues", pull_request: "pulls", milestone: "milestones", comment: "issues/comments", review_comment: "pulls/comments" }[kind];
  return `${root}/${under}/${number}`;
}

/** The comments of one issue or pull request by its number; `review` asks for a pull request's comments on its change. */
export const itemCommentsPath = (repo: Repo, number: number, review: boolean): string => `repos/${repo.owner}/${repo.name}/${review ? "pulls" : "issues"}/${number}/comments?per_page=${PAGE}`;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const textOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const login = (user: unknown): string | null => textOrNull((user as Json | null)?.login);
const names = (list: unknown, key: string): string[] => (Array.isArray(list) ? list.map((one) => text(one?.[key])).filter((name) => name !== "") : []);

const namesOrNull = (list: unknown, key: string): string[] | null => (Array.isArray(list) ? names(list, key) : null);
const wholeOrNull = (value: unknown): number | null => (Number.isInteger(value) ? (value as number) : null);
const flagOrNull = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);
/** A mark GitHub gives as an object that says more of it: whether it is there, null when GitHub gives none. */
const markOrNull = (value: unknown): boolean | null => (typeof value === "object" && value !== null ? true : flagOrNull(value));
/** One of GitHub's numeric ids as text. */
const idOrNull = (value: unknown): string | null => (Number.isInteger(value) ? String(value) : null);

const lockOf = (raw: Json): { locked: boolean | null; lockReason: string | null } => ({ locked: flagOrNull(raw.locked), lockReason: textOrNull(raw.active_lock_reason) });

/** The reactions that have a count, without GitHub's total and address. */
function reactionsOf(raw: unknown): Reactions | null {
  if (typeof raw !== "object" || raw === null) return null;
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => entry[0] !== "total_count" && typeof entry[1] === "number" && entry[1] > 0));
}

function subIssuesOf(raw: Json | null | undefined): { total: number; completed: number } | null {
  const total = wholeOrNull(raw?.total);
  const completed = wholeOrNull(raw?.completed);
  return total === null || completed === null ? null : { total, completed };
}

/** `host/owner/name` from an item's page address, so a moved item names the repository it is in now. */
function remoteOf(url: string, fallback: string): string {
  const found = /^https?:\/\/([^/]+)\/([^/]+)\/([^/]+)\/(?:issues|pull|milestone)\//.exec(url);
  return found === null ? fallback : `${found[1]}/${found[2]}/${found[3]}`;
}

function base(raw: Json, remote: string, author: unknown): RemoteItem {
  const url = text(raw.html_url);
  return {
    remote: remoteOf(url, remote),
    remoteId: text(raw.node_id),
    remoteUpdatedAt: text(raw.updated_at),
    gone: false,
    url,
    author: login(author),
    authorAssociation: textOrNull(raw.author_association),
    createdAt: text(raw.created_at),
  };
}

/** The issues list also holds pull requests. They come from their own list, so they are skipped here. */
export const isPullRequestInIssues = (raw: Json): boolean => raw.pull_request !== undefined && raw.pull_request !== null;

const isListed = (word: string): word is IssueStatus => (ISSUE_STATUSES as readonly string[]).includes(word);

/**
 * An issue's status as the record words it, from GitHub's name for it: "In progress" is `in_progress`.
 * A name that is not on the record's list is kept as GitHub wrote it.
 */
export function statusFromGithub(name: string): string {
  const word = name.toLowerCase().replace(/ /g, "_");
  return isListed(word) ? word : name;
}

/**
 * An issue's status and the category GitHub puts it in, by its key. An answer that names no category, as from an
 * older GitHub Enterprise Server, gives a status on the record's list the one GitHub is known to put it in.
 */
function statusOf(raw: Json | null | undefined): { status: string | null; statusCategory: string | null } {
  const name = textOrNull(raw?.name);
  if (name === null) return { status: null, statusCategory: null };
  const status = statusFromGithub(name);
  return { status, statusCategory: textOrNull(raw?.category) ?? (isListed(status) ? CATEGORY_OF_STATUS[status] : null) };
}

/** GitHub's name for a status the record words: `in_progress` is "In progress". */
export function githubStatusName(status: IssueStatus): string {
  const spaced = status.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * An issue's fields by name, each value as text: a single select's option name, a multi-select's
 * names joined with ", ", any other value as written. A blank value is left out. Null when the answer
 * has no `issue_field_values`, as from an older GitHub Enterprise Server.
 */
function fieldValues(values: unknown): Record<string, string> | null {
  if (!Array.isArray(values)) return null;
  const optionName = (option: unknown): string => (typeof option === "string" ? option : text((option as Json | null)?.name));
  const valueOf = (entry: Json): string => {
    if (textOrNull(entry.single_select_option?.name) !== null) return entry.single_select_option.name;
    const many = Array.isArray(entry.multi_select_options) ? entry.multi_select_options : Array.isArray(entry.value) ? entry.value : null;
    if (many !== null) return many.map(optionName).filter((name: string) => name !== "").join(", ");
    return entry.value === null || entry.value === undefined ? "" : String(entry.value);
  };
  const read = (values as Json[]).map((entry): [string, string] => [text(entry?.issue_field_name), entry ? valueOf(entry) : ""]);
  return Object.fromEntries(read.filter(([name, value]) => name !== "" && value.trim() !== "").sort(([a], [b]) => a.localeCompare(b)));
}

export function toIssue(raw: Json, remote: string): RemoteIssue {
  return {
    ...base(raw, remote, raw.user),
    number: Number(raw.number),
    title: text(raw.title),
    body: text(raw.body),
    state: raw.state === "closed" ? "closed" : "open",
    stateReason: textOrNull(raw.state_reason),
    ...statusOf(raw.status),
    type: textOrNull(raw.type?.name),
    labels: Array.isArray(raw.labels) ? raw.labels.map((label: unknown) => (typeof label === "string" ? label : text((label as Json)?.name))).filter((name: string) => name !== "") : [],
    assignees: names(raw.assignees, "login"),
    fields: fieldValues(raw.issue_field_values),
    milestoneRemoteId: textOrNull(raw.milestone?.node_id),
    closedAt: textOrNull(raw.closed_at),
    ...lockOf(raw),
    reactions: reactionsOf(raw.reactions),
    subIssues: subIssuesOf(raw.sub_issues_summary),
    pinnedComment: markOrNull(raw.pinned_comment),
  };
}

export function toPullRequest(raw: Json, remote: string): RemotePullRequest {
  const host = remote.split("/")[0]!;
  const repoName = (side: Json | null | undefined): string | null => (textOrNull(side?.repo?.full_name) === null ? null : `${host}/${side!.repo.full_name}`);
  const merged = textOrNull(raw.merged_at) !== null || raw.merged === true;
  return {
    ...base(raw, remote, raw.user),
    number: Number(raw.number),
    title: text(raw.title),
    body: text(raw.body),
    state: merged ? "merged" : raw.state === "closed" ? "closed" : "open",
    draft: raw.draft === true,
    headCommit: textOrNull(raw.head?.sha),
    baseRemote: repoName(raw.base),
    headRemote: repoName(raw.head),
    baseBranch: textOrNull(raw.base?.ref),
    headBranch: textOrNull(raw.head?.ref),
    labels: names(raw.labels, "name"),
    assignees: names(raw.assignees, "login"),
    requestedReviewers: namesOrNull(raw.requested_reviewers, "login"),
    requestedTeams: namesOrNull(raw.requested_teams, "slug"),
    milestoneRemoteId: textOrNull(raw.milestone?.node_id),
    closedAt: textOrNull(raw.closed_at),
    mergedAt: textOrNull(raw.merged_at),
    // Before the merge GitHub gives a trial merge here, which it makes anew whenever either branch moves.
    mergeCommit: merged ? textOrNull(raw.merge_commit_sha) : null,
    autoMerge: textOrNull(raw.auto_merge?.merge_method),
    ...lockOf(raw),
  };
}

export function toMilestone(raw: Json, remote: string): RemoteMilestone {
  return {
    ...base(raw, remote, raw.creator),
    number: Number(raw.number),
    title: text(raw.title),
    description: text(raw.description),
    // GitHub keeps the day a person picked as an instant of that day, 00:00 to 08:00 UTC, so its first ten characters are the day.
    dueOn: textOrNull(raw.due_on)?.slice(0, 10) ?? null,
    state: raw.state === "closed" ? "closed" : "open",
    openIssues: wholeOrNull(raw.open_issues),
    closedIssues: wholeOrNull(raw.closed_issues),
    closedAt: textOrNull(raw.closed_at),
  };
}

const reviewPlace = (raw: Json): ReviewPlace => ({
  path: textOrNull(raw.path),
  line: wholeOrNull(raw.line),
  startLine: wholeOrNull(raw.start_line),
  side: textOrNull(raw.side),
  startSide: textOrNull(raw.start_side),
  replyTo: idOrNull(raw.in_reply_to_id),
  reviewId: idOrNull(raw.pull_request_review_id),
  commit: textOrNull(raw.commit_id),
  originalCommit: textOrNull(raw.original_commit_id),
  diffHunk: textOrNull(raw.diff_hunk),
  subjectType: textOrNull(raw.subject_type),
});

export function toComment(raw: Json, remote: string, review: boolean): RemoteComment {
  const url = text(raw.html_url);
  const parent = /\/(issues|pull)\/(\d+)/.exec(url) ?? /\/(issues|pulls)\/(\d+)$/.exec(text(raw.issue_url ?? raw.pull_request_url));
  return {
    ...base(raw, remote, raw.user),
    body: text(raw.body),
    on: { kind: review || (parent !== null && parent[1] !== "issues") ? "pull_request" : "issue", number: parent === null ? 0 : Number(parent[2]) },
    review,
    reactions: reactionsOf(raw.reactions),
    pinned: markOrNull(raw.pin),
    minimized: markOrNull(raw.minimized),
    ...(review ? { place: reviewPlace(raw) } : {}),
  };
}

/** The GraphQL endpoint, a path under the API root as the lists' are. */
export const GRAPHQL_PATH = "graphql";
/** The most ids GitHub takes in one `nodes(ids:)`. */
export const DETAILS_BATCH = 100;

/** An issue's link fields: its parent and its first 50 blocked-by issues, with whether the list goes on past them. */
const ISSUE_LINK_FIELDS = `
      parent { id }
      blockedBy(first: 50) { nodes { id } pageInfo { hasNextPage } }`;

/** The same fields with what taking a linked issue by itself needs: its number, state and repository. */
const ISSUE_LINK_FIELDS_WITH_STATE = ISSUE_LINK_FIELDS.replaceAll("{ id }", "{ id number state repository { nameWithOwner } }");

const detailsQuery = (issueLinks: string): string => `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Issue {
      id
      state
      timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login } } } }${issueLinks}
    }
    ... on PullRequest {
      id
      state
      mergedBy { login }
      timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login } } } }
      closingIssuesReferences(first: 100) { nodes { number } }
      reviewDecision
      commits(last: 1) { totalCount nodes { commit { statusCheckRollup { state } } } }
    }
  }
}`;

/**
 * What a list leaves out, for up to DETAILS_BATCH items by the REST lists' `node_id`: who closed an
 * issue, its parent and the issues it is blocked by, and who merged or closed a pull request, the issues it closes, its review decision and
 * the state of the checks on its head commit.
 */
export const DETAILS_QUERY = detailsQuery(ISSUE_LINK_FIELDS);

/** DETAILS_QUERY that also reads each linked issue's number, state and repository, asked only where the `sync` setting leaves open issues out. */
export const DETAILS_QUERY_WITH_LINK_STATE = detailsQuery(ISSUE_LINK_FIELDS_WITH_STATE);

/** DETAILS_QUERY without an issue's parent and blocked-by, for a GitHub Enterprise Server that has neither field; the issues' links are then left as they are. */
export const DETAILS_QUERY_WITHOUT_LINKS = detailsQuery("");

/** The issue fields a GitHub Enterprise Server may not have; asking one there rejects the whole query. */
const ISSUE_LINK_FIELD_NAMES = new Set(["parent", "blockedBy"]);

/**
 * Whether a GraphQL answer's errors say Issue has no `parent` or `blockedBy` field, as a GitHub
 * Enterprise Server without them answers: by the error's `extensions`, or by its message.
 */
export function lacksIssueLinkFields(errors: readonly unknown[]): boolean {
  return errors.some((error) => {
    if (error === null || typeof error !== "object") return false;
    const raw = error as Json;
    const extensions = raw.extensions;
    if (extensions?.code === "undefinedField" && extensions.typeName === "Issue" && ISSUE_LINK_FIELD_NAMES.has(extensions.fieldName)) return true;
    const said = typeof raw.message === "string" ? /^Field '(\w+)' doesn't exist on type 'Issue'/.exec(raw.message) : null;
    return said !== null && ISSUE_LINK_FIELD_NAMES.has(said[1]!);
  });
}

/** The remote's enum words as the record keeps the remote's words elsewhere: lowercase, as `state_reason`. */
const word = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value.toLowerCase() : null);

const lastCloser = (node: Json): string | null => {
  const events = node.timelineItems?.nodes;
  return Array.isArray(events) && events.length > 0 ? login(events[events.length - 1]?.actor) : null;
};

/**
 * An issue node's parent and blocked-by issues, by remote id; a field the answer leaves out is left
 * out, so its links are left as they are. A blocked-by list the remote cut off, with more past its
 * nodes, is left out too: the fold would otherwise remove the links past the cut as gone.
 */
function issueLinks(raw: Json): Pick<RemoteDetails, "parent" | "blockedBy" | "openLinks"> {
  const links: Pick<RemoteDetails, "parent" | "blockedBy" | "openLinks"> = {};
  const open = [raw.parent, ...(Array.isArray(raw.blockedBy?.nodes) ? raw.blockedBy.nodes : [])]
    .filter((one) => one?.state === "OPEN" && Number.isInteger(one.number) && text(one.id) !== "")
    .map((one) => ({ remoteId: text(one.id), number: one.number as number, repository: text(one.repository?.nameWithOwner) }));
  if (open.length > 0) links.openLinks = open;
  if (raw.parent !== undefined) links.parent = raw.parent === null ? null : textOrNull(raw.parent.id);
  const blockers = raw.blockedBy?.nodes;
  if (Array.isArray(blockers) && raw.blockedBy?.pageInfo?.hasNextPage !== true) links.blockedBy = blockers.map((one) => text(one?.id)).filter((id) => id !== "");
  return links;
}

/** One node of the batched answer as the reader's plain value; null for a node that is not an issue or a pull request. */
export function toDetails(node: unknown): RemoteDetails | null {
  if (node === null || typeof node !== "object") return null;
  const raw = node as Json;
  const remoteId = text(raw.id);
  if (remoteId === "") return null;
  if (raw.reviewDecision === undefined && raw.closingIssuesReferences === undefined) {
    return { remoteId, closedBy: raw.state === "CLOSED" ? lastCloser(raw) : null, ...issueLinks(raw) };
  }
  const closedBy = raw.state === "MERGED" ? login(raw.mergedBy) : raw.state === "CLOSED" ? lastCloser(raw) : null;
  const references = raw.closingIssuesReferences?.nodes;
  const numbers = Array.isArray(references) ? references.map((one) => Number(one?.number)).filter((number) => Number.isInteger(number) && number > 0) : null;
  // A list GitHub did not give, or gave with no entry it let us read, is left out: not read, not empty.
  const unread = numbers === null || (numbers.length === 0 && references.length > 0);
  const commits = raw.commits?.nodes;
  const head = Array.isArray(commits) && commits.length > 0 ? commits[commits.length - 1] : null;
  return {
    remoteId,
    closedBy,
    ...(unread ? {} : { closes: numbers }),
    reviewDecision: word(raw.reviewDecision),
    checks: word(head?.commit?.statusCheckRollup?.state),
    ...(Number.isInteger(raw.commits?.totalCount) ? { commitCount: raw.commits.totalCount as number } : {}),
  };
}

/**
 * How a check that failed ended, in the record's lowercase words: a check run's conclusions, then `error`, which
 * only a commit status has, as it has `failure`. A canceled, skipped or neutral run is no failure.
 */
export const FAILED_CONCLUSIONS = ["failure", "timed_out", "startup_failure", "action_required", "error"] as const;
const STATUS_ONLY = "error";

/** Every failed attempt of a suite's check runs, not only each check's latest. */
const FAILED_RUNS = `filterBy: {checkType: ALL, conclusions: [${FAILED_CONCLUSIONS.filter((one) => one !== STATUS_ONLY).join(", ").toUpperCase()}]}`;
const PASSED_RUNS = (name: string): string => `filterBy: {checkName: ${name}, checkType: ALL, conclusions: [SUCCESS]}`;
const RUN_FIELDS = "pageInfo { hasNextPage endCursor } nodes { id name conclusion completedAt detailsUrl }";
/** The most commits one page of a pull request's checks holds. */
export const COMMITS_PAGE = 100;
/** The most check names one query asks the passes of: each is a list of its own in every suite, and is counted as one. */
export const PASS_NAMES_MAX = 5;

/** A query with the variables its filters use, for the caller to add its own to. */
export type ChecksQuery = { query: string; variables: Record<string, string> };

/**
 * The check runs a read asks each suite for: the failed ones of every name when `names` is null, under
 * `checkRuns`; else the passed ones of each name, under `passed0`, `passed1` and on. The suites are not
 * filtered by name: GitHub's own filter for that leaves out the suites of GitHub Actions.
 */
function runLists(names: readonly string[] | null): { declared: string; lists: { alias: string; filter: string }[]; variables: Record<string, string> } {
  if (names === null) return { declared: "", lists: [{ alias: "checkRuns", filter: FAILED_RUNS }], variables: {} };
  return {
    declared: names.map((_, index) => `, $name${index}: String!`).join(""),
    lists: names.map((_, index) => ({ alias: `passed${index}`, filter: PASSED_RUNS(`$name${index}`) })),
    variables: Object.fromEntries(names.map((name, index) => [`name${index}`, name])),
  };
}
const suiteFields = (lists: { alias: string; filter: string }[]): string =>
  `pageInfo { hasNextPage endCursor } nodes { id ${lists.map(({ alias, filter }) => `${alias}: checkRuns(first: 20, ${filter}) { ${RUN_FIELDS} }`).join(" ")} }`;

/** The names under which a suite's answer holds its check runs, each with the names to ask that list's next page for. */
export const runAliases = (names: readonly string[] | null): { alias: string; names: readonly string[] | null }[] =>
  names === null ? [{ alias: "checkRuns", names }] : names.map((name, index) => ({ alias: `passed${index}`, names: [name] }));

/**
 * One pull request's failed or passed checks on each of its commits, the newest `last` commits first, then the
 * older ones by `before`. One pull request a query: GitHub counts about 21 rate-limit points for each 100
 * commits asked for, and 20 more for each further name, so `last` is no more than the pull request holds.
 */
export function checksQuery(names: readonly string[] | null): ChecksQuery {
  const { declared, lists, variables } = runLists(names);
  const query = `query($id: ID!, $last: Int!, $before: String${declared}) {
  node(id: $id) {
    ... on PullRequest {
      commits(last: $last, before: $before) {
        pageInfo { hasPreviousPage startCursor }
        nodes { commit { id oid status { contexts { id context state createdAt targetUrl } } checkSuites(first: 20) { ${suiteFields(lists)} } } }
      }
    }
  }
}`;
  return { query, variables };
}
/** The check suites of one commit past the first page. */
export function moreSuitesQuery(names: readonly string[] | null): ChecksQuery {
  const { declared, lists, variables } = runLists(names);
  return { query: `query($id: ID!, $after: String${declared}) { node(id: $id) { ... on Commit { checkSuites(first: 100, after: $after) { ${suiteFields(lists)} } } } }`, variables };
}
/** The check runs of one check suite past the first page, for the failed ones or for one name's passed ones. */
export function moreRunsQuery(names: readonly string[] | null): ChecksQuery {
  const { declared, lists, variables } = runLists(names);
  return { query: `query($id: ID!, $after: String${declared}) { node(id: $id) { ... on CheckSuite { ${lists.map(({ alias, filter }) => `${alias}: checkRuns(first: 100, after: $after, ${filter}) { ${RUN_FIELDS} }`).join(" ")} } } }`, variables };
}

const webLink = (value: unknown): string | null => (typeof value === "string" && /^https?:\/\//i.test(value) ? value : null);

/** A failed attempt as the record keeps it; null for one that did not fail, or that names no id or commit. */
function failedCheck(id: unknown, name: unknown, headCommit: string, ended: unknown, endedAt: unknown, url: unknown): NewFailedCheck | null {
  const conclusion = word(ended);
  if (conclusion === null || !(FAILED_CONCLUSIONS as readonly string[]).includes(conclusion) || text(id) === "" || headCommit === "") return null;
  return { remoteId: text(id), name: text(name), headCommit, conclusion, endedAt: textOrNull(endedAt), url: webLink(url) };
}

/** A check run on `headCommit` as a failed check, or null when it did not fail. */
export const runAsFailedCheck = (run: Json | null, headCommit: string): NewFailedCheck | null => failedCheck(run?.id, run?.name, headCommit, run?.conclusion, run?.completedAt, run?.detailsUrl);

/**
 * A commit status on `headCommit` as a failed check, or null when it did not fail or is tmb's own mark of the local
 * review, which the record holds already. A status has no log and no annotation, so it names nothing inside it.
 */
export function statusAsFailedCheck(status: Json | null, headCommit: string): NewFailedCheck | null {
  const check = status?.context === MARK_CONTEXT ? null : failedCheck(status?.id, status?.context, headCommit, status?.state, status?.createdAt, status?.targetUrl);
  return check === null ? null : { ...check, failures: [] };
}

/**
 * The path of the log of the GitHub Actions job a check's link names, or null when it is no job of this repo. An
 * outside app sets its check's link to any address, so only the exact form is taken, and only the job's id from it.
 */
export function jobLogPath(url: string | null, repo: Repo): string | null {
  const found = /^https:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/actions\/runs\/\d+\/job\/(\d+)$/.exec(url ?? "");
  // GitHub ignores case in hosts, owners and names.
  if (found === null || [repo.host, repo.owner, repo.name].some((part, index) => part.toLowerCase() !== found[index + 1]!.toLowerCase())) return null;
  return `repos/${repo.owner}/${repo.name}/actions/jobs/${found[4]}/logs`;
}

/** The annotations of one check run, by its node id: a code scan's hold its alerts. */
export const ANNOTATIONS_QUERY = "query($id: ID!) { node(id: $id) { ... on CheckRun { annotations(first: 100) { nodes { title annotationLevel } } } } }";

/** A passed attempt of a check by its name. */
export type NamedPass = CheckPass & { name: string };

function passedCheck(name: unknown, commit: string, ended: unknown, at: unknown): NamedPass | null {
  const when = textOrNull(at);
  return word(ended) === "success" && when !== null ? { name: text(name), commit, at: when } : null;
}

/** A check run on `commit` as a pass, or null when it did not pass or names no end. */
export const runAsPass = (run: Json | null, commit: string): NamedPass | null => passedCheck(run?.name, commit, run?.conclusion, run?.completedAt);

/** A commit status on `commit` as a pass, or null when it is no success. */
export const statusAsPass = (status: Json | null, commit: string): NamedPass | null => passedCheck(status?.context, commit, status?.state, status?.createdAt);
