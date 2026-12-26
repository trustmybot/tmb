// A queued local issue is opened on GitHub once, and its row becomes the mirrored one, however the send ends. GitHub is a stand-in: no
// network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { PendingPost, Store } from "../../../src/engine/index.ts";
import { type Answer, keepRemoteLists } from "../../../src/syncer/index.ts";
import { neverLeft, readGhOutput } from "../../../src/syncer/transport.ts";
import { runTool } from "../../lib/record.ts";
import { IssuesStandIn, refusal, timedOut, unreachable } from "./issues-stand-in.ts";
import { dir, openedStore, queryRecord, REMOTE, set, setUpEachTest } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const OTHER = "trustmybot/other";
const HUMAN = { kind: "human" } as const;
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const START = Date.parse("2026-12-01T00:00:00Z");
/** Longer than a send may last. */
const LONG_AFTER_MS = 180_000;
/** Longer than the time between two whole reads. */
const WEEK_MS = 7 * 86_400_000;

let github: IssuesStandIn;
let store: Store;
let time: number;

const later = (ms = 60_000) => void setSystemTime(new Date((time += ms)));
const push = (...kinds: string[]) => set("sync", { issues: { direction: "bidirectional", push: kinds } });

beforeEach(async () => {
  time = START;
  later(0);
  store = openedStore();
  github = new IssuesStandIn();
  set("account", "me");
  push("issues", "fields");
  await github.sync();
  github.asked.length = 0;
  later();
});
afterEach(() => void setSystemTime());

const tool = async (name: "issue_create" | "issue_update" | "issue_note" | "issue_get", input: Record<string, unknown>, actor: typeof HUMAN | typeof PLANNER = PLANNER) => (await runTool(name, store, actor, input, { projectDir: dir })) as Record<string, any>;
const create = async (input: Record<string, unknown> = {}, actor?: typeof HUMAN | typeof PLANNER) => String((await tool("issue_create", { title: "Mine", body: "First line\nsecond", ...input }, actor)).id);
const edit = (id: string, input: Record<string, unknown>) => tool("issue_update", { id, ...input }, HUMAN);
const rowOf = (id: string) => store.mirror.rowOf("issue", id)!;
const postOf = (id: string): PendingPost => store.pendingPosts.liveOf({ issueId: id })!;
const waiting = (id: string) => Object.fromEntries(store.pendingChanges.list(id).filter(({ state }) => state === "waiting").map(({ field, value, base }) => [field, { value, base }]));
const issueCount = () => Number(store.listIssues({}).length);
const linksOf = (id: string) => queryRecord(`SELECT * FROM issue_links WHERE issue_id = '${id}'`);
const syncLater = async () => (later(), github.sync());

