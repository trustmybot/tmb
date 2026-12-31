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
