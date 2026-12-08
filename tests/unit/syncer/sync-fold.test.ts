// The syncer's folding half: the remote's changes folded into the record, on made-up answers.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OUTSIDE_CHANGES_HEADING, takeOutsideChanges } from "../../../src/engine/index.ts";
import { Folder, UNTITLED } from "../../../src/syncer/index.ts";
import { changes, eventCount, setUpEachTest, withStore } from "./sync-fixtures.ts";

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

  test("folding the same answer again writes no event", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const before = eventCount();
    const count = withStore((store) => new Folder(store, ".").fold(changes()));
    expect(count).toEqual({ created: 0, updated: 0, skipped: 0 });
    expect(eventCount()).toBe(before);
  });

  test("an item whose remote time alone moved keeps that time by one event carrying only it, so the next poll asks for no details of it", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    const later = changes();
    const at = "2026-11-28T00:00:00Z";
    later.issues[0] = { ...later.issues[0]!, remoteUpdatedAt: at };
    later.pullRequests[0] = { ...later.pullRequests[0]!, remoteUpdatedAt: at };
    later.milestones[0] = { ...later.milestones[0]!, remoteUpdatedAt: at };
    // The first poll that sees the new time asks for the changed items' details.
    expect(withStore((store) => new Folder(store, ".").wanted(later)).beforeFold.map((entry) => entry.remoteId)).toEqual(["I1", "P2"]);
    const before = eventCount();
    const count = withStore((store) => new Folder(store, ".").fold(later));
    expect(count).toEqual({ created: 0, updated: 0, skipped: 0 });
    expect(eventCount()).toBe(before + 3);
    withStore((store) => {
      for (const [kind, remoteId] of [["issue", "I1"], ["pull_request", "P2"], ["milestone", "M1"]] as const) {
        const row = store.mirror.findMirrored(kind, remoteId)!;
        expect(row.remote_updated_at).toBe(at);
        const [last, ...earlier] = store.history(row.id).reverse();
        expect(last).toMatchObject({ type: "updated", actor: { kind: "tmb", source: "syncer" }, data: { remote_updated_at: at } });
        expect(Object.keys(last!.data)).toEqual(["remote_updated_at"]);
        expect(earlier.every((event) => event.data.remote_updated_at !== at)).toBe(true);
      }
      // A second poll with the same list time asks for nothing, and folding it again writes nothing.
      expect(new Folder(store, ".").wanted(later)).toEqual({ beforeFold: [], afterFold: [] });
    });
    withStore((store) => new Folder(store, ".").fold(later));
    expect(eventCount()).toBe(before + 3);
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

  test("the planner is told of the syncer's changes as changes made outside its chat", () => {
    expect(withStore((store) => takeOutsideChanges(store))).toBe("");
    withStore((store) => new Folder(store, ".").fold(changes()));
    const told = withStore((store) => takeOutsideChanges(store));
    expect(told).toContain(OUTSIDE_CHANGES_HEADING);
    expect(told).toContain('"Mirror the remote": recorded, by the remote, through tmb\'s syncer');
    expect(told).toContain('comment added: "first words"');
    const closed = changes();
    closed.issues[0] = { ...closed.issues[0]!, state: "closed", remoteUpdatedAt: "2026-11-27T00:00:00Z" };
    withStore((store) => new Folder(store, ".").fold(closed));
    expect(withStore((store) => takeOutsideChanges(store))).toContain('"Mirror the remote": closed, by the remote');
    expect(withStore((store) => takeOutsideChanges(store))).toBe("");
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

  test("tmb's own pull request is linked to the feature branch that opened it and names no author", () => {
    withStore((store) => {
      const featureId = store.createFeature({ kind: "agent", role: "planner", host: "h" }, { name: "feat/mirror", baseBranch: "dev", baseCommit: "abc1234" });
      store.updateFeature({ kind: "agent", role: "planner", host: "h" }, featureId, { prUrl: "https://github.com/trustmybot/tmb/pull/2" });
      new Folder(store, ".").fold(changes());
      const row = store.mirror.findMirrored("pull_request", "P2")!;
      expect(row).toMatchObject({ feature_id: featureId, task_id: null, author: null, state: "open", draft: 0 });
    });
  });
});