describe("a queued issue", () => {
  test("is opened by the next sync once, and its row is the mirrored one with all it had", async () => {
    const parent = await create({ title: "Parent" });
    const id = await create({ labels: ["status/triage", "area/tests"], assignees: ["me"] });
    store.linkIssues(id, "blocked_by", parent, HUMAN);
    const links = linksOf(id);
    await tool("issue_note", { issue_id: id, kind: "note", body: "A thought" });
    const before = rowOf(id);
    later();
    expect(await github.sync()).toMatchObject([{ ok: true, posted: 2 }]);
    expect(github.issues.map(({ title }) => title)).toEqual(["Parent", "Mine"]);
    expect(github.opened[1]).toMatchObject({ title: "Mine", labels: expect.arrayContaining(["status/triage", "area/tests"]), assignees: ["me"] });
    expect(String(github.opened[1]!.body)).toStartWith("First line\nsecond");
    expect(rowOf(id)).toMatchObject({ remote: REMOTE, remote_id: "I2", remote_url: `https://${REMOTE}/issues/2`, title: "Mine", decided_by: before.decided_by, agent_family: before.agent_family });
    expect(linksOf(id)).toEqual(links);
    expect(store.pendingPosts.lastSent({ issueId: id })).toMatchObject({ state: "sent", sendingUntil: null });
    expect((await tool("issue_get", { id })).comments).toMatchObject([{ body: expect.stringContaining("A thought") }]);
    expect(waiting(id)).toEqual({});

    for (let round = 0; round < 2; round++) await syncLater();
    expect(github.opened).toHaveLength(2);
    expect(github.edits).toEqual([]);
    expect(issueCount()).toBe(2);
    expect(rowOf(id)).toMatchObject({ decided_by: before.decided_by, agent_family: before.agent_family });
  });

  test("the user wrote is sent with the user's attribution line, which the record keeps apart from its text", async () => {
    const id = await create({}, HUMAN);
    const { decided_by } = rowOf(id);
    github.inTheWay.landed = async () => {
      delete github.inTheWay.landed;
      await edit(id, { body: "Edited meanwhile" });
      return undefined;
    };
    await syncLater();
    await syncLater();
    expect(github.opened[0]!.body).toBe("First line\nsecond\n\nPowered by [Trust My Bot](https://trustmy.bot)");
    expect(github.issues[0]!.body).toStartWith("Edited meanwhile");
    expect(rowOf(id)).toMatchObject({ body: "Edited meanwhile", decided_by });
    expect(waiting(id)).toEqual({});
  });

  test("closed on GitHub before the next sync is closed here too, though the list was empty until it was posted", async () => {
    const id = await create();
    await syncLater();
    later();
    Object.assign(github.issues[0]!, { state: "closed", updated_at: new Date(time).toISOString() });
    await syncLater();
    expect(rowOf(id).state).toBe("closed");
  });

  test("with a milestone GitHub has is sent with its number", async () => {
    github.milestones.push({ node_id: "M1", number: 7, title: "Level 1", description: "", state: "open", due_on: null, html_url: `https://${REMOTE}/milestone/7`, creator: { login: "me" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" });
    await syncLater();
    const id = await create({ milestone: "Level 1" });
    await syncLater();
    expect(github.opened).toMatchObject([{ milestone: 7 }]);
    expect(waiting(id)).toEqual({});
  });

  test("carries its type and its milestone's number, and each comes back as it was, its tasks still on it", async () => {
    keepRemoteLists(store, REMOTE, { labels: [], types: [{ name: "Bug", description: null }], fields: [], openMilestone: true });
    github.milestones.push({ node_id: "M1", number: 7, title: "Level 1", description: "", state: "open", due_on: null, html_url: `https://${REMOTE}/milestone/7`, creator: { login: "me" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" });
    await syncLater();
    const id = await create({ type: "bug", milestone: "Level 1" });
    const task = store.appendTask(PLANNER, { issueId: id, title: "Its task" });
    const milestone = rowOf(id).milestone_id;
    await syncLater();
    expect(github.opened).toMatchObject([{ type: "Bug", milestone: 7 }]);
    expect(rowOf(id)).toMatchObject({ remote_id: "I1", type: "Bug", milestone_id: milestone });
    expect(waiting(id)).toEqual({});
    expect(store.getTask(task)!.issueId).toBe(id);
  });

  test("whose type GitHub leaves out of its answer keeps the type as a waiting change", async () => {
    push("issues");
    keepRemoteLists(store, REMOTE, { labels: [], types: [{ name: "Bug", description: null }], fields: [], openMilestone: false });
    const id = await create({ type: "Bug" });
    github.inTheWay.landed = (issue) => {
      delete github.issues[0]!.type;
      const { type: _, ...rest } = issue;
      return { sent: true, status: 201, headers: {}, body: JSON.stringify(rest) };
    };
    await syncLater();
    expect(github.opened).toMatchObject([{ type: "Bug" }]);
    expect(waiting(id)).toEqual({ type: { value: "Bug", base: null } });
  });

  test("whose kind left the setting is dropped by the next sync with its notes, and is not posted once the kind is named again", async () => {
    push("issues", "notes");
    const id = await create();
    await tool("issue_note", { issue_id: id, kind: "note", body: "A thought" });
    const rows = store.pendingPosts.liveOn(id);
    push("notes");
    await syncLater();
    expect(rows.map((row) => store.pendingPosts.get(row.id))).toMatchObject(Array(2).fill({ state: "dropped", why: expect.stringContaining('sync.issues.push no longer names "issues"') }));
    push("issues", "notes");
    await syncLater();
    expect(github.opened).toEqual([]);
    expect(github.commented).toEqual([]);
    await edit(id, { title: "Edited since" });
    await syncLater();
    expect(github.issues.map(({ title }) => title)).toEqual(["Edited since"]);
  });

  test("dropped, and given private text since, is not posted as an agent assigns it once its kind is named again; the user's edit posts it", async () => {
    const id = await create();
    push("fields");
    await syncLater();
    await tool("issue_update", { id, body: "Private since" });
    push("issues");
    expect(await tool("issue_update", { id, assignees: ["me"] })).toMatchObject({ notPosted: expect.stringContaining("the user's own edit") });
    await syncLater();
    expect(github.opened).toEqual([]);
    await edit(id, { title: "Mine to show" });
    await syncLater();
    expect(github.opened).toMatchObject([{ title: "Mine to show", body: expect.stringContaining("Private since") }]);
  });

  test("whose lost send never landed is not sent again with what was written while its kind was out of the setting", async () => {
    const id = await create();
    const post = postOf(id).id;
    github.inTheWay = { opening: () => timedOut };
    await syncLater();
    push("fields");
    await tool("issue_update", { id, body: "Private since" });
    push("issues");
    expect(await tool("issue_update", { id, assignees: ["me"] })).toMatchObject({ notPosted: expect.any(String) });
    github.inTheWay = {};
    later(LONG_AFTER_MS);
    await github.sync();
    expect(store.pendingPosts.get(post)).toMatchObject({ state: "dropped", why: expect.stringContaining('no longer names "issues"') });
    expect(github.issues).toEqual([]);
  });

  test("whose lost send landed asks the user before it sends what was written while its kind was out of the setting", async () => {
    const id = await create();
    github.inTheWay = { landed: () => timedOut };
    await syncLater();
    push("fields");
    await tool("issue_update", { id, body: "Private since" });
    push("issues", "fields");
    github.inTheWay = {};
    later(LONG_AFTER_MS);
    for (let round = 0; round < 3; round++) await syncLater();
    expect(rowOf(id).remote_id).toBe("I1");
    expect(store.pendingChanges.live(id)).toMatchObject([{ field: "body", value: "Private since", state: "conflict", why: expect.stringContaining("left the setting") }]);
    expect(JSON.stringify([github.issues, github.edits, github.opened])).not.toContain("Private");
  });

  const LEAVING = [
    ["issues is out of push", { direction: "bidirectional", push: ["fields", "notes"] }],
    ["push is empty", { direction: "bidirectional", push: [] }],
    ["direction is pull", { direction: "pull" }],
  ] as const;
  const ASKS = { state: "conflict", why: expect.stringContaining("issues have left the setting since") };

  describe.each(LEAVING)("edited while its kind was named, once %s", (_, issues) => {
    test("asks the user before it sends the edit made after its lost answer", async () => {
      const id = await create();
      github.inTheWay = { landed: () => timedOut };
      await syncLater();
      await edit(id, { body: "Not public yet" });
      set("sync", { issues });
      github.inTheWay = {};
      later(LONG_AFTER_MS);
      await github.sync();
      expect(rowOf(id).remote_id).toBe("I1");
      expect(store.pendingChanges.live(id)).toMatchObject([{ field: "body", value: "Not public yet", ...ASKS }]);
      push("issues", "fields");
      for (let round = 0; round < 2; round++) await syncLater();
      expect(JSON.stringify([github.issues, github.edits, github.opened])).not.toContain("Not public");
      await runTool("issue_update", store, HUMAN, { id, body: "Not public yet" }, { projectDir: dir, remoteIssues: github.writer });
      await syncLater();
      expect(store.pendingChanges.live(id)).toEqual([]);
      expect(github.issues[0]!.body).toContain("Not public yet");
    });

    test("asks the user before it sends the edit made during its send", async () => {
      const id = await create();
      github.inTheWay.landed = async () => {
        await edit(id, { title: "Not public yet" });
        set("sync", { issues });
        return undefined;
      };
      for (let round = 0; round < 3; round++) await syncLater();
      expect(store.pendingChanges.live(id)).toMatchObject([{ field: "title", value: "Not public yet", ...ASKS }]);
      expect(github.issues.map(({ title }) => title)).toEqual(["Mine"]);
      expect(github.edits).toEqual([]);
    });

    test("asks the user before it sends the edit that waited since the issue was found", async () => {
      const id = await create();
      github.inTheWay = { landed: () => timedOut };
      await syncLater();
      await edit(id, { title: "Not public yet" });
      github.inTheWay = {};
      later(LONG_AFTER_MS);
      await github.sync({ issueWriterFor: () => async () => ({ ok: false, why: "GitHub is out of reach", temporary: true, everyIssue: true }) });
      expect(waiting(id)).toMatchObject({ title: { value: "Not public yet" } });
      set("sync", { issues });
      for (let round = 0; round < 2; round++) await syncLater();
      expect(store.pendingChanges.live(id)).toMatchObject([{ field: "title", value: "Not public yet", ...ASKS }]);
      expect(github.edits).toEqual([]);
    });
  });

  test("of which GitHub left out a label asks the user about it once its kind left the setting", async () => {
    const id = await create({ labels: ["area/tests"] });
    github.known.labels = [];
    github.inTheWay = { landed: () => timedOut };
    await syncLater();
    push("fields");
    github.inTheWay = {};
    github.known.labels = null;
    later(LONG_AFTER_MS);
    for (let round = 0; round < 2; round++) await syncLater();
    expect(store.pendingChanges.live(id)).toMatchObject([{ field: "labels", value: expect.arrayContaining(["area/tests"]), ...ASKS }]);
    expect(github.edits).toEqual([]);
  });

  test("whose lost send the user's own edit follows once its kind is named again goes up as it stands", async () => {
    const id = await create();
    github.inTheWay = { opening: () => timedOut };
    await syncLater();
    push("fields");
    await tool("issue_update", { id, body: "Private since" });
    push("issues");
    await edit(id, { title: "Mine to show" });
    github.inTheWay = {};
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.issues).toMatchObject([{ title: "Mine to show", body: expect.stringContaining("Private since") }]);
  });

  test("refused, or of a repo that pulls again, is dropped too", async () => {
    const refused = await create();
    store.pendingPosts.update(SYNCER, postOf(refused).id, { state: "refused", why: "no" });
    const waits = await create();
    const rows = [postOf(refused), postOf(waits)];
    set("sync", { issues: { direction: "pull" } });
    await syncLater();
    expect(rows.map(({ id }) => store.pendingPosts.get(id))).toMatchObject(Array(2).fill({ state: "dropped", why: expect.stringContaining("pull") }));
  });

  test("waits while sync is off, says why, and is posted once it is on again", async () => {
    const id = await create();
    set("sync", { enabled: false, issues: { direction: "bidirectional", push: ["issues"] } });
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("sync.enabled") });
    await tool("issue_update", { id, title: "Written meanwhile" });
    expect(github.opened).toEqual([]);
    push("issues");
    await syncLater();
    expect(github.issues.map(({ title }) => title)).toEqual(["Written meanwhile"]);
  });

  test.each([["landed", "sent"], ["opening", "dropped"]] as const)("whose send had no answer, lost once %s, is settled first when its kind leaves the setting: %s", async (step, state) => {
    const { id } = postOf(await create());
    github.inTheWay = { [step]: () => timedOut };
    await syncLater();
    expect(store.pendingPosts.get(id)!.state).toBe("sending");
    push("fields");
    github.inTheWay = {};
    later(LONG_AFTER_MS);
    await github.sync();
    expect(store.pendingPosts.get(id)!.state).toBe(state);
    push("issues");
    await syncLater();
    expect(github.issues).toHaveLength(state === "sent" ? 1 : 0);
  });

  test("of a project that reads no issue is not queued, and one queued before says why it waits", async () => {
    const id = await create();
    set("sync", { issues: { enabled: false, direction: "bidirectional", push: ["issues"] } });
    expect((await tool("issue_create", { title: "Another" })).posting).toBeUndefined();
    await syncLater();
    expect(github.opened).toEqual([]);
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("sync.issues.enabled is false") });
  });

  test("closed since is not sent", async () => {
    const id = await create();
    await edit(id, { state: "closed" });
    await syncLater();
    expect(github.opened).toEqual([]);
    expect(postOf(id)).toBeNull();
  });

  test("whose text holds a bare record id is refused with what to change, and sent once it is changed", async () => {
    const other = await create({ title: "Other" });
    const id = await create({ body: `As in ${other}` });
    await syncLater();
    expect(github.opened.map(({ title }) => title)).toEqual(["Other"]);
    expect(postOf(id)).toMatchObject({ state: "refused", why: expect.stringContaining(other) });
    await edit(id, { body: "As in the other" });
    await syncLater();
    expect(github.issues.map(({ title }) => title)).toEqual(["Other", "Mine"]);
  });
});

describe("what GitHub does not hold after an issue was opened", () => {
  test("a label and an assignee it left out, a priority and a local milestone wait as pending changes, and the next read keeps them", async () => {
    push("issues");
    github.known = { labels: ["area/tests"], assignees: [] };
    const id = await create({ labels: ["area/tests", "status/triage"], assignees: ["stranger"], priority: "high", milestone: "Only here" });
    await syncLater();
    const milestone = String(rowOf(id).milestone_id ?? store.pendingChanges.newest(id).find(({ field }) => field === "milestone")!.value);
    expect(github.opened[0]).not.toHaveProperty("milestone");
    const owed = { labels: { value: ["area/tests", "status/triage"], base: ["area/tests"] }, assignees: { value: ["stranger"], base: [] }, priority: { value: "high", base: null }, milestone: { value: milestone, base: null } };
    expect(waiting(id)).toEqual(owed);
    await syncLater();
    expect(waiting(id)).toEqual(owed);
    expect(github.edits).toEqual([]);
  });

  test("a local milestone waits until GitHub has one of its title", async () => {
    const id = await create({ milestone: "Only here" });
    await syncLater();
    expect(store.pendingChanges.newest(id)).toMatchObject([{ field: "milestone", state: "waiting", why: expect.stringContaining("no milestone titled \"Only here\"") }]);
    const milestone = { node_id: "M1", number: 7, title: "Only here", description: "", state: "open", due_on: null, html_url: `https://${REMOTE}/milestone/7`, creator: { login: "me" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" };
    github.milestones.push(milestone);
    await syncLater();
    await syncLater();
    expect(github.issues[0]!.milestone).toMatchObject({ number: 7 });
    expect(waiting(id)).toEqual({});
  });

  test("an edit and a close made while the request was under way reach GitHub", async () => {
    const id = await create({ labels: ["area/tests"] });
    github.inTheWay.landed = async () => {
      delete github.inTheWay.landed;
      await edit(id, { title: "Mine, renamed", labels: ["status/triage"], state: "closed" });
      return undefined;
    };
    await syncLater();
    await syncLater();
    expect(github.issues).toMatchObject([{ title: "Mine, renamed", state: "closed", labels: [{ name: "status/triage" }] }]);
    expect(rowOf(id)).toMatchObject({ title: "Mine, renamed", state: "closed" });
    expect(waiting(id)).toEqual({});
  });

  test("with fields not sent, a label changed meanwhile waits and says why", async () => {
    push("issues");
    const id = await create();
    github.inTheWay.landed = async () => {
      await edit(id, { labels: ["area/tests"] });
      return undefined;
    };
    await syncLater();
    await syncLater();
    expect(waiting(id)).toEqual({ labels: { value: ["status/triage", "area/tests"], base: ["status/triage"] } });
    expect(store.pendingChanges.newest(id)[0]!.why).toContain("sync.issues.push");
    expect(github.issues).toMatchObject([{ labels: [{ name: "status/triage" }] }]);
  });

  test("a title changed both here and on GitHub meanwhile is not sent over GitHub's", async () => {
    const id = await create();
    github.inTheWay.landed = async (issue) => {
      await edit(id, { title: "From here" });
      Object.assign(github.issues[0]!, { title: "From there" });
      return { sent: true, status: 201, headers: {}, body: JSON.stringify({ ...issue, title: "From there" }) };
    };
    await syncLater();
    await syncLater();
    expect(github.issues).toMatchObject([{ title: "From there" }]);
    expect(store.pendingChanges.newest(id)).toMatchObject([{ field: "title", state: "conflict", value: "From here" }]);
  });
});

describe("a send with no recorded answer", () => {
  const lost: [string, Answer][] = [["a timeout", timedOut], ["a server's error", refusal(502, "Bad gateway")], ["an answer that cannot be read", { sent: true, status: 201, headers: {}, body: "<html>" }]];

  test.each(lost)("after %s, an issue that landed is found by the next sync and no second one is opened", async (_, answer) => {
    const id = await create();
    github.inTheWay.landed = () => answer;
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "sending", why: expect.any(String) });
    await syncLater();
    expect(github.opened).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I1");
    expect(issueCount()).toBe(1);
  });

  test.each(["nothing else changed", "another issue changed since"])("an issue that landed and is listed late is opened once, by syncs seconds and minutes later, when %s", async (beside) => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    const id = await create();
    github.listedAfterMs = 7_000;
    github.inTheWay.landed = () => timedOut;
    await syncLater();
    github.inTheWay = {};
    if (beside === "another issue changed since") other.updated_at = new Date(time + 2_000).toISOString().replace(".000Z", "Z");
    later(3_000);
    await github.sync();
    expect(github.opened).toHaveLength(1);
    expect(postOf(id).state).toBe("sending");
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.opened).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I2");
    expect(issueCount()).toBe(2);
  });

  test.each(["a sync seconds after it", "no sync after it"])("an issue that landed and is listed late is found days later, though another issue changed since, with %s", async (then) => {
    const other = github.open({ title: "Another", body: "" });
    await syncLater();
    const id = await create();
    github.listedAfterMs = 7_000;
    github.inTheWay.landed = () => timedOut;
    await syncLater();
    github.inTheWay = {};
    other.updated_at = new Date(time + 2_000).toISOString().replace(".000Z", "Z");
    later(3_000);
    if (then === "a sync seconds after it") await github.sync();
    later(WEEK_MS / 2);
    await github.sync();
    expect(github.opened).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I2");
  });

  test("an issue that never landed is sent again by the first sync that began two minutes after the send was over", async () => {
    const id = await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    github.inTheWay = {};
    later(118_000);
    await github.sync();
    expect(github.opened).toHaveLength(1);
    expect(postOf(id)).toMatchObject({ state: "sending", why: expect.stringContaining("some minutes on sends it again if GitHub still does not show it") });
    later(3_000);
    await github.sync();
    expect(github.opened).toHaveLength(2);
    expect(rowOf(id).remote_id).toBe("I1");
  });

  test.each(lost)("after %s, an issue that never landed is sent again by a sync some minutes on", async (_, answer) => {
    const id = await create();
    github.inTheWay.opening = () => answer;
    await syncLater();
    delete github.inTheWay.opening;
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.opened).toHaveLength(2);
    expect(github.issues).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I1");
  });

  const LOST_ON_THE_WAY = 'Post "https://api.github.com/repos/trustmybot/tmb/issues": read tcp 10.0.0.2:5000->140.82.112.6:443: read: network is unreachable';

  test("after the connection was lost once the request left, an issue that landed is not opened again", async () => {
    await create();
    github.inTheWay.landed = () => readGhOutput("", LOST_ON_THE_WAY);
    await syncLater();
    await syncLater();
    expect(github.opened).toHaveLength(1);
  });

  test.each([
    [LOST_ON_THE_WAY, false],
    ["write tcp 10.0.0.2:5000->140.82.112.6:443: write: no route to host, connection reset", false],
    ["read tcp 10.0.0.2:5000->140.82.112.6:443: i/o timeout", false],
    ["dial tcp 140.82.112.6:443: connect: network is unreachable", true],
    ["dial tcp: lookup api.github.com: no such host", true],
    ["error connecting to api.github.com check your internet connection", true],
    ["net/http: TLS handshake timeout", true],
  ])("%s: never left is %p", (said, isUnsent) => {
    const answer = readGhOutput("", said);
    expect(answer).toMatchObject({ sent: false, why: "no_network" });
    expect(neverLeft(answer as Extract<Answer, { sent: false }>)).toBe(isUnsent);
  });

  /** A process killed once its request was made: its record keeps the row as the claim left it. */
  async function killed(land: boolean): Promise<void> {
    const held = Promise.withResolvers<void>();
    const never = new Promise<undefined>(() => undefined);
    github.inTheWay[land ? "landed" : "opening"] = () => (held.resolve(), never);
    later();
    void github.sync();
    await held.promise;
    delete github.inTheWay[land ? "landed" : "opening"];
  }

  test("a run killed before the answer leaves one issue and one row, and nothing is sent while that send may land", async () => {
    const id = await create();
    await killed(false);
    await syncLater();
    expect(github.opened).toHaveLength(1);
    later(2 * LONG_AFTER_MS);
    await github.sync();
    expect(github.issues).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I1");
  });

  test("a run killed after it landed is recognised by the next sync", async () => {
    const id = await create();
    await killed(true);
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.opened).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I1");
    expect(issueCount()).toBe(1);
  });

  test("another process's sync that reads the new issue first ties it to the row, and the late answer changes nothing", async () => {
    const id = await create();
    let tied: unknown;
    github.inTheWay.landed = async () => {
      delete github.inTheWay.landed;
      later(LONG_AFTER_MS);
      await github.sync();
      tied = rowOf(id).remote_id;
      return undefined;
    };
    await syncLater();
    expect(tied).toBe("I1");
    expect(issueCount()).toBe(1);
    expect(github.opened).toHaveLength(1);
    expect(store.pendingPosts.lastSent({ issueId: id })!.state).toBe("sent");
  });

  test("a landed issue is found though it was closed on GitHub and the filter leaves it out", async () => {
    const id = await create();
    github.inTheWay.landed = () => timedOut;
    await syncLater();
    set("sync", { issues: { direction: "bidirectional", push: ["issues"], state: "open", filter: ["mentioned"] } });
    github.issues[0]!.state = "closed";
    github.issues[0]!.updated_at = new Date(time + 1000).toISOString();
    await syncLater();
    expect(rowOf(id)).toMatchObject({ remote_id: "I1", state: "closed" });
    expect(github.opened).toHaveLength(1);
  });

  test("two issues with the same text are tied to two issues, oldest first", async () => {
    const [first, second] = [await create(), await create()];
    github.inTheWay.landed = () => refusal(502, "Bad gateway");
    await syncLater();
    expect(github.issues).toHaveLength(2);
    await syncLater();
    expect([first, second].map((id) => rowOf(id).remote_id)).toEqual(["I1", "I2"]);
    expect(issueCount()).toBe(2);
  });

  test("an issue of the same text by somebody else, or older than the send, is not taken for it", async () => {
    const id = await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    delete github.inTheWay.opening;
    const { title, body } = github.opened[0]!;
    github.open({ title, body }, "stranger");
    Object.assign(github.open({ title, body }), { created_at: "2026-11-30T00:00:00Z" });
    later(LONG_AFTER_MS);
    await github.sync();
    expect(rowOf(id).remote_id).toBe("I3");
    expect(issueCount()).toBe(3);
  });

  test("a partial read sends nothing again", async () => {
    await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    delete github.inTheWay.opening;
    github.inTheWay.listing = () => refusal(500, "no");
    await syncLater();
    expect(github.opened).toHaveLength(1);
  });

  test("an issue closed meanwhile whose send never landed is dropped", async () => {
    const id = await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    await edit(id, { state: "closed" });
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.issues).toEqual([]);
    expect(postOf(id)).toBeNull();
    expect(rowOf(id)).toMatchObject({ state: "closed", remote_id: null });
  });
});

