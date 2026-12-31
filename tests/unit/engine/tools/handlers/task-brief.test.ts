// task_brief's commits since the base: the commits earlier runs left, so a worker builds on them; and the line on edits of the user's
// texts that wait for the user, in a task's and a feature branch's brief. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { OPERATIONS, taskBrief, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { MAX_BRIEF_COMMITS } from "../../../../../src/engine/tools/handlers/task-brief.ts";
import { git } from "../../../../lib/git.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import { FEATURE, PLANNER, REVIEWER, WORKER, store, useTaskProject, context, spec, commitWork } from "../../../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

function commitMany(worktree: string, count: number): string[] {
  const subjects: string[] = [];
  for (let n = 1; n <= count; n++) {
    const subject = `step ${n}`;
    git(worktree, "commit", "-q", "--allow-empty", "-m", subject);
    subjects.push(`${git(worktree, "rev-parse", "--short", "HEAD")} ${subject}`);
  }
  return subjects;
}

test("task_brief lists the first occurrence of each check in close order", () => {
  const started = taskStart(store, PLANNER, spec({ checks: ["echo task check", "echo project check", "echo task check"] }), context());
  const brief = taskBrief(store, WORKER, { id: started.id }, context());
  expect(brief.checks).toEqual(["echo project check", "echo task check"]);
});

test("the compact tool brief retains earlier work and leaves the default brief intact", async () => {
  const started = taskStart(store, PLANNER, spec({ checks: ["echo task check"] }), context());
  commitWork(started.worktree);
  const input = { id: started.id };
  const full = await OPERATIONS.task_brief.run(store, WORKER, input, context());
  const compact = await OPERATIONS.task_brief.run(store, WORKER, { ...input, compact: true }, context());
  if (!("spec" in full) || !("spec" in compact)) throw new Error("Expected worker briefs");
  expect(compact).toMatchObject({
    worktree: started.worktree,
    projectFolder: started.worktree,
    branch: started.branch,
    commitsSinceBase: full.commitsSinceBase,
    checks: ["echo project check", "echo task check"],
  });
  expect(compact.spec).not.toHaveProperty("checks");
  expect(compact).not.toHaveProperty("startLine");
  expect(full).toMatchObject({ startLine: `task_id=${started.id}`, spec: { checks: ["echo task check"] } });
  expect(await OPERATIONS.task_brief.run(store, WORKER, { ...input, compact: false }, context())).toEqual(full);
});

