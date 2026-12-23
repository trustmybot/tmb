// An issue's status in GitHub's words (version 43): a new issue is in the backlog, and any local change of
// state or status leaves state, state_reason and status in agreement, in one event of only what changed.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { CATEGORY_OF_STATUS, type Store, ValueError } from "../../../../src/engine/record/index.ts";
import { HUMAN, PLANNER, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;
const columnsOf = (s: Store, id: string) => peek((db) => db.query("SELECT state, state_reason, status FROM issues WHERE id = ?").get(id));
const lastEvent = (s: Store, id: string) => s.history(id).at(-1)!.data;

describe("an issue's status", () => {
  test("a new issue is in the backlog, open, and reads it in a summary too", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(PLANNER, { title: "New" });
    expect(columnsOf(s, id)).toEqual({ state: "open", state_reason: null, status: "backlog" });
    expect(s.getIssue(id)!.status).toBe("backlog");
    expect(s.listIssues()[0]!.status).toBe("backlog");
    expect(s.getIssue(id)).toMatchObject({ statusCategory: "backlog", active: false });
    expect(s.listIssues()[0]).toMatchObject({ statusCategory: "backlog", active: false });
    expect(s.history(id)).toHaveLength(1);
  });

  test("a status sets the state by its group and the reason: completed, not_planned or duplicate, and none for an open one", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(PLANNER, { title: "Moves" });
    const expected: [Parameters<Store["updateIssue"]>[2]["status"], string, string | null][] = [
      ["in_progress", "open", null],
      ["done", "closed", "completed"],
      ["not_planned", "closed", "not_planned"],
      ["duplicate", "closed", "duplicate"],
      ["todo", "open", null],
      ["in_review", "open", null],
      ["draft", "open", null],
    ];
    for (const [status, state, reason] of expected) {
      s.updateIssue(PLANNER, id, { status });
      expect(columnsOf(s, id)).toEqual({ state, state_reason: reason, status });
    }
  });

  test("each status goes with GitHub's category for it, and a local issue is active exactly in in_progress and in_review", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(PLANNER, { title: "Categories" });
    const expected = {
      todo: "planned", in_progress: "started", in_review: "started", done: "completed", not_planned: "not_planned", duplicate: "duplicate", draft: "backlog", backlog: "backlog",
    } as const;
    expect(CATEGORY_OF_STATUS).toEqual(expected);
    for (const [status, category] of Object.entries(expected)) {
      s.updateIssue(PLANNER, id, { status: status as keyof typeof expected });
      expect(lastEvent(s, id)).toMatchObject({ status, status_category: category });
      const read = { status, statusCategory: category, active: status === "in_progress" || status === "in_review" };
      expect(s.getIssue(id)).toMatchObject(read);
      expect(s.listIssues()[0]).toMatchObject(read);
      expect(s.pageIssues({ limit: 1, offset: 0 }).issues[0]).toMatchObject(read);
    }
    s.updateIssue(PLANNER, id, { state: "closed" });
    expect(s.getIssue(id)).toMatchObject({ status: "done", statusCategory: "completed", active: false });
    s.updateIssue(PLANNER, id, { state: "open" });
    expect(s.getIssue(id)).toMatchObject({ status: "backlog", statusCategory: "backlog", active: false });
  });

  test("an issue is active by its state and category alone: none without a status, a name off the list in started, never a closed one", () => {
    const s = (store = openTestStore());
    const id = s.mirror.createMirrored(SYNCER, "issue", { title: "Mirrored", body: "", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    expect(s.getIssue(id)).toMatchObject({ status: null, statusCategory: null, active: false });
    s.mirror.updateMirrored(SYNCER, "issue", id, { status: "Building", status_category: "started" });
    expect(s.getIssue(id)).toMatchObject({ status: "Building", statusCategory: "started", active: true });
    s.mirror.updateMirrored(SYNCER, "issue", id, { state: "closed" });
    expect(s.getIssue(id)).toMatchObject({ statusCategory: "started", active: false });
    expect(() => s.mirror.updateMirrored(SYNCER, "issue", id, { status_category: " " })).toThrow(/CHECK/);
  });

  test("only state closed on an open issue is done and completed; only state open on a closed one is backlog with no reason", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(PLANNER, { title: "Closes" });
    s.updateIssue(PLANNER, id, { status: "in_review" });
    s.updateIssue(HUMAN, id, { state: "closed" });
    expect(columnsOf(s, id)).toEqual({ state: "closed", state_reason: "completed", status: "done" });
    s.updateIssue(HUMAN, id, { status: "duplicate" });
    s.updateIssue(HUMAN, id, { state: "open" });
    expect(columnsOf(s, id)).toEqual({ state: "open", state_reason: null, status: "backlog" });
  });

  test("a state and a status that agree are taken, and a pair that disagrees is refused with nothing written", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(PLANNER, { title: "Pairs" });
    const events = s.history(id).length;
    s.updateIssue(PLANNER, id, { state: "closed", status: "not_planned" });
    expect(columnsOf(s, id)).toEqual({ state: "closed", state_reason: "not_planned", status: "not_planned" });
    const before = columnsOf(s, id);
    expect(() => s.updateIssue(PLANNER, id, { state: "open", status: "done" })).toThrow(ValueError);
    expect(() => s.updateIssue(PLANNER, id, { state: "closed", status: "todo" })).toThrow(/disagree/);
    expect(() => s.updateIssue(PLANNER, id, { status: "shipped" as never })).toThrow(ValueError);
    expect(() => s.updateIssue(PLANNER, id, { state: "triaged" as never })).toThrow(ValueError);
    expect(columnsOf(s, id)).toEqual(before);
    expect(s.history(id)).toHaveLength(events + 1);
  });

  test("an update writes only what changes, and nothing for a state or status it holds already", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(PLANNER, { title: "Quiet" });
    s.updateIssue(PLANNER, id, { status: "todo" });
    expect(lastEvent(s, id)).toEqual({ status: "todo", status_category: "planned" });
    s.updateIssue(PLANNER, id, { status: "done" });
    expect(lastEvent(s, id)).toEqual({ state: "closed", state_reason: "completed", status: "done", status_category: "completed" });
    s.updateIssue(PLANNER, id, { status: "not_planned" });
    expect(lastEvent(s, id)).toEqual({ state_reason: "not_planned", status: "not_planned", status_category: "not_planned" });
    const events = s.history(id).length;
    s.updateIssue(PLANNER, id, { status: "not_planned" });
    s.updateIssue(PLANNER, id, { state: "closed" });
    expect(s.history(id)).toHaveLength(events);
    s.updateIssue(PLANNER, id, { state: "open", title: "Quiet again" });
    expect(lastEvent(s, id)).toEqual({ title: "Quiet again", state: "open", state_reason: null, status: "backlog", status_category: "backlog" });
  });

  test("a rebuild from events gives the same rows", () => {
    const s = (store = openTestStore());
    const id = s.createIssue(PLANNER, { title: "Rebuilt" });
    s.updateIssue(PLANNER, id, { status: "duplicate" });
    s.updateIssue(PLANNER, id, { state: "open" });
    s.updateIssue(PLANNER, id, { status: "in_review" });
    const before = [s.getIssue(id), columnsOf(s, id), peek(snapshot)];
    s.rebuildProjections();
    expect([s.getIssue(id), columnsOf(s, id), peek(snapshot)]).toEqual(before);
  });

  test("the syncer's status is kept as GitHub wrote it, while tmb's own write of a name off the list is refused", () => {
    const s = (store = openTestStore());
    const id = s.mirror.createMirrored(SYNCER, "issue", { title: "Mirrored", body: "", status: "Shipped", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    expect(s.getIssue(id)!.status).toBe("Shipped");
    s.mirror.updateMirrored(SYNCER, "issue", id, { status: "Blocked on legal" });
    expect(s.getIssue(id)!.status).toBe("Blocked on legal");
    expect(() => s.mirror.updateMirrored({ kind: "tmb", source: "lifecycle" }, "issue", id, { status: "Shipped" })).toThrow(ValueError);
  });

  test("a page of issues keeps only those with the status named, with a total that counts them alone", () => {
    const s = (store = openTestStore());
    const a = s.createIssue(PLANNER, { title: "A" });
    const b = s.createIssue(PLANNER, { title: "B" });
    s.createIssue(PLANNER, { title: "C" });
    s.updateIssue(PLANNER, a, { status: "in_progress" });
    s.updateIssue(PLANNER, b, { status: "in_progress" });
    const page = s.pageIssues({ status: "in_progress", limit: 10, offset: 0 });
    expect(page.issues.map((issue) => issue.id).sort()).toEqual([a, b].sort());
    expect(page.total).toBe(2);
    expect(s.pageIssues({ status: "backlog", limit: 10, offset: 0 }).total).toBe(1);
    expect(s.pageIssues({ status: "done", state: "open", limit: 10, offset: 0 })).toEqual({ issues: [], total: 0 });
  });
});