describe("with gh signed in as a login the account setting does not name", () => {
  beforeEach(async () => {
    github = new IssuesStandIn("bot");
    await syncLater();
    github.asked.length = 0;
  });
  const users = () => github.asked.filter(({ path }) => path === "user").length;

  test("a lost send that landed leaves one issue and one row, its attribution line out of the text", async () => {
    const id = await create({}, HUMAN);
    github.inTheWay.landed = () => timedOut;
    for (let round = 0; round < 3; round++) await syncLater();
    expect(github.issues).toHaveLength(1);
    expect(issueCount()).toBe(1);
    expect(github.issues[0]!.body).toContain("Trust My Bot");
    expect(rowOf(id)).toMatchObject({ remote_id: "I1", remote_author: "bot", decided_by: "human" });
    expect(String(rowOf(id).body).replaceAll("\r", "")).toBe("First line\nsecond");
    github.issues[0]!.body = github.issues[0]!.body.replace("second", "third");
    github.issues[0]!.updated_at = new Date(time + 1000).toISOString();
    await syncLater();
    expect(String(rowOf(id).body).replaceAll("\r", "")).toBe("First line\nthird");
  });

  test.each(["tmb learns of the move first", "tmb reads the new repository first"])("an issue transferred after its post comes in without tmb's attribution line, now and later, as %s", async (order) => {
    const id = await create({}, HUMAN);
    await syncLater();
    const issue = github.issues[0]!;
    expect(issue.body).toContain("Trust My Bot");
    github.transfer(issue, OTHER, 9);
    if (order === "tmb reads the new repository first") {
      set("issue_remote", OTHER);
      await syncLater();
      set("issue_remote", "trustmybot/tmb");
    }
    later(WEEK_MS);
    await github.sync();
    await syncLater();
    set("issue_remote", OTHER);
    await syncLater();
    const moved = () => store.mirror.findMirrored("issue", "I1-moved")!;
    expect(moved().id).not.toBe(id);
    const text = () => String(moved().body).replaceAll("\r", "");
    expect(text()).toBe("First line\nsecond");
    Object.assign(issue, { body: issue.body.replace("second", "third"), updated_at: new Date(time + 1000).toISOString() });
    await syncLater();
    expect(text()).toBe("First line\nthird");
  });

  test("the user's edit of the body of an issue tmb posted meets no conflict, and tmb's attribution line stays out of the record", async () => {
    const id = await create({}, HUMAN);
    await syncLater();
    later();
    const change = (input: Record<string, unknown>) => runTool("issue_update", store, HUMAN, { id, ...input }, { projectDir: dir, remoteIssues: github.writer });
    for (const body of ["First line\nthird", "First line\nfourth"]) {
      await change({ body });
      expect(github.issues[0]!.body).toContain(body.split("\n")[1]!);
      expect(github.issues[0]!.body).toContain("Trust My Bot");
      expect(String(rowOf(id).body).replaceAll("\r", "")).toBe(body);
      later();
    }
    expect(store.pendingChanges.live(id)).toEqual([]);
  });

  test("the login is asked for once in a poll, and not while nothing may be posted", async () => {
    await syncLater();
    push("fields");
    await create();
    push("issues", "notes");
    const ids = [await create(), await create({ title: "Second" })];
    push("fields");
    await syncLater();
    expect(users()).toBe(0);
    push("issues", "notes");
    for (const id of ids) await edit(id, { body: "Asked for again" });
    await tool("issue_note", { issue_id: ids[0]!, kind: "note", body: "A thought" });
    await syncLater();
    expect([github.issues.length, github.comments.length, users()]).toEqual([2, 1, 1]);
    await syncLater();
    expect(users()).toBe(1);
  });

  test("the same text by the account setting's login is not taken for it", async () => {
    const id = await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    delete github.inTheWay.opening;
    const { title, body } = github.opened[0]!;
    github.open({ title, body }, "me");
    later(LONG_AFTER_MS);
    await github.sync();
    expect(rowOf(id).remote_id).toBe("I2");
  });

  test("a sign-in with no user posts, and its lost send is known by the text and the time alone", async () => {
    const id = await create();
    github.inTheWay = { asking: ({ path }) => (path === "user" ? refusal(403, "Resource not accessible by integration") : undefined), landed: () => timedOut };
    await syncLater();
    await syncLater();
    expect(github.opened).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I1");
  });

  test.each([["no network", unreachable], ["an error", refusal(500, "no")], ["no sign-in", refusal(401, "Bad credentials")], ["a rate limit", refusal(403, "slow", { "retry-after": "90" })], ["no login", refusal(200, "")]])("nothing is posted while the login is not known for %s", async (_, answer) => {
    const id = await create();
    github.inTheWay.asking = ({ path }) => (path === "user" ? answer : undefined);
    await syncLater();
    expect(github.opened).toEqual([]);
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("which login gh is signed in as") });
    github.inTheWay = {};
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.issues).toHaveLength(1);
  });
});

