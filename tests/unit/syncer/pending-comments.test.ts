// A queued note or decision is posted on its issue on GitHub once, and its row stays the record's own, however the send ends. GitHub is a
// stand-in: no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { PendingPost, Store } from "../../../src/engine/index.ts";
import type { Answer } from "../../../src/syncer/index.ts";
import { runTool } from "../../lib/record.ts";
import { IssuesStandIn, type RawIssue, refusal, timedOut, unreachable } from "./issues-stand-in.ts";
import { openedStore, dir, REMOTE, set, setUpEachTest } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const HUMAN = { kind: "human" } as const;
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const LONG_AFTER_MS = 180_000;
const HUMAN_LINE = "Powered by [Trust My Bot](https://trustmy.bot)";

let github: IssuesStandIn;
let store: Store;
let time: number;
/** An issue GitHub had before anything was posted. */
let there: string;

const later = (ms = 60_000) => void setSystemTime(new Date((time += ms)));
const syncLater = async () => (later(), github.sync());
const push = (...kinds: string[]) => set("sync", { issues: { direction: "bidirectional", push: kinds } });

beforeEach(async () => {
  time = Date.parse("2026-12-01T00:00:00Z");
  later(0);
  store = openedStore();
  github = new IssuesStandIn();
  set("account", "me");
  push("issues", "notes", "decisions");
  github.open({ title: "There", body: "" });
  await github.sync();
  there = store.mirror.findMirrored("issue", "I1")!.id;
  later();
});
afterEach(() => void setSystemTime());

const tool = async (name: string, input: Record<string, unknown>) => (await runTool(name, store, HUMAN, input, { projectDir: dir })) as Record<string, any>;
const write = async (body = "A thought\nof two lines", kind: "note" | "decision" = "note", issue = there) => String((await tool("issue_note", { issue_id: issue, kind, body })).id);
const rowOf = (id: string) => store.mirror.rowOf("comment", id)!;
const postOf = (id: string): PendingPost => store.pendingPosts.liveOf({ commentId: id })!;
const rowCount = (issue = there) => store.listComments(issue).length;

describe("a queued note or decision", () => {
  test.each(["note", "decision"] as const)("%s is one comment after the next sync, and its row stays as written but for where the comment is", async (kind) => {
    const id = await write(undefined, kind);
    const before = rowOf(id);
    expect(await syncLater()).toMatchObject([{ ok: true, postedComments: 1 }]);
    const created = new Date(time).toISOString().replace(".000Z", "Z");
    expect(github.commented).toEqual([{ path: "repos/trustmybot/tmb/issues/1/comments", body: `A thought\nof two lines\n\n${HUMAN_LINE}` }]);
    const after = { ...before, remote: REMOTE, remote_id: "C1", url: `https://${REMOTE}/issues/1#issuecomment-1`, remote_created_at: created, remote_updated_at: created };
    expect(rowOf(id)).toEqual(after);
    expect(store.pendingPosts.lastSent({ commentId: id })).toMatchObject({ state: "sent", why: null, sendingUntil: null });

    github.comments[0]!.body = "Edited there";
    later();
    github.comments[0]!.updated_at = new Date(time).toISOString();
    for (let round = 0; round < 2; round++) await syncLater();
    expect(github.commented).toHaveLength(1);
    expect(rowCount()).toBe(1);
    expect(rowOf(id)).toEqual(after);
  });

  test("on an issue this sync opens goes up in the same sync, in the order written", async () => {
    const issue = String((await tool("issue_create", { title: "Mine", body: "" })).id);
    const ids = [await write("One", "note", issue), await write("Two", "decision", issue)];
    expect(await syncLater()).toMatchObject([{ posted: 1, postedComments: 2 }]);
    expect(github.commented.map(({ path, body }) => [path, body.split("\n")[0]])).toEqual([["repos/trustmybot/tmb/issues/2/comments", "One"], ["repos/trustmybot/tmb/issues/2/comments", "Two"]]);
    expect(ids.map((id) => rowOf(id).remote_id)).toEqual(["C1", "C2"]);
    await syncLater();
    expect(github.comments).toHaveLength(2);
    expect(rowCount(issue)).toBe(2);
  });

  test("on an issue whose own send lost its answer waits, says so, and goes up once the issue is found", async () => {
    const issue = String((await tool("issue_create", { title: "Mine", body: "" })).id);
    const id = await write("One", "note", issue);
    github.inTheWay.landed = () => refusal(502, "Bad gateway");
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("its issue is not on GitHub yet") });
    await syncLater();
    expect(github.comments.map(({ html_url }) => html_url)).toEqual([`https://${REMOTE}/issues/2#issuecomment-1`]);
  });

  test("a comment somebody writes on GitHub still comes in as before", async () => {
    await write();
    github.comment(1, "From GitHub", "stranger");
    await syncLater();
    github.comment(1, "Mine, by hand");
    await syncLater();
    expect(store.listComments(there).map(({ kind, body }) => [kind, body]).sort()).toEqual([["comment", "From GitHub"], ["comment", "Mine, by hand"], ["note", "A thought\nof two lines"]]);
  });
});

