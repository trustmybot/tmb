// An issue closes itself once its work is on the base branch (trustmybot/tmb#438): it has a task,
// none is open, in review, ready or failed, and every closed task's work is merged. Abandoned tasks
// are ignored; an issue with no task, or only abandoned ones, stays open.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, settleFeatureByPullRequest, settleTaskByPullRequest } from "../../../../../src/engine/index.ts";
import type { RemoteIssueEdit, RemoteIssueTarget, RemoteIssueWriter } from "../../../../../src/engine/index.ts";
import { closeIssuesIfDone, issueWorkDone, lifecycleActor } from "../../../../../src/engine/tools/handlers/issue-close.ts";
import { taskDrop } from "../../../../../src/engine/tools/handlers/tasks.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
const PR = "https://github.com/o/r/pull/9";
let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-close-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

function task(issueId: string, state: string, fields: { featureId?: string; reviewMode?: string; prUrl?: string } = {}): string {
  const id = store.appendTask(PLANNER, { issueId, title: "t", state, featureId: fields.featureId ?? null });
  if (fields.reviewMode !== undefined) store.updateTask(PLANNER, id, { reviewMode: fields.reviewMode });
  if (fields.prUrl !== undefined) store.updateTask(PLANNER, id, { prUrl: fields.prUrl });
  return id;
}

function closeBy(id: string, cause: "folded" | "merged" | "merged_unreviewed" | "merged_locally"): void {
  store.updateTask(PLANNER, id, { state: "done", move: { cause, causeRef: null } });
}

function feature(state: string): string {
  const id = store.createFeature(PLANNER, { name: `feat/${Math.random().toString(36).slice(2)}`, baseBranch: "main", baseCommit: "0".repeat(40) });
  store.updateFeature(PLANNER, id, { state, prUrl: PR });
  return id;
}

describe("when an issue's work is done", () => {
  test("an issue with no task, or with only abandoned tasks, is not done", () => {
    const empty = store.createIssue(PLANNER, { title: "no task" });
    expect(issueWorkDone(store, empty)).toBe(false);
    const abandoned = store.createIssue(PLANNER, { title: "abandoned" });
    task(abandoned, "abandoned");
    expect(issueWorkDone(store, abandoned)).toBe(false);
  });

  test("a task open, in review, ready or failed keeps it from being done", () => {
    for (const state of ["in_progress", "in_review", "approved", "failed"]) {
      const issueId = store.createIssue(PLANNER, { title: state });
      closeBy(task(issueId, "in_progress", { reviewMode: "truest" }), "merged");
      task(issueId, state);
      expect(issueWorkDone(store, issueId)).toBe(false);
    }
  });

  test("a truest task is merged when it closed by a merge; an agile task when its feature branch merged", () => {
    const truest = store.createIssue(PLANNER, { title: "truest" });
    for (const cause of ["merged", "merged_unreviewed", "merged_locally"] as const) closeBy(task(truest, "in_progress", { reviewMode: "truest" }), cause);
    task(truest, "abandoned");
    expect(issueWorkDone(store, truest)).toBe(true);

    const featureId = feature("pr_open");
    const agile = store.createIssue(PLANNER, { title: "agile" });
    closeBy(task(agile, "in_progress", { featureId }), "folded");
    expect(issueWorkDone(store, agile)).toBe(false);
    store.updateFeature(PLANNER, featureId, { state: "merged" });
    expect(issueWorkDone(store, agile)).toBe(true);
  });
});

