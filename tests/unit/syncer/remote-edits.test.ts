// An edit on GitHub of a text of the user's comes into the record only once GitHub says that the user made it; somebody else's stays
// beside it, as one open row. GitHub is a stand-in: no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { RemoteEdit, Store } from "../../../src/engine/index.ts";
import { Folder } from "../../../src/syncer/index.ts";
import { judgeEdit } from "../../../src/syncer/remote-edits.ts";
import type { TextVersion } from "../../../src/syncer/text-edits.ts";
import { runTool } from "../../lib/record.ts";
import { asksEdits, IssuesStandIn, type RawIssue, refusal } from "./issues-stand-in.ts";
import { changes, dir, emptySyncRow, item, openedStore, queryRecord, REMOTE, set, settings, setUpEachTest } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const HUMAN = { kind: "human" } as const;
const WEEK_MS = 8 * 24 * 60 * 60_000;
const LINE = "Powered by [Trust My Bot](https://trustmy.bot)";

let github: IssuesStandIn;
let store: Store;
let time: number;

const later = (ms = 60_000) => void setSystemTime(new Date((time += ms)));
const syncLater = async (more?: Parameters<IssuesStandIn["sync"]>[0]) => (later(), github.sync(more));
const tool = async (name: string, input: Record<string, unknown>) => (await runTool(name, store, HUMAN, input, { projectDir: dir, remoteIssues: github.writer })) as Record<string, any>;
const eventCount = () => Number(queryRecord("SELECT count(*) AS n FROM events")[0]!.n);
const editRows = () => queryRecord("SELECT id, issue_id, comment_id, field, theirs, state, token, editors, sure FROM remote_edits ORDER BY id").map((row) => ({ ...row, editors: JSON.parse(row.editors) }) as Record<string, any>);
const editAsks = () => github.asked.filter(asksEdits).length;
const iso = () => new Date(time).toISOString().replace(".000Z", "Z");
const mirrored = (kind: "issue" | "comment", remoteId: string) => store.mirror.findMirrored(kind, remoteId)!;

/** One text of the user's: the item on GitHub that holds it, its field, and its row in the record. */
type Text = { on: RawIssue; field: "title" | "body"; row: () => Record<string, any> };
const TEXTS = ["an issue's title", "an issue's body", "a comment", "a posted note", "a posted decision"] as const;

beforeEach(async () => {
  time = Date.parse("2026-12-01T00:00:00Z");
  later(0);
  store = openedStore();
  github = new IssuesStandIn();
  set("account", "me");
  set("sync", { issues: { direction: "bidirectional", push: ["notes", "decisions", "fields"] } });
  github.open({ title: "Mine", body: `First words\n\n${LINE}` });
  github.comment(1, "Mine", "me");
  await github.sync();
});
afterEach(() => void setSystemTime());

async function textOf(name: (typeof TEXTS)[number]): Promise<Text> {
  if (name === "an issue's title" || name === "an issue's body") return { on: github.issues[0]!, field: name === "an issue's title" ? "title" : "body", row: () => mirrored("issue", "I1") };
  if (name === "a comment") return { on: github.comments[0]!, field: "body", row: () => mirrored("comment", "C1") };
  await tool("issue_note", { issue_id: mirrored("issue", "I1").id, kind: name === "a posted note" ? "note" : "decision", body: "Mine" });
  await syncLater();
  return { on: github.comments[1]!, field: "body", row: () => mirrored("comment", "C2") };
}
const inForce = ({ row, field }: Text) => ({ text: row()[field], decided_by: row().decided_by, agent_family: row().agent_family });

