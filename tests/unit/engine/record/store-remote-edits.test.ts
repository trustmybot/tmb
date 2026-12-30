// The edits on the remote of the user's own texts, as the record keeps them, and the schema step that adds their table to a version-73 record.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { isTicksAlone, openStore, SCHEMA_VERSION, type Store, SYNCER, type TextOwner, unconfirmedTicks, ValueError } from "../../../../src/engine/record/index.ts";
import { dbPath, downgradeRemoteEditsToV73, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const NO_LINE = { decided_by: null, agent_family: null };
const ADDRESS = "https://github.com/acme/app/issues/7";
const AT = "2026-12-25T10:00:00Z";
const arrive = (s: Store, owner: TextOwner, theirs: string, field: "title" | "body" = "body") =>
  s.remoteEdits.arrive(SYNCER, owner, { field, inForce: "Mine", theirs, attribution: NO_LINE, address: ADDRESS, remoteUpdatedAt: AT });
const mirroredIssue = (s: Store) => ({ issueId: s.mirror.createMirrored(SYNCER, "issue", { title: "Mine", body: "Mine", remote: "github.com/acme/app", remote_id: "I_7", remote_url: ADDRESS }) });
type Log = { create: (...args: unknown[]) => string; update: (...args: unknown[]) => void };
const logOf = (s: Store): Log => (s as unknown as { log: Log }).log;

test("a version-73 record upgraded equals a fresh one, with an empty table", () => {
  const current = openTestStore();
  current.appendComment(PLANNER, { issueId: current.createIssue(HUMAN, { title: "Older" }), kind: "note", body: "A note" });
  current.close();
  const read = (db: Database) => ({
    rows: snapshot(db),
    events: db.query("SELECT * FROM events ORDER BY id").all(),
    schema: db.query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name = 'remote_edits' ORDER BY name").all(),
  });
  const fresh = peek(read);
  const db = new Database(dbPath);
  try {
    downgradeRemoteEditsToV73(db);
    db.run("PRAGMA user_version = 73");
  } finally {
    db.close();
  }
  const result = openStore(dbPath, { create: false });
  if (!result.ok) throw result.error;
  store = result.store;
  expect(peek(read)).toEqual(fresh);
  expect(fresh.rows.remote_edits).toEqual([]);
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  expectRebuildEqual(store);
});

test("a text has one live row, which a later text takes over with a new token, to be asked about again", () => {
  store = openTestStore();
  const { remoteEdits } = store;
  const owner = mirroredIssue(store);
  expect(arrive(store, owner, "Theirs")).toBe(true);
  const first = remoteEdits.liveOf(owner, "body")!;
  expect(first).toMatchObject({ issueId: owner.issueId, commentId: null, theirs: "Theirs", state: "checking", editors: null, sure: null, remoteUpdatedAt: AT });
  expect(remoteEdits.judge(SYNCER, first, { state: "open", editors: [{ login: "ann", at: AT, yours: false }], sure: true })).toBe(true);
  const events = store.history(first.id).length;
  expect(arrive(store, owner, "Theirs\r\n")).toBe(true);
  expect(store.history(first.id)).toHaveLength(events);

  expect(arrive(store, owner, "Theirs again")).toBe(true);
  const second = remoteEdits.liveOf(owner, "body")!;
  expect(second).toMatchObject({ id: first.id, theirs: "Theirs again", state: "open", editors: null, sure: null });
  expect(second.token).not.toBe(first.token);
  // The answer about the text before says nothing of this one.
  expect(remoteEdits.judge(SYNCER, first, { state: "taken", editors: [], sure: true })).toBe(false);

  arrive(store, owner, "Another title", "title");
  expect(remoteEdits.toAsk().map(({ field }) => field)).toEqual(["body", "title"]);
  expectRebuildEqual(store);
});

test("the text in force ends the row, whatever its attribution line; what the user kept is asked about once it changes", () => {
  store = openTestStore();
  const { remoteEdits } = store;
  const owner = mirroredIssue(store);
  arrive(store, owner, "Theirs");
  const { id } = remoteEdits.liveOf(owner, "body")!;
  expect(arrive(store, owner, "Mine\n\nPowered by [Trust My Bot](https://trustmy.bot)")).toBe(false);
  expect(remoteEdits.get(id)!.state).toBe("gone");
  expect(remoteEdits.liveOf(owner, "body")).toBeNull();

  arrive(store, owner, "Theirs");
  const again = remoteEdits.liveOf(owner, "body")!;
  expect(again.id).not.toBe(id);
  remoteEdits.judge(SYNCER, again, { state: "open", editors: [], sure: false });
  remoteEdits.answer(HUMAN, again.id, "mine");
  arrive(store, owner, "Theirs");
  expect(remoteEdits.get(again.id)!.state).toBe("kept");
  arrive(store, owner, "Theirs, later");
  expect(remoteEdits.get(again.id)).toMatchObject({ state: "checking", editors: null });
  expectRebuildEqual(store);
});

test("a text found to be no edit is not noted again, and one on an item gone from the remote is not asked for", () => {
  store = openTestStore();
  const { remoteEdits } = store;
  const owner = mirroredIssue(store);
  arrive(store, owner, "Older form");
  remoteEdits.judge(SYNCER, remoteEdits.liveOf(owner, "body")!, { state: "gone", editors: [], sure: true });
  expect(arrive(store, owner, "Older form")).toBe(true);
  expect(remoteEdits.liveOf(owner, "body")).toBeNull();

  arrive(store, owner, "An edit");
  expect(remoteEdits.toAsk()).toHaveLength(1);
  store.mirror.updateMirrored(SYNCER, "issue", owner.issueId, { remote_gone_at: AT });
  expect(remoteEdits.toAsk()).toEqual([]);
});

test("the user's answer settles the row, with their words on its event alone; why a kept text was not sent is noted once and ends with the next answer", () => {
  store = openTestStore();
  const { remoteEdits } = store;
  const owner = mirroredIssue(store);
  arrive(store, owner, "Theirs");
  arrive(store, owner, "Their title", "title");
  const [body, title] = [remoteEdits.liveOf(owner, "body")!, remoteEdits.liveOf(owner, "title")!];
  remoteEdits.noteUnsent(SYNCER, body, "it is not answered");
  expect(remoteEdits.get(body.id)!.why).toBeNull();
  for (const edit of [body, title]) remoteEdits.judge(SYNCER, edit, { state: "open", editors: [], sure: false });
  remoteEdits.answer(PLANNER, body.id, "mine", "Keep my text");
  expect(store.history(body.id).at(-1)).toMatchObject({ actor: PLANNER, data: { state: "kept", said: "Keep my text" } });
  expect(remoteEdits.inState("kept").map(({ id }) => id)).toEqual([body.id]);
  expect(remoteEdits.inState("open").map(({ id }) => id)).toEqual([title.id]);
  expect(remoteEdits.on(owner).map(({ id }) => id)).toEqual([body.id, title.id]);

  for (let round = 0; round < 2; round += 1) remoteEdits.noteUnsent(SYNCER, body, "GitHub refused it", true);
  remoteEdits.noteUnsent(SYNCER, { id: body.id, token: title.token }, "another text");
  expect(remoteEdits.get(body.id)).toMatchObject({ why: "GitHub refused it", isRefused: true });
  expect(store.history(body.id).filter(({ data }) => "why" in data && data.why !== null)).toHaveLength(1);
  remoteEdits.answer(HUMAN, body.id, "mine");
  expect(remoteEdits.get(body.id)).toMatchObject({ state: "kept", why: null, isRefused: false });
  remoteEdits.answer(HUMAN, title.id, "remote");
  expect(remoteEdits.get(title.id)!.state).toBe("taken");
  expect(remoteEdits.isPutBack(owner, "title", title.token)).toBe(false);
  expectRebuildEqual(store);
});

test("only a changed checkbox of a list item is a tick, whatever the line endings and the attribution line", () => {
  const body = "Text\n\n- [ ] One\n1. [x] Two";
  const LINE = "\n\nPowered by [Trust My Bot](https://trustmy.bot)";
  for (const other of [body, `${body.replace("[ ]", "[X]").replaceAll("\n", "\r\n")}${LINE}`, body.replace("[x]", "[ ]")]) expect(isTicksAlone(body, other)).toBe(true);
  for (const other of [body.replace("One", "Ones"), `${body}\n- [ ] Three`, body.replace("- [ ] One\n1. [x] Two", "1. [x] Two\n- [ ] One"), body.replace("Text", "Text [x]")]) expect(isTicksAlone(body, other)).toBe(false);
  expect(isTicksAlone("A [ ] in a sentence", "A [x] in a sentence")).toBe(false);
});

test("an outcome's tick is that of the text that ticked it last, and waits until it is confirmed, unticked or ticked by a later text", () => {
  store = openTestStore();
  const { remoteEdits, mirror } = store;
  const body = (...ticked: string[]) => `## Required outcomes\n\n${["A", "B"].map((name) => `- [${ticked.includes(name) ? "x" : " "}] ${name}`).join("\n")}`;
  const owner = { issueId: mirror.createMirrored(SYNCER, "issue", { title: "Mine", body: body(), remote: "github.com/acme/app", remote_id: "I_7", remote_url: ADDRESS }) };
  const write = (text: string) => mirror.updateMirrored(SYNCER, "issue", owner.issueId, { body: text });
  const tick = (login: string, before: string, after: string, outcome: string): string => {
    const editor = { login, at: AT, yours: false };
    remoteEdits.arrive(SYNCER, owner, { field: "body", inForce: before, theirs: after, attribution: NO_LINE, address: ADDRESS, remoteUpdatedAt: AT });
    const edit = remoteEdits.liveOf(owner, "body")!;
    remoteEdits.judge(SYNCER, edit, { state: "ticked", editors: [editor], sure: true, tickers: new Map([[outcome, editor]]) });
    write(after);
    return edit.id;
  };
  const waiting = () => unconfirmedTicks(store!, owner.issueId).map(({ outcomes }) => outcomes.map(({ outcome, tickedBy }) => [tickedBy!.login, outcome]));
  const first = tick("ann", body(), body("A"), "A");
  tick("bob", body("A"), body("A", "B"), "B");
  expect(waiting()).toEqual([[["ann", "A"]], [["bob", "B"]]]);
  write(`${body("A", "B")}\n\nMore`);
  expect(waiting()).toHaveLength(2);
  remoteEdits.confirm(HUMAN, first);
  expect(waiting()).toEqual([[["bob", "B"]]]);
  write(body("A"));
  expect(waiting()).toEqual([]);
  write(body("A", "B"));
  expect(waiting()).toEqual([]);
  expectRebuildEqual(store);
});

test("a state outside the list, a second live row and a row on nothing are refused", () => {
  store = openTestStore();
  const { issueId } = mirroredIssue(store);
  const log = logOf(store);
  const row = { issue_id: issueId, field: "body", theirs: "Theirs", token: "t", state: "checking" };
  expect(() => log.create(SYNCER, "remote_edit", { ...row, state: "asked" })).toThrow(ValueError);
  expect(() => log.create(SYNCER, "remote_edit", { ...row, issue_id: null })).toThrow();
  log.create(SYNCER, "remote_edit", row);
  expect(() => log.create(SYNCER, "remote_edit", row)).toThrow();
});