describe("what is not sent", () => {
  test.each([["notes", "decision", "note"], ["decisions", "note", "decision"]] as const)("with only %s named, a %s is not, though it was queued before, nor once both are", async (named, held, sent) => {
    const [heldId, sentId] = [await write("Held", held), await write("Sent", sent)];
    push(named);
    await syncLater();
    expect(github.commented.map(({ body }) => body.split("\n")[0])).toEqual(["Sent"]);
    expect(rowOf(sentId).remote_id).toBe("C1");
    expect(postOf(heldId)).toBeNull();
    push("notes", "decisions");
    await syncLater();
    expect(github.commented).toHaveLength(1);
    expect(rowOf(heldId).remote_id).toBeNull();
  });

  test("one held by a setting says why also while sync is off", async () => {
    const id = await write();
    set("sync", { enabled: false, issues: { direction: "bidirectional", push: ["notes"] } });
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("sync.enabled is false") });
    expect(github.commented).toEqual([]);
  });

  test("one written while its kind was not named is not sent once it is", async () => {
    push("issues");
    await write();
    push("issues", "notes", "decisions");
    await syncLater();
    expect(github.commented).toEqual([]);
  });

  test("one whose issue is gone is refused with why", async () => {
    const id = await write();
    store.mirror.updateMirrored(SYNCER, "issue", there, { remote_gone_at: new Date(time).toISOString() });
    github.issues.length = 0;
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "refused", why: expect.stringContaining("gone from GitHub") });
    expect(github.commented).toEqual([]);
  });

  test("one whose text holds a bare record id is refused with the id", async () => {
    const id = await write(`As in ${there}`);
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "refused", why: expect.stringContaining(there) });
    expect(github.commented).toEqual([]);
  });

  test.each([["partial", "listing", refusal(500, "no")], ["cut in the comments", "commentListing", refusal(500, "no")], ["failed", "listing", unreachable]] as const)("a sync that is %s posts none", async (_, list, answer) => {
    const id = await write();
    github.inTheWay[list] = () => answer;
    await syncLater();
    expect(github.commented).toEqual([]);
    expect(postOf(id).state).toBe("waiting");
  });

  test("none goes after an issue's send was stopped for want of a network", async () => {
    const id = await write();
    await tool("issue_create", { title: "Mine", body: "" });
    github.inTheWay.opening = () => unreachable;
    await syncLater();
    expect(github.commented).toEqual([]);
    expect(postOf(id).state).toBe("waiting");
  });
});

