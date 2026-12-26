// What tmb itself posted on GitHub is no news to the planner, and what anyone else did there still is, beside the messages between planner
// sessions, which are never posted. GitHub is a stand-in: no network, no `gh`.
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { type Actor, OUTSIDE_CHANGES_HEADING, runTool, type Store } from "../../../src/engine/index.ts";
import { MESSAGES_HEADING, PENDING_NEWS_HEADING, plannerTurnOn, readPendingNews } from "../../../src/engine/session/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { routed, takeOutsideChanges } from "../../lib/outside-changes.ts";
import { IssuesStandIn, refusal, timedOut } from "../../unit/syncer/issues-stand-in.ts";
import { dir, openedStore, queryRecord, set, setUpEachTest } from "../../unit/syncer/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };

let github: IssuesStandIn;
let store: Store;
let time: number;

const syncLater = async () => {
  setSystemTime(new Date((time += 60_000)));
  await github.sync();
};
const told = () => takeOutsideChanges(store).split("\n").filter((line) => line.startsWith("- "));

beforeEach(async () => {
  time = Date.parse("2026-12-01T00:00:00Z");
  github = new IssuesStandIn();
  store = openedStore();
  set("account", "me");
  set("sync", { issues: { direction: "bidirectional", push: ["issues", "notes", "decisions"] } });
  await syncLater();
  told();
});
afterEach(() => void setSystemTime());

async function writeBoth(): Promise<string> {
  const call = (name: string, input: Record<string, unknown>) => runTool(name, store, PLANNER, input, { projectDir: dir }) as Promise<{ id: string }>;
  const { id } = await call("issue_create", { title: "Mine", body: "Text", labels: ["area/tests"], assignees: ["stranger"], milestone: "Only here", priority: "high" });
  await call("issue_note", { issue_id: id, kind: "note", body: "A thought" });
  return id;
}

test.each(["answered", "found by a later read"])("an issue and a note tmb sent are not told, their sends %s", async (end) => {
  const id = await writeBoth();
  github.known = { labels: [], assignees: [] };
  if (end !== "answered") github.inTheWay = { landed: () => timedOut, commentLanded: () => timedOut };
  for (let round = 0; round < 4; round++) await syncLater();
  expect(github.comments).toHaveLength(1);
  expect(store.mirror.rowOf("issue", id)!.remote_id).toBe("I1");
  expect(store.listComments(id)).toHaveLength(1);
  expect(told()).toEqual([]);
});

test("a close of it on GitHub before its send is known, a comment there and a later label are told", async () => {
  await writeBoth();
  github.inTheWay = { landed: () => timedOut };
  await syncLater();
  Object.assign(github.issues[0]!, { state: "closed", state_reason: "completed" });
  await syncLater();
  expect(told()).toEqual([expect.stringContaining('"Mine": closed, ')]);
  github.comment(1, "From GitHub", "stranger");
  await syncLater();
  expect(told()).toEqual([expect.stringContaining("comment added")]);
  setSystemTime(new Date((time += 60_000)));
  Object.assign(github.issues[0]!, { labels: [{ name: "theirs" }], updated_at: new Date(time).toISOString() });
  await syncLater();
  expect(told()).toEqual([expect.stringContaining("labels changed")]);
});

test.each([["the planner", PLANNER, []], ["the user", { kind: "human" }, [expect.stringContaining("labels changed, by the user")]]] as const)("what GitHub left out of an issue by %s, sent after it, is told only as the user's own", async (_, actor, lines) => {
  set("sync", { issues: { direction: "bidirectional", push: ["issues", "fields"] } });
  github.known = { labels: [], assignees: [] };
  github.inTheWay = { landed: () => void (github.known = { labels: null, assignees: null }) };
  await runTool("issue_create", store, actor, { title: "Mine", body: "Text", labels: ["area/tests"] }, { projectDir: dir });
  told();
  for (let round = 0; round < 3; round++) await syncLater();
  expect(github.issues[0]!.labels).toContainEqual({ name: "area/tests" });
  expect(told()).toEqual([...lines]);
});

const openPlanner = (hostSessionId: string): string => store.openSession({ host: "claude-code", hostSessionId, role: "planner" });
const turnOf = (session: string): string => plannerTurnOn(store, { host: "claude-code", session });
const timesIn = (text: string, part: string): number => text.split(part).length - 1;

