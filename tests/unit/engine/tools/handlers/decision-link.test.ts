// issue_note writes a new entry's links with it, all or nothing, and decision_link adds or removes one on an entry already recorded.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, runTool, type Store } from "../../../../../src/engine/index.ts";
import { issueGet, type LinkedEntryAnswer, type RecordedComment } from "../../../../../src/engine/tools/handlers/index.ts";
import { roleCreate } from "../../../../../src/engine/tools/handlers/roles.ts";
import { git } from "../../../../lib/git.ts";
import { mirrorRow } from "../../../../lib/mirrored-rows.ts";
import { openRecord, type TestRecord } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const USERS_LINE = "\n\nPowered by [Trust My Bot](https://trustmy.bot)";
const REMOTE = "github.com/o/r";

let record: TestRecord;
let store: Store;
let issue: string;

beforeEach(() => {
  record = openRecord();
  store = record.store;
  issue = store.createIssue(HUMAN, { title: "An issue" });
});
afterEach(() => record.close());

type Link = { kind: string; target: string; reason: string };
const call = <T>(name: string, input: Record<string, unknown>, actor: Actor = PLANNER, context: object = {}) => runTool(name, store, actor, input, { projectDir: record.dir, ...context }) as Promise<T>;
const note = (body: string, links?: Link[], kind = "decision", actor?: Actor) => call<RecordedComment>("issue_note", { issue_id: issue, kind, body, ...(links === undefined ? {} : { links }) }, actor);
const link = (input: Record<string, unknown>, actor?: Actor) => call<LinkedEntryAnswer>("decision_link", input, actor);
const entries = () => store.listComments(issue).length;

describe("issue_note's links", () => {
  test("are written with the entry, shown in the answer and by issue_get at both ends", async () => {
    const older = await note("Auto");
    expect(older).not.toHaveProperty("links");
    const newer = await note("Dark", [{ kind: "replaces", target: older.id.toLowerCase(), reason: "they asked" }, { kind: "applies_to", target: issue, reason: "its theme" }]);
    const replaces = expect.objectContaining({ kind: "replaces", entryId: newer.id, targetId: older.id, reason: "they asked" });
    expect(newer.links).toEqual([replaces, expect.objectContaining({ kind: "applies_to", targetKind: "issue", targetId: issue })]);
    expect(newer).not.toHaveProperty("authorNotRecorded");
    const detail = issueGet(store, PLANNER, { id: issue });
    expect(detail.comments.map(({ links }) => links)).toEqual([[replaces], newer.links]);
    expect(detail.newestDecision!.links).toEqual(newer.links);
    const child = store.createIssue(HUMAN, { title: "Below" });
    store.linkIssues(child, "parent", issue, HUMAN);
    expect(issueGet(store, PLANNER, { id: child }).intent.parents[0]!.decisions.map(({ links }) => links)).toEqual([[replaces], newer.links]);
  });

  test("one refused link refuses the whole write, the entry included", async () => {
    const users = await note(`Mine${USERS_LINE}`);
    const planners = await note("Ours");
    const good = { kind: "narrows", target: planners.id, reason: "r" };
    for (const [bad, why] of [
      [{ kind: "replaces", target: users.id, reason: "r" }, "only the user"],
      [{ kind: "waits_on", target: planners.id, reason: "r" }, "points at an issue"],
      [{ kind: "applies_to", target: "o/r#99", reason: "r" }, "o/r#99"],
      [{ kind: "applies_to", target: issue, reason: "two\nlines" }, "one line"],
    ] as const) {
      await expect(note("Refused", [good, bad])).rejects.toThrow(why);
      expect(entries()).toBe(2);
      expect(store.decisionLinks.touching([planners.id])).toEqual([]);
    }
    expect((await note(`Mine again${USERS_LINE}`, [{ kind: "replaces", target: users.id, reason: "r" }])).links).toHaveLength(1);
  });

  test("an earlier entry with no recorded author is linked, and the answer says so", async () => {
    const old = store.appendComment(HUMAN, { issueId: issue, kind: "decision", body: "Old", attribution: null });
    const newer = await note("New", [{ kind: "replaces", target: old, reason: "r" }]);
    expect(newer.links).toHaveLength(1);
    expect(newer.authorNotRecorded).toContain(`${old} is not recorded`);
  });
});

