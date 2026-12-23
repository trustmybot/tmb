// A merge or a close the syncer learns of moves the feature branch whose pull request it is
// (trustmybot/tmb#70), by the same rule `tmb feature list` applies; a merge makes the truest task
// whose pull request it is done, naming who merged it, and a close without one leaves it in review (trustmybot/tmb#458).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { Folder } from "../../../src/syncer/index.ts";
import { changes, dir, setUpEachTest, withStore } from "./sync-fixtures.ts";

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
  for (const state of ["open", "pr_open", "approved", "in_review"]) {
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

  test.each([
    ["another base branch", { baseBranch: "release" }],
    ["another base repository", { baseRemote: "github.com/other/tmb" }],
    ["another head repository", { headRemote: "github.com/other/tmb" }],
    ["another head branch", { headBranch: "feat/other" }],
  ] as const)("mirrors a merge with %s without crediting delivery", (_mismatch, identity) => {
    withStore((store) => {
      const id = featureAt(store, "pr_open");
      const merged = prIs("merged");
      merged.pullRequests[0] = { ...merged.pullRequests[0]!, ...identity };
      new Folder(store, ".").fold(merged);
      expect(store.mirror.pullRequestAt(URL)).toMatchObject({ state: "merged" });
      expect(store.getFeature(id)!.state).toBe("pr_open");
    });
  });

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

  for (const state of ["merged", "abandoned", "closed"]) {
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

  test("a pull request whose url changed after a rename is still the feature's, found by its remote id, and its merge moves it", () => {
    withStore((store) => {
      const id = featureAt(store, "pr_open");
      new Folder(store, ".").fold(prIs("open"));
      const renamed = "https://github.com/trustmybot/renamed/pull/2";
      git(dir, "remote", "set-url", "origin", "https://github.com/trustmybot/renamed.git");
      const merged = prIs("merged");
      const renamedRepo = "github.com/trustmybot/renamed";
      merged.pullRequests[0] = { ...merged.pullRequests[0]!, url: renamed, remote: renamedRepo, baseRemote: renamedRepo, headRemote: renamedRepo };
      new Folder(store, ".").fold(merged);
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ feature_id: id, url: renamed, state: "merged" });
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

  function truestTask(store: Store, prUrl: string): string {
    const issueId = store.createIssue(PLANNER, { title: "truest" });
    writeSetting(store, { kind: "human" }, "base_branch", "dev");
    const taskId = store.appendTask(PLANNER, { issueId, title: "own pull request", state: "in_review", branch: "feat/mirror" });
    store.updateTask(PLANNER, taskId, { reviewMode: "truest", prUrl });
    return taskId;
  }

  for (const baseBranch of ["release", null]) {
    test(`a task stays in review after a merge into ${baseBranch ?? "an unknown base"}`, () => {
      withStore((store) => {
        const taskId = truestTask(store, URL);
        const merged = prIs("merged");
        merged.pullRequests[0] = { ...merged.pullRequests[0]!, baseBranch };
        new Folder(store, ".").fold(merged);
        expect(store.mirror.pullRequestAt(URL)).toMatchObject({ state: "merged" });
        expect(store.getTask(taskId)!.state).toBe("in_review");
      });
    });
  }

  test("a fork's merge to the configured upstream delivers the feature", () => {
    withStore((store) => {
      const id = featureAt(store, "pr_open");
      git(dir, "remote", "set-url", "origin", "https://github.com/human/tmb.git");
      writeSetting(store, { kind: "human" }, "issue_remote", "trustmybot/tmb");
      const merged = prIs("merged");
      merged.pullRequests[0] = { ...merged.pullRequests[0]!, headRemote: "github.com/human/tmb" };
      new Folder(store, ".").fold(merged);
      expect(store.getFeature(id)!.state).toBe("merged");
    });
  });

  test("a merged pull request makes its truest task done, with cause merged on the pull request's row, by the syncer naming who merged it", () => {
    withStore((store) => {
      const taskId = truestTask(store, URL);
      store.updateTask(PLANNER, taskId, { commitSha: "c".repeat(40) });
      store.appendReview(PLANNER, { taskId, commitSha: "c".repeat(40), verdict: "pass" });
      new Folder(store, ".").fold(prIs("merged"), new Map([["P2", { remoteId: "P2", closedBy: "the-merger" }]]));
      const row = store.mirror.findMirrored("pull_request", "P2");
      expect(row).toMatchObject({ task_id: taskId, feature_id: null, state: "merged" });
      expect(store.getTask(taskId)!.state).toBe("done");
      expect(store.history(taskId).at(-1)).toMatchObject({ actor: { ...SYNCER, remote: "the-merger" }, data: { state: "done", cause: "merged", cause_ref: row!.id } });
      // Folding the merged pull request again writes nothing more on the task.
      const events = store.history(taskId).length;
      new Folder(store, ".").fold(prIs("merged"));
      expect(store.history(taskId)).toHaveLength(events);
    });
  });

  test("a merged pull request no pass or waiver covered closes its truest task with cause merged_unreviewed, and closes its issue (trustmybot/tmb#438)", () => {
    withStore((store) => {
      const taskId = truestTask(store, URL);
      new Folder(store, ".").fold(prIs("merged"));
      const row = store.mirror.findMirrored("pull_request", "P2");
      expect(store.history(taskId).at(-1)).toMatchObject({ data: { state: "done", cause: "merged_unreviewed", cause_ref: row!.id } });
      const issueId = store.getTask(taskId)!.issueId;
      expect(store.getIssue(issueId)!.state).toBe("closed");
      expect(store.history(issueId).at(-1)).toMatchObject({ actor: { kind: "tmb", source: "syncer" }, data: { state: "closed" } });
    });
  });

  test("a pull request closed without a merge leaves its truest task in review", () => {
    withStore((store) => {
      const taskId = truestTask(store, URL);
      const events = store.history(taskId).length;
      new Folder(store, ".").fold(prIs("closed"));
      expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ task_id: taskId, state: "closed" });
      expect(store.getTask(taskId)!.state).toBe("in_review");
      expect(store.history(taskId)).toHaveLength(events);
    });
  });

  test("a merge leaves alone a task not in review, and one whose current pull request is another", () => {
    withStore((store) => {
      const reopened = truestTask(store, URL);
      store.updateTask(PLANNER, reopened, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "a comment asks for a fix" } });
      new Folder(store, ".").fold(prIs("merged"));
      expect(store.getTask(reopened)!.state).toBe("in_progress");
    });
    withStore((store) => {
      const taskId = truestTask(store, URL);
      new Folder(store, ".").fold(prIs("open"));
      store.updateTask(PLANNER, taskId, { prUrl: "https://github.com/trustmybot/tmb/pull/3" });
      const merged = prIs("merged");
      merged.pullRequests[0] = { ...merged.pullRequests[0]!, remoteUpdatedAt: "2099-01-01T00:00:00Z" };
      new Folder(store, ".").fold(merged);
      expect(store.getTask(taskId)!.state).toBe("in_review");
    });
  });
});

