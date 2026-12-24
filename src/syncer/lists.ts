// A repo's labels, issue types, issue fields, whether it has an open milestone and the sign-in's role, read from its
// remote with GraphQL queries alone (the engine keeps the last read of each remote). Nothing here writes to the remote, and nothing here throws on a remote's answer.
import path from "node:path";
import { keepRemoteLists, keptRemoteLists, issueRepoOf, listsReadDue, listsReadFailed, type RemoteLists, type Store } from "../engine/index.ts";
import { syncerActor } from "./fold.ts";
import { GRAPHQL_PATH, type Repo } from "./github.ts";
import { type Refusal, refusalOf } from "./reader.ts";
import { type Answer, type Ask, askThroughGh, waitAsked } from "./transport.ts";

export type RemoteListsAnswer = { ok: true; lists: RemoteLists } | ({ ok: false } & Refusal);

/** The most label pages one read takes, a hundred labels each; a repo with more is not read in part. */
const LABEL_PAGES = 50;

/** The parts of the query a server or a repo may refuse, each asked on the first page only. */
const OPTIONAL = {
  issueTypes: "issueTypes(first: 100) { nodes { name description color isEnabled } }",
  issueFields: "issueFields(first: 100) { nodes { ... on IssueFieldCommon { name } ... on IssueFieldSingleSelect { options { name } } } }",
  milestones: "milestones(states: OPEN, first: 1) { totalCount }",
  role: "viewerPermission isPrivate owner { __typename ... on Organization { viewerIsAMember } }",
} as const;
type Optional = keyof typeof OPTIONAL;

