// The changes to mirrored issues that wait for the remote, as the record keeps them, and the schema step that adds their table to a version-66 record.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type NewPendingChange, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradePendingChangesToV66, expectRebuildEqual, HUMAN, openTestStore, peek, snapshot, useStoreFixture } from "./store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER = { kind: "tmb", source: "syncer" } as const;

function mirroredIssue(current: Store, number = 1, remote = "github.com/o/r"): string {
  return current.mirror.createMirrored(SYNCER, "issue", { title: `Issue ${number}`, state: "open", remote, remote_id: `I${number}`, remote_url: `https://${remote}/issues/${number}` });
}
const change = (issueId: string, fields: Partial<NewPendingChange> = {}): NewPendingChange => ({
  issueId,
  field: "title",
  value: "Mine",
  base: "Issue 1",
  baseUpdatedAt: "2026-12-24T09:00:00Z",
  askedAt: "2026-12-24T10:00:00.000Z",
  state: "waiting",
  why: "GitHub could not be reached",
  theirs: null,
  ...fields,
});

test("a v66 record upgraded equals a fresh one, in its rows, its events and its schema, with nothing waiting", () => {
  const current = openTestStore();
  mirroredIssue(current);
  current.close();
  const schema = (db: Database) => db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name = 'pending_changes' ORDER BY name").all();
  const read = (db: Database) => ({ rows: snapshot(db), events: db.query("SELECT * FROM events ORDER BY id").all(), schema: schema(db) });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradePendingChangesToV66(db);
    expect(schema(db)).toEqual([]);
    db.run("PRAGMA user_version = 66");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(fresh.rows.pending_changes).toEqual([]);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

test("a text, a list, none, and a field never read each come back as they were kept, also after a rebuild from the events", () => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const kept = [
    change(issue),
    change(issue, { field: "labels", value: ["bug", "area/ui"], base: [] }),
    change(issue, { field: "milestone", value: null, base: "M_1" }),
    change(issue, { field: "type", value: "null", base: undefined, baseUpdatedAt: null, state: "conflict", why: null, theirs: { value: null, changedAt: "2026-12-24T09:30:00Z", changedBy: null, token: "t0" } }),
  ].map((each) => store!.pendingChanges.keep(HUMAN, each));
  expectRebuildEqual(store);
  const live = store.pendingChanges.live(issue);
  expect(live).toEqual(kept);
  expect(live.map(({ value, base }) => [value, base])).toEqual([["Mine", "Issue 1"], [["bug", "area/ui"], []], [null, "M_1"], ["null", undefined]]);
  expect(live[3]!.theirs).toEqual({ value: null, changedAt: "2026-12-24T09:30:00Z", changedBy: null, token: "t0" });
});

test("a newer change takes the place of the older ones of its value once it is anything but on its way, and leaves them as they are if it is given up", () => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const sendingUntil = "2026-12-24T11:02:00.000Z";
  const onItsWay = Date.parse("2026-12-24T11:01:00.000Z");
  const read = () => store!.pendingChanges.list(issue).map(({ value, state, sendingUntil: until }) => [value, state, until]);
  const waits = (now: number) => store!.pendingChanges.outstanding(issue, now).map(({ value, state }) => [value, state]);
  store.pendingChanges.keep(HUMAN, change(issue, { value: "Other", field: "body" }));
  store.pendingChanges.keep(HUMAN, change(issue, { state: "conflict", theirs: { value: "Theirs", changedAt: "2026-12-24T09:30:00Z", changedBy: "ann", token: "t" } }));
  const second = store.pendingChanges.keep(HUMAN, change(issue, { value: "Newer", state: "sending", sendingUntil }));
  expect(waits(onItsWay)).toEqual([["Other", "waiting"], ["Mine", "conflict"]]);
  // Once its time ran out, the run that sent it was killed.
  expect(waits(Date.parse(sendingUntil))).toEqual([["Other", "waiting"], ["Newer", "waiting"]]);
  store.pendingChanges.update(HUMAN, second.id, { state: "discarded", why: "no write access" });
  expect(waits(onItsWay)).toEqual([["Other", "waiting"], ["Mine", "conflict"]]);
  const third = store.pendingChanges.keep(HUMAN, change(issue, { value: "Last", state: "sending", sendingUntil }));
  store.pendingChanges.update(HUMAN, third.id, { state: "waiting" });
  expect(read()).toEqual([["Other", "waiting", null], ["Mine", "discarded", null], ["Newer", "discarded", null], ["Last", "waiting", null]]);
  expect(store.pendingChanges.newest(issue).map(({ value }) => value)).toEqual(["Other", "Last"]);
  expectRebuildEqual(store);
});