test("a message between planner sessions is never queued or posted, with every kind named in the setting", async () => {
  set("sync", { issues: { direction: "bidirectional", push: ["fields", "issues", "notes", "decisions"] } });
  const sessions = ["one", "two"].map(openPlanner);
  const [one, two] = sessions.map((session): Actor => ({ ...PLANNER, session }) as Actor) as [Actor, Actor];
  const call = (actor: Actor, name: string, input: Record<string, unknown>) => runTool(name, store, actor, input, { projectDir: dir }) as Promise<{ id: string; to: string }>;
  const mirrored = await call(one, "issue_create", { title: "On GitHub" });
  await syncLater();
  const queued = await call(one, "issue_create", { title: "Still queued" });
  github.comment(1, "From GitHub", "stranger");
  const posts = () => queryRecord("SELECT id, issue_id, comment_id FROM pending_posts ORDER BY id");
  const before = posts();
  expect(before).toHaveLength(2);

  await call(one, "session_message", { action: "notice", text: "secret notice" });
  for (const { id } of [mirrored, queued]) {
    const request = await call(one, "session_message", { action: "request", text: "secret request", issue_id: id });
    await call(two, "session_message", { action: "claim", message: request.id });
    await call(two, "session_message", { action: "answer", message: request.id, text: "secret answer" });
  }
  const declined = await call(one, "session_message", { action: "request", text: "secret second request", issue_id: mirrored.id });
  await call(one, "session_message", { action: "end", message: declined.id, text: "secret reason" });
  expect(posts()).toEqual(before);

  await syncLater();
  const change = queryRecord("SELECT id FROM events WHERE record_kind = 'comment' AND type = 'created' ORDER BY id DESC LIMIT 1")[0]!.id;
  routed(store, sessions[1]!);
  await call(two, "session_message", { action: "claim", change });
  for (let round = 0; round < 2; round++) await syncLater();
  expect(posts()).toEqual(before);
  expect(queryRecord("SELECT count(*) AS held FROM messages")).toEqual([{ held: 7 }]);
  expect(github.opened.map(({ title }) => title)).toEqual(["On GitHub", "Still queued"]);
  expect(github.commented).toEqual([]);
  expect(JSON.stringify([github.opened, github.edits, github.asked])).not.toContain("secret");
});

test("a sync that a queued post starts tells nobody and takes no news: a message, a waiting change, a refused post and a stranger's comment each reach their session once", async () => {
  const [mine, other] = [openPlanner("mine"), openPlanner("other")];
  let running: Promise<unknown> = Promise.resolve();
  const tools = new ToolSession(dir, "claude-code", false, undefined, undefined, undefined, () => (running = syncLater()) as Promise<void>, undefined, undefined, undefined, undefined, "mine");
  const write = async (name: string, input: Record<string, unknown>): Promise<string> => {
    const answer = await tools.call(name, input);
    expect(answer.isError).toBeFalsy();
    await running;
    return (JSON.parse((answer.content[0] as { text: string }).text) as { id: string }).id;
  };
  try {
    for (const session of [mine, other]) turnOf(session);
    const issue = await write("issue_create", { title: "Mine" });
    await write("issue_note", { issue_id: issue, kind: "note", body: "A thought" });
    expect(github.commented).toHaveLength(1);

    const routedBefore = store.routedThrough();
    github.comment(1, "From GitHub", "stranger");
    store.pendingChanges.keep({ kind: "human" }, { issueId: issue, field: "priority", value: "high", base: null, baseUpdatedAt: null, askedAt: new Date().toISOString(), state: "waiting", why: null, theirs: null });
    await runTool("session_message", store, { ...PLANNER, session: other } as Actor, { action: "notice", text: "Hold merges" }, { projectDir: dir });
    github.inTheWay = { opening: () => refusal(422, "title is too long") };
    const refused = await write("issue_create", { title: "Refused" });
    expect(store.pendingPosts.liveOf({ issueId: refused })).toMatchObject({ state: "refused" });
    expect(store.routedThrough()).toBe(routedBefore);

    const turn = turnOf(mine);
    for (const part of [MESSAGES_HEADING, "Hold merges", PENDING_NEWS_HEADING, "Waiting for GitHub: 1.", OUTSIDE_CHANGES_HEADING, "From GitHub"]) expect([part, timesIn(turn, part)]).toEqual([part, 1]);
    expect(turn.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(2);
    expect(turnOf(mine)).toBe("");
    expect(turnOf(other)).toBe("");
    const start = readPendingNews(store, mine, true).fit().text;
    for (const part of ["Waiting for GitHub: 1.", `refused when posted on GitHub: 1 (issue ${refused}, `]) expect([part, timesIn(start, part)]).toEqual([part, 1]);
  } finally {
    tools.close();
  }
});