describe("decision_link", () => {
  test("adds and removes a link on an entry already recorded", async () => {
    const [a, b] = [await note("A"), await note("B")];
    const at = { id: b.id, kind: "conflicts_with", target: a.id };
    expect(await link({ action: "add", ...at, reason: "both cannot hold" })).toEqual({ id: b.id, links: [expect.objectContaining({ kind: "conflicts_with", reason: "both cannot hold" })] });
    expect(await link({ action: "remove", ...at })).toEqual({ id: b.id, links: [] });
    await expect(link({ action: "remove", ...at })).rejects.toThrow("no live conflicts_with link");
    await expect(link({ action: "add", ...at })).rejects.toThrow("needs reason");
    await expect(link({ action: "remove", ...at, reason: "r" })).rejects.toThrow("takes no reason");
  });

  test("keeps the user's decision from the planner's, and says when the earlier author is not recorded", async () => {
    const users = await note(`Mine${USERS_LINE}`);
    const planners = await note("Ours");
    await expect(link({ action: "add", id: planners.id, kind: "narrows", target: users.id, reason: "r" })).rejects.toThrow("only the user");
    const old = store.appendComment(HUMAN, { issueId: issue, kind: "note", body: "Old", attribution: null });
    expect((await link({ action: "add", id: planners.id, kind: "narrows", target: old, reason: "r" })).authorNotRecorded).toContain(old);
  });

  test("refuses an entry with no recorded author over the user's, says what to do, and writes nothing", async () => {
    const old = store.appendComment(HUMAN, { issueId: issue, kind: "decision", body: "Old", attribution: null });
    const users = await note(`Mine${USERS_LINE}`);
    for (const kind of ["replaces", "narrows"]) {
      await expect(link({ action: "add", id: old, kind, target: users.id, reason: "r" })).rejects.toThrow(/no recorded author.*record it again with the user's line and link the new entry/);
    }
    expect(store.decisionLinks.touching([old, users.id])).toEqual([]);
  });

  test("refuses to remove what makes one decision of the user's replace or narrow another, says what to do, and writes nothing", async () => {
    const [older, newer] = [await note(`Auto${USERS_LINE}`), await note(`Dark${USERS_LINE}`)];
    for (const kind of ["replaces", "narrows"]) {
      await link({ action: "add", id: newer.id, kind, target: older.id, reason: "they said so" });
      const before = store.decisionLinks.touching([newer.id]);
      await expect(link({ action: "remove", id: newer.id, kind, target: older.id })).rejects.toThrow(/both the user's.*Ask the user, record the user's answer as a new decision with their line and link that/);
      expect(store.decisionLinks.touching([newer.id])).toEqual(before);
    }
  });

  test("shows a link the user's signature overtook as written, with what it reads as", async () => {
    const a = mirrorRow(store, REMOTE, "comment", "D1", { issue_id: issue, kind: "decision", body: "A", decided_by: "planner", agent_family: "Claude" });
    const b = await note("B");
    await link({ action: "add", id: b.id, kind: "replaces", target: a, reason: "r" });
    store.mirror.takeEditedText({ kind: "tmb", source: "syncer" }, "comment", a, { body: "Mine", decided_by: "human", agent_family: null }, null);
    expect(issueGet(store, PLANNER, { id: issue }).comments.map(({ links }) => links)).toMatchObject([[{ kind: "replaces", readsAs: "conflicts_with" }], [{ kind: "replaces", readsAs: "conflicts_with" }]]);
    expect((await link({ action: "remove", id: b.id, kind: "replaces", target: a })).links).toEqual([]);
  });

  test("takes owner/repo#N for an issue and a pull request", async () => {
    const mirrored = mirrorRow(store, REMOTE, "issue", "I7", { title: "Theirs", body: "", state: "open", remote_url: `https://${REMOTE}/issues/7` });
    const pullRequest = mirrorRow(store, REMOTE, "pull_request", "P8", { url: `https://${REMOTE}/pull/8`, state: "open", closes: [], assignees: [] });
    const { id } = await note("A");
    await link({ action: "add", id, kind: "waits_on", target: "o/r#7", reason: "r" });
    const { links } = await link({ action: "add", id, kind: "applies_to", target: "o/r#8", reason: "r" });
    expect(links.map(({ targetKind, targetId }) => [targetKind, targetId])).toEqual([["issue", mirrored], ["pull_request", pullRequest]]);
    await expect(link({ action: "add", id, kind: "waits_on", target: "o/r#8", reason: "r" })).rejects.toThrow("is a pull request");
  });

  test("brings in an issue the record lacks, as issue_note's links do", async () => {
    git(record.dir, "init", "-q");
    git(record.dir, "remote", "add", "origin", `https://${REMOTE}.git`);
    const asked: number[] = [];
    const readRemoteIssue = async (into: Store, { number }: { number: number }) => {
      asked.push(number);
      mirrorRow(into, REMOTE, "issue", `I${number}`, { title: "Theirs", body: "", state: "open", remote_url: `https://${REMOTE}/issues/${number}` });
      return null;
    };
    const { id } = await note("A");
    await call("decision_link", { action: "add", id, kind: "waits_on", target: "o/r#7", reason: "r" }, PLANNER, { readRemoteIssue });
    const waits = { kind: "waits_on", target: "o/r#9", reason: "r" };
    expect((await call<RecordedComment>("issue_note", { issue_id: issue, kind: "note", body: "B", links: [waits] }, PLANNER, { readRemoteIssue })).links).toHaveLength(1);
    expect(asked).toEqual([7, 9]);
  });
});

test("only a role that may write a note links, and a consultant links nothing", async () => {
  const [a, b] = [await note("A"), await note("B")];
  const input = { action: "add", id: b.id, kind: "narrows", target: a.id, reason: "r" };
  await expect(link(input, WORKER)).rejects.toThrow("issue.note");
  roleCreate(store, HUMAN, { name: "analyst", purpose: "Weighs options.", prompt: "You advise.", permissions: ["issue.note"], consultant: true });
  const analyst: Actor = { kind: "agent", role: "analyst", host: "host-a" };
  await expect(link(input, analyst)).rejects.toThrow("consultant");
  await expect(note("N", [{ kind: "narrows", target: a.id, reason: "r" }], "note", analyst)).rejects.toThrow("consultant");
  expect(entries()).toBe(2);
  expect(store.decisionLinks.touching([a.id])).toEqual([]);
});
