// Reopening a task (trustmybot/tmb#458, trustmybot/tmb#438): task_start with reopen and a note moves a task in
// review or failed back to open on its branch, or keeps an open one open, records why, amends its spec from the
// fields given and adds its worktree again when it is gone. Runs against a real git repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { taskBrief, taskClose, taskDrop, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import { commitWork, context, HUMAN, PLANNER, project, refusal, spec, store, useTaskProject } from "./tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const reopen = (id: string, fields: Record<string, unknown> = {}) => taskStart(store, PLANNER, { reopen: id, note: "the check failed on its pull request", ...fields }, context());

/** The data of the task's newest event: where a move keeps its cause, cause_ref and note. */
function newestMove(id: string): Record<string, unknown> {
  return store.history(id).at(-1)!.data;
}

/** Moves a task to `state` in the record, as a truest close or a worker's failed mark would. */
function moveTo(id: string, state: "in_review" | "failed"): void {
  const move = state === "in_review" ? { cause: "checks_passed" as const, causeRef: null } : { cause: "spec_contradictory" as const, causeRef: null, note: "SC1 and SC2 disagree" };
  store.updateTask(PLANNER, id, { state, move });
}

describe("task_start with reopen: the move", () => {
  for (const state of ["in_review", "failed"] as const) {
    test(`moves a task ${state} to open with cause reopened, its note and its own id, and answers with its brief`, () => {
      const started = taskStart(store, PLANNER, spec(), context());
      moveTo(started.id, state);

      const reopened = reopen(started.id);

      expect(store.getTask(started.id)!.state).toBe("in_progress");
      expect(newestMove(started.id)).toMatchObject({ state: "in_progress", cause: "reopened", cause_ref: started.id, note: "the check failed on its pull request" });
      expect(reopened).toMatchObject({ id: started.id, branch: started.branch, worktree: started.worktree, sharedFiles: [] });
      expect(reopened.brief.startLine).toBe(`task_id=${started.id}`);
      expect(reopened.brief.state).toBe("in_progress");
    });
  }

  test("keeps an open task open and still records the reopen with its note", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const events = store.history(started.id).length;

    reopen(started.id, { note: "the design drifted" });

    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(store.history(started.id)).toHaveLength(events + 1);
    expect(newestMove(started.id)).toMatchObject({ state: "in_progress", cause: "reopened", cause_ref: started.id, note: "the design drifted" });
  });

  /** Makes the task truest with its pull request at `url`, whose record row then moves to `state`; returns that row's id. */
  function truestWithPullRequest(id: string, url: string, state: "open" | "merged" | "closed"): string {
    store.updateTask(PLANNER, id, { reviewMode: "truest" });
    store.updateTask(PLANNER, id, { prUrl: url });
    const row = store.mirror.pullRequestAt(url)!;
    if (state !== "open") {
      // The syncer adopts the row tmb made when task_pr opened it, then records the end.
      const syncer = { kind: "tmb", source: "syncer", remote: "the-merger" } as const;
      store.mirror.updateMirrored(syncer, "pull_request", row.id, { remote: store.mirror.remoteOf(syncer, "https://github.com/o/r"), remote_id: "7", state });
    }
    return row.id;
  }

  test("a truest task in review with no explicit cause rests on the task", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    moveTo(started.id, "in_review");
    truestWithPullRequest(started.id, "https://github.com/o/r/pull/7", "open");

    reopen(started.id);

    expect(store.getTask(started.id)!.state).toBe("in_progress");
    expect(newestMove(started.id)).toMatchObject({ state: "in_progress", cause: "reopened", cause_ref: started.id, note: "the check failed on its pull request" });
  });

  test("a pull_request_fix reopen still needs its note, and the record refuses that move without one", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    moveTo(started.id, "in_review");
    const row = truestWithPullRequest(started.id, "https://github.com/o/r/pull/7", "open");

    expect(refusal(() => taskStart(store, PLANNER, { reopen: started.id }, context())).message).toContain("a reopen needs note");
    expect(() => store.updateTask(PLANNER, started.id, { state: "in_progress", move: { cause: "pull_request_fix", causeRef: row } })).toThrow("must carry a note");
    expect(store.getTask(started.id)!.state).toBe("in_review");
  });

  for (const [what, state, pullRequest] of [
    ["in review whose pull request merged", "in_review", "merged"],
    ["in review whose pull request closed", "in_review", "closed"],
    ["failed with an open pull request", "failed", "open"],
  ] as const) {
    test(`a truest task ${what} moves with cause reopened, resting on the task`, () => {
      const started = taskStart(store, PLANNER, spec(), context());
      moveTo(started.id, state);
      truestWithPullRequest(started.id, "https://github.com/o/r/pull/7", pullRequest);

      reopen(started.id);

      expect(newestMove(started.id)).toMatchObject({ state: "in_progress", cause: "reopened", cause_ref: started.id });
    });
  }

  test("an agile task in review with a pull request, and a truest one with none, move with cause reopened", () => {
    const agile = taskStart(store, PLANNER, spec(), context());
    moveTo(agile.id, "in_review");
    store.updateTask(PLANNER, agile.id, { prUrl: "https://github.com/o/r/pull/8" });
    reopen(agile.id);
    expect(newestMove(agile.id)).toMatchObject({ cause: "reopened", cause_ref: agile.id });

    const bare = taskStart(store, PLANNER, spec({ files: ["src/b"] }), context());
    moveTo(bare.id, "in_review");
    store.updateTask(PLANNER, bare.id, { reviewMode: "truest" });
    reopen(bare.id);
    expect(newestMove(bare.id)).toMatchObject({ cause: "reopened", cause_ref: bare.id });
  });

  test("refuses a closed task and a dropped task, naming the state", async () => {
    const closed = taskStart(store, PLANNER, spec(), context());
    commitWork(closed.worktree);
    await taskClose(store, PLANNER, { id: closed.id, reason: "recovery in a test" }, context());
    const dropped = taskStart(store, PLANNER, spec({ files: ["src/b"] }), context());
    taskDrop(store, PLANNER, { id: dropped.id, reason: "wrong approach" }, context());

    const closedRefusal = refusal(() => reopen(closed.id));
    expect(closedRefusal.code).toBe("refused");
    expect(closedRefusal.message).toContain(`task ${closed.id} is done`);
    expect(refusal(() => reopen(dropped.id)).message).toContain(`task ${dropped.id} is abandoned`);
    expect(store.getTask(closed.id)!.state).toBe("done");
    expect(store.getTask(dropped.id)!.state).toBe("abandoned");
  });

  test("refuses a reopen with no note or a blank one, and records nothing", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    moveTo(started.id, "failed");
    const events = store.history(started.id).length;

    expect(refusal(() => taskStart(store, PLANNER, { reopen: started.id }, context())).message).toContain("a reopen needs note");
    expect(refusal(() => taskStart(store, PLANNER, { reopen: started.id, note: "   " }, context())).message).toContain("note");
    expect(store.getTask(started.id)!.state).toBe("failed");
    expect(store.history(started.id)).toHaveLength(events);
  });

  test("refuses a reopen while the project is frozen, naming the freeze, and records nothing; after unfreeze it goes through", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    moveTo(started.id, "failed");
    const events = store.history(started.id).length;
    const freezeId = store.recordFreeze(HUMAN, { reason: "the release is out" });

    const error = refusal(() => reopen(started.id));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("task_start is refused and nothing was done");
    expect(error.message).toContain(`(${freezeId}), because: the release is out`);
    expect(store.getTask(started.id)!.state).toBe("failed");
    expect(store.history(started.id)).toHaveLength(events);

    store.liftFreeze(HUMAN, freezeId, new Date().toISOString());
    reopen(started.id);
    expect(store.getTask(started.id)!.state).toBe("in_progress");
  });

  test("refuses the fields the task keeps as its own, a note without reopen, and a task not in the record", () => {
    const started = taskStart(store, PLANNER, spec(), context());

    const own = refusal(() => reopen(started.id, { issue_id: started.brief.issueId, kind: "docs" }));
    expect(own.code).toBe("invalid_input");
    expect(own.message).toContain("issue_id, kind");
    const doc = refusal(() => reopen(started.id, { doc: "01KA0000000000000000000000" }));
    expect(doc.code).toBe("invalid_input");
    expect(doc.message).toContain("own doc");
    expect(refusal(() => taskStart(store, PLANNER, spec({ note: "why" }), context())).message).toContain("pass it with reopen");
    expect(refusal(() => reopen("01KA0000000000000000000000")).code).toBe("not_found");
  });

  test("a new task without reopen still needs its issue, kind, intent, files and criteria", () => {
    expect(refusal(() => taskStart(store, PLANNER, { intent: "x" }, context())).message).toContain("task_start needs issue_id, kind, files, criteria");
  });
});

