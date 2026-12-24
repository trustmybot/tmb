// The fields the remote's lists give beside an item's text and state: kept on its row from saved GitHub
// answers, followed when they change there, and filled on rows held from before schema version 52.
import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toComment, toIssue, toMilestone, toPullRequest } from "../../../src/syncer/github.ts";
import { type Answer, type Changes, Folder, type Request, syncProject } from "../../../src/syncer/index.ts";
import { SCHEMA_VERSION } from "../../../src/engine/record/schema.ts";
import { runStepTo } from "../../lib/older-record.ts";
import { downgradeGithubFieldsToV51 } from "../engine/record/store-fixtures.ts";
import { dir, eventCount, everyList, recordedAsk, recordFile, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

type Raw = Record<string, unknown>;
type Kind = "issue" | "pull_request" | "comment" | "review_comment" | "milestone";
type Answers = Record<Kind, Raw>;

/** One saved item of each list, each comment on the saved issue or pull request, with `changed` laid over them. */
function answers(changed: Partial<Answers> = {}): Answers {
  const saved = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "list-fields.json"), "utf8")) as Answers;
  saved.comment.html_url = `https://${REMOTE}/issues/947#issuecomment-8013492724`;
  saved.review_comment.html_url = `https://${REMOTE}/pull/982#discussion_r5039176164`;
  for (const [kind, fields] of Object.entries(changed)) Object.assign(saved[kind as Kind], fields);
  return saved;
}

const changesOf = (raw: Answers): Changes => ({
  issues: [toIssue(raw.issue, REMOTE)],
  pullRequests: [toPullRequest(raw.pull_request, REMOTE)],
  comments: [toComment(raw.comment, REMOTE, false), toComment(raw.review_comment, REMOTE, true)],
  milestones: [toMilestone(raw.milestone, REMOTE)],
});

const fold = (raw: Answers) => withStore((store) => new Folder(store, ".").fold(changesOf(raw)));

/** The held row of each saved item. */
function rows(): Record<Kind, Raw> {
  const saved = answers();
  const held = (kind: Kind) => withStore((store) => store.mirror.findMirrored(kind === "review_comment" ? "comment" : kind, String(saved[kind].node_id))!);
  return { issue: held("issue"), pull_request: held("pull_request"), comment: held("comment"), review_comment: held("review_comment"), milestone: held("milestone") };
}

const KEPT: Record<Kind, Raw> = {
  issue: { remote_author: "ZaxShen", author_association: "MEMBER", remote_closed_at: "2026-12-23T23:22:06Z", locked: 0, lock_reason: null, reactions: "{}", sub_issues: '{"total":0,"completed":0}', pinned_comment: null },
  pull_request: {
    author: "Zax-TMB",
    author_association: "MEMBER",
    title: "⚡ One source for each shared value and test helper, kept by three lints",
    body: "Trimmed.",
    base_branch: "dev",
    head_branch: "refactor/one-source",
    requested_reviewers: "[]",
    requested_teams: "[]",
    remote_closed_at: "2026-12-24T00:12:00Z",
    remote_merged_at: "2026-12-24T00:12:00Z",
    merge_commit: "7e533a9e8a8ad49a7a768bcfcd6a80b366df13e8",
    auto_merge: null,
    locked: 0,
    lock_reason: null,
  },
  comment: { url: `https://${REMOTE}/issues/947#issuecomment-8013492724`, review_comment: 0, path: null, line: null, diff_hunk: null, reply_to: null, reactions: "{}", pinned: null, minimized: null },
  review_comment: {
    url: `https://${REMOTE}/pull/982#discussion_r5039176164`,
    review_comment: 1,
    path: "tests/unit/scripts/price-list/cli.test.ts",
    line: 324,
    start_line: null,
    side: "RIGHT",
    start_side: null,
    reply_to: null,
    remote_review_id: "6487641133",
    commit_sha: "152b9ea3df068449f8532fae3656091241e683f0",
    original_commit_sha: "7d93e1b3a38db6c5848cabae2c8e78e34b68f0b4",
    diff_hunk: '@@ -226,6 +226,117 @@\n   });\n });\n \n+describe("OpenRouter pr',
    subject_type: "line",
    reactions: "{}",
  },
  milestone: { number: 12, url: `https://${REMOTE}/milestone/12`, open_issues: 9, closed_issues: 20, remote_closed_at: null, remote_created_at: "2026-11-19T20:13:19Z" },
};

