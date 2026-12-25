// An issue's status: issue_update sets it (a local issue in the record, a mirrored one through the
// remote writer), issue_list filters by it, and tmb moves it as tasks move (moveIssues), forward only.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCreate, issueGet, issueList, issueUpdate, HandlerError } from "../../../../../src/engine/tools/handlers/index.ts";
import type { RemoteIssueEdit, RemoteIssueState, RemoteIssueWriter } from "../../../../../src/engine/tools/handlers/common.ts";
import { moveIssues } from "../../../../../src/engine/tools/handlers/issue-status.ts";
import { CATEGORY_OF_STATUS } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { asyncRefusal } from "../../../../lib/refusal.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-status-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const refused = (call: Promise<unknown>): Promise<HandlerError> => asyncRefusal(() => call);

const update = (input: Record<string, unknown>, remoteIssues?: RemoteIssueWriter) => issueUpdate(store, HUMAN, input, { projectDir: project, remoteIssues });
const statusOf = (id: string) => issueGet(store, HUMAN, { id }).issue.status;
let remoteCount = 0;
const mirrored = (status: string | null = "backlog", state = "open"): string => {
  remoteCount += 1;
  return store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", state, status, remote: "github.com/o/r", remote_id: `I${remoteCount}`, remote_url: `https://github.com/o/r/issues/${remoteCount}` });
};
const task = (issueId: string, state: string) => store.appendTask(PLANNER, { issueId, title: `a task ${state}`, state });

/** What the remote holds after it took `edit` on an issue showing `held`; the writer records each edit it was sent. */
function remote(held: { state?: "open" | "closed"; status: string | null }, takes = true): { writer: RemoteIssueWriter; edits: RemoteIssueEdit[] } {
  const edits: RemoteIssueEdit[] = [];
  const writer: RemoteIssueWriter = async (_target, edit) => {
    edits.push(edit);
    const state = edit.state ?? held.state ?? "open";
    const status = takes ? (edit.status ?? held.status) : held.status;
    const issue: RemoteIssueState = { title: "From the remote", body: "", state, stateReason: state === "closed" ? "completed" : null, status, statusCategory: categoryOf(status), milestoneRemoteId: null, remoteUpdatedAt: "2026-12-01T00:00:00Z" };
    return { ok: true, issue };
  };
  return { writer, edits };
}

/** The category the remote names for a status. */
const categoryOf = (status: string | null): string | null => (status === null ? null : (CATEGORY_OF_STATUS as Record<string, string>)[status] ?? null);

describe("issue_update status", () => {
  test("sets a status on a local issue, and a status that closes closes it", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    expect((await update({ id: issue.id, status: "in_progress" })).changed).toEqual(["status"]);
    expect(issueGet(store, HUMAN, { id: issue.id }).issue).toMatchObject({ state: "open", status: "in_progress" });
    expect((await update({ id: issue.id, status: "not_planned" })).changed).toEqual(["state", "status"]);
    expect(issueGet(store, HUMAN, { id: issue.id }).issue).toMatchObject({ state: "closed", status: "not_planned" });
  });

  test("a state and a status that disagree are refused as invalid_input, and nothing is written", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    const error = await refused(update({ id: issue.id, state: "open", status: "done", title: "renamed" }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("disagree");
    expect(issueGet(store, HUMAN, { id: issue.id }).issue).toMatchObject({ state: "open", status: "backlog", title: "x" });
  });

  test("a status that closes is refused while a task on the issue is busy", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    task(issue.id, "in_progress");
    const error = await refused(update({ id: issue.id, status: "done" }));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("abandon them with task_abandon");
    expect(statusOf(issue.id)).toBe("backlog");
  });

  test("duplicate on a local issue needs a duplicate_of link, live or in the same call and not unlinked by it", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    const other = issueCreate(store, HUMAN, { title: "y" });
    const error = await refused(update({ id: issue.id, status: "duplicate" }));
    expect(error.message).toContain("duplicate_of link");
    expect(statusOf(issue.id)).toBe("backlog");
    await update({ id: issue.id, status: "duplicate", link: [{ kind: "duplicate_of", target: other.id }] });
    expect(issueGet(store, HUMAN, { id: issue.id }).issue).toMatchObject({ state: "closed", status: "duplicate" });

    const third = issueCreate(store, HUMAN, { title: "z" });
    await update({ id: third.id, link: [{ kind: "duplicate_of", target: other.id }] });
    await update({ id: third.id, status: "duplicate" });
    expect(statusOf(third.id)).toBe("duplicate");

    const fourth = issueCreate(store, HUMAN, { title: "w" });
    await update({ id: fourth.id, link: [{ kind: "duplicate_of", target: other.id }] });
    await refused(update({ id: fourth.id, status: "duplicate", unlink: [{ kind: "duplicate_of", target: other.id }] }));
    expect(statusOf(fourth.id)).toBe("backlog");
  });

  test("duplicate on a mirrored issue is refused, saying to mark it on GitHub, and the remote is not written", async () => {
    const id = mirrored();
    const { writer, edits } = remote({ status: "backlog" });
    const error = await refused(update({ id, status: "duplicate" }, writer));
    expect(error.message).toContain("mark the duplicate on GitHub");
    expect(edits).toEqual([]);
  });

  test("a mirrored issue's status goes with the edit, and what the remote holds is recorded", async () => {
    const id = mirrored();
    const { writer, edits } = remote({ status: "backlog" });
    const result = await update({ id, status: "todo" }, writer);
    expect(result.changed).toEqual(["status"]);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ status: "todo" });
    expect(statusOf(id)).toBe("todo");
  });

  test("a mirrored issue's close by status sends the state and the status", async () => {
    const id = mirrored();
    const { writer, edits } = remote({ status: "backlog" });
    await update({ id, status: "done" }, writer);
    expect(edits[0]).toMatchObject({ state: "closed", status: "done" });
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ state: "closed", status: "done" });
  });

  test("when only the state changes, no status is sent", async () => {
    const id = mirrored();
    const { writer, edits } = remote({ status: "backlog" });
    await update({ id, state: "closed" }, writer);
    expect(edits[0]!.status).toBeUndefined();
    expect(edits[0]).toMatchObject({ state: "closed" });
  });

  test("a status the remote did not take is recorded as the remote holds it, then refused", async () => {
    const id = mirrored("backlog");
    const { writer } = remote({ status: null }, false);
    const error = await refused(update({ id, status: "in_review" }, writer));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("did not take the status in_review");
    expect(error.message).toContain("triage access");
    expect(statusOf(id)).toBe("backlog");
    expect(error.message).not.toContain("links");
    // A link asked for in the same call is not written, and the refusal says so.
    const other = issueCreate(store, HUMAN, { title: "Mine" });
    const linked = await refused(update({ id, status: "in_review", link: [{ kind: "blocked_by", target: other.id }] }, writer));
    expect(linked.message).toContain("did not take the status in_review: it holds none, with the issue open, which is recorded; its links were not written.");
    expect(store.getIssue(id)!.links).toEqual([]);
  });
});

