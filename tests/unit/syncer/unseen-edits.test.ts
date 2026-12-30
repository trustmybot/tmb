// A change of the user's own to a text that somebody else, or the user, edited on GitHub since the last poll: the write reads that text first, asks who
// made it, and merges only what the user made. GitHub is a stand-in: no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { Store } from "../../../src/engine/index.ts";
import { closeIssuesIfDone, runTool, ticksToConfirm } from "../../lib/record.ts";
import { asksEdits, IssuesStandIn, type RawIssue, refusal, timedOut, unreachable } from "../../lib/issues-stand-in.ts";
import { dir, openedStore, queryRecord, REMOTE, set, setUpEachTest } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const HUMAN = { kind: "human" } as const;
const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
const BODY = "One\n\nTwo\n\nThree";
const MINE = "One, mine\n\nTwo\n\nThree";
const HERS = "One\n\nTwo\n\nThree, Ann's words";
const OUTCOME = "Intro\n\nMore\n\n## Required outcomes\n\n- [ ] It works";
const TICKED = OUTCOME.replace("[ ]", "[x]");

let github: IssuesStandIn;
let store: Store;
let issue: RawIssue;
let time: number;

const later = (ms = 60_000) => void setSystemTime(new Date((time += ms)));
const poll = async () => (later(), github.sync());
const row = () => store.mirror.findMirrored("issue", "I1")!;
const plain = (text: unknown) => (typeof text === "string" ? text.replaceAll("\r\n", "\n") : text);
const body = () => plain(row().body);
const id = () => String(row().id);
type Said = { threw: string } | Record<string, any>;
const update = async (input: Record<string, unknown>): Promise<Said> => {
  later(1_000);
  return runTool("issue_update", store, HUMAN, { id: id(), ...input }, { projectDir: dir, remoteIssues: github.writer }).then((said) => said as Said, (error: Error) => ({ threw: error.message }));
};
const editedBy = (login: string, texts: { title?: string; body?: string }) => (later(), github.edit(issue, texts, login));
const states = () => queryRecord("SELECT state FROM remote_edits ORDER BY id").map(({ state }) => state);
const changes = () => store.pendingChanges.live(id()).map(({ state, value, why, theirs }) => ({ state, value: plain(value), why, theirs: theirs && { value: plain(theirs.value), by: theirs.changedBy, token: theirs.token } }));
/** Every text tmb wrote to the record as anybody's but Ann's, and every one it sent. */
const usersTexts = () => [
  ...store.history(id()).filter(({ actor }) => !("remote" in actor) || actor.remote !== "ann").flatMap(({ data }) => [data.title, data.body]),
  ...github.edits.flatMap(({ title, body }) => [title, body]),
].filter((text) => typeof text === "string");
const holdsHers = (text: unknown) => String(text).includes("Ann");
const theirsShown = { state: "conflict", value: MINE, theirs: { value: HERS, by: "ann" } };

async function start(body: string): Promise<void> {
  issue = github.open({ title: "Mine", body });
  await github.sync();
}
beforeEach(() => {
  time = Date.parse("2026-12-01T00:00:00Z");
  later(0);
  store = openedStore();
  github = new IssuesStandIn();
  set("account", "me");
  set("sync", { issues: { state: "all", direction: "bidirectional", push: ["fields"] } });
});
afterEach(() => void setSystemTime());