describe("a send with no recorded answer", () => {
  const lost: [string, Answer][] = [["a timeout", timedOut], ["a server's error", refusal(502, "Bad gateway")], ["an answer that cannot be read", { sent: true, status: 201, headers: {}, body: "<html>" }]];

  test.each(lost)("after %s, a comment that landed is found by the next sync, and none is sent again", async (_, answer) => {
    const id = await write();
    github.inTheWay.commentLanded = () => answer;
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "sending", why: expect.any(String) });
    await syncLater();
    expect(github.commented).toHaveLength(1);
    expect(rowOf(id)).toMatchObject({ remote_id: "C1", kind: "note", body: "A thought\nof two lines" });
    expect(rowCount()).toBe(1);
    expect(store.pendingPosts.lastSent({ commentId: id })!.state).toBe("sent");
  });

  test.each(lost)("after %s, a comment that never landed is sent again by a sync some minutes on, and not before", async (_, answer) => {
    const id = await write();
    github.inTheWay.commenting = () => answer;
    await syncLater();
    delete github.inTheWay.commenting;
    later(118_000);
    await github.sync();
    expect(github.commented).toHaveLength(1);
    expect(postOf(id).state).toBe("sending");
    later(3_000);
    await github.sync();
    expect(github.commented).toHaveLength(2);
    expect(github.comments).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("C1");
  });

  test("another process's sync that reads the comment first ties it, and the late answer changes nothing", async () => {
    const id = await write();
    let tied: unknown;
    github.inTheWay.commentLanded = async () => {
      delete github.inTheWay.commentLanded;
      later(LONG_AFTER_MS);
      await github.sync({ lists: ["comments"] });
      tied = rowOf(id).remote_id;
      return undefined;
    };
    await syncLater();
    expect(tied).toBe("C1");
    expect(github.commented).toHaveLength(1);
    expect(rowCount()).toBe(1);
  });

  test("the same words by somebody else, on another issue or from before the send are not taken for it", async () => {
    github.open({ title: "Another", body: "" });
    const id = await write();
    github.inTheWay.commenting = () => timedOut;
    await syncLater();
    delete github.inTheWay.commenting;
    const { body } = github.commented[0]!;
    github.comment(1, body, "stranger");
    github.comment(2, body);
    Object.assign(github.comment(1, body), { created_at: "2026-11-30T00:00:00Z" });
    later(LONG_AFTER_MS);
    await github.sync();
    expect(rowOf(id).remote_id).toBe("C4");
    expect(rowCount()).toBe(3);
  });

  test("two notes with the same text are tied to two comments, the oldest first", async () => {
    const ids = [await write("Same"), await write("Same")];
    github.inTheWay.commentLanded = () => refusal(502, "Bad gateway");
    for (let round = 0; round < 3; round++) await syncLater();
    expect(ids.map((id) => rowOf(id).remote_id)).toEqual(["C1", "C2"]);
    expect(github.commented).toHaveLength(2);
    expect(github.commented).toHaveLength(2);
  });

  test("a partial read of the comments sends nothing again", async () => {
    await write();
    github.inTheWay.commenting = () => timedOut;
    await syncLater();
    delete github.inTheWay.commenting;
    github.inTheWay.commentListing = () => refusal(500, "no");
    await syncLater();
    expect(github.commented).toHaveLength(1);
  });
});

test("a lost send by a login the account setting does not name leaves one comment and one row, its line out of the text", async () => {
  github = new IssuesStandIn("bot");
  github.open({ title: "There", body: "" });
  const id = await write();
  github.inTheWay.commentLanded = () => timedOut;
  for (let round = 0; round < 3; round++) await syncLater();
  expect(github.comments).toHaveLength(1);
  expect(rowCount()).toBe(1);
  expect(rowOf(id)).toMatchObject({ remote_id: "C1", body: "A thought\nof two lines" });
});