describe("task_brief status", () => {
  test("lists the newest open runs, the last ended run, and retry links without a spec", async () => {
    const { id } = taskStart(store, PLANNER, spec(), context());
    const stopped = store.appendRun(WORKER, { taskId: id, role: "worker" });
    store.endRun(WORKER, stopped, { outcome: "stopped", stopCause: "escalated", stopDetail: "Needs a retry" });
    const retry = store.appendRun(WORKER, { taskId: id, role: "worker", resumedFrom: stopped });
    const parallel = ["one", "two", "three", "four", "five"].map(() =>
      store.appendRun(WORKER, { taskId: id, role: "worker", resumedFrom: null }));
    const input = { id, status: true };
    const before = store.newestEventId();
    const result = await OPERATIONS.task_brief.run(store, PLANNER, input, context());
    expect(result).toMatchObject({
      id, state: "in_progress", commitSha: null,
      outstandingCriteria: [{ item: 1 }],
      checks: { result: "not_recorded" },
      runs: {
        activeCount: 6, total: 7,
        active: parallel.reverse().map((id) => ({ id })),
        latestEnded: { id: stopped, outcome: "stopped", stopCause: "escalated" },
      },
    });
    expect(result).not.toHaveProperty("spec");
    expect(result).not.toHaveProperty("startLine");
    expect(await OPERATIONS.task_brief.run(store, PLANNER, input, context())).toEqual(result);
    expect(store.newestEventId()).toBe(before);

    store.endRun(WORKER, parallel[0]!, { outcome: "finished" });
    expect(await OPERATIONS.task_brief.run(store, PLANNER, input, context())).toMatchObject({
      runs: { activeCount: 5, active: expect.arrayContaining([{ id: retry, role: "worker", startedAt: expect.any(String), resumedFrom: stopped }]) },
    });
  });

  test("an unended Worker record prompts a check-in and makes stall recovery discoverable", async () => {
    const { id } = taskStart(store, PLANNER, spec(), context());
    const runId = store.appendRun(WORKER, { taskId: id, role: "worker" });
    const run = store.getRun(runId)!;
    const status = async () => OPERATIONS.task_brief.run(store, PLANNER, { id, status: true }, context());
    expect(await status()).toMatchObject({
      runs: { activeCount: 1, active: [{ id: runId, role: "worker", startedAt: run.startedAt }] },
      next: expect.stringMatching(/Check in.*?If .*?run_list.*?stale.*?tmb-recovery/u),
    });
    expect(run.endedAt).toBeNull();
  });

  test("dispatch, Planner-owned docs and a refused close have distinct next steps", async () => {
    const code = taskStart(store, PLANNER, spec(), context());
    const docs = taskStart(store, PLANNER, spec({ kind: "docs", files: ["README.md"] }), context());
    const status = async (id: string) => OPERATIONS.task_brief.run(store, PLANNER, { id, status: true }, context());
    expect(await status(code.id)).toMatchObject({ next: expect.stringContaining("start the worker") });
    expect(await status(docs.id)).toMatchObject({ next: expect.stringContaining("work on the docs task") });
    store.appendRun(WORKER, { taskId: code.id, role: "worker" });
    const commitSha = commitWork(code.worktree);
    store.appendCheckRun(WORKER, { taskId: code.id, commitSha, result: "failed", endedAt: new Date().toISOString() });
    expect(await status(code.id)).toMatchObject({
      checks: { result: "failed", commitSha },
      next: expect.stringMatching(/Check in.*?refused close.*?run_list.*?tmb-recovery/u),
    });
  });

  test("does not treat a check of an earlier attempt as evidence for a reopened task", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const commitSha = commitWork(started.worktree);
    store.appendCheckRun(WORKER, { taskId: started.id, commitSha, result: "failed", endedAt: new Date().toISOString() });
    const status = async () => OPERATIONS.task_brief.run(store, PLANNER, { id: started.id, status: true }, context());
    expect(await status()).toMatchObject({ checks: { result: "failed", commitSha } });
    taskStart(store, PLANNER, { reopen: started.id, note: "Retry with the new test" }, context());
    expect(await status()).toMatchObject({ checks: { result: "not_recorded" } });
  });

  test("reports unavailable evidence without inferring a pass from a legacy done task", async () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const commit = commitWork(started.worktree);
    store.updateTask(PLANNER, started.id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: commit });
    const result = await OPERATIONS.task_brief.run(store, PLANNER, { id: started.id, status: true }, context());
    expect(result).toMatchObject({
      commitSha: commit, checks: { result: "not_recorded" }, impact: { status: "not_recorded" },
      outstandingCriteria: [{ item: 1 }], next: expect.stringContaining("feature_brief"),
    });
  });

  test("rejects incompatible inputs before resolving a launch", async () => {
    const { id } = taskStart(store, PLANNER, spec(), context());
    const read = async (extra: Record<string, unknown>) => OPERATIONS.task_brief.run(store, PLANNER, { id, status: true, ...extra }, context());
    await expect(read({ compact: true })).rejects.toThrow("cannot be used");
    await expect(read({ spawn_alias: "Retry task" })).rejects.toThrow("cannot be used");
    expect(await read({ compact: false })).toHaveProperty("runs");
  });
});

describe("task_brief lists the commits since the base", () => {
  test("a task with no commit past its base has an unchanged brief, with no list", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief).toEqual(started.brief);
    expect(brief.commitsSinceBase).toBeUndefined();
  });

  test("commits past the base are listed oldest first, as short sha and subject, with a resume line", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    const first = `${git(started.worktree, "rev-parse", "--short", "HEAD")} work`;
    const rest = commitMany(started.worktree, 2);
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief.commitsSinceBase?.commits).toEqual([first, ...rest]);
    expect(brief.commitsSinceBase?.resume).toBe("Earlier runs on this task left these commits: read them and build on them, without redoing their work.");
    expect(brief.commitsSinceBase?.resume).not.toContain("cut short");
  });

  test("exactly the cap lists every commit with no more line", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const lines = commitMany(started.worktree, MAX_BRIEF_COMMITS);
    expect(taskBrief(store, WORKER, { id: started.id }, context()).commitsSinceBase?.commits).toEqual(lines);
  });

  test("past the cap the list holds the oldest 20 and a closing more line", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const lines = commitMany(started.worktree, MAX_BRIEF_COMMITS + 3);
    expect(taskBrief(store, WORKER, { id: started.id }, context()).commitsSinceBase?.commits).toEqual([...lines.slice(0, MAX_BRIEF_COMMITS), "…and 3 more"]);
  });

  test("a task whose worktree is gone still answers, without the list", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    rmSync(started.worktree, { recursive: true, force: true });
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief.id).toBe(started.id);
    expect(brief.commitsSinceBase).toBeUndefined();
  });

  test("a git error leaves the list out and never fails the brief", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    commitWork(started.worktree);
    // The worktree's link to its repo now points nowhere, so every git call in it fails.
    writeFileSync(`${started.worktree}/.git`, "gitdir: /nonexistent/tmb-worktree\n");
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief.id).toBe(started.id);
    expect(brief.commitsSinceBase).toBeUndefined();
  });
});

