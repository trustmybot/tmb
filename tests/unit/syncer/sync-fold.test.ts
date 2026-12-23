// The syncer's folding half: the remote's changes folded into the record, on made-up answers.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { RemoteIssueWriter } from "../../../src/engine/index.ts";
import { Folder, UNTITLED } from "../../../src/syncer/index.ts";
import { changes, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("folding the remote into the record", () => {
  test("each item comes in once, as an event by tmb's syncer naming the account that wrote it", () => {
    const count = withStore((store) => new Folder(store, ".").fold(changes()));
    expect(count).toEqual({ created: 5, updated: 0, skipped: 0 });
    withStore((store) => {
      const [summary] = store.listIssues();
      const issue = store.getIssue(summary!.id)!;
      expect(issue).toMatchObject({ title: "Mirror the remote", milestone: "Level 1", labels: ["type/feature"], remoteUrl: "https://github.com/trustmybot/tmb/issues/1", remoteGoneAt: null });
      expect(store.history(issue.id).map((event) => event.actor)).toEqual([{ kind: "tmb", source: "syncer", remote: "octocat" }]);
      const [comment] = store.listComments(issue.id);
      expect(comment).toMatchObject({ kind: "comment", body: "first words", remoteAuthor: "octocat" });
      expect(store.search("words").map((hit) => hit.id)).toEqual([comment!.id]);
    });
  });

  test("an issue and a comment keep the remote's own opened time, and a row brought in without it gets it once", () => {
    const opened = "2025-03-01T12:00:00Z";
    const old = changes();
    old.issues[0] = { ...old.issues[0]!, createdAt: opened };
    old.comments[0] = { ...old.comments[0]!, createdAt: opened };
    withStore((store) => new Folder(store, ".").fold(old));
    withStore((store) => {
      expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ remote_created_at: opened });
      expect(store.mirror.findMirrored("comment", "C1")).toMatchObject({ remote_created_at: opened, updated_at: null });
    });
    // As a row the syncer brought in before the column was there.
    withStore((store) => {
      store.mirror.updateMirrored({ kind: "tmb", source: "upgrade" }, "issue", store.mirror.findMirrored("issue", "I1")!.id, { remote_created_at: null });
      store.mirror.updateMirrored({ kind: "tmb", source: "upgrade" }, "comment", store.mirror.findMirrored("comment", "C1")!.id, { remote_created_at: null });
    });
    const count = withStore((store) => new Folder(store, ".").fold(old));
    expect(count).toEqual({ created: 0, updated: 2, skipped: 0 });
    withStore((store) => {
      expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ remote_created_at: opened });
      // Filling in the opened time is not an edit of the comment.
      expect(store.mirror.findMirrored("comment", "C1")).toMatchObject({ remote_created_at: opened, updated_at: null });
    });
  });

  test("a close folded from the remote is not refused by an open task, and leaves the task open (trustmybot/tmb#438)", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const taskId = withStore((store) => {
      const [summary] = store.listIssues();
      return store.appendTask({ kind: "agent", role: "planner", host: "host-a" }, { issueId: summary!.id, title: "under way", state: "in_progress" });
    });
    const closed = changes();
    closed.issues[0] = { ...closed.issues[0]!, state: "closed", stateReason: "completed", remoteUpdatedAt: "2026-11-28T00:00:00Z" };
    withStore((store) => new Folder(store, ".").fold(closed));
    withStore((store) => {
      const [summary] = store.listIssues();
      expect(store.getIssue(summary!.id)!.state).toBe("closed");
      expect(store.getTask(taskId)!.state).toBe("in_progress");
    });
  });

  test("in open-only mode, a held open issue that comes back closed under a new id gets a new row linked to the old as duplicate_of", () => {
    withStore((store) => new Folder(store, ".", true).fold(changes()));
    const oldId = withStore((store) => store.mirror.findMirrored("issue", "I1")!.id);
    const moved = { ...changes().issues[0]!, remoteId: "I9", remote: "github.com/trustmybot/other", url: "https://github.com/trustmybot/other/issues/9", state: "closed" as const, stateReason: "completed" };
    withStore((store) => new Folder(store, ".", true).replaced("issue", oldId, moved, "2026-11-28T00:00:00Z"));
    withStore((store) => {
      expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ id: oldId, remote_gone_at: "2026-11-28T00:00:00Z" });
      const next = store.mirror.findMirrored("issue", "I9");
      expect(next).toMatchObject({ state: "closed", remote_gone_at: null });
      expect(store.getIssue(next!.id)!.links).toContainEqual(expect.objectContaining({ issueId: next!.id, kind: "duplicate_of", targetId: oldId }));
    });
    // A closed issue never held is still skipped in open-only mode.
    const stranger = { ...changes().issues[0]!, remoteId: "I10", number: 10, url: "https://github.com/trustmybot/tmb/issues/10", state: "closed" as const };
    const count = withStore((store) => new Folder(store, ".", true).fold(changes({ milestones: [], issues: [stranger], comments: [], pullRequests: [] })));
    expect(count.skipped).toBe(1);
  });

  test("a change on the remote writes only what changed, found by the remote's id after a move", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const moved = changes();
    moved.issues[0] = { ...moved.issues[0]!, title: "Renamed", state: "closed", stateReason: "completed", remote: "github.com/trustmybot/other", url: "https://github.com/trustmybot/other/issues/9", remoteUpdatedAt: "2026-11-27T00:00:00Z" };
    moved.comments[0] = { ...moved.comments[0]!, body: "edited words" };
    const count = withStore((store) => new Folder(store, ".").fold(moved));
    expect(count.updated).toBe(2);
    withStore((store) => {
      const [summary] = store.listIssues();
      expect(store.listIssues()).toHaveLength(1);
      const events = store.history(summary!.id);
      expect(events.at(-1)!.data).toEqual({
        title: "Renamed",
        state: "closed",
        state_reason: "completed",
        remote_url: "https://github.com/trustmybot/other/issues/9",
        // The event names the remote by its remotes row, which the mirror reads back as its text (trustmybot/tmb#467).
        remote: store.mirror.remoteOf({ kind: "tmb", source: "syncer" }, "github.com/trustmybot/other"),
        remote_updated_at: "2026-11-27T00:00:00Z",
      });
      expect(store.mirror.rowOf("issue", summary!.id)?.remote).toBe("github.com/trustmybot/other");
      expect(events.at(-1)!.actor).toEqual({ kind: "tmb", source: "syncer" });
      expect(store.listComments(summary!.id)[0]!.body).toBe("edited words");
    });
  });

  test("an issue mirrored for the first time names the repo the syncer polls, and one already held keeps its own (trustmybot/tmb#466)", () => {
    withStore((store) => new Folder(store, "web").fold(changes()));
    withStore((store) => {
      const web = store.mirror.repoId({ kind: "tmb", source: "syncer" }, "web");
      expect(store.getIssue(store.mirror.findMirrored("issue", "I1")!.id)?.repoId).toBe(web);
    });
    const issueEvents = () => withStore((store) => store.history(store.mirror.findMirrored("issue", "I1")!.id).length);
    const before = issueEvents();
    const count = withStore((store) => new Folder(store, "api").fold(changes()));
    expect(count).toEqual({ created: 0, updated: 0, skipped: 0 });
    expect(issueEvents()).toBe(before);
    withStore((store) => {
      const web = store.mirror.repoId({ kind: "tmb", source: "syncer" }, "web");
      expect(store.getIssue(store.mirror.findMirrored("issue", "I1")!.id)?.repoId).toBe(web);
    });
  });

  test("a local issue, a note and a decision are never touched", () => {
    const local = withStore((store) => {
      const id = store.createIssue({ kind: "human" }, { title: "Mirror the remote", body: "mine" });
      store.appendComment({ kind: "human" }, { issueId: id, kind: "decision", body: "keep it local" });
      return id;
    });
    withStore((store) => new Folder(store, ".").fold(changes()));
    withStore((store) => {
      expect(store.history(local)).toHaveLength(1);
      expect(store.listComments(local).map((one) => one.kind)).toEqual(["decision"]);
      expect(() => store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "issue", local, { title: "x" })).toThrow(/local/);
      const decision = store.listComments(local)[0]!;
      expect(() => store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "comment", decision.id, { body: "x" })).toThrow(/local/);
    });
  });

  test("a mirrored edit that settles the last outcome closes a merged issue on the remote; one that settles nothing does not", async () => {
    const settled = "## Required outcomes\n- [x] it works";
    const sync = async (body: string, day: number) => {
      const next = changes();
      next.issues[0] = { ...next.issues[0]!, body, remoteUpdatedAt: `2026-12-0${day}T00:00:00Z` };
      const writes: unknown[] = [];
      const writer: RemoteIssueWriter = async (_target, edit) => {
        writes.push(edit);
        return { ok: true, issue: { title: next.issues[0]!.title, body, state: "closed", stateReason: "completed", status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: `2026-12-0${day}T01:00:00Z` } };
      };
      await withStore(async (store) => {
        const folder = new Folder(store, ".");
        folder.fold(next);
        await folder.closeSettledIssues(writer);
      });
      return writes;
    };
    const held = () => withStore((store) => store.mirror.findMirrored("issue", "I1")!);
    await sync("## Required outcomes\n- [ ] it works", 1);
    withStore((store) => {
      const taskId = store.appendTask({ kind: "agent", role: "planner", host: "host-a" }, { issueId: held().id, title: "work", state: "in_progress" });
      store.updateTask({ kind: "human" }, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
    });
    expect(await sync("## Required outcomes\n- [ ] it works\n\nA note.", 2)).toEqual([]);
    expect(await sync(settled, 3)).toEqual([{ state: "closed" }]);
    expect(held().state).toBe("closed");
    // Reopened on the remote, then edited without settling anything: it stays open.
    expect(await sync(`${settled}\n\nReopened.`, 4)).toEqual([]);
    expect(held().state).toBe("open");
  });

  test("a blank title still makes an issue, and a blank comment is skipped", () => {
    const blank = changes();
    blank.issues[0] = { ...blank.issues[0]!, title: "  " };
    blank.comments[0] = { ...blank.comments[0]!, body: "" };
    withStore((store) => new Folder(store, ".").fold(blank));
    withStore((store) => {
      expect(store.listIssues()[0]!.title).toBe(UNTITLED);
      expect(store.listComments(store.listIssues()[0]!.id)).toEqual([]);
    });
  });
});