describe("task_start with reopen: the spec", () => {
  test("fields given replace the old ones in the brief, fields not given are kept, and the old values stay in the events", () => {
    const started = taskStart(store, PLANNER, spec({ checks: ["echo old check"] }), context());
    moveTo(started.id, "failed");

    reopen(started.id, { criteria: ["SC1: it works", "SC2: it says why"], files: ["src/a", "./src/c"] });

    const brief = taskBrief(store, PLANNER, { id: started.id }, context());
    expect(brief.spec).toEqual({ intent: "Add the feature\n\nIn detail.", files: ["src/a", "src/c"], checks: ["echo old check"], criteria: ["SC1: it works", "SC2: it says why"] });
    expect(brief.title).toBe("Add the feature");
    const created = store.history(started.id)[0]!.data;
    expect(JSON.parse(created.spec as string)).toMatchObject({ criteria: ["SC1: it works"], files: ["src/a"] });
  });

  test("a new intent gives the task its new title, and the search finds the new spec", () => {
    const started = taskStart(store, PLANNER, spec(), context());

    reopen(started.id, { intent: "Rename the widget\n\nSo it reads plainly.", checks: [" echo new "] });

    const brief = taskBrief(store, PLANNER, { id: started.id }, context());
    expect(brief.title).toBe("Rename the widget");
    expect(brief.spec.checks).toEqual(["echo new"]);
    expect(brief.spec.criteria).toEqual(["SC1: it works"]);
    expect(store.search("widget").some((hit) => hit.id === started.id)).toBe(true);
  });

  test("a reopen with no spec field leaves the spec and title as they were", () => {
    const started = taskStart(store, PLANNER, spec(), context());

    reopen(started.id);

    expect(newestMove(started.id)).not.toHaveProperty("spec");
    expect(taskBrief(store, PLANNER, { id: started.id }, context()).spec).toEqual(started.brief.spec);
  });
});