test("a live row takes another value to replace, none among them, and keeps the rest", () => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const kept = store.pendingChanges.keep(HUMAN, change(issue));
  for (const base of ["Theirs", null]) {
    store.pendingChanges.update(SYNCER, kept.id, { base });
    expect(store.pendingChanges.get(kept.id)).toEqual({ ...kept, base });
  }
  expectRebuildEqual(store);
});

test("a state with its status is kept as one value", () => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const kept = store.pendingChanges.keep(HUMAN, change(issue, { field: "state", value: { state: "closed" }, base: { state: "open", status: null }, state: "conflict", theirs: { value: { state: "open", status: "todo" }, changedAt: "2026-12-24T09:30:00Z", changedBy: null, token: "t" } }));
  expect(kept).toMatchObject({ value: { state: "closed" }, base: { state: "open", status: null }, theirs: { value: { state: "open", status: "todo" } } });
  expectRebuildEqual(store);
});

describe("the guard of a value", () => {
  const AT = ["2026-12-24T10:00:00.000Z", "2026-12-24T10:00:01.000Z", "2026-12-24T10:00:02.000Z"] as const;
  const guarded = (setAt: string = AT[1]): { store: Store; issue: string } => {
    store = openTestStore();
    const issue = mirroredIssue(store);
    store.remoteGuards.set(issue, "title", { setAt, sent: true, read: false });
    return { store, issue };
  };

  test("is one an issue and field, and a later one takes its place", () => {
    const { store, issue } = guarded();
    expect(store.remoteGuards.get(issue, "title")).toEqual({ setAt: AT[1], sent: true, read: false });
    expect(store.remoteGuards.get(issue, "body")).toBeNull();
    store.remoteGuards.set(issue, "title", { setAt: AT[2], sent: false, read: false });
    expect(store.remoteGuards.get(issue, "title")).toEqual({ setAt: AT[2], sent: false, read: false });
  });

  test("is touched by nothing that becomes of a pending change, nor by a rebuild of the projections", () => {
    const { store, issue } = guarded();
    for (const state of ["applied", "applied_in_part", "refused", "discarded", "superseded"] as const) {
      const { id } = store.pendingChanges.keep(HUMAN, change(issue));
      store.pendingChanges.keep(HUMAN, change(issue, { value: "Newer" }));
      store.pendingChanges.update(SYNCER, id, { state });
    }
    expectRebuildEqual(store);
    expect(store.remoteGuards.get(issue, "title")).toEqual({ setAt: AT[1], sent: true, read: false });
  });

  test("goes with a read that began after it was set, and not with one that began before or at that time", () => {
    const { store, issue } = guarded();
    for (const began of [AT[0], AT[1]]) store.remoteGuards.readSince(issue, began);
    expect(store.remoteGuards.get(issue, "title")).toMatchObject({ read: false });
    store.remoteGuards.readSince(issue, AT[2]);
    expect(store.remoteGuards.get(issue, "title")).toBeNull();
  });

  test("stays over such a read while a live change of the value is left, and goes once none is", () => {
    const { store, issue } = guarded();
    const { id } = store.pendingChanges.keep(HUMAN, change(issue));
    store.remoteGuards.readSince(issue, AT[2]);
    store.remoteGuards.endRead(issue);
    expect(store.remoteGuards.get(issue, "title")).toEqual({ setAt: AT[1], sent: true, read: true });
    store.pendingChanges.update(SYNCER, id, { state: "discarded" });
    store.remoteGuards.endRead(issue);
    expect(store.remoteGuards.get(issue, "title")).toBeNull();
  });

  test("is not read by an answer that leaves its field out, and is taken away only as it was set", () => {
    const { store, issue } = guarded();
    store.remoteGuards.readSince(issue, AT[2], "title");
    store.remoteGuards.remove(issue, "title", AT[0]);
    expect(store.remoteGuards.get(issue, "title")).toEqual({ setAt: AT[1], sent: true, read: false });
    store.remoteGuards.remove(issue, "title", AT[1]);
    expect(store.remoteGuards.get(issue, "title")).toBeNull();
  });
});

