// No agent gets a stranger's text from tmb: what a writer who is neither the project's account nor an
// owner, member or collaborator wrote on the remote is in no issue tool's answer and not in the planner's
// session start; who wrote it, their role and the link are. Each text holds its own marker word, and the
// same record with a member as the writer shows them, so an answer that says nothing does not pass.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { handleEvent } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { history, issueGet, issueList, issueRead, issueUpdate, search } from "../../../../../src/engine/tools/handlers/index.ts";
import { mirrorReview, mirrorRow } from "../../../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

/** One word for each text the writer wrote, found nowhere else. */
const MARKERS = {
  issueTitle: "quokkatitle",
  earlierTitle: "axolotlearlier",
  issueBody: "zeppelinbody",
  outcome: "marmosetoutcome",
  comment: "narwhalcomment",
  pullRequestTitle: "ocelotpull",
  pullRequestBody: "pangolinpull",
  headBranch: "wombatbranch",
  pullRequestComment: "tapirremark",
  review: "gibbonreview",
  parentTitle: "lemurparent",
  parentBody: "ibexparent",
  closedTitle: "dugongclosed",
} as const;
type Marker = keyof typeof MARKERS;

type Writer = { login: string; role: string | null };
const STRANGER: Writer = { login: "mallory-outsider", role: "CONTRIBUTOR" };
const MEMBER: Writer = { login: "ann-insider", role: "MEMBER" };

type Posts = { issue: string; parent: string; comment: string; pullRequest: string; pullRequestComment: string; review: string };

let record: TestRecord;
let store: Store;

beforeEach(() => {
  record = openRecord();
  store = record.store;
});
afterEach(() => record.close());

const issueUrl = (number: number) => `https://${REMOTE}/issues/${number}`;
const PULL_REQUEST_URL = `https://${REMOTE}/pull/8`;

function mirroredIssue(number: number, by: Writer, title: string, body: string): string {
  return mirrorRow(store, REMOTE, "issue", `I${number}`, { title, body, state: "open", remote_url: issueUrl(number), remote_author: by.login, author_association: by.role });
}

function mirroredComment(remoteId: string, by: Writer, on: { issue_id: string } | { pull_request_id: string }, url: string, body: string): string {
  return mirrorRow(store, REMOTE, "comment", remoteId, { ...on, body, url, remote_author: by.login, author_association: by.role });
}

/** An issue under a parent, with a comment, and a pull request that closes it, with a comment and a review: every text written by `by`. */
function postsBy(by: Writer): Posts {
  const parent = mirroredIssue(6, by, `Goal ${MARKERS.parentTitle}`, `Why ${MARKERS.parentBody}`);
  const issue = mirroredIssue(7, by, `First ${MARKERS.earlierTitle}`, `Do ${MARKERS.issueBody}\n\n## Required outcomes\n\n- [ ] It does ${MARKERS.outcome}\n`);
  store.mirror.updateMirrored(SYNCER, "issue", issue, { title: `Now ${MARKERS.issueTitle}` });
  store.linkIssues(issue, "parent", parent, HUMAN);
  const comment = mirroredComment("C1", by, { issue_id: issue }, `${issueUrl(7)}#issuecomment-1`, `Also ${MARKERS.comment}`);
  const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P8", {
    url: PULL_REQUEST_URL, state: "open", closes: [7], assignees: [], title: `Fix ${MARKERS.pullRequestTitle}`, body: `Because ${MARKERS.pullRequestBody}`, base_branch: "main", head_branch: `fix/${MARKERS.headBranch}`, author: by.login, author_association: by.role,
  });
  const pullRequestComment = mirroredComment("C2", by, { pull_request_id: pullRequest }, `${PULL_REQUEST_URL}#issuecomment-2`, `Ping ${MARKERS.pullRequestComment}`);
  mirrorReview(store, pullRequest, { state: "commented", body: `See ${MARKERS.review}`, author: by.login, authorAssociation: by.role, url: `${PULL_REQUEST_URL}#pullrequestreview-1` });
  return { issue, parent, comment, pullRequest, pullRequestComment, review: store.pullRequestReviews.list(pullRequest)[0]!.id };
}

const markersIn = (text: string): Marker[] => (Object.keys(MARKERS) as Marker[]).filter((name) => text.includes(MARKERS[name]));