describe("a note on an issue whose address changed", () => {
  const RENAMED = "trustmybot/renamed";
  const OTHER = "trustmybot/other";
  const WEEK_MS = 8 * 24 * 60 * 60_000;
  const changed = (issue: RawIssue) => void (issue.updated_at = new Date(time + 1000).toISOString());
  const lose = (lands: boolean) => {
    github.inTheWay[lands ? "commentLanded" : "commenting"] = () => (github.inTheWay = {}, timedOut);
  };
  const wholeRead = () => (later(WEEK_MS), github.sync());

  test("waits with the reason while the old name is read, and is posted once tmb is pointed at the new one", async () => {
    github.rename(RENAMED);
    changed(github.issues[0]!);
    await syncLater();
    const id = await write();
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining(`github.com/${RENAMED}`) });
    set("issue_remote", RENAMED);
    await syncLater();
    expect(github.comments).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("C1");
  });

  test.each([[true, "old"], [true, "new"], [false, "old"], [false, "new"]] as const)("whose send was lost (landed: %p) before a rename, the repository read by its %s name, ends as one comment and one row", async (lands, by) => {
    const id = await write();
    lose(lands);
    await syncLater();
    github.rename(RENAMED);
    changed(github.issues[0]!);
    if (by === "new") set("issue_remote", RENAMED);
    for (let round = 0; round < 2; round++) {
      later(LONG_AFTER_MS);
      await github.sync();
    }
    if (!lands && by === "old") {
      expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining(RENAMED) });
      set("issue_remote", RENAMED);
      await syncLater();
    }
    expect(github.comments).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("C1");
    expect(rowCount()).toBe(1);
  });

  test("whose send landed before the issue was transferred is found where the issue is now, though no list shows it", async () => {
    const id = await write();
    lose(true);
    await syncLater();
    github.transfer(github.issues[0]!, OTHER, 9);
    await syncLater();
    expect(github.commented).toHaveLength(1);
    expect(rowOf(id)).toMatchObject({ remote_id: "C1", url: `https://github.com/${OTHER}/issues/9#issuecomment-1` });
  });

  test("whose send never landed before the issue was transferred says why it waits, and is posted there once tmb reads that repository", async () => {
    const id = await write();
    lose(false);
    await syncLater();
    github.transfer(github.issues[0]!, OTHER, 9);
    later(LONG_AFTER_MS);
    await github.sync();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("moved on GitHub") });
    await wholeRead();
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining(`no repo here takes its issues from github.com/${OTHER}`) });
    set("issue_remote", OTHER);
    await syncLater();
    expect(github.commented.at(-1)!.path).toBe(`repos/${OTHER}/issues/9/comments`);
    expect(github.comments).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("C1");
  });

  test("whose send was lost, and whose issue is out of reach now, says so and is not sent again", async () => {
    const id = await write();
    lose(true);
    await syncLater();
    const empty: Answer = { sent: true, status: 200, headers: {}, body: "[]" };
    github.inTheWay = { commentListing: () => empty, asking: ({ path }) => (path.includes("/issues/1/comments") ? refusal(404, "Not Found") : undefined) };
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "sending", why: expect.stringContaining("GitHub does not show its issue") });
    github.inTheWay = {};
    await syncLater();
    expect(github.commented).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("C1");
  });
});

describe("the notes and decisions of one issue", () => {
  const firstLines = () => github.comments.map(({ body }) => String(body).split("\r")[0]);
  const failures: [string, boolean, Answer][] = [
    ["a lost connection", false, timedOut],
    ["a lost connection, though it landed", true, timedOut],
    ["GitHub's error", false, refusal(502, "Bad gateway")],
    ["GitHub's error, though it landed", true, refusal(502, "Bad gateway")],
    ["no network", false, unreachable],
    ["refused access", false, refusal(403, "User is blocked")],
    ["the rate limit", false, refusal(429, "slow down", { "retry-after": "1" })],
    ["a move", false, refusal(307, "Moved")],
  ];

  test.each(failures)("go up in the order written after the first met %s", async (_, lands, answer) => {
    for (const [body, kind] of [["One", "note"], ["Two", "decision"], ["Three", "note"]] as const) await write(body, kind);
    github.inTheWay = { [lands ? "commentLanded" : "commenting"]: () => answer };
    await syncLater();
    expect(github.commented).toHaveLength(1);
    github.inTheWay = {};
    await write("Four");
    for (let round = 0; round < 3; round++) await syncLater();
    expect(firstLines()).toEqual(["One", "Two", "Three", "Four"]);
  });

  test("written after one whose lost send is not settled yet wait for it, and those of another issue do not", async () => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    const first = await write("One");
    github.inTheWay = { commenting: () => refusal(502, "Bad gateway") };
    await syncLater();
    const { id } = postOf(first);
    store.pendingPosts.update(SYNCER, id, { sendingUntil: new Date(time + 100_000).toISOString() });
    const second = await write("Two");
    await write("Elsewhere", "note", store.mirror.findMirrored("issue", other.node_id)!.id);
    github.inTheWay = {};
    await syncLater();
    expect(firstLines()).toEqual(["Elsewhere"]);
    expect(postOf(second)).toMatchObject({ state: "waiting", why: expect.stringContaining("in the order they were written") });
    later(200_000);
    await github.sync();
    expect(firstLines()).toEqual(["Elsewhere", "One", "Two"]);
  });

  test("refused for good at each try hold back no other issue, though newer ones are written there", async () => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    const elsewhere = store.mirror.findMirrored("issue", other.node_id)!.id;
    await write("Blocked");
    github.inTheWay.commenting = ({ body }) => (String(body).startsWith("Blocked") ? refusal(403, "User is blocked") : undefined);
    await syncLater();
    for (const body of ["One", "Two"]) {
      await write(`${body} behind it`);
      await write(body, "note", elsewhere);
      await syncLater();
    }
    expect(firstLines()).toEqual(["One", "Two"]);
  });
});