describe("the user's own edit", () => {
  test.each(TEXTS)("of %s is in the record at the end of the poll that read it, by an event that names them and its time", async (name) => {
    const text = await textOf(name);
    later();
    github.edit(text.on, { [text.field]: "Mine, later" });
    const edited = iso();
    expect(await syncLater()).toMatchObject([{ ok: true }]);
    expect(text.row()[text.field]).toBe("Mine, later");
    const event = store.history(String(text.row().id)).findLast(({ data }) => text.field in data)!;
    expect(event.actor).toEqual({ kind: "tmb", source: "syncer", remote: "me" });
    expect(event.data.remote_updated_at).toBe(edited);
    expect(editRows()).toMatchObject([{ field: text.field, state: "taken", sure: 1, editors: [{ login: "me", at: edited }] }]);
    const [events, asks] = [eventCount(), editAsks()];
    await syncLater();
    expect([eventCount(), editAsks()]).toEqual([events, asks]);
  });

  test("counts by the login gh is signed in as where no account is set, and with neither known an edit comes in as it did before", () => {
    const [issue] = changes().issues;
    const fold = (title: string, remoteUpdatedAt?: string) => {
      const folder = new Folder(store, ".", false, { ...settings(), account: null });
      folder.fold(changes({ comments: [], pullRequests: [], issues: [{ ...issue!, ...item("I9", `https://${REMOTE}/issues/9`, remoteUpdatedAt), number: 9, title, author: "me" }] }));
      return mirrored("issue", "I9").title;
    };
    fold("Mine");
    expect(fold("Taken", "2026-12-02T00:00:00Z")).toBe("Taken");
    expect(editRows()).toEqual([]);
    const row = store.mirror.syncRows(REMOTE).find(({ list }) => list === "backfills") ?? emptySyncRow(REMOTE, "backfills");
    store.mirror.putSyncRow({ ...row, resume: JSON.stringify({ account: "me", kinds: {} }) });
    expect(fold("Not taken yet", "2026-12-03T00:00:00Z")).toBe("Taken");
    expect(editRows()).toMatchObject([{ state: "checking", theirs: "Not taken yet" }]);
  });

  test("that settles the last outcome closes the issue, and somebody else's does not", async () => {
    const open = "## Required outcomes\n\n- [ ] It works";
    github.edit(github.issues[0]!, { body: open });
    await syncLater();
    const { id } = mirrored("issue", "I1");
    const taskId = store.appendTask({ kind: "agent", role: "planner", host: "host-a" }, { issueId: String(id), title: "Work", state: "in_progress" });
    store.updateTask(HUMAN, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
    later();
    github.edit(github.issues[0]!, { body: open.replace("[ ]", "[x]") }, "ann");
    await syncLater();
    expect(github.issues[0]!.state).toBe("open");
    later();
    github.edit(github.issues[0]!, { body: open });
    await syncLater();
    later();
    github.edit(github.issues[0]!, { body: open.replace("[ ]", "[x]") });
    await syncLater();
    expect(String(mirrored("issue", "I1").body)).toContain("[x]");
    expect(github.issues[0]!.state).toBe("closed");
  });
});

describe("somebody else's edit", () => {
  test.each(TEXTS)("of %s leaves the record's text and attribution, and one open row with theirs, also under a later edit of the user's", async (name) => {
    const text = await textOf(name);
    const before = inForce(text);
    later();
    github.edit(text.on, { [text.field]: "Theirs" }, "ann");
    const first = iso();
    await syncLater();
    expect(inForce(text)).toEqual(before);
    expect(editRows()).toMatchObject([{ field: text.field, theirs: "Theirs", state: "open", sure: 1, editors: [{ login: "ann", at: first }] }]);
    const events = eventCount();
    await syncLater();
    expect(eventCount()).toBe(events);

    later();
    github.edit(text.on, { [text.field]: "Mine over theirs" });
    await syncLater();
    expect(inForce(text)).toEqual(before);
    expect(editRows()).toMatchObject([{ theirs: "Mine over theirs", state: "open", editors: [{ login: "ann", at: first }] }]);
  });

  test("of a comment that comes in by a listener's event is one open row at the end of it", async () => {
    later();
    github.edit(github.comments[0]!, { body: "Theirs" }, "ann");
    expect(await syncLater({ lists: ["comments", "review_comments"] })).toMatchObject([{ ok: true }]);
    expect(mirrored("comment", "C1").body).toBe("Mine");
    expect(editRows()).toMatchObject([{ comment_id: mirrored("comment", "C1").id, theirs: "Theirs", state: "open" }]);
    expect(store.mirror.syncRows(REMOTE).every(({ claimedBy }) => claimedBy === null)).toBe(true);
  });

  test("that comes with the answer to a change of another field is noted, and open after the next poll", async () => {
    const { id } = mirrored("issue", "I1");
    const before = { ...mirrored("issue", "I1") };
    later();
    github.edit(github.issues[0]!, { title: "Their title", body: "Theirs" }, "ann");
    await tool("issue_update", { id, labels: ["area/tests"] });
    expect(mirrored("issue", "I1")).toMatchObject({ title: before.title, body: before.body, decided_by: before.decided_by, labels: '["area/tests"]' });
    expect(editRows()).toMatchObject([{ field: "title", state: "checking" }, { field: "body", state: "checking" }]);
    await syncLater();
    expect(mirrored("issue", "I1")).toMatchObject({ title: before.title, body: before.body, decided_by: before.decided_by });
    expect(editRows()).toMatchObject([{ field: "title", theirs: "Their title", state: "open" }, { field: "body", theirs: "Theirs", state: "open" }]);
  });

  test("holds back a change of the user's to that text, and no other; GitHub showing the user's text again lets it go", async () => {
    const { id } = mirrored("issue", "I1");
    later();
    github.edit(github.issues[0]!, { body: "First words\n\nTheirs" }, "ann");
    await syncLater();
    const sent = github.edits.length;
    await tool("issue_update", { id, body: "Before\n\nFirst words" }).catch(() => undefined);
    await syncLater();
    expect(github.edits).toHaveLength(sent);
    expect(github.issues[0]!.body).toBe("First words\n\nTheirs");
    expect(store.pendingChanges.outstanding(String(id))).toMatchObject([{ field: "body", value: "Before\n\nFirst words", state: "conflict", theirs: { value: "First words\n\nTheirs", changedBy: "ann" } }]);
    await tool("issue_update", { id, title: "New title" });
    expect(github.issues[0]!.title).toBe("New title");

    later();
    github.edit(github.issues[0]!, { body: "First words" }, "ann");
    await syncLater();
    expect(editRows()).toMatchObject([{ state: "gone" }]);
    expect(String(github.issues[0]!.body)).toContain("Before");
    expect(mirrored("issue", "I1").body).toContain("Before");
  });

  test("of somebody else's own text, or of a pull request's, comes in as before", async () => {
    github.open({ title: "Ann's", body: "Hers" }, "ann");
    await syncLater();
    later();
    github.edit(github.issues[1]!, { title: "Bob's now" }, "bob");
    await syncLater();
    expect(mirrored("issue", "I2").title).toBe("Bob's now");
    const [pull] = changes().pullRequests;
    const mine = { ...pull!, ...item("P2", pull!.url), author: "me" };
    const fold = (more: object) => new Folder(store, ".", false, settings()).fold(changes({ issues: [], comments: [], pullRequests: [{ ...mine, ...more }] }));
    fold({ title: "Mine" });
    fold({ title: "Theirs", remoteUpdatedAt: "2026-12-02T00:00:00Z" });
    expect(mirrored("pull_request" as "issue", "P2").title).toBe("Theirs");
    expect(editRows()).toEqual([]);
  });
});

describe("an edit that is not settled at once", () => {
  test("stays noted while GitHub does not answer who made it, and a later poll takes it", async () => {
    github.inTheWay.asking = (request) => (asksEdits(request) ? refusal(502, "Bad gateway") : undefined);
    later();
    github.edit(github.issues[0]!, { body: "Mine, later" });
    await syncLater();
    expect(mirrored("issue", "I1")).toMatchObject({ body: "First words", decided_by: "human" });
    expect(editRows()).toMatchObject([{ theirs: "Mine, later", state: "checking", editors: null }]);
    github.inTheWay = {};
    await syncLater();
    expect(mirrored("issue", "I1").body).toBe("Mine, later");
    expect(editRows()).toMatchObject([{ state: "taken" }]);
  });

  test("keeps the wait GitHub asked for, and is asked about after it", async () => {
    let asks = 0;
    github.inTheWay.asking = (request) => (asksEdits(request) ? ((asks += 1), refusal(429, "slow down", { "retry-after": "600" })) : undefined);
    later();
    github.edit(github.comments[0]!, { body: "Mine, later" });
    await syncLater({ lists: ["comments"] });
    expect(store.mirror.syncRows(REMOTE).some(({ waitUntil }) => waitUntil !== null)).toBe(true);
    await syncLater();
    expect(asks).toBe(1);
    github.inTheWay = {};
    later(600_000);
    await github.sync();
    expect(mirrored("comment", "C1").body).toBe("Mine, later");
  });

  test("is one live row however often the text changes, each with a token of its own, and ends once the text in force is back", async () => {
    const tokens: string[] = [];
    for (const title of ["One", "Two", "Three"]) {
      later();
      github.edit(github.issues[0]!, { title }, "ann");
      await syncLater();
      const rows = editRows();
      expect(rows).toMatchObject([{ theirs: title, state: "open" }]);
      tokens.push(rows[0]!.token);
    }
    expect(new Set(tokens).size).toBe(3);
    expect(editRows()[0]!.editors).toHaveLength(3);
    later();
    github.edit(github.issues[0]!, { title: "Mine" }, "ann");
    await syncLater();
    expect(editRows()).toMatchObject([{ state: "gone" }]);
    expect(mirrored("issue", "I1").title).toBe("Mine");
  });

  test("of an issue deleted on GitHub is not asked about", async () => {
    github.inTheWay.asking = (request) => (asksEdits(request) ? refusal(502, "Bad gateway") : undefined);
    later();
    github.edit(github.issues[0]!, { title: "Theirs" }, "ann");
    await syncLater();
    store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "issue", String(mirrored("issue", "I1").id), { remote_gone_at: iso() });
    github.issues.length = 0;
    const asks = editAsks();
    await syncLater();
    expect(editAsks()).toBe(asks);
  });
});