describe("closeIssuesIfDone", () => {
  test("closes a local issue whose work is done, as tmb, and leaves one that is not", async () => {
    const done = store.createIssue(PLANNER, { title: "done" });
    closeBy(task(done, "in_progress", { reviewMode: "truest" }), "merged");
    const empty = store.createIssue(PLANNER, { title: "no task" });
    const lines = await closeIssuesIfDone(store, LIFECYCLE, [done, empty]);
    expect(store.getIssue(done)!.state).toBe("closed");
    expect(store.history(done).at(-1)).toMatchObject({ actor: LIFECYCLE, data: { state: "closed" } });
    expect(store.getIssue(empty)!.state).toBe("open");
    expect(lines).toHaveLength(1);
  });

  test("the actor is tmb: the syncer after a move it made, the lifecycle after anyone else's", () => {
    expect(lifecycleActor(SYNCER)).toEqual(SYNCER);
    expect(lifecycleActor(PLANNER)).toEqual(LIFECYCLE);
    expect(lifecycleActor({ kind: "human" })).toEqual(LIFECYCLE);
  });

  describe("a mirrored issue", () => {
    function mirrored(): string {
      const id = store.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body: "", state: "open", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", remote_updated_at: "2026-01-01T00:00:00Z" });
      closeBy(task(id, "in_progress", { reviewMode: "truest" }), "merged");
      return id;
    }

    test("closes on the remote first, then in the record as the remote holds it", async () => {
      const id = mirrored();
      const asked: [RemoteIssueTarget, RemoteIssueEdit][] = [];
      const writer: RemoteIssueWriter = async (target, edit) => {
        asked.push([target, edit]);
        return { ok: true, issue: { title: "mirrored", body: "", state: "closed", stateReason: "completed", milestoneRemoteId: null, remoteUpdatedAt: "2026-02-01T00:00:00Z" } };
      };
      const pending = closeIssuesIfDone(store, LIFECYCLE, [id], writer);
      expect(store.getIssue(id)!.state).toBe("open");
      await pending;
      expect(asked).toEqual([[{ remote: "github.com/o/r", url: "https://github.com/o/r/issues/1" }, { state: "closed" }]]);
      expect(store.getIssue(id)!.state).toBe("closed");
      expect(store.history(id).at(-1)).toMatchObject({ actor: LIFECYCLE, data: { state: "closed" } });
    });

    test("a refused or failed remote close leaves it open and never rejects", async () => {
      const id = mirrored();
      const refused: RemoteIssueWriter = async () => ({ ok: false, why: "no write access" });
      expect((await closeIssuesIfDone(store, LIFECYCLE, [id], refused)).join("\n")).toContain("no write access");
      const thrown: RemoteIssueWriter = async () => {
        throw new Error("network down");
      };
      expect((await closeIssuesIfDone(store, LIFECYCLE, [id], thrown)).join("\n")).toContain("network down");
      expect(store.getIssue(id)!.state).toBe("open");
    });

    test("with no writer, as in the syncer's fold, it is left open for the remote to close", async () => {
      const id = mirrored();
      expect(await closeIssuesIfDone(store, SYNCER, [id])).toEqual([]);
      expect(store.getIssue(id)!.state).toBe("open");
    });
  });
});

describe("the moves that finish an issue's work close it", () => {
  test("a truest task closing by its pull request's merge closes its issue", () => {
    const issueId = store.createIssue(PLANNER, { title: "one task" });
    const id = task(issueId, "in_review", { reviewMode: "truest", prUrl: PR });
    expect(settleTaskByPullRequest(store, SYNCER, id, PR, "merged")).toBe(true);
    expect(store.getIssue(issueId)!.state).toBe("closed");
    expect(store.history(issueId).at(-1)).toMatchObject({ actor: SYNCER, data: { state: "closed" } });
  });

  test("a feature branch moving to merged closes the issues its folded tasks serve", () => {
    const featureId = feature("pr_open");
    const issueId = store.createIssue(PLANNER, { title: "agile" });
    closeBy(task(issueId, "in_progress", { featureId }), "folded");
    expect(settleFeatureByPullRequest(store, SYNCER, featureId, PR, "merged")).toBe("merged");
    expect(store.getIssue(issueId)!.state).toBe("closed");
  });

  test("abandoning the last unfinished task closes the issue when the rest is merged, and abandoning the only task does not", () => {
    const issueId = store.createIssue(PLANNER, { title: "two tasks" });
    closeBy(task(issueId, "in_progress", { reviewMode: "truest" }), "merged");
    const left = task(issueId, "failed");
    taskDrop(store, PLANNER, { id: left, reason: "not needed after all" }, { projectDir: project });
    expect(store.getIssue(issueId)!.state).toBe("closed");
    expect(store.history(issueId).at(-1)).toMatchObject({ actor: LIFECYCLE });

    const lone = store.createIssue(PLANNER, { title: "one task" });
    const only = task(lone, "in_progress");
    taskDrop(store, PLANNER, { id: only, reason: "wrong approach" }, { projectDir: project });
    expect(store.getIssue(lone)!.state).toBe("open");
  });

  test("a close that throws never fails the move that triggered it", () => {
    const issueId = store.createIssue(PLANNER, { title: "one task" });
    const id = task(issueId, "in_review", { reviewMode: "truest", prUrl: PR });
    const original = store.updateIssue.bind(store);
    store.updateIssue = () => {
      throw new Error("the record refused");
    };
    try {
      expect(settleTaskByPullRequest(store, SYNCER, id, PR, "merged")).toBe(true);
    } finally {
      store.updateIssue = original;
    }
    expect(store.getTask(id)!.state).toBe("done");
    expect(store.getIssue(issueId)!.state).toBe("open");
  });
});