describe("a refusal", () => {
  test.each([403, 404, 410])("of access with %d stops the queue for the poll, and all of it is posted once access is back", async (status) => {
    const ids = [await create(), await create({ title: "Second" })];
    await tool("issue_note", { issue_id: ids[0]!, kind: "note", body: "A thought" });
    github.inTheWay.opening = () => refusal(status, "Resource not accessible");
    await syncLater();
    expect(github.opened).toHaveLength(1);
    expect(ids.map((id) => postOf(id).state)).toEqual(["waiting", "waiting"]);
    expect(postOf(ids[0]!).why).toBe(`GitHub refused access (${status}): Resource not accessible; a later sync tries again`);
    delete github.inTheWay.opening;
    await syncLater();
    expect(github.issues.map(({ title }) => title)).toEqual(["Second", "Mine"]);
  });

  test("of only the first issue, lasting, holds back no other for good", async () => {
    push("issues", "notes");
    const first = await create({ title: "Blocked" });
    const others = [await create({ title: "Second" }), await create({ title: "Third" })];
    github.inTheWay.opening = ({ title }) => (title === "Blocked" ? refusal(403, "User is blocked") : undefined);
    await syncLater();
    expect(postOf(first).why).toBe("GitHub refused access (403): User is blocked; a later sync tries again");
    expect(others.map((id) => postOf(id).why)).toEqual(Array(2).fill("held back with another post, as GitHub refused access (403): User is blocked; a later sync tries again"));
    await syncLater();
    expect(github.issues.map(({ title }) => title)).toEqual(["Second", "Third"]);
    expect(postOf(first)).toMatchObject({ state: "waiting", why: expect.stringContaining("User is blocked") });
  });

  test("to open issues still lets notes and decisions go up in the same sync", async () => {
    push("issues", "notes");
    const there = await create({ title: "There" });
    await syncLater();
    const blocked = await create({ title: "Blocked" });
    await tool("issue_note", { issue_id: there, kind: "note", body: "A thought" });
    await tool("issue_note", { issue_id: blocked, kind: "note", body: "Not yet" });
    github.inTheWay.opening = () => refusal(403, "Resource not accessible");
    await syncLater();
    expect(github.commented).toHaveLength(1);
    expect(store.pendingPosts.liveOn(blocked).map(({ why }) => why)).toEqual([expect.stringContaining("GitHub refused access"), expect.stringContaining("its issue is not on GitHub yet")]);
  });

  test("of gh's sign-in while an issue is opened is said on the notes behind it too", async () => {
    push("issues", "notes");
    const there = await create({ title: "There" });
    await syncLater();
    await create({ title: "Another" });
    await tool("issue_note", { issue_id: there, kind: "note", body: "A thought" });
    github.inTheWay.opening = () => refusal(401, "Bad credentials");
    await syncLater();
    expect(github.commented).toEqual([]);
    expect(store.pendingPosts.liveOn(there)).toMatchObject([{ state: "waiting", why: "held back with another post, as GitHub refused gh's sign-in; run `gh auth login` again" }]);
  });

  test("as it was submitted too quickly waits", async () => {
    const id = await create();
    github.inTheWay.opening = () => refusal(422, "Validation Failed", {}, [{ code: "custom", message: "was submitted too quickly" }]);
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("submitted too quickly") });
    delete github.inTheWay.opening;
    await syncLater();
    expect(github.issues).toHaveLength(1);
  });

  test("of the text with 422 is kept in GitHub's words, and an edit sends it again", async () => {
    const id = await create();
    github.inTheWay.opening = () => refusal(422, "Validation Failed", {}, [{ message: "title is bad" }]);
    await syncLater();
    await syncLater();
    expect(github.opened).toHaveLength(1);
    expect(postOf(id)).toMatchObject({ state: "refused", why: `GitHub refused it (422): Validation Failed; title is bad`, sent: null, sendingUntil: null });
    delete github.inTheWay.opening;
    await edit(id, { title: "Better" });
    await syncLater();
    expect(github.issues).toMatchObject([{ title: "Better" }]);
  });

  test("of a text edited meanwhile leaves the new one waiting", async () => {
    const id = await create();
    github.inTheWay.opening = async () => {
      await edit(id, { title: "Better" });
      return refusal(422, "no");
    };
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: null });
  });

  test("by the rate limit stops the queue and keeps the wait", async () => {
    const ids = [await create(), await create({ title: "Second" })];
    github.inTheWay.opening = () => refusal(429, "slow down", { "retry-after": "600" });
    await syncLater();
    expect(github.opened).toHaveLength(1);
    expect(ids.map((id) => postOf(id).state)).toEqual(["waiting", "waiting"]);
    delete github.inTheWay.opening;
    await syncLater();
    expect(github.opened).toHaveLength(1);
    later(660_000);
    await github.sync();
    expect(github.issues.map(({ title }) => title)).toEqual(["Second", "Mine"]);
  });

  test("for want of a network stops the queue, and the next sync sends all of it", async () => {
    const ids = [await create(), await create({ title: "Second" })];
    github.inTheWay.opening = () => unreachable;
    await syncLater();
    expect(github.opened).toHaveLength(1);
    expect(ids.map((id) => postOf(id).state)).toEqual(["waiting", "waiting"]);
    delete github.inTheWay.opening;
    await syncLater();
    expect(github.issues).toHaveLength(2);
  });

  test("by a server's error does not stop the queue", async () => {
    await create();
    await create({ title: "Second" });
    github.inTheWay.opening = ({ title }) => (title === "Mine" ? refusal(500, "no") : undefined);
    await syncLater();
    expect(github.issues).toMatchObject([{ title: "Second" }]);
  });
});