/** A change of every field, with the row each makes; the marks and the reply null in the saved answers are in the shape of GitHub's docs. */
const LATER = "2026-12-25T00:00:00Z";
const reactions = { url: "https://api.github.com/x", total_count: 3, "+1": 2, heart: 1, eyes: 0 };
const CHANGED: Partial<Answers> = {
  issue: { updated_at: LATER, user: { login: "renamed" }, author_association: "NONE", closed_at: LATER, locked: true, active_lock_reason: "too heated", reactions, sub_issues_summary: { total: 4, completed: 1, percent_completed: 25 }, pinned_comment: { node_id: "IC_1" } },
  pull_request: {
    updated_at: LATER,
    user: { login: "renamed" },
    author_association: "NONE",
    title: "Retitled",
    body: "Reworded.",
    base: { ref: "main", repo: { full_name: "trustmybot/tmb" } },
    head: { ref: "renamed", sha: "abc", repo: { full_name: "trustmybot/tmb" } },
    requested_reviewers: [{ login: "ann" }],
    requested_teams: [{ name: "The Core", slug: "core" }],
    closed_at: LATER,
    merged_at: LATER,
    merge_commit_sha: "def",
    auto_merge: { merge_method: "squash", enabled_by: { login: "ann" } },
    locked: true,
    active_lock_reason: "resolved",
  },
  comment: { updated_at: LATER, html_url: `https://${REMOTE}/issues/947#moved`, reactions, pin: { pinned_at: LATER }, minimized: { reason: "spam" } },
  review_comment: { updated_at: LATER, path: "a.ts", line: 9, start_line: 7, side: "LEFT", start_side: "LEFT", in_reply_to_id: 5039176000, pull_request_review_id: 1, commit_id: "c1", original_commit_id: "c0", diff_hunk: "@@", subject_type: "file", reactions },
  milestone: { updated_at: LATER, number: 13, html_url: `https://${REMOTE}/milestone/13`, open_issues: 0, closed_issues: 29, closed_at: LATER, created_at: LATER, state: "closed" },
};
const COUNTS = '{"+1":2,"heart":1}';
const KEPT_CHANGED: Record<Kind, Raw> = {
  issue: { remote_author: "renamed", author_association: "NONE", remote_closed_at: LATER, locked: 1, lock_reason: "too heated", reactions: COUNTS, sub_issues: '{"total":4,"completed":1}', pinned_comment: 1 },
  pull_request: { author: "renamed", author_association: "NONE", title: "Retitled", body: "Reworded.", base_branch: "main", head_branch: "renamed", requested_reviewers: '["ann"]', requested_teams: '["core"]', remote_closed_at: LATER, remote_merged_at: LATER, merge_commit: "def", auto_merge: "squash", locked: 1, lock_reason: "resolved" },
  comment: { url: `https://${REMOTE}/issues/947#moved`, review_comment: 0, reactions: COUNTS, pinned: 1, minimized: 1 },
  review_comment: { review_comment: 1, path: "a.ts", line: 9, start_line: 7, side: "LEFT", start_side: "LEFT", reply_to: "5039176000", remote_review_id: "1", commit_sha: "c1", original_commit_sha: "c0", diff_hunk: "@@", subject_type: "file", reactions: COUNTS },
  milestone: { number: 13, url: `https://${REMOTE}/milestone/13`, open_issues: 0, closed_issues: 29, remote_closed_at: LATER, remote_created_at: LATER },
};

test("each field of a saved answer is kept, a second fold writes nothing, and a rebuild gives the same rows", () => {
  fold(answers());
  const held = rows();
  expect(held).toMatchObject(KEPT);
  const events = eventCount();
  expect(fold(answers())).toEqual({ created: 0, updated: 0, skipped: 0 });
  expect(eventCount()).toBe(events);
  withStore((store) => store.rebuildProjections());
  expect(rows()).toEqual(held);
});

test("a change of each field on the remote updates its row by one event an item, and cleared ones go back to NULL", () => {
  fold(answers());
  // Accounts aside: a login an item now names is a row of its own (sync-accounts.test.ts).
  const itemEvents = () => withStore((store) => store.recentEventKinds(10_000).filter((kind) => !kind.startsWith("account ")).length);
  const events = itemEvents();
  expect(fold(answers(CHANGED))).toEqual({ created: 0, updated: 5, skipped: 0 });
  expect(itemEvents()).toBe(events + 5);
  const changed = rows();
  expect(changed).toMatchObject(KEPT_CHANGED);
  expect(fold(answers(CHANGED)).updated).toBe(0);
  withStore((store) => store.rebuildProjections());
  expect(rows()).toEqual(changed);
  fold(answers());
  expect(rows()).toMatchObject(KEPT);
});

