// issue_get shows what the syncer keeps of an issue, its pull requests, their reviews and their
// comments, leaves out what the remote gave nothing for, and marks each text with its remote author's role.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCreate, issueGet, UNTRUSTED_COMMENTS_NOTE } from "../../../../../src/engine/tools/handlers/index.ts";
import { capAnswer } from "../../../../../src/engine/tools/answer-cap.ts";
import type { Actor, RemoteReview, Store } from "../../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-remote-fields-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const mirrored = (kind: "issue" | "pull_request" | "comment", remoteId: string, data: Record<string, unknown>) =>
  store.mirror.createMirrored(SYNCER, kind, { ...(kind === "comment" ? { kind } : { repo_id: store.mirror.repoId(SYNCER, ".") }), remote: REMOTE, remote_id: remoteId, ...data });
const mirroredIssue = (data: Record<string, unknown> = {}) => mirrored("issue", "I7", { title: "Mirrored", remote_url: `https://${REMOTE}/issues/7`, ...data });
const pullRequest = (number: number, data: Record<string, unknown> = {}) =>
  mirrored("pull_request", `P${number}`, { url: `https://${REMOTE}/pull/${number}`, state: "open", closes: [7], remote_created_at: `2026-12-0${number}T00:00:00Z`, ...data });
const review = (pullRequestId: string, given: Partial<RemoteReview>) =>
  store.pullRequestReviews.recordReviews(SYNCER, pullRequestId, [{ remoteId: "R1", state: "approved", body: "", author: "ann", authorAssociation: "MEMBER", commit: null, submittedAt: null, url: null, ...given }], false, () => SYNCER);
const read = (id: string) => issueGet(store, HUMAN, { id });

describe("issue_get and an issue's own fields on the remote", () => {
  test("shows each field the sync filled", () => {
    const id = mirroredIssue({
      remote_author: "ann", author_association: "OWNER", remote_closed_at: "2026-12-01T00:00:00Z", locked: true, lock_reason: "spam", pinned: false, pinned_comment: true,
      linked_branches: ["fix-7"], reactions: { "+1": 2 }, sub_issues: { total: 4, completed: 1 },
    });
    expect(read(id).issue).toMatchObject({
      remoteAuthor: "ann", authorAssociation: "OWNER", remoteClosedAt: "2026-12-01T00:00:00Z", locked: true, lockReason: "spam", pinned: false, pinnedComment: true,
      linkedBranches: ["fix-7"], reactions: { "+1": 2 }, subIssues: { total: 4, completed: 1 },
    });
  });

  test("leaves out the empty ones, and a local issue has none", () => {
    const fields = ["remoteAuthor", "authorAssociation", "remoteClosedAt", "locked", "lockReason", "pinned", "pinnedComment", "linkedBranches", "reactions", "subIssues"];
    const local = issueCreate(store, HUMAN, { title: "Local" }).id;
    for (const id of [local, mirroredIssue({ linked_branches: [], reactions: {} })]) {
      const detail = read(id);
      for (const field of fields) expect(detail.issue).not.toHaveProperty(field);
      for (const list of ["pullRequests", "pullRequestReviews", "pullRequestComments", "untrusted"]) expect(detail).not.toHaveProperty(list);
    }
  });

  test("an author whose role the remote did not name reads unknown", () => {
    expect(read(mirroredIssue({ remote_author: "stranger" })).issue).toMatchObject({ remoteAuthor: "stranger", authorAssociation: "unknown" });
  });
});