describe("a repository renamed on GitHub", () => {
  const RENAMED = "trustmybot/renamed";
  const issueRemote = (name: string) => set("issue_remote", name);

  test("holds a queued issue back with a reason until tmb is pointed at the new name", async () => {
    const id = await create();
    github.rename(RENAMED);
    await syncLater();
    expect(postOf(id)).toMatchObject({ state: "waiting", why: expect.stringContaining("new name") });
    issueRemote(RENAMED);
    await syncLater();
    expect(github.issues).toHaveLength(1);
    expect(rowOf(id)).toMatchObject({ remote: `github.com/${RENAMED}`, remote_id: "I1" });
  });

  test.each(["read by its old name", "read by its new name"])("after a send that landed, %s, leaves one issue and one row", async (by) => {
    const id = await create();
    github.inTheWay.landed = () => timedOut;
    await syncLater();
    github.rename(RENAMED);
    if (by === "read by its new name") issueRemote(RENAMED);
    for (let round = 0; round < 2; round++) await syncLater();
    expect(github.opened).toHaveLength(1);
    expect(issueCount()).toBe(1);
    expect(rowOf(id)).toMatchObject({ remote: `github.com/${RENAMED}`, remote_id: "I1" });
  });

  test("after a send that never landed, posts it under the new name", async () => {
    const id = await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    delete github.inTheWay.opening;
    github.rename(RENAMED);
    issueRemote(RENAMED);
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.issues).toHaveLength(1);
    expect(rowOf(id).remote_id).toBe("I1");
  });

  test("is told from another repository, to which a lost send is not made again, and says where it may be", async () => {
    const id = await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    delete github.inTheWay.opening;
    issueRemote("trustmybot/other");
    later(LONG_AFTER_MS);
    await github.sync();
    expect(github.issues).toEqual([]);
    expect(postOf(id)).toMatchObject({ state: "sending", why: expect.stringContaining(`sent to ${REMOTE}`) });
  });

  test("a lost send that never settles sets the start of the reads back only until one that began two minutes after it was read", async () => {
    const id = await create();
    github.inTheWay.opening = () => timedOut;
    await syncLater();
    github.inTheWay = {};
    issueRemote(OTHER);
    github.issuesPerPage = 2;
    const sentAt = time;
    const starts: number[] = [];
    const newest: number[] = [];
    for (let poll = 0; poll < 5; poll++) {
      later();
      for (const title of ["One", "Two", "Three"]) github.open({ title, body: "" }, "stranger", OTHER);
      github.asked.length = 0;
      await github.sync();
      const sinces = github.asked.filter(({ path }) => path.includes("/issues?")).flatMap(({ path }) => new URLSearchParams(path.split("?")[1]).get("since") ?? []);
      starts.push(Date.parse(sinces[0] ?? ""));
      newest.push(time);
    }
    expect(starts).toEqual([Number.NaN, sentAt, newest[1]!, newest[2]!, newest[3]!]);
    expect(postOf(id).state).toBe("sending");
  });
});

