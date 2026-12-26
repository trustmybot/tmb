// What tmb itself posted on GitHub is no news to the planner, and what anyone else did there still is. GitHub is a stand-in: no network, no `gh`.
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { type Actor, runTool, type Store, takeOutsideChanges } from "../../../src/engine/index.ts";
import { IssuesStandIn, timedOut } from "../../unit/syncer/issues-stand-in.ts";
import { dir, openedStore, set, setUpEachTest } from "../../unit/syncer/sync-fixtures.ts";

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