test("a retitled and retargeted pull request shows the new title and base branch, and its event carries only those", () => {
  fold(answers());
  fold(answers({ pull_request: { title: "Retitled", base: { ref: "main", repo: { full_name: "trustmybot/tmb" } }, updated_at: LATER } }));
  const { pull_request: row } = rows();
  expect(row).toMatchObject({ title: "Retitled", base_branch: "main", head_branch: "refactor/one-source" });
  withStore((store) => expect(store.history(String(row.id)).at(-1)!.data).toEqual({ title: "Retitled", base_branch: "main", remote_updated_at: LATER }));
});

test("the keys of a count in another order make no event", () => {
  const first = { issue: { reactions: { "+1": 2, heart: 1 } } };
  fold(answers(first));
  expect(fold(answers({ issue: { reactions: { heart: 1, "+1": 2 } } })).updated).toBe(0);
});

test("a field the list leaves out or gives as null is NULL, and an open pull request's trial merge is not kept", () => {
  const raw = answers();
  const only = ({ node_id, number, html_url, title, state, updated_at, user }: Raw): Raw => ({ node_id, number, html_url, title, state, updated_at, user });
  fold({
    issue: only(raw.issue),
    pull_request: { ...only(raw.pull_request), state: "open", body: null, merge_commit_sha: "trial" },
    comment: { ...only(raw.comment), body: "text" },
    review_comment: { ...only(raw.review_comment), body: "text" },
    milestone: only(raw.milestone),
  });
  const held = rows();
  const empty = (kind: Kind, but: string[]) => {
    for (const column of Object.keys(KEPT[kind])) if (!but.includes(column)) expect([kind, column, held[kind][column]]).toEqual([kind, column, null]);
  };
  empty("issue", ["remote_author"]);
  empty("pull_request", ["author", "title"]);
  empty("comment", ["url", "review_comment"]);
  empty("review_comment", ["url", "review_comment"]);
  empty("milestone", ["number", "url"]);
});

test("the first poll after the upgrade to version 52 reads each list again and fills the held rows, though the remote changed nothing", async () => {
  // The saved issue is closed.
  set("sync", { issues: { state: "all" } });
  const raw = answers();
  const list = (item: Raw) => (request: Request): Answer =>
    request.tag === '"same"' ? { sent: true, status: 304, headers: {}, body: "" } : { sent: true, status: 200, headers: { etag: '"same"' }, body: JSON.stringify([item]) };
  const poll = async () => {
    const { ask, asked } = recordedAsk([["/issues/comments", list(raw.comment)], ["/pulls/comments", list(raw.review_comment)], ["/issues?", list(raw.issue)], ["/pulls?", list(raw.pull_request)], ["/milestones", list(raw.milestone)], ...everyList()]);
    const [outcome] = await syncProject(dir, { askFor: () => ask, force: true });
    expect(outcome).toMatchObject({ ok: true });
    return { outcome, lists: asked.filter((request) => request.graphql === undefined).map((request) => request.tag ?? null) };
  };
  const first = await poll();
  expect(rows()).toMatchObject(KEPT);
  // One request a list, as before these fields.
  expect(first.lists).toEqual([null, null, null, null, null]);
  const db = new Database(recordFile());
  try {
    downgradeGithubFieldsToV51(db);
    runStepTo(db, 52);
    runStepTo(db, 53);
    runStepTo(db, 54);
    runStepTo(db, 55);
    runStepTo(db, 56);
    runStepTo(db, 57);
    runStepTo(db, 58);
    runStepTo(db, 59);
    runStepTo(db, 60);
    runStepTo(db, 61);
    runStepTo(db, 62);
    runStepTo(db, 63);
    for (let version = 64; version <= SCHEMA_VERSION; version += 1) runStepTo(db, version);
  } finally {
    db.close();
  }
  expect(rows().review_comment.path).toBeNull();

  const second = await poll();
  expect(second.outcome).toMatchObject({ fullPass: true });
  expect(second.lists).toEqual([null, null, null, null, null]);
  const filled = rows();
  expect(filled).toMatchObject(KEPT);
  withStore((store) => store.rebuildProjections());
  expect(rows()).toEqual(filled);

  const third = await poll();
  expect(third.outcome).toMatchObject({ fullPass: false, count: { created: 0, updated: 0 } });
  expect(third.lists).toEqual(Array(5).fill('"same"'));
});