describe("somebody else's edit no poll has seen", () => {
  beforeEach(() => start(BODY));

  test("in another line of the body puts the user's change in conflict with their whole text, and sends nothing", async () => {
    editedBy("ann", { body: HERS });
    expect(await update({ body: MINE })).toMatchObject({ threw: expect.stringContaining("ann") });
    expect(github.edits).toEqual([]);
    expect(changes()).toMatchObject([theirsShown]);
    await poll();
    await poll();
    expect([github.edits, changes(), body()]).toMatchObject([[], [theirsShown], BODY]);
    expect(usersTexts().filter(holdsHers)).toEqual([]);
  });

  test("is replaced by the user's words alone, or taken, as they answer", async () => {
    editedBy("ann", { body: HERS });
    await update({ body: MINE });
    const [change] = changes();
    await update({ body: String(change!.value), replace_remote: { body: change!.theirs!.token } });
    expect([github.edits, body(), changes()]).toEqual([[{ body: MINE }], MINE, []]);
    editedBy("ann", { body: `${MINE}, Ann's words` });
    await update({ body: `Zero\n\n${MINE}` });
    await update({ take_remote: ["body"] });
    expect([github.edits.length, body(), changes(), states().at(-1)]).toEqual([1, `${MINE}, Ann's words`, [], "taken"]);
  });

  test("of a clashing line and another one leaves nothing of theirs in the user's side of the conflict", async () => {
    editedBy("ann", { body: "One, Ann\n\nTwo\n\nThree, Ann's words" });
    await update({ body: MINE });
    expect(changes()).toMatchObject([{ state: "conflict", value: MINE, theirs: { by: "ann" } }]);
  });

  test("beside the user's own later one is somebody else's all the same", async () => {
    editedBy("ann", { body: HERS });
    editedBy("me", { body: `${HERS}\n\nFour` });
    await update({ body: MINE });
    expect([github.edits, changes()]).toMatchObject([[], [{ state: "conflict", value: MINE, theirs: { value: `${HERS}\n\nFour`, by: "ann" } }]]);
  });

  test("of the title asks too, but for the very title the user asks for", async () => {
    editedBy("ann", { title: "Better, says Ann" });
    expect(await update({ title: "Best" })).toMatchObject({ threw: expect.stringContaining("ann") });
    expect([github.edits, row().title, changes()]).toMatchObject([[], "Mine", [{ state: "conflict", value: "Best", theirs: { by: "ann" } }]]);
    await update({ title: "Better, says Ann" });
    expect([github.edits, row().title, changes(), states()]).toEqual([[], "Better, says Ann", [], ["gone"]]);
  });

  test("waits with the change where GitHub does not say who made it, and the next poll asks", async () => {
    editedBy("ann", { body: HERS });
    github.inTheWay.asking = (request) => (asksEdits(request) ? refusal(502, "Oops") : undefined);
    const said = await update({ body: MINE });
    expect(said).toMatchObject({ pending: [{ field: "body", state: "waiting", why: expect.stringContaining("somebody else's edit") }] });
    expect([github.edits, body(), states()]).toEqual([[], BODY, ["checking"]]);
    github.inTheWay = {};
    await poll();
    expect([github.edits, changes(), body()]).toMatchObject([[], [theirsShown], BODY]);
  });

  test("that arrives between a poll's read and its send of a change that waits is not merged into it", async () => {
    github.inTheWay.editing = () => unreachable;
    await update({ body: MINE });
    expect(changes()).toMatchObject([{ state: "waiting" }]);
    github.edits.length = 0;
    github.inTheWay = { asking: ({ path }) => void (/issues\/1$/.test(path) && issue.body !== HERS && editedBy("ann", { body: HERS })) };
    await poll();
    expect([github.edits, changes(), body()]).toMatchObject([[], [theirsShown], BODY]);
  });

  test("that another process finds taken back, while the write asks who made it, is not merged from the write's own read", async () => {
    editedBy("ann", { body: HERS });
    github.inTheWay.asking = async (request) => {
      if (!asksEdits(request)) return undefined;
      github.inTheWay = {};
      await github.sync();
      later(1_000);
      github.edit(issue, { body: BODY }, "ann");
      later(1_000);
      await github.sync();
      return undefined;
    };
    await update({ body: MINE });
    expect([github.edits, body(), states()]).toEqual([[], BODY, ["gone", "checking"]]);
    await poll();
    expect([github.edits.map((sent) => plain(sent.body)), body(), changes()]).toEqual([[MINE], MINE, []]);
  });

  test("on top of a send whose answer was lost is not sent again with the change", async () => {
    github.inTheWay.edited = () => timedOut;
    await update({ body: MINE });
    github.inTheWay = {};
    editedBy("ann", { body: `${MINE}, Ann's words` });
    later(300_000);
    await update({ body: `${MINE}\n\nFour` });
    await poll();
    expect(github.edits).toEqual([{ body: MINE }]);
    expect(changes()).toMatchObject([{ state: "conflict", value: `${MINE}\n\nFour`, theirs: { by: "ann" } }]);
    expect(usersTexts().filter(holdsHers)).toEqual([]);
  });

  test("in a conflict stays out of a newer change made while GitHub is out of reach", async () => {
    editedBy("ann", { body: HERS });
    await update({ body: MINE });
    github.inTheWay.asking = () => unreachable;
    await update({ body: `Zero\n\n${BODY}` });
    expect(changes().at(-1)).toMatchObject({ state: "conflict", value: `Zero\n\n${BODY}`, theirs: { value: HERS } });
    github.inTheWay = {};
    editedBy("ann", { body: `${HERS}, and more` });
    await poll();
    expect(changes().at(-1)).toMatchObject({ state: "conflict", value: `Zero\n\n${BODY}`, theirs: { value: `${HERS}, and more` } });
    expect(usersTexts().filter(holdsHers)).toEqual([]);
  });

  test("that the user replaces stays out of a change they make while that is being sent", async () => {
    editedBy("ann", { body: HERS });
    await update({ body: MINE });
    const [change] = changes();
    github.inTheWay.editing = async () => {
      github.inTheWay = {};
      await update({ body: `Zero\n\n${BODY}` });
      return undefined;
    };
    await update({ body: MINE, replace_remote: { body: change!.theirs!.token } });
    await poll();
    later(300_000);
    await poll();
    expect(github.edits.map(({ body }) => body)).toEqual([MINE, `Zero\n\n${BODY}`]);
    expect(usersTexts().filter(holdsHers)).toEqual([]);
  });

  test("that a send whose answer was lost replaced does not come back into the user's side of the next conflict", async () => {
    editedBy("ann", { body: HERS });
    await update({ body: MINE });
    const keepMine = async () => update({ body: MINE, replace_remote: { body: changes()[0]!.theirs!.token } });
    github.inTheWay.editing = () => timedOut;
    await keepMine();
    github.inTheWay = { edited: () => timedOut };
    await poll();
    await keepMine();
    github.inTheWay = {};
    for (let round = 0; round < 3; round += 1) {
      await poll();
      if (changes()[0]?.state === "conflict") await keepMine();
    }
    const sides = store.pendingChanges.list(id()).flatMap((change) => store.history(change.id)).flatMap(({ data }) => ("value" in data ? [data.value] : []));
    expect([plain(issue.body), body(), changes()]).toEqual([MINE, MINE, []]);
    expect([...sides, ...usersTexts()].filter(holdsHers)).toEqual([]);
  });

  test("that GitHub's answer to the user's change shows is noted, not taken", async () => {
    github.inTheWay.edited = () => {
      github.inTheWay = {};
      github.edit(issue, { body: `${MINE}, Ann's words` }, "ann");
      return undefined;
    };
    await update({ body: MINE });
    expect([body(), states()]).toEqual([BODY, ["checking"]]);
    await poll();
    expect([github.edits.length, body(), states()]).toEqual([1, BODY, ["open"]]);
  });
});