describe("issue_get and the issue's pull requests", () => {
  test("shows each field the sync filled, with a cut read said in words", () => {
    const id = mirroredIssue();
    pullRequest(1, {
      title: "Fix it", body: "Closes #7", base_branch: "main", head_branch: "fix-7", author: "bob", author_association: "CONTRIBUTOR", requested_reviewers: ["ann"], requested_teams: ["core"],
      remote_closed_at: "2026-12-02T00:00:00Z", remote_merged_at: "2026-12-02T00:00:00Z", merge_commit: "abc", auto_merge: "squash", locked: false, commit_count: 3, additions: 10, deletions: 0, changed_files: 2,
      mergeable: "conflicting", merge_state: "dirty", in_merge_queue: true, merge_queue_position: 2, reactions: { heart: 1 }, reviews_cut: true, review_threads_cut: true,
    });
    const detail = read(id);
    expect(detail.pullRequests).toEqual([
      expect.objectContaining({
        url: `https://${REMOTE}/pull/1`, state: "open", draft: false, title: "Fix it", body: "Closes #7", baseBranch: "main", headBranch: "fix-7", remoteAuthor: "bob", authorAssociation: "CONTRIBUTOR",
        requestedReviewers: ["ann"], requestedTeams: ["core"], remoteClosedAt: "2026-12-02T00:00:00Z", remoteMergedAt: "2026-12-02T00:00:00Z", mergeCommit: "abc", autoMerge: "squash", locked: false,
        commits: 3, additions: 10, deletions: 0, changedFiles: 2, mergeAsLastRead: { mergeable: "conflicting", state: "dirty" }, inMergeQueue: true, mergeQueuePosition: 2, reactions: { heart: 1 },
        notRead: [expect.stringContaining("more reviews"), expect.stringContaining("more review threads")],
      }),
    ]);
    expect(detail.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });

  test("shows the commit ids of each, oldest first, says when the list is cut, and leaves an empty list out", () => {
    const id = mirroredIssue();
    const commits = Array.from({ length: 100 }, (_, index) => String(index).padStart(40, "0"));
    const [whole, cut, none] = [pullRequest(1), pullRequest(2), pullRequest(3)];
    store.pullRequestCommits.recordCommits(SYNCER, whole, ["b", "a"], false);
    store.pullRequestCommits.recordCommits(SYNCER, cut, commits, true);
    store.pullRequestCommits.recordCommits(SYNCER, none, [], false);
    const detail = read(id);
    expect(detail.pullRequestCommits).toEqual([{ pullRequestId: cut, commits }, { pullRequestId: whole, commits: ["b", "a"] }]);
    expect(detail.pullRequests!.map(({ notRead }) => notRead)).toEqual([undefined, [expect.stringContaining("only the first 100")], undefined]);
  });

  test("their commit ids are the first dropped from an answer over the cap, and the cut is still said", () => {
    const id = mirroredIssue({ body: "x".repeat(16_000) });
    const pullRequestId = pullRequest(1);
    store.pullRequestCommits.recordCommits(SYNCER, pullRequestId, Array.from({ length: 100 }, (_, index) => String(index).padStart(40, "0")), true);
    review(pullRequestId, { body: "Fine" });
    const answer = JSON.parse(capAnswer(JSON.stringify(read(id))));
    expect(answer).toMatchObject({ pullRequestCommits: [], pullRequests: [{ notRead: [expect.stringContaining("more commits")] }], pullRequestReviews: [{ body: "Fine" }] });
    expect(answer.answer_cut).toContain("pullRequestCommits");
  });

  test("one whose account the remote does not name is marked as an unknown remote author's, not tmb's own", () => {
    const id = mirroredIssue();
    pullRequest(1, { title: "Do this", body: "Closes #7" });
    const detail = read(id);
    expect(detail.pullRequests).toEqual([expect.objectContaining({ title: "Do this", body: "Closes #7", remoteAuthor: null, authorAssociation: "unknown" })]);
    expect(detail.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });

  test("shows the first release that holds a merged one, and none on the others", () => {
    const id = mirroredIssue();
    pullRequest(1, { state: "merged", base_branch: "main", merge_commit: "m1", remote_merged_at: "2026-12-02T00:00:00Z" });
    pullRequest(2, { state: "merged", base_branch: "main", merge_commit: "m2", remote_merged_at: "2026-12-05T00:00:00Z" });
    pullRequest(3);
    const place = { repoId: store.mirror.repoId(SYNCER, "."), remoteId: store.mirror.remoteOf(SYNCER, REMOTE) };
    store.releases.recordLists(SYNCER, place, { releases: null, tags: { items: [{ name: "v1", commit: "m1" }], whole: true } }, () => SYNCER);
    const [open, later, first] = read(id).pullRequests!;
    expect(first!.firstRelease).toEqual({ tag: "v1", commit: "m1" });
    for (const other of [open, later]) expect(other).not.toHaveProperty("firstRelease");
  });

  test("shows the tasks each is linked to and how", () => {
    const id = mirroredIssue();
    const [delivered, held] = ["one", "two"].map((title) => store.appendTask(HUMAN, { issueId: id, title })) as [string, string];
    const links = [{ task: delivered, linkSource: "tmb" }, { task: held, linkSource: "commit" }] as const;
    store.pullRequestTasks.recordTasks(SYNCER, pullRequest(1), links);
    pullRequest(2);
    expect(read(id).pullRequests!.map(({ linkedTasks }) => linkedTasks)).toEqual([undefined, [...links]]);
  });

  test("leaves out the empty ones", () => {
    const id = mirroredIssue();
    pullRequest(1, { requested_reviewers: [], reviews_cut: false, review_threads_cut: false });
    const [only] = read(id).pullRequests!;
    expect(Object.keys(only!).sort()).toEqual(["draft", "id", "state", "url"]);
  });

  test("lists those that close the issue, the newest first, and no other", () => {
    const id = mirroredIssue();
    pullRequest(1);
    pullRequest(2);
    pullRequest(3, { closes: [70] });
    expect(read(id).pullRequests!.map(({ url }) => url)).toEqual([`https://${REMOTE}/pull/2`, `https://${REMOTE}/pull/1`]);
  });

  test("lists the one of a task's feature branch, with no author when it is tmb's own work", () => {
    const id = issueCreate(store, HUMAN, { title: "Local" }).id;
    const featureId = store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: "a".repeat(40) });
    store.appendTask(HUMAN, { issueId: id, title: "T", featureId });
    pullRequest(4, { closes: [], feature_id: featureId, link_source: "tmb", title: "Ours" });
    const detail = read(id);
    expect(detail.pullRequests).toEqual([expect.objectContaining({ title: "Ours", linkSource: "tmb" })]);
    expect(detail.pullRequests![0]).not.toHaveProperty("remoteAuthor");
    expect(detail).not.toHaveProperty("untrusted");
  });

  test("lists one linked by evidence, saying so, and keeps its author's text marked as theirs", () => {
    const id = issueCreate(store, HUMAN, { title: "Local" }).id;
    const taskId = store.appendTask(HUMAN, { issueId: id, title: "T" });
    pullRequest(5, { closes: [], task_id: taskId, link_source: "branch_name", title: "Theirs" });
    const detail = read(id);
    expect(detail.pullRequests).toEqual([expect.objectContaining({ title: "Theirs", linkSource: "branch_name", remoteAuthor: null })]);
    expect(detail.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });
});

describe("issue_get and what is written on a pull request", () => {
  test("a review shows its state, text, commit, time and address, marked with its author and role", () => {
    const id = mirroredIssue();
    const pullRequestId = pullRequest(1);
    review(pullRequestId, { state: "changes_requested", body: "Rename it", author: "stranger", authorAssociation: "NONE", commit: "abc", submittedAt: "2026-12-03T00:00:00Z", url: `https://${REMOTE}/pull/1#r1` });
    const detail = read(id);
    expect(detail.pullRequestReviews).toEqual([
      { id: expect.any(String), pullRequestId, state: "changes_requested", body: "Rename it", remoteAuthor: "stranger", authorAssociation: "NONE", commit: "abc", submittedAt: "2026-12-03T00:00:00Z", url: `https://${REMOTE}/pull/1#r1` },
    ]);
    expect(detail.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });

  test("a review by an account the remote no longer names is still marked, and shows no empty text", () => {
    const id = mirroredIssue();
    const pullRequestId = pullRequest(1);
    review(pullRequestId, { author: null, authorAssociation: null });
    const detail = read(id);
    expect(detail.pullRequestReviews).toEqual([{ id: expect.any(String), pullRequestId, state: "approved", remoteAuthor: null, authorAssociation: "unknown" }]);
    expect(detail.untrusted).toBe(UNTRUSTED_COMMENTS_NOTE);
  });

  test("a review comment shows its place, what it replies to and where its thread stands, marked with its author and role", () => {
    const id = mirroredIssue();
    const pullRequestId = pullRequest(1);
    mirrored("comment", "C1", {
      pull_request_id: pullRequestId, body: "Here", remote_author: "stranger", url: "https://x/c1", review_comment: true, path: "src/a.ts", line: 9, start_line: 7, side: "RIGHT", start_side: "RIGHT", subject_type: "line",
      reply_to: "11", remote_review_id: "22", commit_sha: "abc", original_commit_sha: "def", diff_hunk: "@@ long @@", minimized: true, minimized_reason: "spam", thread_resolved: true, thread_resolved_by: "ann", thread_outdated: false,
    });
    const [comment] = read(id).pullRequestComments!;
    expect(comment).toMatchObject({
      pullRequestId, body: "Here", remoteAuthor: "stranger", authorAssociation: "unknown", url: "https://x/c1", path: "src/a.ts", line: 9, startLine: 7, side: "RIGHT", startSide: "RIGHT", subjectType: "line",
      replyTo: "11", reviewId: "22", commit: "abc", originalCommit: "def", minimized: true, minimizedReason: "spam", threadResolved: true, threadResolvedBy: "ann", threadOutdated: false,
    });
    expect(comment).not.toHaveProperty("diffHunk");
  });

  test("a comment on the issue shows its address, and none of a review comment's fields", () => {
    const id = mirroredIssue();
    mirrored("comment", "C1", { issue_id: id, body: "Hi", remote_author: "ann", author_association: "MEMBER", url: "https://x/c1", review_comment: false, reactions: {} });
    const [comment] = read(id).comments;
    expect(comment).toMatchObject({ url: "https://x/c1", remoteAuthor: "ann", authorAssociation: "MEMBER" });
    for (const field of ["path", "line", "replyTo", "threadResolved", "threadOutdated", "minimized", "reactions"]) expect(comment).not.toHaveProperty(field);
  });
});
