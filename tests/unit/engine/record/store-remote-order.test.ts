// A first import writes mirrored rows in the order the remote sent them; the engine's lists order
// them by when each was opened on the remote, as the dashboard does (trustmybot/tmb#548).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, type Store } from "../../../../src/engine/record/index.ts";
import { HUMAN, openTestStore, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | null = null;
useStoreFixture(() => {
  store?.close();
  store = null;
});

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

/** A mirrored issue opened on the remote at `openedAt`. */
function mirroredIssue(s: Store, number: number, openedAt: string): string {
  return s.mirror.createMirrored(SYNCER, "issue", {
    title: `issue ${number}`,
    body: "",
    state: "open",
    remote: REMOTE,
    remote_id: `I${number}`,
    remote_url: `https://github.com/o/r/issues/${number}`,
    remote_updated_at: "2026-12-01T00:00:00Z",
    remote_created_at: openedAt,
  });
}

describe("mirrored rows are listed by when they were opened on the remote", () => {
  test("issue lists put the issue opened first first, whatever order the import wrote them in", () => {
    const s = (store = openTestStore());
    // Sent newest change first, as GitHub sends a list: the newest issue is written first.
    mirroredIssue(s, 3, "2026-03-01T00:00:00Z");
    mirroredIssue(s, 1, "2026-01-01T00:00:00Z");
    mirroredIssue(s, 2, "2026-02-01T00:00:00Z");
    // A local issue opened now, after all three.
    s.createIssue(HUMAN, { title: "local" });

    expect(s.listIssues().map((issue) => issue.title)).toEqual(["issue 1", "issue 2", "issue 3", "local"]);
    expect(s.pageIssues({ limit: 10, offset: 0 }).issues.map((issue) => issue.title)).toEqual(["local", "issue 3", "issue 2", "issue 1"]);
    expect(s.pageIssues({ limit: 2, offset: 1 }).issues.map((issue) => issue.title)).toEqual(["issue 3", "issue 2"]);
  });

  test("an issue's comments are listed by when each was written on the remote", () => {
    const s = (store = openTestStore());
    const issueId = mirroredIssue(s, 1, "2026-01-01T00:00:00Z");
    const comment = (n: number, writtenAt: string) =>
      s.mirror.createMirrored(SYNCER, "comment", { issue_id: issueId, kind: "comment", body: `comment ${n}`, remote: REMOTE, remote_id: `C${n}`, remote_updated_at: "2026-12-01T00:00:00Z", remote_created_at: writtenAt });
    comment(2, "2026-01-03T00:00:00Z");
    comment(1, "2026-01-02T00:00:00Z");

    expect(s.listComments(issueId).map((each) => each.body)).toEqual(["comment 1", "comment 2"]);
  });

  test("a pull request's comments are listed by when each was written on the remote", () => {
    const s = (store = openTestStore());
    const repoId = s.mirror.repoId(SYNCER, ".");
    const pullRequestId = s.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/2", repo_id: repoId, author: "octocat", state: "open", draft: false, remote: REMOTE, remote_id: "P2", remote_updated_at: "2026-12-01T00:00:00Z" });
    const comment = (n: number, writtenAt: string) =>
      s.mirror.createMirrored(SYNCER, "comment", { pull_request_id: pullRequestId, kind: "comment", body: `comment ${n}`, remote: REMOTE, remote_id: `C${n}`, remote_updated_at: "2026-12-01T00:00:00Z", remote_created_at: writtenAt });
    comment(2, "2026-01-03T00:00:00Z");
    comment(1, "2026-01-02T00:00:00Z");

    expect(s.listPullRequestComments(pullRequestId).map((each) => each.body)).toEqual(["comment 1", "comment 2"]);
  });
});
