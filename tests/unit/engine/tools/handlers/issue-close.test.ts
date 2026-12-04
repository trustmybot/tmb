// Closing an issue in tmb while a task on it is still under way (trustmybot/tmb#438): issue_update
// refuses the close, names the tasks and writes nothing; once each task is done or abandoned the
// close goes through.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, history, issueCreate, issueGet, issueUpdate } from "../../../../../src/engine/tools/handlers/index.ts";
import type { RemoteIssueWriter } from "../../../../../src/engine/tools/handlers/common.ts";
import { closeIssuesIfDone, issueWorkDone } from "../../../../../src/engine/tools/handlers/issue-close.ts";
import { openProjectStore } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;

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

async function refused(call: Promise<unknown>): Promise<HandlerError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

const update = (input: Record<string, unknown>, remoteIssues?: RemoteIssueWriter) => issueUpdate(store, HUMAN, input, { projectDir: project, remoteIssues });
const task = (issueId: string, state: string) => store.appendTask(PLANNER, { issueId, title: `a task ${state}`, state });

describe("closing an issue with tasks under way", () => {
  for (const state of ["in_progress", "in_review", "approved", "failed"]) {
    test(`a task ${state} refuses the close, names the task and the way out, and writes nothing`, async () => {
      const issue = issueCreate(store, HUMAN, { title: "x" });
      const id = task(issue.id, state);
      const before = history(store, HUMAN, { id: issue.id }).length;
      const error = await refused(update({ id: issue.id, state: "closed", title: "renamed" }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain(`${id} ${state}`);
      expect(error.message).toContain("abandon them with task_abandon or finish them first");
      expect(issueGet(store, HUMAN, { id: issue.id }).issue).toMatchObject({ state: "open", title: "x" });
      expect(history(store, HUMAN, { id: issue.id })).toHaveLength(before);
    });
  }

  test("the refusal names every busy task and leaves out done, abandoned and other issues' tasks", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    const other = issueCreate(store, HUMAN, { title: "y" });
    const open = task(issue.id, "in_progress");
    const review = task(issue.id, "in_review");
    const closed = task(issue.id, "done");
    const dropped = task(issue.id, "abandoned");
    const elsewhere = task(other.id, "in_progress");
    const { message } = await refused(update({ id: issue.id, state: "closed" }));
    expect(message).toContain(`${open} in_progress`);
    expect(message).toContain(`${review} in_review`);
    for (const id of [closed, dropped, elsewhere]) expect(message).not.toContain(id);
  });

  test("a mirrored issue's close is refused before the remote is written", async () => {
    const id = store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    task(id, "in_progress");
    let remoteCalls = 0;
    const writer: RemoteIssueWriter = async () => {
      remoteCalls += 1;
      throw new Error("the remote must not be written");
    };
    expect((await refused(update({ id, state: "closed" }, writer))).code).toBe("refused");
    expect(remoteCalls).toBe(0);
    expect(issueGet(store, HUMAN, { id }).issue.state).toBe("open");
  });

  test("the close goes through once every task on the issue is done or abandoned", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    const review = task(issue.id, "in_review");
    const open = task(issue.id, "in_progress");
    await refused(update({ id: issue.id, state: "closed" }));
    store.updateTask(PLANNER, review, { state: "done", move: { cause: "merged", causeRef: null } });
    store.updateTask(PLANNER, open, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
    expect((await update({ id: issue.id, state: "closed" })).changed).toEqual(["state"]);
    expect(issueGet(store, HUMAN, { id: issue.id }).issue.state).toBe("closed");
  });

  test("an issue with no task closes, and a change that keeps it open is not refused by its tasks", async () => {
    const plain = issueCreate(store, HUMAN, { title: "x" });
    expect((await update({ id: plain.id, state: "closed" })).changed).toEqual(["state"]);
    const busy = issueCreate(store, HUMAN, { title: "y" });
    task(busy.id, "in_progress");
    expect((await update({ id: busy.id, title: "renamed" })).changed).toEqual(["title"]);
  });
});

describe("an issue closing itself", () => {
  test("an issue whose only task went done with cause base_holds_change closes itself, as tmb", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    const id = store.appendTask(PLANNER, { issueId: issue.id, title: "a twin of a change on the base", state: "in_review" });
    store.updateTask(PLANNER, id, { reviewMode: "truest" });
    store.updateTask(PLANNER, id, { state: "done", move: { cause: "base_holds_change", causeRef: "0".repeat(40) } });
    expect(issueWorkDone(store, issue.id)).toBe(true);

    await closeIssuesIfDone(store, LIFECYCLE, [issue.id]);

    expect(issueGet(store, HUMAN, { id: issue.id }).issue.state).toBe("closed");
    expect(store.history(issue.id).at(-1)).toMatchObject({ actor: LIFECYCLE, data: { state: "closed" } });
  });

  test("a task done by its own close, with no merge, still leaves the issue open", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    const id = store.appendTask(PLANNER, { issueId: issue.id, title: "folded", state: "in_progress" });
    store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null } });
    expect(issueWorkDone(store, issue.id)).toBe(false);
    await closeIssuesIfDone(store, LIFECYCLE, [issue.id]);
    expect(issueGet(store, HUMAN, { id: issue.id }).issue.state).toBe("open");
  });
});
