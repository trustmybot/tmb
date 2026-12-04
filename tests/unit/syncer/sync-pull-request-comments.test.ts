// The remote's comments on pull requests, mirrored onto their pull request (decision 01M902CCS99MF4A471FYVSQSQA, call 1).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../src/engine/index.ts";
import { type Ask, Folder, syncProject } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";
import { changes, dir, graphqlStandIn, item, recorded, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

type CommentRow = { id: string; issue_id: string | null; pull_request_id: string | null; body: string };
/** The comment row mirroring the remote's comment with this id, or none. Each test also counts its pull request's comments, so a second row would show. */
function commentRows(store: Store, remoteId: string): CommentRow[] {
  const found = store.mirror.findMirrored("comment", remoteId);
  return found === null ? [] : [{ id: found.id, issue_id: found.issue_id as string | null, pull_request_id: found.pull_request_id as string | null, body: String(found.body) }];
}

const reviewComment = (body = "this line") => ({
  ...item("R3", "https://github.com/trustmybot/tmb/pull/2#discussion_r3"),
  body,
  on: { kind: "pull_request" as const, number: 2 },
  review: true,
});

describe("folding a comment on a pull request", () => {
  test("a comment from the issue comments list lands on its pull request, and its edit updates that row", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const first = withStore((store) => {
      const rows = commentRows(store, "C2");
      expect(rows).toEqual([{ id: expect.any(String), issue_id: null, pull_request_id: store.mirror.findMirrored("pull_request", "P2")!.id, body: "on a pull request" }]);
      return rows[0]!;
    });
    const edited = changes();
    edited.comments[1] = { ...edited.comments[1]!, body: "edited on the pull request", remoteUpdatedAt: "2026-11-28T00:00:00Z" };
    const count = withStore((store) => new Folder(store, ".").fold(edited));
    expect(count).toMatchObject({ created: 0, updated: 1 });
    withStore((store) => {
      expect(commentRows(store, "C2")).toEqual([{ ...first, body: "edited on the pull request" }]);
      expect(store.listPullRequestComments(first.pull_request_id!).map((comment) => comment.body)).toEqual(["edited on the pull request"]);
    });
  });

  test("a review comment on a line of the change lands on its pull request the same way", () => {
    const count = withStore((store) => new Folder(store, ".").fold(changes({ comments: [reviewComment()] })));
    expect(count).toMatchObject({ created: 4, skipped: 0 });
    withStore((store) => {
      expect(commentRows(store, "R3")).toEqual([{ id: expect.any(String), issue_id: null, pull_request_id: store.mirror.findMirrored("pull_request", "P2")!.id, body: "this line" }]);
    });
    withStore((store) => new Folder(store, ".").fold(changes({ comments: [reviewComment("that line")] })));
    withStore((store) => {
      expect(commentRows(store, "R3").map((row) => row.body)).toEqual(["that line"]);
      expect(store.listPullRequestComments(store.mirror.findMirrored("pull_request", "P2")!.id).map((comment) => comment.body)).toEqual(["that line"]);
    });
  });

  test("a comment on the pull request tmb opened, found by its address before it has a remote id, lands on it", () => {
    const pullRequestId = withStore((store) =>
      store.mirror.createMirrored({ kind: "tmb", source: "lifecycle" }, "pull_request", { repo_id: store.mirror.repoId({ kind: "tmb", source: "lifecycle" }, "."), url: "https://github.com/trustmybot/tmb/pull/2", state: "open" }),
    );
    withStore((store) => new Folder(store, ".").fold(changes({ pullRequests: [] })));
    withStore((store) => expect(commentRows(store, "C2")).toEqual([expect.objectContaining({ issue_id: null, pull_request_id: pullRequestId })]));
  });

  test("a comment whose pull request the record does not hold is under no issue, and comes in once the pull request is held", () => {
    const early = changes({ pullRequests: [] });
    early.comments.push(reviewComment());
    const count = withStore((store) => new Folder(store, ".").fold(early));
    expect(count).toMatchObject({ skipped: 2 });
    withStore((store) => {
      expect(commentRows(store, "C2")).toEqual([]);
      expect(commentRows(store, "R3")).toEqual([]);
      // Issue 1 holds only its own comment, never one from the pull request.
      expect(store.listComments(store.mirror.findMirrored("issue", "I1")!.id).map((comment) => comment.body)).toEqual(["first words"]);
    });
    const later = changes();
    later.comments.push(reviewComment());
    withStore((store) => new Folder(store, ".").fold(later));
    withStore((store) => {
      const pullRequestId = store.mirror.findMirrored("pull_request", "P2")!.id;
      expect(commentRows(store, "C2").map((row) => row.pull_request_id)).toEqual([pullRequestId]);
      expect(commentRows(store, "R3").map((row) => row.pull_request_id)).toEqual([pullRequestId]);
    });
  });
});

