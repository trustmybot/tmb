// A merge or a close the syncer learns of moves the feature branch whose pull request it is
// (trustmybot/tmb#70), by the same rule `tmb feature list` applies; a truest task's is left alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { Folder } from "../../../src/syncer/index.ts";
import { changes, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const URL = "https://github.com/trustmybot/tmb/pull/2";

function featureAt(store: Store, state: string): string {
  const id = store.createFeature(PLANNER, { name: "feat/mirror", baseBranch: "dev", baseCommit: "abc1234" });
  store.updateFeature(PLANNER, id, { prUrl: URL, state });
  return id;
}

function prIs(state: "open" | "merged" | "closed") {
  const answer = changes();
  answer.pullRequests[0] = { ...answer.pullRequests[0]!, state };
  return answer;
}

describe("a pull request's end moves its feature branch", () => {
  for (const state of ["open", "pr_open", "ready", "in_review"]) {
    test(`a merged pull request moves a ${state} feature to merged, in one updated event by the syncer`, () => {
      withStore((store) => {
        const id = featureAt(store, state);
        const before = store.history(id).length;
        new Folder(store, ".").fold(prIs("merged"));
        expect(store.getFeature(id)!.state).toBe("merged");
        const after = store.history(id);
        expect(after).toHaveLength(before + 1);
        expect(after.at(-1)).toMatchObject({ actor: SYNCER, data: { state: "merged" } });
      });
    });
  }

  test("a pull request first seen open, then merged, moves the feature when it merges", () => {
    withStore((store) => {
      const id = featureAt(store, "pr_open");
      new Folder(store, ".").fold(prIs("open"));
      expect(store.getFeature(id)!.state).toBe("pr_open");
      new Folder(store, ".").fold(prIs("merged"));
      expect(store.getFeature(id)!.state).toBe("merged");
      // Folding the merged pull request again writes nothing more on the feature.
      const events = store.history(id).length;
      new Folder(store, ".").fold(prIs("merged"));
      expect(store.history(id)).toHaveLength(events);
    });
  });

  test("a pull request closed without a merge moves the feature to closed, as feature list does", () => {
    withStore((store) => {
      const id = featureAt(store, "pr_open");
      new Folder(store, ".").fold(prIs("closed"));
      expect(store.getFeature(id)!.state).toBe("closed");
      expect(store.history(id).at(-1)).toMatchObject({ actor: SYNCER, data: { state: "closed" } });
    });
  });

  for (const state of ["merged", "dropped", "closed"]) {
    test(`a ${state} feature never moves`, () => {
      withStore((store) => {
        const id = featureAt(store, state);
        const events = store.history(id).length;
        new Folder(store, ".").fold(prIs(state === "closed" ? "merged" : "closed"));
        expect(store.getFeature(id)!.state).toBe(state);
        expect(store.history(id)).toHaveLength(events);
      });
    });
  }

  test("a row tmb made itself, linked to the feature, moves it the same way", () => {
    withStore((store) => {
      const id = featureAt(store, "pr_open");
      // Opening the pull request made tmb's row, linked to the feature, with no remote id yet (trustmybot/tmb#405).
      expect(store.mirror.pullRequestAt(URL)).toMatchObject({ feature_id: id, remote_id: null });
      new Folder(store, ".").fold(prIs("merged"));
      expect(store.mirror.pullRequestAt(URL)).toMatchObject({ feature_id: id, remote_id: "P2", state: "merged" });
      expect(store.getFeature(id)!.state).toBe("merged");
    });
  });

  test("an older pull request's close moves nothing once the feature has another one, and the current one's merge moves it", () => {
    withStore((store) => {
      const current = "https://github.com/trustmybot/tmb/pull/3";
      const id = featureAt(store, "pr_open");
      new Folder(store, ".").fold(prIs("open"));
      // PR #2 closes and feature list moves the feature closed; a rework task reopens it; feature_pr opens PR #3.
      store.updateFeature(PLANNER, id, { state: "closed" });
      store.updateFeature(PLANNER, id, { state: "open" });
      store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: current });
      const events = store.history(id).length;
      const oldClosed = prIs("closed");
      oldClosed.pullRequests[0] = { ...oldClosed.pullRequests[0]!, remoteUpdatedAt: "2099-01-01T00:00:00Z" };
      new Folder(store, ".").fold(oldClosed);
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ feature_id: id, state: "closed" });
      expect(store.getFeature(id)).toMatchObject({ state: "pr_open", prUrl: current });
      expect(store.history(id)).toHaveLength(events);
      const newMerged = changes();
      newMerged.pullRequests[0] = { ...newMerged.pullRequests[0]!, remoteId: "P3", url: current, number: 3, state: "merged" };
      new Folder(store, ".").fold(newMerged);
      expect(store.getFeature(id)!.state).toBe("merged");
      expect(store.history(id).at(-1)).toMatchObject({ actor: SYNCER, data: { state: "merged" } });
    });
  });

  test("a pull request linked to a task is left alone", () => {
    withStore((store) => {
      const issueId = store.createIssue(PLANNER, { title: "truest" });
      const taskId = store.appendTask(PLANNER, { issueId, title: "own pull request", state: "in_review" });
      store.updateTask(PLANNER, taskId, { prUrl: URL });
      const events = store.history(taskId).length;
      new Folder(store, ".").fold(prIs("merged"));
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ task_id: taskId, feature_id: null, state: "merged" });
      expect(store.getTask(taskId)!.state).toBe("in_review");
      expect(store.history(taskId)).toHaveLength(events);
    });
  });
});
