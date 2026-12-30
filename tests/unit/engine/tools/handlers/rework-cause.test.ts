// task_start's cause and cause_ref (trustmybot/tmb#864): why a task is rework, for a new task and a reopen,
// and the refusal of half a cause, of a reference of the wrong kind and of one from unrelated work.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { featureStart, issueCreate, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { branches, context, expectNothingWritten, FEATURE, HUMAN, issueId, PLANNER, refusal, spec, store, useTaskProject } from "../../../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);
useTaskProject();

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const url = (number: number) => `https://github.com/o/r/pull/${number}`;
const UNKNOWN = "01KA0000000000000000000000";

function branchPullRequest(name: string, number: number): string {
  store.updateFeature(PLANNER, store.findFeature(name)!.id, { prUrl: url(number) });
  return store.mirror.pullRequestAt(url(number))!.id;
}
function taskPullRequest(task: string, number: number): string {
  store.updateTask(PLANNER, task, { reviewMode: "truest" });
  store.updateTask(PLANNER, task, { prUrl: url(number) });
  return store.mirror.pullRequestAt(url(number))!.id;
}
function failedCheck(pullRequestId: string): string {
  store.recordFailedChecks(SYNCER, pullRequestId, [{ remoteId: `CR-${pullRequestId}`, name: "build", headCommit: "abc", conclusion: "failure", endedAt: "2026-01-01T00:00:00Z", url: null }]);
  return store.listFailedChecks(pullRequestId)[0]!.id;
}
const comment = (pullRequestId: string) =>
  store.mirror.createMirrored(SYNCER, "comment", { pull_request_id: pullRequestId, kind: "comment", body: "fix it", remote: "github.com/o/r", remote_id: `C-${pullRequestId}` });
const start = (fields: Record<string, unknown> = {}) => taskStart(store, PLANNER, spec(fields), context());
const reopen = (id: string, fields: Record<string, unknown> = {}) => taskStart(store, PLANNER, { reopen: id, note: "again", ...fields }, context());

describe("a new task", () => {
  test("records each cause with the record it rests on; with none it is new work, resting on its issue", () => {
    const pr = branchPullRequest(FEATURE, 31);
    const note = store.appendComment(PLANNER, { issueId, kind: "note", body: 'The Human: "make it blue"' });
    for (const [cause, cause_ref] of [["failed_check", failedCheck(pr)], ["review_comment", comment(pr)], ["human_feedback", pr], ["human_feedback", note]]) {
      expect(store.history(start({ cause, cause_ref }).id)[0]!.data).toMatchObject({ state: "in_progress", cause, cause_ref });
    }
    expect(store.history(start().id)[0]!.data).toMatchObject({ cause: "started", cause_ref: issueId });
  });

  test("is refused, with nothing written, on half a cause, a reference of the wrong kind or one the record does not hold, and told what to pass", () => {
    const pr = branchPullRequest(FEATURE, 31);
    const [check, remark] = [failedCheck(pr), comment(pr)];
    const note = store.appendComment(PLANNER, { issueId, kind: "note", body: "words" });
    for (const [fields, code, says] of [
      [{ cause: "failed_check" }, "invalid_input", "failed_check_list gives"],
      [{ cause_ref: check }, "invalid_input", "cause_ref goes with cause"],
      [{ cause: "failed_check", cause_ref: pr }, "invalid_input", "is a pull request, which goes with cause human_feedback"],
      [{ cause: "review_comment", cause_ref: check }, "invalid_input", "is a failed check, which goes with cause failed_check"],
      [{ cause: "review_comment", cause_ref: note }, "invalid_input", "is a note on an issue, which goes with cause human_feedback"],
      [{ cause: "human_feedback", cause_ref: remark }, "invalid_input", "is a comment on a pull request, which goes with cause review_comment"],
      [{ cause: "human_feedback", cause_ref: UNKNOWN }, "not_found", "issue_get gives"],
      [{ cause: "pull_request_fix", cause_ref: pr }, "invalid_input", "one of failed_check, review_comment, human_feedback"],
    ] as const) {
      const refused = refusal(() => start(fields));
      expect([refused.code, refused.message]).toEqual([code, expect.stringContaining(says)]);
    }
    expectNothingWritten();
  });

  test("is refused on evidence of another feature branch, of a pull request tmb did not open, or of another issue", () => {
    featureStart(store, HUMAN, { name: "feat/other" }, context());
    const other = failedCheck(branchPullRequest("feat/other", 32));
    const foreign = failedCheck(store.mirror.createMirrored(SYNCER, "pull_request", { url: url(33), repo_id: store.mirror.repoId(SYNCER, "."), state: "open", remote: "github.com/o/r", remote_id: "P33" }));
    const elsewhere = store.appendComment(PLANNER, { issueId: issueCreate(store, HUMAN, { title: "Another" }).id, kind: "note", body: "words" });
    for (const [cause, cause_ref, says] of [
      ["failed_check", other, `${url(32)}, which was not opened for the feature branch ${FEATURE}`],
      ["failed_check", foreign, url(33)],
      ["human_feedback", elsewhere, "the task is on issue"],
    ] as const) {
      const refused = refusal(() => start({ feature: FEATURE, cause, cause_ref }));
      expect([refused.code, refused.message]).toEqual(["refused", expect.stringContaining(says)]);
    }
    expect(store.listTasks()).toEqual([]);
    expect(branches()).toEqual([FEATURE, "feat/other", "main"]);
  });
});

