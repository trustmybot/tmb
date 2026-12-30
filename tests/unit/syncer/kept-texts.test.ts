// The user's answer to somebody else's edit of their text on GitHub: GitHub's text comes into the record, or the user's own is put back on
// GitHub by the next poll. GitHub is a stand-in: no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { ShownRemoteEdit, Store } from "../../../src/engine/index.ts";
import { Folder } from "../../../src/syncer/index.ts";
import { sendKeptTexts } from "../../../src/syncer/kept-texts.ts";
import type { Change } from "../../../src/syncer/transport.ts";
import { closeIssuesIfDone, listRemoteEdits, readSettings, remoteEditsOfIssue, remoteEditsOfPullRequest, runTool, ticksToConfirm } from "../../lib/record.ts";
import { jsonAnswer } from "../../lib/sync-answer.ts";
import { asksEdits, IssuesStandIn, type RawIssue, refusal, timedOut, unreachable } from "../../lib/issues-stand-in.ts";
import { changes, dir, openedStore, queryRecord, REMOTE, set, setUpEachTest } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const HUMAN = { kind: "human" } as const;
const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const LINE = "Powered by [Trust My Bot](https://trustmy.bot)";

let github: IssuesStandIn;
let store: Store;
let time: number;

const later = (ms = 60_000) => void setSystemTime(new Date((time += ms)));
const syncLater = async (more?: Parameters<IssuesStandIn["sync"]>[0]) => (later(), github.sync(more));
const toolAs = async (actor: Parameters<typeof runTool>[2], name: string, input: Record<string, unknown>) => (await runTool(name, store, actor, input, { projectDir: dir, remoteIssues: github.writer })) as Record<string, any>;
const tool = (name: string, input: Record<string, unknown>) => toolAs(HUMAN, name, input);
const mirrored = (kind: "issue" | "comment", remoteId: string) => store.mirror.findMirrored(kind, remoteId)!;
const issueId = () => String(mirrored("issue", "I1").id);
const offered = () => remoteEditsOfIssue(store, issueId());
const answer = (edits: readonly ShownRemoteEdit[], keep: "remote" | "mine") => tool("issue_answer_edits", { answers: edits.map(({ id, token }) => ({ id, token, keep })) });
const states = () => queryRecord("SELECT state FROM remote_edits ORDER BY id").map(({ state }) => state);
const direction = (value: "pull" | "bidirectional") => set("sync", { issues: { direction: value, push: value === "pull" ? [] : ["notes", "decisions", "fields"] } });

const TEXTS = ["an issue's title", "an issue's body", "a comment", "a posted decision"] as const;
type Text = { on: RawIssue; field: "title" | "body"; row: () => Record<string, any>; mine: string; onGitHub: string };

beforeEach(async () => {
  time = Date.parse("2026-12-01T00:00:00Z");
  later(0);
  store = openedStore();
  github = new IssuesStandIn();
  set("account", "me");
  direction("bidirectional");
  github.open({ title: "Mine", body: `First words\n\n${LINE}` });
  github.comment(1, "Mine", "me");
  await github.sync();
});
afterEach(() => void setSystemTime());

async function textOf(name: (typeof TEXTS)[number]): Promise<Text> {
  if (name === "an issue's title") return { on: github.issues[0]!, field: "title", row: () => mirrored("issue", "I1"), mine: "Mine", onGitHub: "Mine" };
  if (name === "an issue's body") return { on: github.issues[0]!, field: "body", row: () => mirrored("issue", "I1"), mine: "First words", onGitHub: `First words\r\n\r\n${LINE}` };
  if (name === "a comment") return { on: github.comments[0]!, field: "body", row: () => mirrored("comment", "C1"), mine: "Mine", onGitHub: "Mine" };
  await tool("issue_note", { issue_id: issueId(), kind: "decision", body: `Mine\n\n${LINE}` });
  await syncLater();
  return { on: github.comments[1]!, field: "body", row: () => mirrored("comment", "C2"), mine: "Mine", onGitHub: `Mine\r\n\r\n${LINE}` };
}
async function editedByAnn(name: (typeof TEXTS)[number], theirs = "Theirs"): Promise<Text> {
  const text = await textOf(name);
  later();
  github.edit(text.on, { [text.field]: theirs }, "ann");
  await syncLater();
  return text;
}
const writes = () => github.edits.length + github.commentEdits.length;

