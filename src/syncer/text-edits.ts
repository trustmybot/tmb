// Who edited an issue's title or text, or a comment's text: the versions GitHub keeps of each, asked for by the item's
// id, and who other than the user made one since a given text. Writes nothing to the record.
import { itemType, type LackableFields, lackedOf, login, type Repo, text, textOrNull } from "./github.ts";
import { isByAccount } from "./mentions.ts";
import { askNodes, type NodesAnswer } from "./reader.ts";
import { keyOf } from "./remote-values.ts";
import type { Ask } from "./transport.ts";

type Json = Record<string, any>;

/** One version of a text: who made it, null for an account the remote no longer names, when, and the whole text, null when the remote does not give it, as for a deleted version. */
export type TextVersion = { login: string | null; at: string; text: string | null };
/**
 * What the remote says of a text's versions: `read`, newest first and the first one written among them, with whether it has
 * more than these, and none for a text never edited; `not_said` by a server that lacks the fields; or `missed`, to ask again.
 */
export type TextEdits = { kind: "read"; versions: TextVersion[]; more: boolean } | { kind: "not_said" } | { kind: "missed" };
/** The edits of an item's texts. A comment has no title; an item not answered has both missed, as its kind is not known. */
export type ItemTextEdits = { body: TextEdits; title?: TextEdits };

/** How many versions of a text one ask reads, the newest: a full page. */
export const VERSIONS_PAGE = 100;
const RENAMED = "RenamedTitleEvent";
const BODY = {
  fields: ["lastEditedAt", "editor", "includesCreatedEdit", "userContentEdits"],
  types: ["UserContentEdit", "UserContentEditConnection"],
  ask: `lastEditedAt editor { login } includesCreatedEdit userContentEdits(first: ${VERSIONS_PAGE}) { pageInfo { hasNextPage } nodes { editor { login } editedAt deletedAt diff } }`,
};
type TextGroup = LackableFields & { ask: string };
const TEXT_GROUPS = {
  issueBody: { on: "Issue", ...BODY },
  issueTitle: {
    on: "Issue",
    fields: [],
    types: [RENAMED],
    argument: "itemTypes",
    ask: `author { login } createdAt renames: timelineItems(itemTypes: [${itemType(RENAMED)}], last: ${VERSIONS_PAGE}) { pageInfo { hasPreviousPage } nodes { ... on ${RENAMED} { actor { login } createdAt previousTitle currentTitle } } }`,
  },
  commentBody: { on: "IssueComment", ...BODY },
  reviewCommentBody: { on: "PullRequestReviewComment", ...BODY },
} satisfies Record<string, TextGroup>;
type TextGroupName = keyof typeof TEXT_GROUPS;
const GROUPS = Object.entries(TEXT_GROUPS) as [TextGroupName, TextGroup][];
const BODY_GROUP: Readonly<Record<string, TextGroupName>> = { Issue: "issueBody", IssueComment: "commentBody", PullRequestReviewComment: "reviewCommentBody" };

const textEditsQuery = (without: ReadonlySet<TextGroupName>): string => `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    __typename
    id${GROUPS.filter(([name]) => !without.has(name)).map(([, { on, ask }]) => `\n    ... on ${on} { ${ask} }`).join("")}
  }
}`;

/** The nodes of a list the answer gave whole; null when it left out the list or one of its nodes. */
const wholeList = (list: Json | null | undefined): Json[] | null => (Array.isArray(list?.nodes) && list.nodes.every((one: unknown) => one !== null && typeof one === "object") ? list.nodes : null);