describe("issue_list status", () => {
  test("filters by status across states when no state is given, and by both when both are", async () => {
    const open = issueCreate(store, HUMAN, { title: "open one" });
    const closed = issueCreate(store, HUMAN, { title: "closed one" });
    const other = issueCreate(store, HUMAN, { title: "other" });
    await update({ id: open.id, status: "done" });
    await update({ id: closed.id, status: "done" });
    await update({ id: other.id, status: "in_review" });
    const run = (input: Record<string, unknown>) => issueList(store, HUMAN, input, { projectDir: project });
    expect(run({ status: "done" }).issues.map((issue) => issue.id).sort()).toEqual([open.id, closed.id].sort());
    expect(run({ status: "in_review" }).issues.map((issue) => issue.id)).toEqual([other.id]);
    expect(run({ status: "done", state: "open" }).issues).toEqual([]);
    expect(run({ status: "done", state: "closed", limit: 1 }).more).toContain("closed done issues");
    expect(run({}).issues.map((issue) => issue.id)).toEqual([other.id]);
  });
});

describe("moveIssues", () => {
  const move = (id: string, to: "in_progress" | "in_review" | "backlog", writer?: RemoteIssueWriter) => moveIssues(store, LIFECYCLE, [id], to, writer);

  test("in_progress moves an issue from no status, draft, backlog or todo, and never backwards", async () => {
    for (const from of ["draft", "backlog", "todo"]) {
      const held = issueCreate(store, HUMAN, { title: from });
      await update({ id: held.id, status: from });
      move(held.id, "in_progress");
      expect(statusOf(held.id)).toBe("in_progress");
    }
    const local = issueCreate(store, HUMAN, { title: "x" });
    move(local.id, "in_progress");
    expect(statusOf(local.id)).toBe("in_progress");
    move(local.id, "in_progress");
    await update({ id: local.id, status: "in_review" });
    await move(local.id, "in_progress");
    expect(statusOf(local.id)).toBe("in_review");
  });

  test("in_review moves from in_progress and the earlier statuses, and a done issue stays", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    await update({ id: issue.id, status: "in_progress" });
    move(issue.id, "in_review");
    expect(statusOf(issue.id)).toBe("in_review");
    const closed = issueCreate(store, HUMAN, { title: "y" });
    await update({ id: closed.id, status: "done" });
    await move(closed.id, "in_review");
    expect(issueGet(store, HUMAN, { id: closed.id }).issue).toMatchObject({ state: "closed", status: "done" });
  });

  test("backlog moves only when the issue has tasks and every one is abandoned", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    await update({ id: issue.id, status: "in_progress" });
    move(issue.id, "backlog");
    expect(statusOf(issue.id)).toBe("in_progress");
    const live = task(issue.id, "in_progress");
    task(issue.id, "abandoned");
    await move(issue.id, "backlog");
    expect(statusOf(issue.id)).toBe("in_progress");
    store.updateTask(PLANNER, live, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "x" } });
    await move(issue.id, "backlog");
    expect(statusOf(issue.id)).toBe("backlog");
  });

  test("a status off tmb's list is never overwritten", async () => {
    const id = mirrored("blocked");
    // The remote's own guard: a write whose onlyFrom lacks the status it holds is refused.
    const edits: RemoteIssueEdit[] = [];
    const writer: RemoteIssueWriter = async (_target, edit) => {
      edits.push(edit);
      return { ok: false, why: "the remote holds a status outside onlyFrom" };
    };
    await move(id, "in_progress", writer);
    expect(edits.every((edit) => !(edit.onlyFrom ?? []).includes("blocked"))).toBe(true);
    expect(store.mirror.rowOf("issue", id)!.status).toBe("blocked");
  });

  test("a mirrored issue is written with onlyFrom and no sync time, and the record takes what the remote holds", async () => {
    const id = mirrored("todo");
    const { writer, edits } = remote({ status: "todo" });
    await move(id, "in_progress", writer);
    expect(edits).toEqual([{ status: "in_progress", onlyFrom: [null, "draft", "backlog", "todo"] }]);
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ status: "in_progress", statusCategory: "started", active: true });
  });

  test("a change of a mirrored issue's status by hand records the category the remote gives, one off tmb's list too, in the status's event", async () => {
    const id = mirrored("todo");
    const writer: RemoteIssueWriter = async (target, edit) => {
      const answer = await remote({ status: "todo" }).writer(target, edit);
      return answer.ok ? { ...answer, issue: { ...answer.issue, statusCategory: "under_way" } } : answer;
    };
    await update({ id, status: "in_progress" }, writer);
    expect(store.history(id).at(-1)!.data).toMatchObject({ status: "in_progress", status_category: "under_way" });
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ status: "in_progress", statusCategory: "under_way", active: false });
    await update({ id, status: "in_progress" }, remote({ status: "in_progress" }).writer);
    await update({ id, status: "in_review" }, remote({ status: "in_progress" }).writer);
    // The category is the same, and still goes with the status.
    expect(store.history(id).at(-1)!.data).toMatchObject({ status: "in_review", status_category: "started" });
  });

  test("a refusing remote, no writer, or an issue gone from the remote changes nothing and never rejects", async () => {
    const refusing: RemoteIssueWriter = async () => ({ ok: false, why: "offline" });
    const throwing: RemoteIssueWriter = async () => {
      throw new Error("boom");
    };
    const id = mirrored("todo");
    const gone = mirrored("todo");
    store.mirror.updateMirrored(SYNCER, "issue", gone, { remote_gone_at: "2026-12-01T00:00:00Z" });
    await Promise.all([move(id, "in_progress", refusing), move(id, "in_progress", throwing), move(id, "in_progress"), move(gone, "in_progress", remote({ status: "todo" }).writer)]);
    expect(statusOf(id)).toBe("todo");
    expect(statusOf(gone)).toBe("todo");
  });

  test("two quick moves of one mirrored issue run in order: a start then an abandon ends in backlog", async () => {
    const issue = mirrored("backlog");
    const tasks = task(issue, "in_progress");
    let held: string | null = "backlog";
    const slow: RemoteIssueWriter = async (_target, edit) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (edit.onlyFrom?.includes(held) === true && edit.status !== undefined) held = edit.status;
      return { ok: true, issue: { title: "t", body: "", state: "open", stateReason: null, status: held, statusCategory: categoryOf(held), milestoneRemoteId: null, remoteUpdatedAt: "2026-12-01T00:00:00Z" } };
    };
    const started = move(issue, "in_progress", slow);
    store.updateTask(PLANNER, tasks, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "x" } });
    await Promise.all([started, move(issue, "backlog", slow)]);
    expect(held).toBe("backlog");
    expect(statusOf(issue)).toBe("backlog");
  });
});

describe("a move that finds the issue closed on the remote", () => {
  test("records nothing, so the syncer folds the close and tells of it", async () => {
    const id = mirrored("todo");
    const closed: RemoteIssueWriter = async () => ({ ok: true, issue: { title: "From the remote", body: "", state: "closed", stateReason: "completed", status: "done", statusCategory: "completed", milestoneRemoteId: null, remoteUpdatedAt: "2026-12-01T00:00:00Z" } });
    await moveIssues(store, LIFECYCLE, [id], "in_progress", closed);
    expect(store.getIssue(id)!.state).toBe("open");
    expect(statusOf(id)).toBe("todo");
  });

  test("an open answer is recorded as now", async () => {
    const id = mirrored("todo");
    await moveIssues(store, LIFECYCLE, [id], "in_progress", remote({ status: "todo" }).writer);
    expect(statusOf(id)).toBe("in_progress");
  });
});