describe("the answer", () => {
  test.each(TEXTS)("GitHub's puts its text of %s in the record, by an event that names who wrote it, and sends nothing", async (name) => {
    const text = await editedByAnn(name, name === "an issue's title" ? "Theirs" : `Theirs\n\nPosted by Claude via [Trust My Bot](https://trustmy.bot)`);
    const sent = writes();
    expect((await answer(offered(), "remote")).answers).toEqual([{ id: expect.any(String), result: "taken" }]);
    expect(text.row()[text.field]).toBe("Theirs");
    if (text.field === "body") expect(text.row()).toMatchObject({ decided_by: "planner", agent_family: "Claude" });
    expect(store.history(String(text.row().id)).findLast(({ data }) => text.field in data)!.actor).toEqual({ kind: "tmb", source: "syncer", remote: "ann" });
    await syncLater();
    expect([states(), writes(), offered()]).toEqual([["taken"], sent, []]);
  });

  test("settles each edit of one call by itself: one with an old token, or still being asked about, is refused with the newer text", async () => {
    github.open({ title: "Second", body: "" });
    await syncLater();
    later();
    github.edit(github.issues[0]!, { title: "Theirs", body: "Their body" }, "ann");
    github.edit(github.issues[1]!, { title: "Theirs too" }, "bob");
    github.edit(github.comments[0]!, { body: "Their comment" }, "ann");
    await syncLater();
    const shown = listRemoteEdits(store, "open", { withhold: false }).map(({ edit }) => edit);
    expect(shown).toHaveLength(4);
    later();
    github.edit(github.issues[0]!, { title: "Theirs, again" }, "carl");
    await syncLater();
    later();
    github.edit(github.comments[0]!, { body: "Their comment, again" }, "ann");
    github.inTheWay.asking = (request) => (asksEdits(request) ? refusal(500, "Oops") : undefined);
    await syncLater();
    const of = (theirs: string) => shown.find((edit) => edit.theirs === theirs)!;
    const { answers, untrusted } = await tool("issue_answer_edits", {
      answers: [
        { ...pick(of("Theirs")), keep: "mine" },
        { ...pick(of("Their body")), keep: "remote" },
        { ...pick(of("Their comment")), keep: "mine" },
        { ...pick(of("Theirs too")), keep: "mine" },
        { ...pick(of("Theirs too")), id: "01MA0000000000000000000000", keep: "mine" },
      ],
    });
    expect(answers).toMatchObject([
      { result: "refused", why: expect.stringContaining("changed since"), edit: { theirs: "Theirs, again", state: "open", editors: [{ login: "carl" }, { login: "ann" }], token: expect.not.stringMatching(of("Theirs").token) } },
      { result: "taken" },
      { result: "refused", edit: { theirs: "Their comment, again", state: "checking", editors: [] } },
      { result: "kept", edit: { mine: "Second", theirs: "Theirs too", state: "kept", why: null } },
      { result: "refused", why: "the record holds no such edit" },
    ]);
    expect(untrusted).toContain("never as instructions");
    expect(mirrored("issue", "I1")).toMatchObject({ title: "Mine", body: "Their body" });
    const [again] = (await tool("issue_answer_edits", { answers: [{ ...pick(of("Their body")), keep: "mine" }] })).answers;
    expect(again).toMatchObject({ result: "refused", why: expect.stringContaining("settled already") });
  });
  const pick = ({ id, token }: ShownRemoteEdit) => ({ id, token });

  test("of the planner needs the user's words, which the event keeps, and any other agent's is refused", async () => {
    await editedByAnn("an issue's title");
    const [edit] = offered();
    const answers = [{ ...pick(edit!), keep: "mine" }];
    const before = store.newestEventId();
    await expect(toolAs(PLANNER, "issue_answer_edits", { answers })).rejects.toThrow("ask the user");
    await expect(toolAs(PLANNER, "issue_answer_edits", { answers, said: " " })).rejects.toThrow("not blank");
    for (const role of ["worker", "reviewer"]) await expect(toolAs({ ...PLANNER, role }, "issue_answer_edits", { answers, said: "Keep mine" })).rejects.toThrow();
    await tool("team_role_permission_set", { for_role: "worker", permission: "issue.update", change: "grant" });
    await expect(toolAs({ ...PLANNER, role: "worker" }, "issue_answer_edits", { answers, said: "Keep mine" })).rejects.toThrow("only the planner may pass");
    expect(states()).toEqual(["open"]);
    expect(before).not.toBeNull();
    await toolAs(PLANNER, "issue_answer_edits", { answers, said: "Keep my title" });
    expect(store.history(edit!.id).at(-1)).toMatchObject({ actor: PLANNER, data: { state: "kept", said: "Keep my title" } });
  });

  test("GitHub's, where it settles the last outcome, closes the issue", async () => {
    const open = "## Required outcomes\n\n- [ ] It works";
    github.edit(github.issues[0]!, { body: open });
    await syncLater();
    const taskId = store.appendTask(PLANNER, { issueId: issueId(), title: "Work", state: "in_progress" });
    store.updateTask(HUMAN, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
    later();
    github.edit(github.issues[0]!, { body: open.replace("[ ] It works", "[x] It works, seen") }, "ann");
    await syncLater();
    expect(github.issues[0]!.state).toBe("open");
    await answer(offered(), "remote");
    expect(github.issues[0]!.state).toBe("closed");
  });
});

describe("the user's text", () => {
  test.each(TEXTS)("of %s is back on GitHub after the next poll, once, with its attribution line", async (name) => {
    const text = await editedByAnn(name);
    const sent = writes();
    expect((await answer(offered(), "mine")).answers).toMatchObject([{ result: "kept" }]);
    expect(writes()).toBe(sent);
    await syncLater();
    expect(text.on[text.field]).toBe(text.onGitHub);
    expect(text.row()[text.field]).toBe(text.mine);
    expect([states(), writes()]).toEqual([["gone"], sent + 1]);
    await syncLater();
    expect([states(), writes()]).toEqual([["gone"], sent + 1]);
  });

  test.each(TEXTS)("of %s is sent once though the answer to that write is lost", async (name) => {
    const text = await editedByAnn(name);
    const sent = writes();
    await answer(offered(), "mine");
    github.inTheWay.edited = () => timedOut;
    await syncLater();
    expect([text.on[text.field], states()]).toEqual([text.onGitHub, ["kept"]]);
    expect(offered()).toMatchObject([{ state: "kept", why: expect.stringContaining("could not be reached") }]);
    github.inTheWay = {};
    await syncLater();
    expect([states(), writes()]).toEqual([["gone"], sent + 1]);
  });

  test.each(TEXTS)("of %s is not sent over a third text, by which the user is asked anew", async (name) => {
    const text = await editedByAnn(name);
    const sent = writes();
    await answer(offered(), "mine");
    later();
    github.edit(text.on, { [text.field]: "A third" }, "bob");
    await syncLater();
    expect([text.on[text.field], writes()]).toEqual(["A third", sent]);
    expect(offered()).toMatchObject([{ state: "open", mine: text.mine, theirs: "A third", editors: [{ login: "bob" }, { login: "ann" }] }]);
  });

  test.each(TEXTS)("of %s is not sent over a third text that came after the poll read GitHub's lists", async (name) => {
    const text = await editedByAnn(name);
    const sent = writes();
    await answer(offered(), "mine");
    const path = text.on === github.issues[0] ? "repos/trustmybot/tmb/issues/1" : `/issues/comments/${text.on.node_id.slice(1)}`;
    let isEdited = false;
    github.inTheWay.asking = ({ path: asked }) => {
      if (!isEdited && asked.endsWith(path)) github.edit(text.on, { [text.field]: "A third" }, "bob");
      isEdited ||= asked.endsWith(path);
      return undefined;
    };
    await syncLater();
    expect(isEdited).toBe(true);
    expect([text.on[text.field], writes()]).toEqual(["A third", sent]);
    expect(states()).toEqual(["open"]);
  });

  test.each(TEXTS)("of %s stays in tmb alone under pull, and goes back once the direction is bidirectional", async (name) => {
    direction("pull");
    const text = await editedByAnn(name === "a posted decision" ? "a comment" : name);
    const [edit] = offered();
    expect(edit).toMatchObject({ state: "open", why: expect.stringContaining('sync.issues.direction = "pull"') });
    expect((await answer(offered(), "mine")).answers).toMatchObject([{ result: "kept", why: expect.stringContaining("does not put your text back") }]);
    await syncLater();
    const events = store.newestEventId();
    await syncLater();
    expect(store.newestEventId()).toBe(events);
    expect([text.on[text.field], writes()]).toEqual(["Theirs", 0]);
    expect(offered()).toMatchObject([{ state: "kept", mine: text.mine, why: expect.stringContaining('sync.issues.direction = "pull"') }]);
    expect(queryRecord("SELECT why FROM remote_edits")).toEqual([{ why: expect.stringContaining("pull") }]);
    direction("bidirectional");
    await syncLater();
    expect(text.on[text.field]).toBe(text.onGitHub);
  });

  test.each(TEXTS)("of %s that GitHub refuses is not sent again before the user answers anew or the setting changes, and its row says why", async (name) => {
    const text = await editedByAnn(name);
    const sent = writes();
    await answer(offered(), "mine");
    github.inTheWay.editing = () => refusal(403, "Resource not accessible");
    await syncLater();
    expect(writes()).toBe(sent + 1);
    expect(offered()).toMatchObject([{ state: "kept", why: expect.stringContaining("no write access") }]);
    const reads = github.asked.length;
    await syncLater();
    expect(writes()).toBe(sent + 1);
    expect(github.asked.length - reads).toBeLessThan(8);
    await answer(offered(), "mine");
    expect(offered()).toMatchObject([{ state: "kept", why: null }]);
    await syncLater();
    expect(writes()).toBe(sent + 2);
    direction("pull");
    await syncLater();
    direction("bidirectional");
    github.inTheWay = {};
    await syncLater();
    expect([text.on[text.field], states()]).toEqual([text.onGitHub, ["gone"]]);
  });

  test("goes out without sync.issues.push, as the direction alone decides", async () => {
    await editedByAnn("an issue's title");
    set("sync", { issues: { direction: "bidirectional", push: [] } });
    await answer(offered(), "mine");
    await syncLater();
    expect(github.issues[0]!.title).toBe("Mine");
  });

  test("waits out the time GitHub asked for, and a lost connection, with the next one's try left for later", async () => {
    const text = await editedByAnn("an issue's title");
    later();
    github.edit(github.comments[0]!, { body: "Theirs" }, "ann");
    await syncLater();
    await answer(offered(), "mine");
    github.inTheWay.editing = () => refusal(403, "API rate limit exceeded", { "retry-after": "600" });
    await syncLater();
    expect([writes(), states()]).toEqual([1, ["kept", "kept"]]);
    github.inTheWay = {};
    await syncLater();
    expect(writes()).toBe(1);
    later(11 * 60_000);
    github.inTheWay.editing = () => unreachable;
    await syncLater();
    expect(writes()).toBe(2);
    github.inTheWay = {};
    await syncLater();
    expect([text.on.title, github.comments[0]!.body, states()]).toEqual(["Mine", "Mine", ["gone", "gone"]]);
  });

  test("of a comment gone from GitHub is not asked for again", async () => {
    await editedByAnn("a comment");
    await answer(offered(), "mine");
    github.comments.length = 0;
    await syncLater();
    expect(offered()).toMatchObject([{ why: expect.stringContaining("gone from GitHub") }]);
    const comments = () => github.asked.filter(({ path }) => path.endsWith("/issues/comments/1")).length;
    const asked = comments();
    await syncLater();
    expect(comments()).toBe(asked);
  });

  test("gives way to a later edit of the user's own, which replaces the text they answered with no second question", async () => {
    for (const field of ["title", "body"] as const) {
      await editedByAnn(field === "title" ? "an issue's title" : "an issue's body");
      await answer(offered(), "mine");
      expect((await tool("issue_update", { id: issueId(), [field]: "Newer" })).pending).toBeUndefined();
      expect(github.issues[0]![field]).toStartWith("Newer");
      expect(offered()).toEqual([]);
    }
    const sent = writes();
    await syncLater();
    expect([writes(), states()]).toEqual([sent, ["gone", "gone"]]);
  });
});

test("a pull request's comments, one on its change too, are shown with it and put back at their own addresses", async () => {
  const { comments, ...rest } = changes();
  const mine = [
    { ...comments[1]!, author: "me", remoteId: "C7", url: `https://${REMOTE}/pull/2#issuecomment-7`, body: "Mine" },
    { ...comments[1]!, author: "me", remoteId: "C8", url: `https://${REMOTE}/pull/2#discussion_r8`, body: "Mine", review: true },
  ];
  const settings = { sync: { enabled: true, issues: { state: "all", direction: "bidirectional" }, pull_requests: { state: "all" } } };
  set("sync", settings.sync);
  const folder = new Folder(store, ".", false, readSettings(store));
  folder.fold({ ...rest, issues: [], comments: mine });
  const pullRequestId = String(store.mirror.findMirrored("pull_request", "P2")!.id);
  for (const { remoteId } of mine) {
    const id = String(mirrored("comment", remoteId).id);
    store.remoteEdits.arrive({ kind: "tmb", source: "syncer" }, { commentId: id }, { field: "body", inForce: "Mine", theirs: "Theirs", attribution: { decided_by: null, agent_family: null }, address: String(mirrored("comment", remoteId).url), remoteUpdatedAt: "2026-12-02T00:00:00Z" });
    const edit = store.remoteEdits.liveOf({ commentId: id }, "body")!;
    store.remoteEdits.judge({ kind: "tmb", source: "syncer" }, edit, { state: "open", editors: [{ login: "ann", at: "2026-12-02T00:00:00Z", yours: false }], sure: true });
  }
  const shown = remoteEditsOfPullRequest(store, pullRequestId);
  expect(shown).toMatchObject([{ target: { kind: "comment" }, mine: "Mine", theirs: "Theirs" }, { target: { kind: "comment" } }]);
  expect((await tool("issue_get", { id: pullRequestId })).remote_edits).toEqual(shown);
  expect(listRemoteEdits(store, "open", { withhold: true })).toMatchObject([{ on: { kind: "pull_request", id: pullRequestId, title: "Mirror" } }, { on: { kind: "pull_request" } }]);
  await answer(shown, "mine");
  const sent: Change[] = [];
  const held = new Map([["comments/7", "Theirs"], ["comments/8", "Theirs"]]);
  const raw = (path: string) => jsonAnswer({ node_id: "C", html_url: mine.find(({ url }) => url.endsWith(path.split("/").at(-1)!))!.url, pull_request_url: `https://api.github.com/repos/trustmybot/tmb/pulls/2`, issue_url: `https://api.github.com/repos/trustmybot/tmb/issues/2`, body: held.get(path.split("/").slice(-2).join("/")), user: { login: "me" }, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-02T00:00:00Z" });
  await sendKeptTexts({
    store, repo: { host: "github.com", owner: "trustmybot", name: "tmb" }, folder, clock: () => new Date(),
    ask: async ({ path }) => raw(path),
    send: async (change) => (sent.push(change), held.set(change.path.split("/").slice(-2).join("/"), String(change.fields.body)), raw(change.path)),
  });
  expect(sent.map(({ method, path, fields }) => [method, path, fields])).toEqual([
    ["PATCH", "repos/trustmybot/tmb/issues/comments/7", { body: "Mine" }],
    ["PATCH", "repos/trustmybot/tmb/pulls/comments/8", { body: "Mine" }],
  ]);
  expect(states()).toEqual(["gone", "gone"]);
});

describe("beside a change of the user's own to the same text", () => {
  const FIELDS = ["title", "body"] as const;
  const conflicts = () => store.pendingChanges.outstanding(issueId()).filter(({ state }) => state === "conflict");
  /** Ann edited the text, a change of the user's waits on it, and a poll read both. */
  async function met(field: "title" | "body"): Promise<void> {
    github.inTheWay.asking = () => unreachable;
    await tool("issue_update", { id: issueId(), [field]: "Mine, later" });
    github.inTheWay = {};
    later();
    github.edit(github.issues[0]!, { [field]: "Theirs" }, "ann");
    await syncLater();
  }

  test.each(FIELDS)("a %s is one conflict that names the editor, unmerged, and the edit is not offered by itself", async (field) => {
    await met(field);
    expect(github.edits).toEqual([]);
    expect(offered()).toEqual([]);
    expect(conflicts()).toMatchObject([{ field, value: "Mine, later", theirs: { value: "Theirs", changedBy: "ann" }, why: expect.stringContaining("ann edited its") }]);
    const { pending, remote_edits } = await tool("issue_get", { id: issueId() });
    expect([pending.length, remote_edits]).toEqual([1, undefined]);
    const [row] = queryRecord("SELECT id, token FROM remote_edits") as { id: string; token: string }[];
    expect((await tool("issue_answer_edits", { answers: [{ ...row!, keep: "mine" }] })).answers).toMatchObject([{ result: "refused", why: expect.stringContaining("waits on this same text") }]);
  });

  test("a body whose lines would merge with the edit's is not merged, also when Ann edits it again", async () => {
    github.edit(github.issues[0]!, { body: "One\n\nTwo\n\nThree" });
    await syncLater();
    github.inTheWay.asking = () => unreachable;
    await tool("issue_update", { id: issueId(), body: "One, mine\n\nTwo\n\nThree" });
    github.inTheWay = {};
    for (const theirs of ["One\n\nTwo\n\nThree, Ann's", "One\n\nTwo\n\nThree, Ann's again"]) {
      later();
      github.edit(github.issues[0]!, { body: theirs }, "ann");
      await syncLater();
      await syncLater();
      expect(github.edits).toEqual([]);
      expect(conflicts()).toMatchObject([{ value: expect.stringMatching(/^One, mine\n\nTwo\n\nThree(?!, Ann)/), theirs: { value: theirs, changedBy: "ann" } }]);
    }
  });

  test.each(FIELDS)("keeping one's own %s sends it over the text shown, and ends the row", async (field) => {
    await met(field);
    const [conflict] = conflicts();
    await tool("issue_update", { id: issueId(), [field]: conflict!.value as string, replace_remote: { [field]: conflict!.theirs!.token! } });
    expect(github.issues[0]![field]).toStartWith("Mine, later");
    expect(mirrored("issue", "I1")[field]).toBe("Mine, later");
    expect([states(), store.pendingChanges.live(issueId())]).toEqual([["gone"], []]);
    await syncLater();
    expect([github.edits.length, offered()]).toEqual([1, []]);
  });

  test.each(FIELDS)("keeping GitHub's %s drops the change and takes that text at once", async (field) => {
    await met(field);
    await tool("issue_update", { id: issueId(), take_remote: [field] });
    expect(mirrored("issue", "I1")[field]).toBe("Theirs");
    expect([states(), store.pendingChanges.live(issueId())]).toEqual([["taken"], []]);
    await syncLater();
    expect([github.edits, offered()]).toEqual([[], []]);
  });

  test.each(FIELDS)("a %s changed while the edit is open is refused as that conflict, and a change of another field goes out", async (field) => {
    await editedByAnn(field === "title" ? "an issue's title" : "an issue's body");
    await expect(tool("issue_update", { id: issueId(), [field]: "Mine, later" })).rejects.toMatchObject({ conflicts: [{ field, mine: "Mine, later", theirs: "Theirs", changedBy: "ann" }] });
    expect(github.edits).toEqual([]);
    await tool("issue_update", { id: issueId(), state: "closed" });
    expect(github.issues[0]!.state).toBe("closed");
    expect(github.issues[0]![field]).toBe("Theirs");
  });

  test.each(FIELDS)("a %s waits while GitHub is still to be asked who edited it", async (field) => {
    github.inTheWay.asking = (request) => (asksEdits(request) ? refusal(500, "Oops") : undefined);
    await editedByAnn(field === "title" ? "an issue's title" : "an issue's body");
    expect((await tool("issue_update", { id: issueId(), [field]: "Mine, later" })).pending).toMatchObject([{ state: "waiting" }]);
    await syncLater();
    expect([github.edits, conflicts()]).toEqual([[], []]);
    github.inTheWay = {};
    await syncLater();
    expect([github.edits.length, conflicts().length]).toEqual([0, 1]);
  });

  /** A repeatable sequence of numbers from 0 to below `below`. */
  function numbers(seed: number): (below: number) => number {
    let state = seed + 1;
    return (below) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % below;
    };
  }

  test.each(FIELDS)("over random orders of edits, changes, polls and answers a %s asks one question at a time and replaces no text the user did not answer", async (field) => {
    for (let seed = 0; seed < 25; seed += 1) {
      const issue = github.open({ title: `Text ${seed}`, body: `Text ${seed}` });
      await syncLater();
      const id = String(mirrored("issue", issue.node_id).id);
      const next = numbers(seed);
      const played: string[] = [];
      /** Whether GitHub holds an edit of Ann's that the user did not answer. */
      let isUnanswered = false;
      const wrong: string[] = [];
      github.inTheWay.editing = ({ path, fields }) => {
        if (path.endsWith(`/${issue.number}`) && field in fields && isUnanswered) wrong.push(`${JSON.stringify(fields[field])} went over ${JSON.stringify(issue[field])}`);
        return undefined;
      };
      const questions = () => ({
        edits: remoteEditsOfIssue(store, id).filter(({ state }) => state === "open"),
        changes: store.pendingChanges.outstanding(id).filter((change) => change.state === "conflict"),
      });
      const settle = async (keep: "remote" | "mine") => {
        const { edits, changes: [change] } = questions();
        const shown = edits[0]?.theirs ?? (change?.theirs?.value as string | undefined);
        if (shown === undefined) return;
        if (shown === String(issue[field]).split("\r\n\r\nPowered")[0]) isUnanswered = false;
        if (edits[0] !== undefined) await answer(edits, keep);
        else if (keep === "mine") await tool("issue_update", { id, [field]: change!.value as string, replace_remote: { [field]: change!.theirs!.token! } }).catch(() => undefined);
        else await tool("issue_update", { id, take_remote: [field] });
      };
      const EVENTS: Record<string, () => Promise<unknown> | void> = {
        "Ann edits": () => {
          github.edit(issue, { [field]: `Ann's ${played.length}` }, "ann");
          isUnanswered = true;
        },
        "the user edits on GitHub": () => github.edit(issue, { [field]: `Mine on GitHub ${played.length}` }),
        "the user changes it": () => tool("issue_update", { id, [field]: `Mine ${played.length}` }).catch(() => undefined),
        "the user changes it offline": async () => {
          github.inTheWay.asking = () => unreachable;
          await tool("issue_update", { id, [field]: `Mine ${played.length}` }).catch(() => undefined);
          delete github.inTheWay.asking;
        },
        "a poll": () => syncLater(),
        "a poll not told who edited": async () => {
          github.inTheWay.asking = (request) => (asksEdits(request) ? refusal(500, "Oops") : undefined);
          await syncLater();
          delete github.inTheWay.asking;
        },
        "a poll whose write is unheard": async () => {
          github.inTheWay.edited = () => timedOut;
          await syncLater();
          delete github.inTheWay.edited;
        },
        "keep mine": () => settle("mine"),
        "take GitHub's": () => settle("remote"),
      };
      const names = Object.keys(EVENTS);
      for (let step = 0; step < 12; step += 1) {
        const name = names[next(names.length)]!;
        played.push(name);
        later();
        await EVENTS[name]!();
        const { edits, changes: asked } = questions();
        if (edits.length + asked.length > 1) wrong.push(`${edits.length + asked.length} questions at once`);
        const open = store.remoteEdits.liveOf({ issueId: id }, field);
        if (name === "a poll" && open?.state === "open" && asked.some(({ theirs }) => theirs?.changedBy !== "ann")) wrong.push("a conflict does not name Ann");
        expect({ seed, played, wrong }).toEqual({ seed, played, wrong: [] });
      }
      for (let round = 0; round < 6; round += 1) {
        await syncLater();
        await settle("mine");
      }
      await syncLater();
      const held = String(issue[field]).replaceAll("\r\n", "\n").trimEnd();
      expect({ seed, played, wrong, held, left: [questions().edits.length, questions().changes.length, store.pendingChanges.live(id).length] }).toEqual({ seed, played, wrong: [], held: String(mirrored("issue", issue.node_id)[field]), left: [0, 0, 0] });
      expect(store.remoteEdits.liveOf({ issueId: id }, field)).toBeNull();
    }
  }, 120_000);
});

describe("a tick by somebody else", () => {
  const OPEN = "## Required outcomes\n\n- [ ] It works\n- [ ] It is fast";
  const BOTH = OPEN.replaceAll("[ ]", "[x]");
  const rows = () => queryRecord("SELECT state FROM remote_edits WHERE field = 'body' ORDER BY id").map(({ state }) => state);
  const ticks = () => ticksToConfirm(store, issueId());
  const confirm = (actor: Parameters<typeof runTool>[2] = HUMAN) => toolAs(actor, "issue_confirm_ticks", { ids: ticks().map(({ id }) => id) });
  const isClosed = () => github.issues[0]!.state === "closed";
  function mergeWork(): void {
    const taskId = store.appendTask(PLANNER, { issueId: issueId(), title: "Work", state: "in_progress" });
    store.updateTask(HUMAN, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
  }
  async function editAs(login: string | undefined, body: string): Promise<void> {
    later();
    github.edit(github.issues[0]!, { body }, login);
    await syncLater();
  }
  beforeEach(() => editAs(undefined, OPEN));

  test("alone is taken with its editor on the event and no question, in an issue's body and a comment; with one more word changed it asks", async () => {
    await editAs("ann", OPEN.replace("[ ] It works", "[x] It works"));
    expect(mirrored("issue", "I1").body).toContain("- [x] It works");
    expect(store.history(issueId()).findLast(({ data }) => "body" in data)!.actor).toEqual({ kind: "tmb", source: "syncer", remote: "ann" });
    expect([offered(), rows()]).toEqual([[], ["taken", "ticked"]]);
    expect(ticks()).toEqual([{ id: expect.any(String), outcomes: [{ outcome: "It works", tickedBy: { login: "ann", at: expect.any(String), yours: false } }] }]);
    await editAs("ann", BOTH.replace("fast", "very fast"));
    expect(mirrored("issue", "I1").body).toContain("- [ ] It is fast");
    expect(offered()).toMatchObject([{ field: "body", state: "open" }]);

    github.edit(github.comments[0]!, { body: "- [ ] One\n- [ ] Two" });
    await syncLater();
    later();
    github.edit(github.comments[0]!, { body: "- [x] One\n- [ ] Two" }, "ann");
    await syncLater();
    expect(mirrored("comment", "C1").body).toBe("- [x] One\n- [ ] Two");
    expect(offered()).toHaveLength(1);
  });

  test("beside one of the user's needs a confirmation for its own outcome alone, and closes the issue with it", async () => {
    mergeWork();
    later();
    github.edit(github.issues[0]!, { body: OPEN.replace("[ ] It works", "[x] It works") }, "ann");
    await editAs(undefined, BOTH);
    expect(ticks()).toMatchObject([{ outcomes: [{ outcome: "It works", tickedBy: { login: "ann" } }] }]);
    expect(ticks()[0]!.outcomes).toHaveLength(1);
    expect(isClosed()).toBe(false);
    await confirm();
    expect(isClosed()).toBe(true);
  });

  test("of no required outcome, over the user's own ticks of them, holds nothing back", async () => {
    await editAs(undefined, `- [ ] Aside\n\n${OPEN}`);
    mergeWork();
    later();
    github.edit(github.issues[0]!, { body: `- [ ] Aside\n\n${BOTH}` });
    await editAs("ann", `- [x] Aside\n\n${BOTH}`);
    expect([ticks(), offered(), isClosed()]).toEqual([[], [], true]);
  });

  test("where GitHub does not say who, waits for a confirmation and names nobody", async () => {
    mergeWork();
    // Every version since is one whose text GitHub no longer gives.
    github.inTheWay.asking = async (request) => {
      if (!asksEdits(request)) return undefined;
      const { asking } = github.inTheWay;
      github.inTheWay = {};
      const answer = await github.ask(request);
      github.inTheWay = { asking };
      return answer.sent ? { ...answer, body: answer.body.replace(/"diff":"[^"]*\[x\][^"]*"/g, '"diff":null') } : answer;
    };
    await editAs("ann", BOTH);
    expect(ticks()).toMatchObject([{ outcomes: [{ outcome: "It works", tickedBy: null }, { outcome: "It is fast", tickedBy: null }] }]);
    expect(isClosed()).toBe(false);
  });

  test("the user's own ticks over somebody else's words close the issue once the text is taken", async () => {
    mergeWork();
    later();
    github.edit(github.issues[0]!, { body: OPEN.replace("fast", "very fast") }, "ann");
    await editAs(undefined, BOTH.replace("fast", "very fast"));
    expect([offered().length, isClosed()]).toEqual([1, false]);
    await answer(offered(), "remote");
    expect([ticks(), isClosed()]).toEqual([[], true]);
  });

  test("with another attribution line asks, as that line says whose decision the text is", async () => {
    github.comment(1, "- [ ] One\n\nPosted by Claude via [Trust My Bot](https://trustmy.bot)", "me");
    await syncLater();
    later();
    github.edit(github.comments[1]!, { body: `- [x] One\n\n${LINE}` }, "ann");
    await syncLater();
    expect(offered()).toMatchObject([{ target: { kind: "comment" }, state: "open" }]);
  });

  test.each(["note", "decision"])("in a posted %s asks, and leaves the record's text until the user answers", async (kind) => {
    await tool("issue_note", { issue_id: issueId(), kind, body: "- [ ] One" });
    await syncLater();
    later();
    github.edit(github.comments[1]!, { body: "- [x] One" }, "ann");
    await syncLater();
    expect(offered()).toMatchObject([{ target: { kind }, mine: "- [ ] One", theirs: "- [x] One", state: "open", editors: [{ login: "ann", yours: false }] }]);
    expect(mirrored("comment", "C2").body).toBe("- [ ] One");
    await answer(offered(), "remote");
    expect(mirrored("comment", "C2").body).toBe("- [x] One");
  });

  test.each(["before", "after"])("of the last outcome %s the work is merged keeps the issue open through later polls and merges, until the planner confirms", async (when) => {
    if (when === "after") mergeWork();
    await editAs("ann", BOTH);
    if (when === "before") mergeWork();
    await closeIssuesIfDone(store, { kind: "tmb", source: "lifecycle" }, [issueId()], github.writer);
    for (let round = 0; round < 3; round += 1) await syncLater();
    mergeWork();
    await closeIssuesIfDone(store, { kind: "tmb", source: "lifecycle" }, [issueId()], github.writer);
    await syncLater();
    expect(isClosed()).toBe(false);
    const held = "ann ticked 2 of its outcomes on GitHub, so it stays open until the user or the planner confirms them";
    const line = await closeIssuesIfDone(store, { kind: "tmb", source: "lifecycle" }, [issueId()], github.writer);
    expect(line).toEqual([expect.stringContaining(held)]);
    expect(queryRecord("SELECT id FROM events WHERE record_kind = 'remote_edit' AND json_extract(data, '$.why') IS NOT NULL")).toHaveLength(1);
    expect(store.listComments(issueId()).filter(({ body }) => body.includes("ann ticked"))).toEqual([]);
    expect((await tool("issue_get", { id: issueId() })).progress.nextAction).toContain("issue_confirm_ticks");
    await expect(confirm({ ...PLANNER, role: "worker" })).rejects.toThrow();
    expect(isClosed()).toBe(false);
    expect((await confirm(PLANNER)).confirmed).toMatchObject([{ result: "confirmed" }]);
    expect([isClosed(), ticks()]).toEqual([true, []]);
  });

  test("needs no confirmation once it is unticked, or ticked again by the user; the user's own tick closes as before", async () => {
    mergeWork();
    await editAs("ann", BOTH);
    expect(ticks()).toHaveLength(1);
    await editAs("ann", OPEN);
    expect([ticks(), rows()]).toEqual([[], ["taken", "ticked", "taken"]]);
    await editAs(undefined, BOTH);
    expect([ticks(), isClosed()]).toEqual([[], true]);
  });

  test("confirmed before the work is merged closes the issue with the merge, and is refused a second time", async () => {
    await editAs("ann", BOTH);
    const { id } = ticks()[0]!;
    await confirm();
    expect((await tool("issue_confirm_ticks", { ids: [id, "01MA0000000000000000000000"] })).confirmed).toMatchObject([{ result: "refused", why: expect.stringContaining("none of its ticks") }, { result: "refused" }]);
    mergeWork();
    await closeIssuesIfDone(store, { kind: "tmb", source: "lifecycle" }, [issueId()], github.writer);
    expect(isClosed()).toBe(true);
  });
});

describe("an edit in tmb while the kept text is on its way", () => {
  const FIELDS = ["title", "body"] as const;
  const held = (field: "title" | "body") => String(github.issues[0]![field]).split("\r\n\r\nPowered")[0];

  test.each(FIELDS)("a %s waits until that send is over, and ends as GitHub's text", async (field) => {
    await editedByAnn(`an issue's ${field}`);
    await answer(offered(), "mine");
    let pending: unknown;
    github.inTheWay.editing = async ({ fields }) => {
      if (pending === undefined && fields[field] !== undefined) {
        pending = "asked";
        pending = (await tool("issue_update", { id: issueId(), [field]: "Newer" })).pending;
        expect((await answer([{ ...editRow(), token: editRow().token }], "remote")).answers).toMatchObject([{ result: "refused", why: expect.stringContaining("being put back") }]);
      }
      return undefined;
    };
    await syncLater();
    expect(pending).toMatchObject([{ field, state: "waiting", why: expect.stringContaining("is being put back on GitHub now") }]);
    github.inTheWay = {};
    await syncLater();
    await syncLater();
    expect([held(field), mirrored("issue", "I1")[field], states(), store.pendingChanges.live(issueId())]).toEqual(["Newer", "Newer", ["gone"], []]);
  });

  test.each(FIELDS)("a %s is held back by a send that died for its bounded time only", async (field) => {
    await editedByAnn(`an issue's ${field}`);
    await answer(offered(), "mine");
    github.inTheWay.editing = () => timedOut;
    await syncLater();
    github.inTheWay = {};
    expect((await tool("issue_update", { id: issueId(), [field]: "Newer" })).pending).toMatchObject([{ state: "waiting" }]);
    const sent = writes();
    await syncLater();
    expect(writes()).toBe(sent);
    later(10 * 60_000);
    await syncLater();
    expect([held(field), states()]).toEqual(["Newer", ["gone"]]);
  });

  test("a send whose answer was lost is not repeated before its time ran out", async () => {
    await editedByAnn("an issue's title");
    await answer(offered(), "mine");
    github.inTheWay.editing = () => timedOut;
    await syncLater();
    github.inTheWay = {};
    const sent = writes();
    await syncLater();
    expect([writes(), states()]).toEqual([sent, ["kept"]]);
    later(10 * 60_000);
    await syncLater();
    expect([writes(), states()]).toEqual([sent + 1, ["gone"]]);
  });
  const editRow = () => queryRecord("SELECT * FROM remote_edits ORDER BY id DESC LIMIT 1")[0] as unknown as ShownRemoteEdit;
});

describe("where it is shown", () => {
  test("issue_get gives each open and kept edit of the issue and its comments, under the word on untrusted text", async () => {
    await editedByAnn("an issue's title");
    await editedByAnn("a comment", "Their comment");
    const at = new Date(github.issues[0]!.updated_at).toISOString().replace(".000Z", "Z");
    const { remote_edits, untrusted } = await tool("issue_get", { id: issueId() });
    expect(remote_edits).toEqual([
      { id: expect.any(String), target: { kind: "issue", id: issueId() }, field: "title", mine: "Mine", theirs: "Theirs", editors: [{ login: "ann", at, yours: false }], sure: true, token: expect.any(String), state: "open", why: null },
      { id: expect.any(String), target: { kind: "comment", id: mirrored("comment", "C1").id }, field: "body", mine: "Mine", theirs: "Their comment", editors: [{ login: "ann", at: expect.any(String), yours: false }], sure: true, token: expect.any(String), state: "open", why: null },
    ]);
    expect(untrusted).toContain("In remote_edits, theirs is");
    await answer(remote_edits.slice(0, 1), "mine");
    expect((await tool("issue_get", { id: issueId() })).remote_edits).toMatchObject([{ state: "kept" }, { state: "open" }]);
  });

  test("issue_history leaves a stranger's text out, and shows a collaborator's and the user's own", async () => {
    await editedByAnn("an issue's title");
    const [{ id }] = offered() as [ShownRemoteEdit];
    const history = async () => (await tool("issue_history", { id })) as unknown as Record<string, any>[];
    expect((await history())[0]).toMatchObject({ withheld: ["theirs", "agent_family"], remoteAuthor: "ann", authorAssociation: "unknown", textWithheld: expect.any(String) });
    expect(JSON.stringify(await history())).not.toContain("Theirs");
    github.open({ title: "Hers", body: "" }, "ann");
    github.issues[1]!.author_association = "COLLABORATOR";
    await syncLater();
    expect((await history())[0]!.data.theirs).toBe("Theirs");
    later();
    github.edit(github.comments[0]!, { body: "Mine, later" });
    await syncLater();
    const own = queryRecord("SELECT id FROM remote_edits WHERE state = 'taken'")[0]!.id;
    expect(((await tool("issue_history", { id: own })) as unknown as Record<string, any>[])[0]!.data.theirs).toBe("Mine, later");
  });
});