test("a change replaced by a newer one is applied where its own send landed, and nothing else becomes of it", () => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const first = store.pendingChanges.keep(HUMAN, change(issue, { state: "sending", sendingUntil: "2026-12-24T11:02:00.000Z" }));
  store.pendingChanges.keep(HUMAN, change(issue, { value: "Newer" }));
  const states = () => store!.pendingChanges.list(issue).map(({ state, why }) => [state, why]);
  const [, newer] = states();
  store.pendingChanges.update(HUMAN, first.id, { state: "waiting", why: "GitHub could not be reached" });
  expect(states()).toEqual([["discarded", "the user asked for another value later"], newer!]);
  store.pendingChanges.update(HUMAN, first.id, { state: "applied", why: null });
  expect(states()).toEqual([["applied", null], newer!]);
  expectRebuildEqual(store);
});

test("a change an earlier tmb recorded as replaced, by its former reason, is applied where its own send landed too", () => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const former = "the Human asked for another value later";
  const { id } = store.pendingChanges.keep(HUMAN, change(issue, { state: "sending", sendingUntil: "2026-12-24T11:02:00.000Z" }));
  store.pendingChanges.update(HUMAN, id, { state: "discarded", why: former });
  store.pendingChanges.update(HUMAN, id, { state: "waiting", why: null });
  expect(store.pendingChanges.get(id)).toMatchObject({ state: "discarded", why: former });
  store.pendingChanges.update(HUMAN, id, { state: "applied", why: null });
  expect(store.pendingChanges.get(id)).toMatchObject({ state: "applied", why: null });
  expectRebuildEqual(store);
});

test.each(["applied_in_part", "refused"] as const)("a replaced change whose own send ended as %s says so only where GitHub took a part of it", (state) => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const first = store.pendingChanges.keep(HUMAN, change(issue, { state: "sending", sendingUntil: "2026-12-24T11:02:00.000Z" }));
  store.pendingChanges.keep(HUMAN, change(issue, { value: "Newer" }));
  store.pendingChanges.update(HUMAN, first.id, { state, why: "GitHub holds another" });
  expect(store.pendingChanges.get(first.id)!.state).toBe(state === "refused" ? "discarded" : state);
});

test.each([["applied", true], ["applied_in_part", true], ["refused", true], ["conflict", true], ["superseded", false], ["discarded", false]] as const)("a state named after a change counts as named since once it is %s: %s", (state, counts) => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const named = (askedAt: string) => store!.pendingChanges.keep(HUMAN, change(issue, { field: "state", value: { state: "open" }, base: { state: "closed" }, askedAt }));
  named("2026-12-24T09:00:00.000Z");
  const body = store.pendingChanges.keep(HUMAN, change(issue, { field: "body", askedAt: "2026-12-24T10:00:00.000Z" }));
  expect(store.pendingChanges.isStateNamedSince(body)).toBe(false);
  // Later, though the clock was put back between the two.
  const later = named("2026-12-24T09:30:00.000Z");
  expect(store.pendingChanges.isStateNamedSince(body)).toBe(true);
  store.pendingChanges.update(SYNCER, later.id, { state });
  expect(store.pendingChanges.isStateNamedSince(body)).toBe(counts);
});