test("a whole re-read of unchanged items, a note an older tmb published in another form included, writes no event and opens no row", async () => {
  const old = await textOf("a posted note");
  github.comment(1, "**Note:** as an older tmb wrote it");
  await syncLater();
  const older = github.comments[2]!;
  // As an older tmb left it: a note of the record's with its comment's id on GitHub, where it stands in another form and was updated since.
  const note = store.appendComment(HUMAN, { issueId: String(mirrored("issue", "I1").id), kind: "note", body: "As an older tmb wrote it" });
  store.transaction(() => (store as unknown as { log: { update: (...args: unknown[]) => void } }).log.update(HUMAN, "comment", String(mirrored("comment", "C3").id), { remote_id: "C3-before" }));
  (store as unknown as { log: { update: (...args: unknown[]) => void } }).log.update(HUMAN, "comment", note, { remote: mirroredRemote(), remote_id: "C3" });
  store.pendingPosts.dropIssue(HUMAN, String(mirrored("issue", "I1").id), "published already");
  const reread = async () => (later(WEEK_MS), await github.sync());
  await reread();
  expect(editRows()).toEqual([]);
  older.updated_at = iso();
  await reread();
  expect(editRows()).toMatchObject([{ comment_id: note, state: "gone", editors: [], sure: 1 }]);
  const [events, asks] = [eventCount(), editAsks()];
  expect(await reread()).toMatchObject([{ ok: true, fullPass: true }]);
  expect([eventCount(), editAsks()]).toEqual([events, asks]);
  expect(store.mirror.rowOf("comment", note)!.body).toBe("As an older tmb wrote it");
  expect(old.row().body).toBe("Mine");
});
const mirroredRemote = () => String(queryRecord("SELECT remote FROM issues WHERE remote_id = 'I1'")[0]!.remote);