test("the user's own unseen edit is taken, merged and sent with their change, with no question", async () => {
  await start(BODY);
  editedBy("me", { body: "One\n\nTwo\n\nThree, on GitHub" });
  const both = "One, mine\n\nTwo\n\nThree, on GitHub";
  expect((await update({ body: MINE })) as Record<string, any>).toMatchObject({ changed: ["body"] });
  expect([github.edits, body(), changes(), states()]).toEqual([[{ body: both }], both, [], ["taken"]]);
  expect(store.history(id()).filter(({ data }) => "body" in data).at(-2)).toMatchObject({ actor: { kind: "tmb", source: "syncer", remote: "me" }, data: { body: "One\n\nTwo\n\nThree, on GitHub" } });
});

test("the labels that somebody changed with the text come in with the next poll", async () => {
  await start(BODY);
  editedBy("me", { body: "One\n\nTwo\n\nThree, on GitHub" });
  issue.labels = [{ name: "bug" }];
  await update({ body: MINE });
  expect(row().labels).toBe("[]");
  await poll();
  expect(row().labels).toBe('["bug"]');
});

test("an edit of an issue somebody else opened is merged and sent, and nobody asks who made it", async () => {
  issue = github.open({ title: "Hers", body: BODY }, "ann");
  await github.sync();
  editedBy("ann", { body: HERS });
  await update({ body: MINE });
  expect([github.edits, github.asked.filter(asksEdits), states()]).toEqual([[{ body: "One, mine\n\nTwo\n\nThree, Ann's words" }], [], []]);
});

describe("an outcome ticked on GitHub that no poll has seen", () => {
  /** The issue's work, merged, so that its outcomes are all that keeps it open. */
  function merged(): void {
    const featureId = store.createFeature(HUMAN, { name: "feat/fix", baseBranch: "main", baseCommit: "0".repeat(40) });
    const taskId = store.appendTask(HUMAN, { issueId: id(), title: "do it", state: "in_progress", featureId });
    store.updateFeature(HUMAN, featureId, { state: "merged", prUrl: `https://${REMOTE}/pull/9` });
    store.updateTask(HUMAN, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
  }
  beforeEach(async () => {
    await start(OUTCOME);
    merged();
  });

  test("by somebody else is theirs, and the user's change of another line closes nothing before it is confirmed", async () => {
    editedBy("ann", { body: TICKED });
    await update({ body: OUTCOME.replace("Intro", "Intro, mine") });
    expect(github.edits).toEqual([{ body: TICKED.replace("Intro", "Intro, mine") }]);
    await closeIssuesIfDone(store, LIFECYCLE, [id()], github.writer);
    await poll();
    expect([issue.state, row().state]).toEqual(["open", "open"]);
    const [ticks] = ticksToConfirm(store, id());
    expect(ticks).toMatchObject({ outcomes: [{ outcome: "It works", tickedBy: { login: "ann" } }] });
    await runTool("issue_confirm_ticks", store, HUMAN, { ids: [ticks!.id] }, { projectDir: dir, remoteIssues: github.writer });
    expect([issue.state, row().state]).toEqual(["closed", "closed"]);
  });

  test("by the user closes the issue, also where their change is then in conflict", async () => {
    editedBy("me", { body: TICKED.replace("Intro", "Intro, on GitHub") });
    await update({ body: OUTCOME.replace("Intro", "Intro, mine") });
    expect(changes()).toMatchObject([{ state: "conflict" }]);
    await poll();
    expect(issue.state).toBe("closed");
  });
});
