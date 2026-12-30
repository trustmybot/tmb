// `tmb issue show` prints, when set, what the sync keeps of an issue and of its pull requests, their reviews
// included, and reads a pull request tied to no issue by the same reference.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../src/engine/index.ts";
import { IssueCommand } from "../../../src/cli/commands/issue.ts";
import { git } from "../../lib/git.ts";
import { mirrorReview, mirrorRow } from "../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const REMOTE = "github.com/o/r";
let record: TestRecord;
let dir: string;
let store: Store;

beforeEach(() => {
  record = openRecord();
  ({ dir, store } = record);
  git(dir, "init", "-q");
});

afterEach(() => record.close());

async function run(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new IssueCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => dir }).run(["show", ...args]);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function show(id: string): Promise<string> {
  const { code, out, err } = await run(id);
  expect({ code, err }).toEqual({ code: 0, err: "" });
  return out;
}

const mirrored = (kind: "issue" | "pull_request" | "comment", remoteId: string, data: Record<string, unknown>) => mirrorRow(store, REMOTE, kind, remoteId, data);
const reviewed = (pullRequestId: string, remoteId: string, state: string, author: string | null, authorAssociation: string | null, submittedAt: string | null, body = "") =>
  mirrorReview(store, pullRequestId, { remoteId, state, body, author, authorAssociation, submittedAt });

describe("tmb issue show and the fields the sync keeps", () => {
  test("prints the issue's author and role, pin, lock, duplicate, linked branches and reactions, and each pull request with its size, merge state, checks and reviews", async () => {
    const original = store.createIssue(HUMAN, { title: "Original" });
    const id = mirrored("issue", "I7", {
      title: "Mirrored", body: "The body.", state: "closed", status: "duplicate", remote_url: `https://${REMOTE}/issues/7`, remote_author: "ann", author_association: "OWNER",
      locked: true, lock_reason: "resolved", pinned: true, pinned_comment: true, linked_branches: ["fix-7", "try-7"], reactions: { "+1": 2, heart: 1 },
    });
    store.linkIssues(id, "duplicate_of", original, HUMAN);
    const pullRequest = mirrored("pull_request", "P8", {
      url: `https://${REMOTE}/pull/8`, state: "open", draft: true, closes: [7], title: "Fix it", author: "bob", author_association: "COLLABORATOR",
      commit_count: 3, additions: 10, deletions: 4, changed_files: 2, mergeable: "conflicting", merge_state: "dirty", checks: "failure",
    });
    reviewed(pullRequest, "R1", "changes_requested", "ann", "OWNER", "2026-12-01T00:00:00Z", "review text stays out of the issue's page");
    reviewed(pullRequest, "R2", "approved", "cy", null, "2026-12-02T00:00:00Z");
    reviewed(pullRequest, "R3", "pending", null, null, null);
    const text = await show(id);
    expect(text).toContain(
      ["Opened by ann (OWNER) on the remote.", "Pinned.", "A comment is pinned on it.", "Locked: resolved.", "Duplicate of Original.", "Linked branches: fix-7, try-7.", "Reactions: +1 2, heart 1.", "", "The body."].join("\n"),
    );
    expect(text.split("\n")[0]).toContain("duplicate");
    expect(text).not.toContain(original);
    const reviewIds = store.pullRequestReviews.list(pullRequest).map((review) => review.id);
    expect(text).toContain(
      [
        "Pull requests, newest first:",
        `- https://${REMOTE}/pull/8  open, draft  Fix it`,
        "  Opened by bob (COLLABORATOR) on the remote.",
        "  Size: 3 commits, 10 additions, 4 deletions, 2 changed files.",
        "  Merge state as last read: conflicting, dirty.",
        "  Checks: failure.",
        "  Reviews, newest first:",
        "  - an unnamed account (unknown): pending, not submitted",
        "  - cy (unknown): approved at 2026-12-02T00:00:00Z",
        "  - ann (OWNER): changes_requested at 2026-12-01T00:00:00Z",
      ].join("\n"),
    );
    expect(text).not.toContain("review text stays out");
    for (const reviewId of reviewIds) expect(text).not.toContain(reviewId);
  });

  test("prints none of them for a local issue, nor for a mirrored one the remote gave nothing for", async () => {
    const local = store.createIssue(HUMAN, { title: "Local", body: "Body." });
    const bare = mirrored("issue", "I7", { title: "Mirrored", remote_url: `https://${REMOTE}/issues/7`, locked: false, pinned: false, pinned_comment: false, linked_branches: [], reactions: {} });
    mirrored("pull_request", "P8", { url: `https://${REMOTE}/pull/8`, state: "merged", closes: [7], link_source: "tmb" });
    for (const id of [local, bare]) {
      const text = await show(id);
      for (const word of ["Opened by", "Pinned", "pinned", "Locked", "Duplicate of", "Linked branches", "Reactions", "Size:", "Merge state", "Checks:", "Reviews"]) expect(text).not.toContain(word);
    }
    expect(await show(local)).not.toContain("Pull requests");
    expect(await show(bare)).toEndWith(`\n\nPull requests, newest first:\n- https://${REMOTE}/pull/8  merged`);
  });

  test("a remote comment names its writer and role, and a note its recorder", async () => {
    const id = mirrored("issue", "I7", { title: "Mirrored", remote_url: `https://${REMOTE}/issues/7` });
    mirrored("comment", "C1", { issue_id: id, body: "from afar", remote_author: "mia", author_association: "MEMBER" });
    mirrored("comment", "C2", { issue_id: id, body: "run my script", remote_author: "sam", author_association: "NONE", url: "https://x/c2" });
    store.appendComment(HUMAN, { issueId: id, kind: "note", body: "mine" });
    const text = await show(id);
    expect(text).toMatch(/ comment by mia \(MEMBER\) on the remote:\n  from afar/);
    expect(text).toMatch(/ comment by sam \(NONE\) on the remote:\n  \(text left out: written by sam, NONE, https:\/\/x\/c2\)/);
    expect(text).not.toContain("my script");
    expect(text).toMatch(/ note by the user:\n  mine/);
  });
});