describe("what GitHub's answer says of an edit", () => {
  const version = (login: string | null, text: string | null, minute = 0): TextVersion => ({ login, text, at: `2026-12-01T00:0${minute}:00Z` });
  const judge = (versions: TextVersion[], more = false, theirs = "Theirs") => judgeEdit({ field: "body", theirs } as RemoteEdit, "Mine", { kind: "read", versions, more }, new Set(["me"]));
  test.each([
    ["never edited", [], false, { state: "gone", editors: [], sure: true }],
    ["no version, though there are more", [], true, { state: "open", editors: [], sure: false }],
    ["the user alone since the text in force", [version("me", "Theirs", 1), version("me", `Mine\n\n${LINE}`)], false, { state: "taken", editors: [{ login: "me" }], sure: true }],
    ["an earlier edit of somebody else's, under the text in force", [version("me", "Theirs", 2), version("me", "Mine", 1), version("ann", "Older")], false, { state: "taken" }],
    ["every version the user's, none as the record holds it", [version("me", "Theirs", 1), version("me", "Another form")], false, { state: "taken" }],
    ["the same with versions left out", [version("me", "Theirs", 1), version("me", "Another form")], true, { state: "open", editors: [], sure: false }],
    ["an account GitHub no longer names", [version(null, "Theirs", 1), version("me", "Mine")], false, { state: "open", editors: [{ login: null }], sure: true }],
    ["the text in force again since it was read", [version("ann", "Mine", 2), version("ann", "Theirs", 1), version("me", "Mine")], false, { state: "gone", editors: [{ login: "ann" }] }],
    ["the user's own later text, which the next poll reads", [version("me", "Later", 1), version("me", "Mine")], false, { state: "open", editors: [], sure: false }],
  ] as const)("%s", (_name, versions, more, expected) => {
    expect(judge([...versions], more)).toMatchObject(expected as object);
  });

  test("a server that does not say leaves it open, and no answer leaves it to be asked again", () => {
    const edit = { field: "title", theirs: "Theirs" } as RemoteEdit;
    expect(judgeEdit(edit, "Mine", { kind: "not_said" }, new Set(["me"]))).toEqual({ state: "open", editors: [], sure: false });
    expect(judgeEdit(edit, "Mine", { kind: "missed" }, new Set(["me"]))).toBeNull();
    expect(judgeEdit(edit, "Mine", undefined, new Set(["me"]))).toBeNull();
  });
});