function bodyEdits(raw: Json): TextEdits {
  const nodes = wholeList(raw.userContentEdits);
  if (nodes === null) return { kind: "missed" };
  const versions = nodes.map((one): TextVersion => ({ login: login(one.editor), at: text(one.editedAt), text: one.deletedAt == null && typeof one.diff === "string" ? one.diff : null }));
  const lastEditedAt = textOrNull(raw.lastEditedAt);
  // An edit the list leaves out is a version all the same, with its text not known.
  if (lastEditedAt !== null && (versions.length === 0 || Date.parse(lastEditedAt) > Date.parse(versions[0]!.at))) versions.unshift({ login: login(raw.editor), at: lastEditedAt, text: null });
  return { kind: "read", versions, more: raw.userContentEdits.pageInfo?.hasNextPage === true || (versions.length > 0 && raw.includesCreatedEdit !== true) };
}

function titleEdits(raw: Json): TextEdits {
  const nodes = wholeList(raw.renames);
  if (nodes === null) return { kind: "missed" };
  const versions = nodes.map((one): TextVersion => ({ login: login(one.actor), at: text(one.createdAt), text: typeof one.currentTitle === "string" ? one.currentTitle : null })).reverse();
  const more = raw.renames.pageInfo?.hasPreviousPage === true;
  const first = nodes[0]?.previousTitle;
  if (!more && typeof first === "string") versions.push({ login: login(raw.author), at: text(raw.createdAt), text: first });
  return { kind: "read", versions, more };
}

/** The versions of these items' texts, by remote id, for issues, issue comments and review comments: every id asked is in `edits`. */
export type TextEditsAnswer = Pick<NodesAnswer, "requests" | "failure" | "rejected"> & { edits: Map<string, ItemTextEdits> };

/**
 * Asks who edited the texts of these items, at most DETAILS_BATCH a request, as askNodes asks. A text the remote gave no
 * answer for is missed, alone where the rest of its item or of its batch was answered; `failure` says why the asking ended
 * early, with the wait asked for, and `rejected` names the ids refused even alone, which are missed too. Never throws.
 */
export async function readTextEdits(options: { repo: Repo; ask: Ask; ids: readonly string[]; now?: Date }): Promise<TextEditsAnswer> {
  const edits = new Map<string, ItemTextEdits>(options.ids.map((id) => [id, { body: { kind: "missed" }, title: { kind: "missed" } }]));
  const without = new Set<TextGroupName>();
  const { requests, failure, rejected } = await askNodes<TextGroupName>({
    ...options,
    without,
    query: () => textEditsQuery(without),
    lacked: (errors) => lackedOf(GROUPS, errors),
    take: (nodes) => {
      for (const node of nodes as (Json | null)[]) {
        const body = BODY_GROUP[text(node?.__typename)];
        if (node === null || body === undefined || !edits.has(text(node.id))) continue;
        const said = (group: TextGroupName, read: (raw: Json) => TextEdits): TextEdits => (without.has(group) ? { kind: "not_said" } : read(node));
        edits.set(node.id, { body: said(body, bodyEdits), ...(body === "issueBody" ? { title: said("issueTitle", titleEdits) } : {}) });
      }
    },
  });
  return { edits, requests, failure, rejected };
}

/** Who else edited a text: each edit by somebody other than the user, newest first. Not `sure` when there may be others the remote did not tell of. */
export type OtherEdits = { others: Omit<TextVersion, "text">[]; sure: boolean };

/**
 * The edits made by anybody but `logins` since the text in force, by its `versions`, newest first: those newer than the
 * newest version that says the same as `inForce`. Where none read does, or a version whose text is not known comes before
 * it, every version read counts and the answer is not sure. An account the remote no longer names is somebody else.
 */
export function othersSince(field: "title" | "body", inForce: string, versions: readonly TextVersion[], logins: ReadonlySet<string>): OtherEdits {
  const wanted = keyOf(field, inForce);
  const end = versions.findIndex((version) => version.text === null || keyOf(field, version.text) === wanted);
  const sure = end !== -1 && versions[end]!.text !== null;
  const others = (sure ? versions.slice(0, end) : versions).filter(({ login: author }) => !isByAccount({ author }, logins)).map(({ login: author, at }) => ({ login: author, at }));
  return { others, sure };
}