describe("polling comments on a pull request not held yet", () => {
  test("while the pull request list is cut short the comment lists keep their place, and the comments come in once it is read", async () => {
    const one = JSON.parse(recorded("pulls").split("\r\n\r\n")[1]!)[0];
    // Three pull requests, one to a page, newest change first; number 3 changed longest ago, so it comes last.
    const pulls = [1, 2, 3].map((number) => ({ ...one, number, node_id: `PR_${number}`, html_url: `https://github.com/trustmybot/tmb/pull/${number}`, updated_at: `2026-11-0${4 - number}T00:00:00Z` }));
    const comment = {
      node_id: "IC_9",
      html_url: "https://github.com/trustmybot/tmb/pull/3#issuecomment-9",
      issue_url: "https://api.github.com/repos/trustmybot/tmb/issues/3",
      user: { login: "octocat" },
      body: "on pull request 3",
      created_at: "2026-11-05T00:00:00Z",
      updated_at: "2026-11-05T00:00:00Z",
    };
    const review = {
      node_id: "PRRC_5",
      html_url: "https://github.com/trustmybot/tmb/pull/3#discussion_r5",
      pull_request_url: "https://api.github.com/repos/trustmybot/tmb/pulls/3",
      user: { login: "octocat" },
      body: "on a line of pull request 3",
      created_at: "2026-11-05T00:00:00Z",
      updated_at: "2026-11-05T00:00:00Z",
    };
    const answer = (body: unknown, link = "") => readGhOutput(`HTTP/2.0 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n${link}\r\n${JSON.stringify(body)}`, "");
    const details = graphqlStandIn();
    const TAG = '"pulls-1"';
    const ask: Ask = async (request) => {
      if (request.path === "graphql") return details(request);
      if (request.path.includes("/issues/comments")) return answer([comment]);
      if (request.path.includes("/pulls/comments")) return answer([review]);
      if (request.path.includes("/pulls?")) {
        const page = Number(/[?&]page=(\d+)/.exec(request.path)?.[1] ?? 1);
        // Nothing changes between polls, so the first page is "not modified" and a resumed read carries on.
        if (page === 1 && request.tag === TAG) return readGhOutput(recorded("not-modified"), "");
        const link = page < pulls.length ? `Link: <https://api.github.com/repositories/1/pulls?state=all&page=${page + 1}>; rel="next"\r\n` : "";
        return answer(pulls.slice(page - 1, page), `Etag: ${TAG}\r\n${link}`);
      }
      return answer([]);
    };
    const poll = async () => (await syncProject(dir, { askFor: () => ask, force: true, pageLimit: 1 }))[0]!;
    const commentsSince = () => withStore((store) => store.mirror.syncRows(REMOTE).filter((row) => row.list === "comments" || row.list === "review_comments").map((row) => row.since));

    let outcome = await poll();
    expect(outcome).toMatchObject({ ok: true, incomplete: ["pull_requests"] });
    withStore((store) => {
      expect(commentRows(store, "IC_9")).toEqual([]);
      expect(commentRows(store, "PRRC_5")).toEqual([]);
    });
    expect(commentsSince()).toEqual([null, null]);

    for (let polls = 1; outcome.ok && outcome.incomplete.length > 0 && polls < 5; polls++) outcome = await poll();
    expect(outcome).toMatchObject({ ok: true, incomplete: [] });
    withStore((store) => {
      const pullRequestId = store.mirror.findMirrored("pull_request", "PR_3")!.id;
      expect(commentRows(store, "IC_9")).toEqual([{ id: expect.any(String), issue_id: null, pull_request_id: pullRequestId, body: "on pull request 3" }]);
      expect(commentRows(store, "PRRC_5")).toEqual([{ id: expect.any(String), issue_id: null, pull_request_id: pullRequestId, body: "on a line of pull request 3" }]);
      expect(store.listPullRequestComments(pullRequestId)).toHaveLength(2);
    });
    expect(commentsSince().every((since) => since !== null)).toBe(true);
  });
});