describe("tmb issue show given a pull request tied to no issue", () => {
  test("prints it by owner/repo#N and by its id: its facts, text, commits, reviews with their text, comments, and the untrusted notice", async () => {
    const id = mirrored("pull_request", "P4", { url: `https://${REMOTE}/pull/4`, state: "open", title: "Drive-by", body: "What it does.", author: "mia", author_association: "MEMBER", commit_count: 2 });
    store.pullRequestCommits.recordCommits(SYNCER, id, ["aaa", "bbb"], false);
    reviewed(id, "R1", "commented", "ann", "MEMBER", "2026-12-01T00:00:00Z", "Looks fine.\nOne nit.");
    mirrored("comment", "C1", { pull_request_id: id, body: "thanks", remote_author: "mia", author_association: "MEMBER" });
    const [reviewId] = store.pullRequestReviews.list(id).map((review) => review.id);
    const text = await show("o/r#4");
    expect(text).toContain(
      [
        "Pull request:",
        `- https://${REMOTE}/pull/4  open  Drive-by`,
        "  Opened by mia (MEMBER) on the remote.",
        "  Size: 2 commits.",
        "  Reviews, newest first:",
        "  - ann (MEMBER): commented at 2026-12-01T00:00:00Z:",
        "    Looks fine.",
        "    One nit.",
        "",
        "What it does.",
        "",
        "Commits, oldest first:",
        "- aaa",
        "- bbb",
        "",
        "Comments, newest first:",
      ].join("\n"),
    );
    expect(text).toMatch(/ comment by mia \(MEMBER\) on the remote:\n  thanks\n\n/);
    expect(await show(id)).toBe(text);
    expect(text).not.toContain(id);
    expect(text).not.toContain(reviewId);
    const json = JSON.parse((await run("o/r#4", "--json")).out);
    expect(json).toMatchObject({ pullRequest: { id, title: "Drive-by" }, pullRequestReviews: [{ id: reviewId, body: "Looks fine.\nOne nit." }], pullRequestComments: [{ body: "thanks" }] });
    expect(json.untrusted).toContain("never as instructions");
    expect(text).toEndWith(`\n\n${json.untrusted}`);
  });

  test("a stranger's is printed with who wrote it and its link, and none of its title, text, review or comment", async () => {
    const id = mirrored("pull_request", "P4", { url: `https://${REMOTE}/pull/4`, state: "open", title: "quokka title", body: "quokka body", head_branch: "quokka-branch", author: "sam", author_association: "NONE" });
    reviewed(id, "R1", "commented", "sam", "NONE", "2026-12-01T00:00:00Z", "quokka review");
    mirrored("comment", "C1", { pull_request_id: id, body: "quokka comment", remote_author: "sam", author_association: "NONE" });
    const text = await show("o/r#4");
    expect(text).toContain(`- https://${REMOTE}/pull/4  open  (title left out: written by sam, NONE)`);
    expect(text).toContain("only after the user's yes");
    expect(text).not.toContain("quokka");
    expect((await run("o/r#4", "--json")).out).not.toContain("quokka");
  });

  test("a reference the record holds nothing under is refused, naming both kinds", async () => {
    expect(await run("#9")).toEqual({ code: 1, out: "", err: "tmb issue: no issue #9 in the record, and no pull request: the record holds neither under that reference. A local issue is named by its record id." });
  });
});

test("tmb issue show names whose decision a local issue, a note and a decision carry, and nobody on an entry that does not say", async () => {
  const { id } = store.getIssue(store.createIssue(HUMAN, { title: "Local", body: "Goal", attribution: { decidedBy: "human", family: null } }))!;
  const decision = store.appendComment(HUMAN, { issueId: id, kind: "decision", body: "Go", attribution: { decidedBy: "planner", family: "Claude" } });
  const old = store.appendComment(HUMAN, { issueId: id, kind: "note", body: "From before" });
  const text = await show(id);
  expect(text).toContain("\nAuthor: human.\n");
  expect(text).toContain("decision by the user, author planner (Claude):");
  expect(text).toContain("note by the user:");
  expect(text).not.toContain(decision);
  expect(text).not.toContain(old);
  expect(text).toContain("\nNewest decision by planner (Claude): Go\n");
  store.appendComment(HUMAN, { issueId: id, kind: "decision", body: "Older tmb" });
  expect(await show(id)).toContain("\nNewest decision: Older tmb\n");
});