describe("task_start with reopen: the worktree", () => {
  test("adds a missing worktree again at its recorded path from the task's branch, with the branch's commits", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    const work = commitWork(started.worktree);
    moveTo(started.id, "in_review");
    rmSync(started.worktree, { recursive: true, force: true });

    const reopened = reopen(started.id);

    expect(reopened.worktree).toBe(started.worktree);
    expect(existsSync(started.worktree)).toBe(true);
    expect(git(started.worktree, "rev-parse", "HEAD")).toBe(work);
    expect(git(started.worktree, "symbolic-ref", "--short", "HEAD")).toBe(started.branch);
    expect(store.getTask(started.id)!.state).toBe("in_progress");
  });

  test("is refused naming the branch when the branch is gone too, and leaves the task as it was", () => {
    const started = taskStart(store, PLANNER, spec(), context());
    moveTo(started.id, "failed");
    git(project, "worktree", "remove", "--force", started.worktree);
    git(project, "branch", "-D", started.branch);

    const refused = refusal(() => reopen(started.id));

    expect(refused.code).toBe("refused");
    expect(refused.message).toContain(`its branch ${started.branch} are both gone`);
    expect(store.getTask(started.id)!.state).toBe("failed");
    expect(existsSync(started.worktree)).toBe(false);
  });
});

test("explicit rework records the exact evidence and rejects unrelated or mismatched references", () => {
  const started = taskStart(store, PLANNER, spec(), context());
  const pr = truestWithPullRequestForEvidence(started.id, "https://github.com/o/r/pull/21");
  const other = taskStart(store, PLANNER, spec(), context());
  const unrelated = truestWithPullRequestForEvidence(other.id, "https://github.com/o/r/pull/22");
  const syncer = { kind: "tmb", source: "syncer" } as const;
  const check = store.ingestFailedPullRequestCheck(syncer, { pullRequestId: pr, remoteRunId: "123", attempt: 1, headCommit: "abc", name: "build", conclusion: "failure", endedAt: "2026-01-01", url: "https://example.com/check" });
  const comment = store.mirror.createMirrored(syncer, "comment", { pull_request_id: pr, kind: "comment", body: "fix it", remote: "github.com/o/r", remote_id: "C1" });
  for (const fields of [
    { cause: "failed_check", cause_ref: unrelated },
    { cause: "review_comment", cause_ref: check },
    { cause: "human_feedback", cause_ref: unrelated },
    { cause: "failed_check" },
  ]) {
    const count = store.history(started.id).length;
    expect(refusal(() => reopen(started.id, fields)).message).toBeTruthy();
    expect(store.history(started.id)).toHaveLength(count);
  }
  for (const [cause, ref] of [["failed_check", check], ["review_comment", comment], ["human_feedback", pr]]) {
    reopen(started.id, { cause, cause_ref: ref });
    expect(newestMove(started.id)).toMatchObject({ cause, cause_ref: ref, note: "the check failed on its pull request" });
  }
});

function truestWithPullRequestForEvidence(id: string, url: string): string {
  store.updateTask(PLANNER, id, { reviewMode: "truest" });
  store.updateTask(PLANNER, id, { prUrl: url });
  return store.mirror.pullRequestAt(url)!.id;
}