/** What an error that names each part says: its field, or its type. The role's short names count only quoted, as a path or a message gives them. */
const NAMES: Record<Optional, RegExp> = {
  issueTypes: /issueTypes|IssueType\b/,
  issueFields: /issueFields|IssueField/,
  milestones: /milestones/i,
  role: /viewerPermission|viewerIsAMember|isPrivate|["'](viewer|login|owner)\\?["']|type '?Organization\b/,
};

/** The parts asked for that the errors name. A repository that was not found is no part's error, though its message holds the repo's name. */
function namedIn(errors: readonly Raw[], parts: readonly Optional[]): Optional[] {
  const said = JSON.stringify(errors.filter((error) => error?.type !== "NOT_FOUND" || String(error.path) !== "repository"));
  return parts.filter((part) => NAMES[part].test(said));
}

const LABELS = "labels(first: 100, after: $after) { nodes { id name description color } pageInfo { hasNextPage endCursor } }";

const listsQuery = (parts: readonly Optional[], labels: boolean): string => `query($owner: String!, $name: String!${labels ? ", $after: String" : ""}) {
  ${parts.includes("role") ? "viewer { login }" : ""}
  repository(owner: $owner, name: $name) {
    ${labels ? LABELS : "id"}
    ${parts.map((part) => OPTIONAL[part]).join("\n    ")}
  }
}`;

type Raw = Record<string, any>;
type Page = { repository: Raw; viewer: Raw | null; errors: Raw[] } | { refusal: Refusal; errors: Raw[]; rejected: boolean };

const failed = (why: string): Refusal => ({ cannot: "failed", why, waitUntil: null });

/** One GraphQL answer. `rejected` says the remote refused the query itself, so asking less may pass. */
function pageOf(answer: Answer, repo: Repo, now: Date): Page {
  const refusal = refusalOf(answer, repo, now);
  if (refusal !== null) return { refusal, errors: [], rejected: false };
  const sent = answer as Extract<Answer, { sent: true }>;
  let body: Raw | null;
  try {
    body = JSON.parse(sent.body) as Raw;
  } catch {
    body = null;
  }
  const errors: Raw[] = Array.isArray(body?.errors) ? (body!.errors as Raw[]) : [];
  if (errors.some((error) => error?.type === "RATE_LIMITED")) {
    const waitUntil = waitAsked({ ...sent, status: 403, headers: { "x-ratelimit-remaining": "0", ...sent.headers } }, now) ?? new Date(now.getTime() + 60_000).toISOString();
    return { refusal: { cannot: "rate_limited", why: `the remote asked for a wait until ${waitUntil}`, waitUntil }, errors: [], rejected: false };
  }
  const repository = body?.data?.repository;
  if (repository !== null && typeof repository === "object") return { repository, viewer: body!.data.viewer ?? null, errors };
  const said = errors.map((error) => (typeof error?.message === "string" ? error.message : "")).filter((message) => message !== "").join("; ").slice(0, 200);
  const rejected = errors.length > 0 && body?.data?.repository !== null;
  return { refusal: failed(`the remote's GraphQL answer held no repository${said === "" ? "" : `: ${said}`}`), errors, rejected };
}

/** The nodes of one part, or null when it was not read whole: an error on it, or no list of nodes. */
function nodesOf(repository: Raw, errors: readonly Raw[], part: "issueTypes" | "issueFields"): Raw[] | null {
  if (errors.some((error) => Array.isArray(error?.path) && error.path[1] === part)) return null;
  // A null with no error is the remote saying the repo has no issue types or fields; an error that
  // names no path may be about any part, so a null beside one says nothing.
  if (repository[part] === null && errors.every((error) => Array.isArray(error?.path))) return [];
  const nodes = repository[part]?.nodes;
  return Array.isArray(nodes) && nodes.every((node) => typeof node?.name === "string") ? nodes : null;
}

/** What a role on the repo beyond reading is, in the remote's words. */
const BEYOND_READING: readonly unknown[] = ["ADMIN", "MAINTAIN", "WRITE", "TRIAGE"];

/** Who the read was signed in as, and whether they belong to the repo's project; null when the answer does not say. Anyone can read a public repo, so READ there says nothing without the owner. */
function viewerOf({ viewer, repository }: { viewer: Raw | null; repository: Raw }): NonNullable<RemoteLists["viewer"]> | null {
  const { viewerPermission, isPrivate, owner } = repository;
  if (typeof viewer?.login !== "string" || typeof viewerPermission !== "string") return null;
  const { login } = viewer;
  if (BEYOND_READING.includes(viewerPermission) || isPrivate === true || owner?.viewerIsAMember === true) return { login, belongs: true };
  return owner?.__typename === "User" || owner?.viewerIsAMember === false ? { login, belongs: false } : null;
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);
const colorOf = (node: Raw): { color?: string } => (typeof node.color === "string" ? { color: node.color } : {});

/**
 * Reads the repo's lists, one query and one more for each further page of labels. A query the
 * remote refuses for an optional part is asked again without that part, and what was not read is
 * null, or left out for the viewer. Without the labels the read fails, saying why, unless `labels` is false, which
 * asks for none and gives an empty list.
 */
export async function readRemoteLists(options: { repo: Repo | null; ask: Ask; now?: Date; labels?: boolean }): Promise<RemoteListsAnswer> {
  const { repo, ask } = options;
  if (repo === null) return { ok: false, cannot: "not_github", why: "no GitHub repository is named", waitUntil: null };
  const now = options.now ?? new Date();
  const withLabels = options.labels !== false;
  const page = async (parts: readonly Optional[], after: string | null): Promise<Page> =>
    pageOf(await ask({ host: repo.host, path: GRAPHQL_PATH, graphql: { query: listsQuery(parts, withLabels), variables: { owner: repo.owner, name: repo.name, ...(withLabels ? { after } : {}) } } }), repo, now);
  try {
    let parts = Object.keys(OPTIONAL) as Optional[];
    let first = await page(parts, null);
    while ("refusal" in first && parts.length > 0) {
      // An error on a non-null field of a part leaves the whole repository null, so a named part is dropped then too.
      const named = namedIn(first.errors, parts);
      if (named.length === 0 && !first.rejected) break;
      // An error that names no part, such as a missing permission, is tried once with none.
      parts = named.length === 0 ? [] : parts.filter((part) => !named.includes(part));
      first = await page(parts, null);
    }
    if ("refusal" in first) return { ok: false, ...first.refusal };

    const labels: RemoteLists["labels"] = [];
    let current: Page = first;
    for (let pages = 1; withLabels; pages += 1) {
      if ("refusal" in current) return { ok: false, ...current.refusal };
      const found = current.repository.labels;
      const whole = Array.isArray(found?.nodes) && found.nodes.every((node: Raw) => typeof node?.name === "string") && !current.errors.some((error) => Array.isArray(error?.path) && error.path[1] === "labels");
      if (!whole) return { ok: false, ...failed("the remote did not give the repository's labels") };
      labels.push(...(found.nodes as Raw[]).map((node) => ({ name: node.name as string, description: textOrNull(node.description), ...colorOf(node), ...(typeof node.id === "string" ? { id: node.id } : {}) })));
      if (found.pageInfo?.hasNextPage !== true) break;
      if (pages >= LABEL_PAGES || typeof found.pageInfo.endCursor !== "string") return { ok: false, ...failed(`the repository's labels did not end after ${pages} pages`) };
      current = await page([], found.pageInfo.endCursor);
    }

    // Only what the answered query asked for is read.
    const { errors } = first;
    const repository: Raw = Object.fromEntries(parts.map((part) => [part, first.repository[part]]));
    const types = nodesOf(repository, errors, "issueTypes");
    const fields = nodesOf(repository, errors, "issueFields");
    const open = repository.milestones?.totalCount;
    const viewer = viewerOf(first);
    return {
      ok: true,
      lists: {
        labels,
        types: types === null ? null : types.filter((node) => node.isEnabled !== false).map((node) => ({ name: node.name, description: textOrNull(node.description), ...colorOf(node) })),
        fields: fields === null ? null : fields.map((node) => ({ name: node.name, options: Array.isArray(node.options) ? node.options.map((option: Raw) => String(option.name)) : [] })),
        openMilestone: typeof open === "number" ? open > 0 : null,
        ...(viewer === null ? {} : { viewer }),
      },
    };
  } catch (error) {
    return { ok: false, ...failed(error instanceof Error ? error.message : String(error)) };
  }
}

/** The lists of the repo a folder's issues come from, read through the user's own `gh`; `stop` ends the `gh` it waits on. */
export function readListsThroughGh(repoDir: string, issueRemote: string | null, stop: AbortSignal): Promise<RemoteListsAnswer> {
  return readRemoteLists({ repo: issueRepoOf(repoDir, issueRemote), ask: askThroughGh(repoDir, stop) });
}

/**
 * After a whole poll, reads the remote's lists where they are of use (listsReadDue) and keeps the
 * read, at most once in LISTS_EVERY_MS. No setting is written. A failed read changes no list and never
 * fails the poll; the wait the remote asked for is kept. With `labels` false the labels last kept stay.
 */
export async function followLists(store: Store, remote: string, repo: Repo, ask: Ask, now: Date, labels = true, labelsTurnedOn = false): Promise<void> {
  try {
    // Labels turned on are read at once where lists are kept already.
    if (!listsReadDue(store, path.dirname(store.folder), remote, now) && !(labelsTurnedOn && keptRemoteLists(store, remote) !== null)) return;
    const answer = await readRemoteLists({ repo, ask, now, labels });
    if (answer.ok) keepRemoteLists(store, remote, labels ? answer.lists : { ...answer.lists, labels: keptRemoteLists(store, remote)?.lists.labels ?? [] }, now);
    else listsReadFailed(store, remote, now, answer.waitUntil);
  } catch {
    // The record would not take it; the poll stands.
  }
}