test.each(["sending", "waiting", "conflict", "applied", "applied_in_part", "refused"] as const)("a wish to close that is %s is no state named against tmb's close, and one that leaves the issue open is", (state) => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  const named = (value: { state: string; status?: string }) => {
    const { id } = store!.pendingChanges.keep(HUMAN, change(issue, { field: "state", value, base: { state: "open" }, state: "sending" }));
    store!.pendingChanges.update(SYNCER, id, { state });
    return id;
  };
  named({ state: "closed" });
  named({ state: "closed", status: "not_planned" });
  expect(store.pendingChanges.statesNamed(issue)).toEqual([]);
  const open = named({ state: "open", status: "in_review" });
  expect(store.pendingChanges.statesNamed(issue).map(({ id }) => id)).toEqual([open]);
});

test("a settled row never changes, and an update that says nothing new writes no event", () => {
  store = openTestStore();
  const { id } = store.pendingChanges.keep(HUMAN, change(mirroredIssue(store)));
  store.pendingChanges.update(SYNCER, id, { why: "GitHub could not be reached", state: "waiting" });
  store.pendingChanges.update(SYNCER, id, { state: "discarded" });
  store.pendingChanges.update(SYNCER, id, { state: "applied" });
  expect(store.pendingChanges.get(id)!.state).toBe("discarded");
  expect(store.history(id).map(({ type }) => type)).toEqual(["created", "updated"]);
});

test("the issues with a waiting change are found by the remote they are on now; one only in conflict, or settled, is not among them", () => {
  store = openTestStore();
  const [waiting, conflict, settled, elsewhere] = [mirroredIssue(store, 1), mirroredIssue(store, 2), mirroredIssue(store, 3), mirroredIssue(store, 4, "github.com/o/other")];
  store.pendingChanges.keep(HUMAN, change(conflict, { state: "conflict" }));
  store.pendingChanges.update(HUMAN, store.pendingChanges.keep(HUMAN, change(settled)).id, { state: "discarded" });
  for (const issue of [waiting, elsewhere]) for (const field of ["title", "body"]) store.pendingChanges.keep(HUMAN, change(issue, { field }));
  expect(store.pendingChanges.issuesWaiting("github.com/o/r")).toEqual([waiting]);
  store.mirror.updateMirrored(SYNCER, "issue", elsewhere, { remote: "github.com/o/r" });
  expect(store.pendingChanges.issuesWaiting("github.com/o/r")).toEqual([waiting, elsewhere]);
});

test("every issue's live changes are listed, one repo's after another's and the oldest first, and no settled one", () => {
  store = openTestStore();
  const [web, api] = ["web", "api"].map((name) => store!.mirror.repoId(SYNCER, name));
  const [first, second, third] = [web, api, web].map((repo, at) => {
    const issue = mirroredIssue(store!, at + 1);
    store!.mirror.updateMirrored(SYNCER, "issue", issue, { repo_id: repo });
    return issue;
  }) as [string, string, string];
  expect(store.pendingChanges.allLive()).toEqual([]);
  for (const issue of [third, first, second]) store.pendingChanges.keep(HUMAN, change(issue));
  store.pendingChanges.keep(HUMAN, change(first, { field: "body", state: "conflict" }));
  store.pendingChanges.update(HUMAN, store.pendingChanges.keep(HUMAN, change(second, { field: "body" })).id, { state: "superseded" });
  expect(store.pendingChanges.allLive().map(({ issueId, field }) => [issueId, field])).toEqual([[second, "title"], [third, "title"], [first, "title"], [first, "body"]]);
});

test("a state that is on no list is refused", () => {
  store = openTestStore();
  const issue = mirroredIssue(store);
  expect(() => store!.pendingChanges.keep(HUMAN, change(issue, { state: "sent" as "waiting" }))).toThrow("state");
});