describe("a failure on a base branch or in a merge queue", () => {
  /** The failure on `dev` with these pull requests, by its record id. */
  const failure = (kind: "recordBaseFailures" | "recordQueueFailures", remoteId: string, pullRequestIds: string[]): string => {
    store.failedChecks[kind](SYNCER, { remote: "github.com/o/r", branch: "dev" }, [{ remoteId, name: "build", headCommit: "abc", conclusion: "failure", endedAt: "2026-01-01T00:00:00Z", url: null, pullRequestIds }]);
    return store.failedChecks.pageFailedChecks({ limit: 9, offset: 0 }).checks.find((check) => check.remoteId === remoteId)!.id;
  };
  const foreign = (number: number) => store.mirror.createMirrored(SYNCER, "pull_request", { url: url(number), repo_id: store.mirror.repoId(SYNCER, "."), state: "open", remote: "github.com/o/r", remote_id: `P${number}` });

  test("a base branch's is the cause of any task, as its pull requests merged; a queue's that of a task of one of them, and is refused for another, naming them", () => {
    const pr = branchPullRequest(FEATURE, 31);
    const [one, two] = [foreign(33), foreign(34)];
    for (const cause_ref of [failure("recordBaseFailures", "B1", [one]), failure("recordBaseFailures", "B2", []), failure("recordQueueFailures", "Q1", [one, pr])]) {
      expect(store.history(start({ feature: FEATURE, cause: "failed_check", cause_ref }).id)[0]!.data).toMatchObject({ cause: "failed_check", cause_ref });
    }
    const refused = refusal(() => start({ feature: FEATURE, cause: "failed_check", cause_ref: failure("recordQueueFailures", "Q2", [one, two]) }));
    expect(refused.code).toBe("refused");
    for (const number of [33, 34]) expect(refused.message).toContain(url(number));
  });
});

describe("a reopen", () => {
  test("records the exact evidence with its note, and rejects unrelated or mismatched references", () => {
    const [started, other] = [start(), start()];
    const pr = taskPullRequest(started.id, 21);
    const unrelated = taskPullRequest(other.id, 22);
    const check = failedCheck(pr);
    const events = store.history(started.id).length;
    for (const fields of [
      { cause: "failed_check", cause_ref: unrelated },
      { cause: "review_comment", cause_ref: check },
      { cause: "human_feedback", cause_ref: unrelated },
      { cause: "failed_check" },
    ]) expect(refusal(() => reopen(started.id, fields)).message).toBeTruthy();
    expect(store.history(started.id)).toHaveLength(events);
    for (const [cause, cause_ref] of [["failed_check", check], ["review_comment", comment(pr)], ["human_feedback", pr]]) {
      reopen(started.id, { cause, cause_ref });
      expect(store.history(started.id).at(-1)!.data).toMatchObject({ state: "in_progress", cause, cause_ref, note: "again" });
    }
  });

  test("still needs its note with a cause", () => {
    const started = start();
    const cause_ref = taskPullRequest(started.id, 21);
    expect(refusal(() => taskStart(store, PLANNER, { reopen: started.id, cause: "human_feedback", cause_ref }, context())).message).toContain("a reopen needs note");
  });
});
