// An issue closes itself once its work is on the base branch (trustmybot/tmb#438): it has a task,
// none is open, in review, ready or failed, and every closed task's work is merged. Abandoned tasks
// are ignored; an issue with no task, or only abandoned ones, stays open, and so does one whose
// body lists no required outcome or an unmet one.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { settleFeatureByPullRequest, settleTaskByPullRequest } from "../../../../../src/engine/index.ts";
import type { RemoteIssueEdit, RemoteIssueTarget, RemoteIssueWriter } from "../../../../../src/engine/index.ts";
import { closeIssuesIfDone, issueWorkDone, lifecycleActor } from "../../../../../src/engine/tools/handlers/issue-close.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { taskDrop } from "../../../../../src/engine/tools/handlers/tasks.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
const PR = "https://github.com/o/r/pull/9";
let project: string;
let store: Store;

/** A body whose required outcomes are settled, so merged work closes its issue. */
const SETTLED = "## Required outcomes\n- [x] it works";

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-close-"));
  const opened = openCopiedProjectStore(project);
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
    const done = store.createIssue(PLANNER, { title: "done", body: SETTLED });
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

  describe("an issue with a required-outcomes section", () => {
    function merged(body: string): string {
      const id = store.createIssue(PLANNER, { title: "outcomes", body });
      closeBy(task(id, "in_progress", { reviewMode: "truest" }), "merged");
      return id;
    }

    test("an unmet outcome keeps it open, and the line says how many are unmet", async () => {
      const one = merged("## Required outcomes\n- [ ] the export works\n- [x] the import works");
      const two = merged("## Required outcomes\n- [ ] a\n- [ ] b");
      const lines = await closeIssuesIfDone(store, LIFECYCLE, [one, two]);
      expect(store.getIssue(one)!.state).toBe("open");
      expect(store.getIssue(two)!.state).toBe("open");
      expect(lines).toEqual([
        `issue ${one}: its work is merged but 1 required outcome is unmet, so it stays open`,
        `issue ${two}: its work is merged but 2 required outcomes are unmet, so it stays open`,
      ]);
    });

    test("all met, or unmet but struck out, closes it", async () => {
      const met = merged("## Required outcomes\n- [x] a\n- [X] b");
      const struck = merged("## Required outcomes\n- [x] a\n- [ ] ~~b~~");
      const lines = await closeIssuesIfDone(store, LIFECYCLE, [met, struck]);
      for (const id of [met, struck]) expect(store.getIssue(id)!.state).toBe("closed");
      expect(lines).toEqual([met, struck].map((id) => `issue ${id}: its work is all on the base branch, so it is closed`));
    });

    test("no section, or a section with no item, keeps it open, local or mirrored, with a note", async () => {
      const none = merged("No section here.\n- [ ] not an outcome");
      const empty = merged("## Required outcomes\n\nNone yet.");
      const mirrored = store.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body: "", state: "open", remote: "github.com/o/r", remote_id: "I5", remote_url: "https://github.com/o/r/issues/5", remote_updated_at: "2026-01-01T00:00:00Z" });
      closeBy(task(mirrored, "in_progress", { reviewMode: "truest" }), "merged");
      let remoteCalls = 0;
      const writer: RemoteIssueWriter = async () => {
        remoteCalls += 1;
        throw new Error("the remote must not be written");
      };
      const ids = [none, empty, mirrored];
      const lines = await closeIssuesIfDone(store, LIFECYCLE, ids, writer);
      expect(remoteCalls).toBe(0);
      expect(lines).toEqual(ids.map((id) => `issue ${id}: its work is merged but it lists no required outcomes, so it stays open`));
      ids.forEach((id, i) => {
        expect(store.getIssue(id)!.state).toBe("open");
        expect(store.listComments(id).map((comment) => comment.body)).toEqual([lines[i]!]);
      });
    });

    test("issue_update closes it when the edit settles the last outcome, and not on one that settles nothing", async () => {
      const edit = async (id: string, input: Record<string, unknown>) => OPERATIONS.issue_update.run(store, PLANNER, { id, ...input }, { projectDir: project });
      const unmet = merged("## Required outcomes\n- [ ] a");
      const unlisted = merged("");
      const byHand = merged("## Required outcomes\n- [ ] a");
      const unmerged = store.createIssue(PLANNER, { title: "unmerged", body: "## Required outcomes\n- [ ] a" });
      task(unmerged, "in_progress");

      await edit(unmet, { body: "## Required outcomes\n- [ ] a\n- [x] b" });
      expect(store.getIssue(unmet)!.state).toBe("open");
      for (const id of [unmet, unlisted, unmerged]) await edit(id, { body: SETTLED });
      expect(store.getIssue(unmet)!.state).toBe("closed");
      expect(store.getIssue(unlisted)!.state).toBe("closed");
      expect(store.history(unlisted).at(-1)).toMatchObject({ actor: LIFECYCLE, data: { state: "closed" } });
      expect(store.getIssue(unmerged)!.state).toBe("open");

      await edit(unmet, { state: "open" });
      await edit(unmet, { body: `${SETTLED}\n\nA note.` });
      expect(store.getIssue(unmet)!.state).toBe("open");

      await edit(byHand, { body: SETTLED, state: "open" });
      expect(store.getIssue(byHand)!.state).toBe("open");
    });

    test("the Human's settling edit of a mirrored issue closes it on the remote", async () => {
      const id = store.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body: "## Required outcomes\n- [ ] a", state: "open", remote: "github.com/o/r", remote_id: "I6", remote_url: "https://github.com/o/r/issues/6", remote_updated_at: "2026-01-01T00:00:00Z" });
      closeBy(task(id, "in_progress", { reviewMode: "truest" }), "merged");
      const asked: RemoteIssueEdit[] = [];
      const writer: RemoteIssueWriter = async (_target, edit) => {
        asked.push(edit);
        return { ok: true, issue: { title: "mirrored", body: SETTLED, state: edit.state ?? "open", stateReason: null, status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: `2026-02-0${asked.length}T00:00:00Z` } };
      };
      await OPERATIONS.issue_update.run(store, { kind: "human" }, { id, body: SETTLED }, { projectDir: project, remoteIssues: writer });
      expect(asked).toEqual([{ body: SETTLED }, { state: "closed" }]);
      expect(store.getIssue(id)!.state).toBe("closed");
    });

    test("an unticked item in a second section keeps it open, on the local and the mirrored path", async () => {
      const body = "## Required outcomes\n- [x] the import works\n\n## Notes\n\n## Required outcomes\n- [ ] the export works";
      const local = merged(body);
      const remoteId = store.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body, state: "open", remote: "github.com/o/r", remote_id: "I3", remote_url: "https://github.com/o/r/issues/3", remote_updated_at: "2026-01-01T00:00:00Z" });
      closeBy(task(remoteId, "in_progress", { reviewMode: "truest" }), "merged");
      let remoteCalls = 0;
      const writer: RemoteIssueWriter = async () => {
        remoteCalls += 1;
        throw new Error("the remote must not be written");
      };
      const lines = await closeIssuesIfDone(store, LIFECYCLE, [local, remoteId], writer);
      expect(remoteCalls).toBe(0);
      expect(store.getIssue(local)!.state).toBe("open");
      expect(store.getIssue(remoteId)!.state).toBe("open");
      expect(lines).toEqual([local, remoteId].map((id) => `issue ${id}: its work is merged but 1 required outcome is unmet, so it stays open`));
    });

    test("a mirrored issue with an unmet outcome is not closed on the remote", async () => {
      const id = store.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body: "## Required outcomes\n- [ ] still to do", state: "open", remote: "github.com/o/r", remote_id: "I2", remote_url: "https://github.com/o/r/issues/2", remote_updated_at: "2026-01-01T00:00:00Z" });
      closeBy(task(id, "in_progress", { reviewMode: "truest" }), "merged");
      let remoteCalls = 0;
      const writer: RemoteIssueWriter = async () => {
        remoteCalls += 1;
        throw new Error("the remote must not be written");
      };
      const lines = await closeIssuesIfDone(store, LIFECYCLE, [id], writer);
      expect(remoteCalls).toBe(0);
      expect(store.getIssue(id)!.state).toBe("open");
      expect(lines).toEqual([`issue ${id}: its work is merged but 1 required outcome is unmet, so it stays open`]);
    });
  });

  describe("a mirrored issue", () => {
    function mirrored(): string {
      const id = store.mirror.createMirrored(SYNCER, "issue", { title: "mirrored", body: SETTLED, state: "open", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", remote_updated_at: "2026-01-01T00:00:00Z" });
      closeBy(task(id, "in_progress", { reviewMode: "truest" }), "merged");
      return id;
    }

    test("closes on the remote first, then in the record as the remote holds it", async () => {
      const id = mirrored();
      const asked: [RemoteIssueTarget, RemoteIssueEdit][] = [];
      const writer: RemoteIssueWriter = async (target, edit) => {
        asked.push([target, edit]);
        return { ok: true, issue: { title: "mirrored", body: "", state: "closed", stateReason: "completed", status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-02-01T00:00:00Z" } };
      };
      const pending = closeIssuesIfDone(store, LIFECYCLE, [id], writer);
      expect(store.getIssue(id)!.state).toBe("open");
      await pending;
      expect(asked).toEqual([[{ remote: "github.com/o/r", url: "https://github.com/o/r/issues/1", remoteUpdatedAt: "2026-01-01T00:00:00Z" }, { state: "closed" }]]);
      expect(store.getIssue(id)!.state).toBe("closed");
      expect(store.history(id).at(-1)).toMatchObject({ actor: LIFECYCLE, data: { state: "closed" } });
    });

    test("one whose update time is missing is read first, and no close is sent where that read fails, which is recorded", async () => {
      const id = store.mirror.createMirrored(SYNCER, "issue", { title: "missing time", body: SETTLED, state: "open", remote: "github.com/o/r", remote_id: "I4", remote_url: "https://github.com/o/r/issues/4", remote_updated_at: null });
      closeBy(task(id, "in_progress", { reviewMode: "truest" }), "merged");
      const asked: RemoteIssueEdit[] = [];
      const writer: RemoteIssueWriter = async (_target, edit) => {
        asked.push(edit);
        return { ok: false, why: "unexpected" };
      };
      const lines = await closeIssuesIfDone(store, LIFECYCLE, [id], writer);
      expect(asked).toEqual([{}]);
      expect(lines[0]).toContain("could not read it on github.com/o/r: unexpected");
      expect(store.listComments(id).map((comment) => comment.body)).toContain(lines[0]!);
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
      expect(store.listComments(id).map((comment) => comment.body).join("\n")).toContain("network down");
    });

    test("a close a poll recorded while the write was out gets no second close event", async () => {
      const id = mirrored();
      const writer: RemoteIssueWriter = async () => {
        store.mirror.updateMirrored(SYNCER, "issue", id, { state: "closed", state_reason: "completed", remote_updated_at: "2026-02-01T00:00:00Z" });
        return { ok: true, issue: { title: "mirrored", body: "", state: "closed", stateReason: "completed", status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-02-01T00:00:00Z" } };
      };
      await closeIssuesIfDone(store, LIFECYCLE, [id], writer);
      const closes = store.history(id).filter((event) => (event.data as { state?: string }).state === "closed");
      expect(closes).toHaveLength(1);
      expect(closes[0]!.actor).toEqual(SYNCER);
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
    const issueId = store.createIssue(PLANNER, { title: "one task", body: SETTLED });
    const id = task(issueId, "in_review", { reviewMode: "truest", prUrl: PR });
    expect(settleTaskByPullRequest(store, SYNCER, id, PR, "merged")).toBe(true);
    expect(store.getIssue(issueId)!.state).toBe("closed");
    expect(store.history(issueId).at(-1)).toMatchObject({ actor: SYNCER, data: { state: "closed" } });
  });

  test("a feature branch moving to merged closes the issues its folded tasks serve", () => {
    const featureId = feature("pr_open");
    const issueId = store.createIssue(PLANNER, { title: "agile", body: SETTLED });
    closeBy(task(issueId, "in_progress", { featureId }), "folded");
    expect(settleFeatureByPullRequest(store, SYNCER, featureId, PR, "merged")).toBe("merged");
    expect(store.getIssue(issueId)!.state).toBe("closed");
  });

  test("abandoning the last unfinished task closes the issue when the rest is merged, and abandoning the only task does not", () => {
    const issueId = store.createIssue(PLANNER, { title: "two tasks", body: SETTLED });
    closeBy(task(issueId, "in_progress", { reviewMode: "truest" }), "merged");
    const left = task(issueId, "failed");
    taskDrop(store, PLANNER, { id: left, reason: "not needed after all" }, { projectDir: project });
    expect(store.getIssue(issueId)!.state).toBe("closed");
    expect(store.history(issueId).at(-1)).toMatchObject({ actor: LIFECYCLE });

    const lone = store.createIssue(PLANNER, { title: "one task", body: SETTLED });
    const only = task(lone, "in_progress");
    taskDrop(store, PLANNER, { id: only, reason: "wrong approach" }, { projectDir: project });
    expect(store.getIssue(lone)!.state).toBe("open");
  });

  test("a close that throws never fails the move that triggered it", () => {
    const issueId = store.createIssue(PLANNER, { title: "one task", body: SETTLED });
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