test("only a newly settled matching pull request retries its mirrored issue close", async () => {
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, { kind: "human" }, "base_branch", "dev");
    const issueId = store.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body: "", state: "open", remote: "github.com/trustmybot/tmb", remote_id: "I854", remote_url: "https://github.com/trustmybot/tmb/issues/854", remote_updated_at: "2026-01-01T00:00:00Z" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "task", state: "in_review", branch: "feat/mirror" });
    store.updateTask(PLANNER, taskId, { reviewMode: "truest", prUrl: URL });
    const folder = new Folder(store, ".");
    const targets: string[] = [];
    const writer: Parameters<typeof folder.closeSettledIssues>[0] = async (target) => {
      targets.push(target.remoteUpdatedAt ?? "missing");
      return { ok: false, why: "the issue changed on GitHub" };
    };
    const mismatch = prIs("merged");
    mismatch.pullRequests[0] = { ...mismatch.pullRequests[0]!, baseBranch: "release" };
    folder.fold(mismatch);
    expect(await folder.closeSettledIssues(writer)).toEqual([]);
    folder.fold(prIs("merged"));
    expect(await folder.closeSettledIssues(writer)).toEqual([]);
    expect(targets).toEqual([]);
    store.updateTask(PLANNER, taskId, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "replaced" } });
    const fresh = new Folder(store, ".");
    const another = store.appendTask(PLANNER, { issueId, title: "another", state: "in_review", branch: "feat/mirror" });
    store.updateTask(PLANNER, another, { reviewMode: "truest", prUrl: URL.replace("/2", "/3") });
    const reopened = prIs("merged");
    reopened.pullRequests[0] = { ...reopened.pullRequests[0]!, remoteId: "P-new", url: URL.replace("/2", "/3") };
    fresh.fold(reopened);
    const lines = await fresh.closeSettledIssues(writer);
    expect(targets).toEqual(["2026-01-01T00:00:00Z"]);
    expect(lines[0]).toContain("changed on GitHub");
    expect(store.getIssue(issueId)!.state).toBe("open");
    expect(store.listComments(issueId).map((comment) => comment.body)).toContain(lines[0]!);
    expect(await fresh.closeSettledIssues(writer)).toEqual([]);
  } finally {
    store.close();
  }
});