describe("a sync that may not send", () => {
  test("with nothing queued asks and sends the same as one that cannot send at all", async () => {
    const asked = async (more: Parameters<IssuesStandIn["sync"]>[0]) => {
      github.asked.length = 0;
      later();
      await github.sync(more);
      return github.asked.map(({ path }) => path);
    };
    const without = await asked({ sendFor: undefined });
    expect(await asked({})).toEqual(without);
    expect([...github.opened, ...github.edits]).toEqual([]);
  });

  test.each([["partial", refusal(500, "no")], ["held back", refusal(429, "slow", { "retry-after": "600" })], ["failed", unreachable]] as const)("as it is %s opens no issue", async (_, answer) => {
    const id = await create();
    github.inTheWay.listing = () => answer;
    await syncLater();
    expect(github.opened).toEqual([]);
    expect(postOf(id).state).toBe("waiting");
  });

  test("as it reads only some lists opens no issue", async () => {
    await create();
    later();
    await github.sync({ lists: ["pull_requests"] });
    expect(github.opened).toEqual([]);
  });
});

test("an issue whose post is not under way cannot be given a remote", async () => {
  const id = await create();
  const tie = () => store.mirror.updateMirrored(SYNCER, "issue", id, { remote: REMOTE, remote_id: "I9" });
  expect(tie).toThrow();
});