/** Every `textWithheld` in an answer, at any depth. */
function notesIn(answer: unknown): unknown[] {
  if (typeof answer !== "object" || answer === null) return [];
  return Object.entries(answer).flatMap(([key, value]) => (key === "textWithheld" ? [value] : notesIn(value)));
}

/** The answer holds none of the stranger's text, and says who wrote it, their role, where it is, and that text is left out. */
function expectWithheld(answer: unknown, by: Writer = STRANGER): void {
  const text = JSON.stringify(answer);
  expect(markersIn(text)).toEqual([]);
  expect(text).toContain(by.login);
  expect(text).toContain(by.role ?? "unknown");
  // A list and a search name the post by its reference, owner/repo#N; the others by its address.
  expect(text).toMatch(/https:\/\/github\.com\/o\/r\/(issues|pull)\/\d|\bo\/r#\d/);
  const notes = notesIn(answer);
  expect(notes).not.toEqual([]);
  for (const note of notes) expect(note).toEqual(expect.stringMatching(/\S/));
}

const PULL_REQUEST_MARKERS: Marker[] = ["pullRequestTitle", "pullRequestBody", "headBranch", "pullRequestComment", "review"];

/** Each tool's answer to the planner, and the markers a member's post shows in it. */
const ANSWERS: { tool: string; ask: (posts: Posts) => unknown; shows: Marker[] }[] = [
  { tool: "issue_get", ask: ({ issue }) => issueGet(store, PLANNER, { id: issue }), shows: ["issueTitle", "issueBody", "outcome", "comment", ...PULL_REQUEST_MARKERS, "parentTitle", "parentBody"] },
  { tool: "issue_get by reference", ask: () => issueRead(store, PLANNER, { id: "o/r#7" }), shows: ["issueTitle", "issueBody", "outcome", "comment", ...PULL_REQUEST_MARKERS, "parentTitle", "parentBody"] },
  { tool: "issue_get of a pull request", ask: () => issueRead(store, PLANNER, { id: "o/r#8" }), shows: PULL_REQUEST_MARKERS },
  { tool: "issue_list", ask: () => issueList(store, PLANNER, {}), shows: ["issueTitle", "issueBody", "outcome", "parentTitle", "parentBody"] },
  { tool: "issue_history of an issue", ask: ({ issue }) => history(store, PLANNER, { id: issue }), shows: ["issueTitle", "earlierTitle", "issueBody", "outcome"] },
  { tool: "issue_history of a comment", ask: ({ comment }) => history(store, PLANNER, { id: comment }), shows: ["comment"] },
  { tool: "issue_history of a pull request", ask: ({ pullRequest }) => history(store, PLANNER, { id: pullRequest }), shows: ["pullRequestTitle", "pullRequestBody", "headBranch"] },
  { tool: "issue_history of a pull request's comment", ask: ({ pullRequestComment }) => history(store, PLANNER, { id: pullRequestComment }), shows: ["pullRequestComment"] },
  { tool: "issue_history of a review", ask: ({ review }) => history(store, PLANNER, { id: review }), shows: ["review"] },
  {
    tool: "issue_update",
    ask: ({ issue }) => issueUpdate(store, PLANNER, { id: issue, link: [{ kind: "blocked_by", target: store.createIssue(HUMAN, { title: "Local work" }) }] }),
    shows: ["issueTitle", "issueBody", "outcome"],
  },
];

describe("a stranger's text in a tool's answer", () => {
  test.each(ANSWERS)("$tool leaves it out, and says who, their role and where", async ({ ask }) => {
    expectWithheld(await ask(postsBy(STRANGER)));
  });

  test.each(ANSWERS)("$tool shows a member's", async ({ ask, shows }) => {
    expect(markersIn(JSON.stringify(await ask(postsBy(MEMBER)))).sort()).toEqual([...shows].sort());
  });
});

describe("issue_search and a stranger's text", () => {
  /** The texts the search reads; a pull request's own title, body and branch are not among them. */
  const SEARCHED: Marker[] = ["issueTitle", "issueBody", "outcome", "comment", "pullRequestComment", "review", "parentTitle", "parentBody"];

  test.each(Object.keys(MARKERS) as Marker[])("a search for the word of %s gives no text", (name) => {
    postsBy(STRANGER);
    const hits = search(store, PLANNER, { query: MARKERS[name] });
    expect(markersIn(JSON.stringify(hits))).toEqual([]);
    for (const hit of hits) expectWithheld(hit);
  });

  test.each(SEARCHED)("a search for the word of %s shows a member's text", (name) => {
    postsBy(MEMBER);
    expect(markersIn(JSON.stringify(search(store, PLANNER, { query: MARKERS[name] })))).toContain(name);
  });

  test("the Human's note on a stranger's issue is found with its own text and without the issue's title", () => {
    const { issue } = postsBy(STRANGER);
    store.appendComment(HUMAN, { issueId: issue, kind: "note", body: "capybaranote" });
    const text = JSON.stringify(search(store, PLANNER, { query: "capybaranote" }));
    expect(text).toContain("capybaranote");
    expect(markersIn(text)).toEqual([]);
  });
});

describe("whose text issue_get gives", () => {
  const read = (posts: Posts) => issueGet(store, PLANNER, { id: posts.issue });
  const ALL = ANSWERS[0]!.shows.toSorted();

  test.each(["NONE", "FIRST_TIME_CONTRIBUTOR", null])("a writer with the role %p is a stranger", (role) => {
    const by = { login: "mallory-outsider", role };
    expectWithheld(read(postsBy(by)), by);
  });

  test.each(["OWNER", "MEMBER", "COLLABORATOR"])("a writer with the role %p is not", (role) => {
    expect(markersIn(JSON.stringify(read(postsBy({ login: "ann-insider", role })))).sort()).toEqual(ALL);
  });

  test("a login of the project's account is not, whatever its role and letter case", () => {
    record.set("account", "Sam");
    expect(markersIn(JSON.stringify(read(postsBy({ login: "sam", role: "NONE" })))).sort()).toEqual(ALL);
  });

  test("a stranger's comment on a member's issue is left out alone", () => {
    const issue = mirroredIssue(9, MEMBER, MARKERS.issueTitle, MARKERS.issueBody);
    mirroredComment("C9", STRANGER, { issue_id: issue }, `${issueUrl(9)}#issuecomment-9`, MARKERS.comment);
    const detail = issueGet(store, PLANNER, { id: issue });
    expect(markersIn(JSON.stringify(detail)).sort()).toEqual(["issueBody", "issueTitle"]);
    expectWithheld(detail.comments);
  });
});

describe("a stranger's text in the planner's session start", () => {
  /**
   * The session start over the posts in each place it names an issue or a pull request: the open issues, an open
   * feature branch with its issue, blocked, and that issue's parent as the goal, what lacks a required field, and
   * a closed issue whose task is not finished.
   */
  function sessionStart(by: Writer): string {
    const { issue } = postsBy(by);
    record.set("required", { assignees: true });
    store.linkIssues(issue, "blocked_by", store.createIssue(HUMAN, { title: "Local work" }), HUMAN);
    const featureId = store.createFeature(HUMAN, { name: "feat/search", baseBranch: "main", baseCommit: "0".repeat(40) });
    store.appendTask(PLANNER, { issueId: issue, title: "first", state: "done", featureId, commitSha: "1".repeat(40) });
    const closed = mirroredIssue(5, by, `Old ${MARKERS.closedTitle}`, "");
    store.appendTask(PLANNER, { issueId: closed, title: "left", state: "in_progress" });
    store.mirror.updateMirrored(SYNCER, "issue", closed, { state: "closed" });
    return handleEvent({ type: "session-start", projectDir: record.dir, unattended: false, host: "host-a", hostSessionId: "s1" }).context;
  }

  test("leaves it out, and says who, their role and where", () => {
    const told = sessionStart(STRANGER);
    expect(markersIn(told)).toEqual([]);
    expect(told).toContain(STRANGER.login);
    expect(told).toContain(STRANGER.role!);
    for (const link of [issueUrl(5), issueUrl(6), issueUrl(7), PULL_REQUEST_URL]) expect(told).toContain(link);
  });

  test("shows a member's titles", () => {
    expect(markersIn(sessionStart(MEMBER)).sort()).toEqual(["closedTitle", "issueTitle", "parentTitle", "pullRequestTitle"]);
  });
});