for (const scenario of ["eligible", "unmet outcome", "reopened issue", "changed task"] as const) {
  test(`a stale close after refresh: ${scenario}`, async () => {
    const opened = openProjectStore(dir, { create: false });
    if (!opened.ok) throw opened.error;
    const store = opened.store;
    try {
      writeSetting(store, { kind: "human" }, "base_branch", "dev");
      const issue = { ...changes().issues[0]!, remoteId: "I854", remoteUpdatedAt: "2026-01-01T00:00:00Z" };
      const first = new Folder(store, ".");
      first.fold({ ...changes(), issues: [issue], pullRequests: [] });
      const issueId = store.mirror.findMirrored("issue", issue.remoteId)!.id;
      const taskId = store.appendTask(PLANNER, { issueId, title: "task", state: "in_review", branch: "feat/mirror" });
      store.updateTask(PLANNER, taskId, { reviewMode: "truest", prUrl: URL });
      first.fold({ ...prIs("merged"), issues: [] });
      const attempts: (string | null)[] = [];
      const writer: Parameters<typeof first.closeSettledIssues>[0] = async (target) => {
        attempts.push(target.remoteUpdatedAt);
        if (attempts.length === 1) return { ok: false, why: "the issue changed on GitHub" };
        return { ok: true, issue: { title: issue.title, body: issue.body, state: "closed", stateReason: null, status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-01-03T00:00:00Z" } };
      };
      await first.closeSettledIssues(writer);
      const unchanged = new Folder(store, ".");
      unchanged.fold({ ...changes(), issues: [issue], pullRequests: [] });
      expect(await unchanged.closeSettledIssues(writer)).toEqual([]);
      if (scenario === "reopened issue") {
        store.mirror.updateMirrored(SYNCER, "issue", issueId, { state: "closed" });
        store.mirror.updateMirrored(SYNCER, "issue", issueId, { state: "open" });
      }
      if (scenario === "changed task") {
        store.appendTask(PLANNER, { issueId, title: "new work", state: "in_progress" });
      }
      const next = new Folder(store, ".");
      next.fold({ ...changes(), issues: [{ ...issue, body: scenario === "unmet outcome" ? "## Required outcomes\n- [ ] verify" : issue.body, remoteUpdatedAt: "2026-01-02T00:00:00Z" }], pullRequests: [] });
      await next.closeSettledIssues(writer);
      expect(attempts).toEqual(scenario === "eligible" ? ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"] : ["2026-01-01T00:00:00Z"]);
      expect(store.getIssue(issueId)!.state).toBe(scenario === "eligible" ? "closed" : "open");
      expect(await next.closeSettledIssues(writer)).toEqual([]);
    } finally {
      store.close();
    }
  });
}