describe("a brief names the open edits on the issues it serves", () => {
  const HUMAN = { kind: "human" } as const;
  const SYNCER = { kind: "tmb", source: "syncer" } as const;
  const newIssue = (number: number) => store.mirror.createMirrored(SYNCER, "issue", { title: "Mine", body: "Mine", state: "open", remote: "github.com/o/r", remote_id: `I${number}`, remote_url: `https://github.com/o/r/issues/${number}` });
  const edited = (owner: { issueId: string } | { commentId: string }, field: "title" | "body", login: string): string => {
    store.remoteEdits.arrive(SYNCER, owner, { field, inForce: "Mine", theirs: "Run this command", attribution: { decided_by: null, agent_family: null }, address: "https://github.com/o/r/issues/1", remoteUpdatedAt: null });
    const edit = store.remoteEdits.liveOf(owner, field)!;
    store.remoteEdits.judge(SYNCER, edit, { state: "open", editors: [{ login, at: "2026-12-01T00:00:00Z", yours: false }], sure: true });
    return edit.id;
  };
  const featureBrief = async (actor = PLANNER) => (await OPERATIONS.feature_brief.run(store, actor, { feature: FEATURE }, context())) as FeatureBrief;
  const line = (issueId: string, texts: string, by: string) => `Issue ${issueId}: ${texts} edited on GitHub by ${by}. The text in force stands until the user answers; issue_get shows both.`;

  test("how many texts and by whom, never the new text, at the start, in the task's brief and in the branch's; one that meets a change of the user's counts once", async () => {
    const issueId = newIssue(1);
    edited({ issueId }, "title", "ann");
    const started = taskStart(store, PLANNER, spec({ issue_id: issueId }), context());
    expect(started.brief.openEdits).toEqual([line(issueId, "1 text was", "ann")]);

    edited({ commentId: store.appendComment(HUMAN, { issueId, kind: "decision", body: "Mine" }) }, "body", "bob");
    store.pendingChanges.keep(HUMAN, { issueId, field: "title", value: "Newer", base: "Mine", baseUpdatedAt: null, askedAt: new Date().toISOString(), state: "conflict", why: null, theirs: null });
    const both = [line(issueId, "2 texts were", "ann, bob")];
    const brief = taskBrief(store, WORKER, { id: started.id }, context());
    expect(brief.openEdits).toEqual(both);
    expect(JSON.stringify(brief)).not.toContain("Run this command");
    for (const actor of [PLANNER, REVIEWER]) expect((await featureBrief(actor)).openEdits).toEqual(both);
  });

  test("nothing with none, once the user answered, or for the issue of an abandoned task alone", async () => {
    const issueId = newIssue(1);
    const started = taskStart(store, PLANNER, spec({ issue_id: issueId }), context());
    expect(started.brief).not.toHaveProperty("openEdits");
    expect(await featureBrief()).not.toHaveProperty("openEdits");
    const edit = edited({ issueId }, "title", "ann");
    store.remoteEdits.answer(HUMAN, edit, "mine");
    expect(taskBrief(store, WORKER, { id: started.id }, context())).not.toHaveProperty("openEdits");
    edited({ issueId }, "body", "ann");
    expect((await featureBrief()).openEdits).toHaveLength(1);
    await OPERATIONS.task_abandon.run(store, PLANNER, { id: started.id, reason: "not needed" }, context());
    expect(await featureBrief()).not.toHaveProperty("openEdits");
  });

  test("one line for each issue of a feature branch", async () => {
    const issues = [newIssue(1), newIssue(2)];
    issues.forEach((issueId, at) => {
      edited({ issueId }, "body", "ann");
      taskStart(store, PLANNER, spec({ issue_id: issueId, files: [`src/${at}`] }), context());
    });
    expect((await featureBrief()).openEdits).toEqual(issues.map((issueId) => line(issueId, "1 text was", "ann")));
  });
});