describe("a refusal", () => {
  test.each([["locked", refusal(403, "Unable to create comment because issue is locked.")], ["deleted", refusal(410, "This issue was deleted")]])("as its issue is %s holds back only that issue's own", async (_, answer) => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    const elsewhere = store.mirror.findMirrored("issue", other.node_id)!.id;
    const ids = [await write("One"), await write("Two", "decision"), await write("Three", "note", elsewhere)];
    github.inTheWay.commenting = ({ body }) => (String(body).startsWith("Three") ? undefined : answer);
    await syncLater();
    expect(github.commented.map(({ body }) => body.split("\n")[0])).toEqual(["One", "Three"]);
    expect(ids.slice(0, 2).map((id) => postOf(id))).toMatchObject(Array(2).fill({ state: "waiting", why: expect.stringContaining("GitHub refused access") }));
    delete github.inTheWay.commenting;
    await syncLater();
    expect(github.comments.map(({ body }) => body.split("\r")[0])).toEqual(["Three", "One", "Two"]);
  });

  test.each([[403, "Resource not accessible by personal access token"], [404, "Not Found"]])("of access with %d stops the queue, and each is posted once access is back", async (status, said) => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    await write("One");
    await write("Two", "decision", store.mirror.findMirrored("issue", other.node_id)!.id);
    github.inTheWay.commenting = () => refusal(status, said);
    await syncLater();
    expect(github.commented).toHaveLength(1);
    delete github.inTheWay.commenting;
    await syncLater();
    expect(github.comments).toHaveLength(2);
  });

  test("of access for only the first note, lasting, holds back no other for good", async () => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    const blocked = await write("Blocked");
    const second = await write("Second", "decision", store.mirror.findMirrored("issue", other.node_id)!.id);
    github.inTheWay.commenting = ({ body }) => (String(body).startsWith("Blocked") ? refusal(403, "User is blocked") : undefined);
    await syncLater();
    expect(postOf(second)).toMatchObject({ state: "waiting", why: "held back with another post, as GitHub refused access (403): User is blocked; a later sync tries again" });
    await syncLater();
    expect(rowOf(second).remote_id).toBe("C1");
    expect(postOf(blocked)).toMatchObject({ state: "waiting", why: "GitHub refused access (403): User is blocked; a later sync tries again" });
  });

  test("with 404 of an issue that is gone does not stop the others", async () => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    await write("One");
    await write("Two", "note", store.mirror.findMirrored("issue", other.node_id)!.id);
    github.issues.shift();
    await syncLater();
    expect(github.comments).toHaveLength(1);
  });

  test.each([[422, "Body is too long"]])("of the text with %d is kept in GitHub's words, and does not stop the queue", async (status, said) => {
    const [first, second] = [await write("One"), await write("Two")];
    github.inTheWay.commenting = ({ body }) => (String(body).startsWith("One") ? refusal(status, said) : undefined);
    await syncLater();
    await syncLater();
    expect(postOf(first)).toMatchObject({ state: "refused", why: `GitHub refused it (${status}): ${said}`, sent: null });
    expect(rowOf(first).remote_id).toBeNull();
    expect(rowOf(second).remote_id).toBe("C1");
    expect(github.commented).toHaveLength(2);
  });

  test("by the rate limit stops the queue and keeps the wait", async () => {
    await write("One");
    await write("Two");
    github.inTheWay.commenting = () => refusal(429, "slow down", { "retry-after": "600" });
    await syncLater();
    delete github.inTheWay.commenting;
    await syncLater();
    expect(github.commented).toHaveLength(1);
    later(660_000);
    await github.sync();
    expect(github.comments).toHaveLength(2);
  });
});

test("a note gets a remote only while its post is under way, and never changes after", async () => {
  const id = await write();
  const tie = () => store.mirror.updateMirrored(SYNCER, "comment", id, { remote: REMOTE, remote_id: "C9" });
  expect(tie).toThrow("is local");
  await syncLater();
  expect(tie).toThrow("only a comment follows the remote");
});
