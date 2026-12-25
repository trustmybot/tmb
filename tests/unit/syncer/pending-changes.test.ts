// The syncer's later try of a change of the Human's that GitHub did not take at once: sent once, only what waits and may be sent, and
// settled whatever comes of it. GitHub is a stand-in that holds one issue: no network, no `gh`.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { RemoteIssueWriter, Store } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type Request, syncProject, writeIssue } from "../../../src/syncer/index.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

type PendingChange = ReturnType<Store["pendingChanges"]["list"]>[number];

const HUMAN = { kind: "human" } as const;
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const READ = "2026-11-26T00:00:00Z";
const status = (code: number, headers: Record<string, string> = {}): Answer => ({ sent: true, status: code, headers, body: JSON.stringify({ message: "no" }) });
const offline: Answer = { sent: false, why: "no_network", said: "no route" };

/** A value of the issue field Priority as an issue's answer gives it. */
const priorityValue = (name: string) => ({ issue_field_id: 7, issue_field_name: "Priority", data_type: "single_select", single_select_option: { name } });

/** GitHub with one issue, the changes it was sent, every request it was asked, and the answers a test puts in the way. */
function github() {
  let issue: Record<string, any> = {
    node_id: "I1", number: 1, html_url: `https://${REMOTE}/issues/1`, title: "Old", body: "", state: "open", state_reason: null, labels: [{ name: "a" }],
    assignees: [], milestone: null, user: { login: "ann" }, author_association: "OWNER", created_at: READ, updated_at: READ,
  };
  const timeline: { __typename: string; createdAt: string; actor: { login: string } }[] = [];
  const sent: Record<string, unknown>[] = [];
  const asked: Request[] = [];
  /** `read` answers the read of the issue in its place, `write` the write; `writing` runs once the write is on its way. */
  const inTheWay: { read?: () => Answer | undefined; write?: (fields: Record<string, unknown>) => Answer | undefined; writing?: () => void | Promise<void> } = {};
  const change = (fields: Record<string, unknown>, at: string, event?: string) => {
    issue = { ...issue, ...fields, updated_at: at };
    if (event !== undefined) timeline.push({ __typename: event, createdAt: at, actor: { login: "bo" } });
  };
  const ask: Ask = async (request) => {
    asked.push(request);
    if (request.graphql !== undefined) return ok({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: timeline } }] } });
    if (request.path.startsWith("orgs/")) return ok([{ id: 7, name: "Priority", options: [{ name: "High" }, { name: "Low" }] }]);
    if (/\/issues\/1$/.test(request.path)) return inTheWay.read?.() ?? ok(issue);
    return ok(request.path.includes("/issues?") ? [issue] : []);
  };
  const writer: RemoteIssueWriter = (target, edit, beforeSend) =>
    writeIssue({
      target,
      edit,
      beforeSend,
      ask,
      send: async ({ method, fields }) => {
        const refused = inTheWay.write?.(fields);
        if (refused !== undefined) return refused;
        sent.push(fields);
        if (method === "POST") {
          change({ issue_field_values: [priorityValue((fields.issue_field_values as { value: string }[])[0]!.value)] }, new Date().toISOString().replace(/\.\d+Z$/, "Z"));
          await inTheWay.writing?.();
          return ok(issue.issue_field_values);
        }
        change({ ...fields, ...(Array.isArray(fields.labels) ? { labels: fields.labels.map((name) => ({ name })) } : {}) }, new Date().toISOString().replace(/\.\d+Z$/, "Z"));
        await inTheWay.writing?.();
        return ok(issue);
      },
    });
  return { sent, asked, inTheWay, change, writer, ask, issue: () => issue };
}
type GitHub = ReturnType<typeof github>;

const poll = (remote: GitHub, more: Record<string, unknown> = {}) => syncProject(dir, { askFor: () => remote.ask, issueWriterFor: () => remote.writer, force: true, ...more });
const issueId = () => withStore((store) => String(store.mirror.findMirrored("issue", "I1")!.id));
const held = () => withStore((store) => store.getIssue(issueId())!);
const changes = () => withStore((store) => store.pendingChanges.list(issueId()));
const only = (): PendingChange => (expect(changes()).toHaveLength(1), changes()[0]!);

type Kept = Partial<Pick<PendingChange, "askedAt" | "sendingUntil" | "baseUpdatedAt"> & { state: "waiting" | "conflict" }>;
/** Keeps a change of the Human's as an edit made while GitHub was out of reach does. */
function keep(field: string, value: PendingChange["value"], base: PendingChange["value"] | undefined, { askedAt = new Date().toISOString(), state = "waiting", sendingUntil = null, baseUpdatedAt = READ }: Kept = {}): string {
  return withStore((store) => {
    const { id } = store.pendingChanges.keep(HUMAN, { issueId: issueId(), field: field as PendingChange["field"], value, base, baseUpdatedAt, askedAt, state, why: "GitHub was out of reach", theirs: null });
    if (sendingUntil !== null) store.pendingChanges.update(SYNCER, id, { sendingUntil });
    return id;
  });
}

/** GitHub and a record that read it once, with fields allowed to be sent. */
async function synced(): Promise<GitHub> {
  set("sync", { issues: { direction: "bidirectional", push: ["fields"] } });
  const remote = github();
  expect((await poll(remote))[0]).toMatchObject({ ok: true });
  remote.asked.length = 0;
  return remote;
}

describe("a waiting change", () => {
  test("is sent once by the next sync, recorded as the Human's, and settled as applied", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }]);
    expect(held().title).toBe("New");
    expect(only()).toMatchObject({ state: "applied", why: null, sendingUntil: null });
    const actorOf = (kind: string) => withStore((store) => store.history(issueId()).filter((event) => (event as any).recordKind === kind || kind === "issue").at(-1)!.actor);
    expect(actorOf("issue")).toMatchObject({ kind: "human" });
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
  });

  test("is not sent again when GitHub holds it already, as after a write whose answer was lost", async () => {
    const remote = await synced();
    remote.change({ title: "New" }, "2026-11-27T00:00:00Z", "RenamedTitleEvent");
    keep("title", "New", "Old");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe("applied");
  });

  test("whose send died after GitHub took it is settled by a later sync, with no second write", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    remote.inTheWay.writing = () => {
      throw new Error("the run died here");
    };
    await poll(remote);
    // The answer was lost, so it waits; what the record says of it is what it knew before the write.
    expect(only().state).toBe("waiting");
    remote.inTheWay.writing = undefined;
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    expect(only().state).toBe("applied");
  });

  test("left marked as being sent by a run that was killed is held until the mark runs out, then settled", async () => {
    const remote = await synced();
    remote.change({ title: "New" }, "2026-11-27T00:00:00Z");
    keep("title", "New", "Old", { sendingUntil: new Date(Date.now() + 30_000).toISOString() });
    await poll(remote);
    expect(only().state).toBe("waiting");
    await poll(remote, { now: () => new Date(Date.now() + 60_000) });
    expect(only().state).toBe("applied");
    expect(remote.sent).toEqual([]);
  });

  test("two fields go in one write", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    keep("labels", ["a", "b"], ["a"]);
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New", labels: ["a", "b"] }]);
    expect(changes().map(({ state }) => state)).toEqual(["applied", "applied"]);
  });

  test("waits on while GitHub cannot be reached, says why, and stops the run's other sends", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    remote.inTheWay.read = () => offline;
    await poll(remote);
    expect(only()).toMatchObject({ state: "waiting", sendingUntil: null, why: expect.not.stringContaining("was out of reach") });
    expect(held().title).toBe("Old");
  });

  test("under a rate limit puts the time GitHub names on the issues' sync row, so nothing is asked until then", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    remote.inTheWay.write = () => status(429, { "retry-after": "600" });
    await poll(remote);
    expect(only().state).toBe("waiting");
    const row = withStore((store) => store.mirror.syncRows(REMOTE).find(({ list }) => list === "issues")!);
    expect(Date.parse(row.waitUntil!)).toBeGreaterThan(Date.now() + 500_000);
  });
});

describe("a change GitHub's own meets", () => {
  test("made after the edit: GitHub's value stands, and the edit is kept as superseded with both values", async () => {
    const remote = await synced();
    keep("title", "Mine", "Old", { askedAt: "2026-12-01T00:00:00.000Z" });
    remote.change({ title: "Theirs" }, "2026-12-01T01:00:00Z", "RenamedTitleEvent");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(held().title).toBe("Theirs");
    expect(only()).toMatchObject({ value: "Mine", base: "Old", state: "superseded", theirs: { value: "Theirs", changedAt: "2026-12-01T01:00:00Z", changedBy: "bo" } });
  });

  test("made before the edit: it waits as a conflict, and no later sync sends it", async () => {
    const remote = await synced();
    remote.change({ title: "Theirs" }, "2026-12-01T01:00:00Z", "RenamedTitleEvent");
    keep("title", "Mine", "Old", { askedAt: "2026-12-02T00:00:00.000Z" });
    await poll(remote);
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: "Theirs", token: expect.any(String) } });
  });

  test("a body's time is the issue's, so GitHub's stands in doubt", async () => {
    const remote = await synced();
    keep("body", "Mine", "", { askedAt: "2026-12-01T00:00:00.000Z" });
    remote.change({ body: "Theirs" }, "2026-12-01T00:00:00Z");
    await poll(remote);
    expect(only()).toMatchObject({ state: "superseded", theirs: { value: "Theirs", changedBy: null } });
  });

  test("a label added on GitHub since is never dropped", async () => {
    const remote = await synced();
    keep("labels", ["a", "b"], ["a"], { askedAt: "2026-12-02T00:00:00.000Z" });
    remote.change({ labels: [{ name: "a" }, { name: "c" }] }, "2026-12-01T00:00:00Z", "LabeledEvent");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(held().labels).toEqual(["a", "c"]);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: ["a", "c"] } });
  });

  test("leaves the issue's other changes to be sent in the same run", async () => {
    const remote = await synced();
    keep("title", "Mine", "Old", { askedAt: "2026-12-01T00:00:00.000Z" });
    keep("labels", ["a", "b"], ["a"]);
    remote.change({ title: "Theirs" }, "2026-12-01T01:00:00Z", "RenamedTitleEvent");
    await poll(remote);
    expect(remote.sent).toEqual([{ labels: ["a", "b"] }]);
    expect(changes().map(({ state }) => state)).toEqual(["superseded", "applied"]);
  });
});

describe("a change is not sent", () => {
  test("once the direction is pull: it waits and names the setting; sent when it is allowed again", async () => {
    const remote = await synced();
    keep("labels", ["b"], ["a"]);
    set("sync", { issues: { direction: "pull" } });
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "waiting", why: expect.stringContaining("sync.issues.direction") });
    set("sync", { issues: { direction: "bidirectional", push: ["fields"] } });
    await poll(remote);
    expect(remote.sent).toEqual([{ labels: ["b"] }]);
  });

  test("when the setting turns to pull between the read of the issue and the write", async () => {
    const remote = await synced();
    keep("labels", ["b"], ["a"]);
    remote.inTheWay.read = () => (set("sync", { issues: { direction: "pull" } }), undefined);
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "waiting", sendingUntil: null, why: expect.stringContaining("sync.issues.direction") });
  });

  test("while sync is off, nor by a poll the two-minute floor holds", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    await poll(remote, { force: false });
    expect(remote.asked).toEqual([]);
    set("sync", { enabled: false });
    await poll(remote);
    expect(remote.asked).toEqual([]);
    expect(only().state).toBe("waiting");
  });

  test("by a run that cannot read the issues", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    await poll(remote, { askFor: () => async () => offline });
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe("waiting");
  });

  test("while another run sends it", async () => {
    const remote = await synced();
    keep("title", "New", "Old", { sendingUntil: new Date(Date.now() + 60_000).toISOString() });
    await poll(remote);
    expect(remote.sent).toEqual([]);
  });

  test("when the Human took it back while it was about to be sent", async () => {
    const remote = await synced();
    const id = keep("title", "New", "Old");
    remote.inTheWay.read = () => (withStore((store) => store.pendingChanges.update(HUMAN, id, { state: "discarded" })), undefined);
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe("discarded");
  });

  test("when the Human replaced it while it was about to be sent: the next sync sends the new value", async () => {
    const remote = await synced();
    keep("title", "New", "Old", { askedAt: "2026-12-01T00:00:00.000Z" });
    remote.inTheWay.read = () => (keep("title", "Newer", "Old", { askedAt: "2026-12-01T00:00:01.000Z" }), (remote.inTheWay.read = undefined), undefined);
    await poll(remote);
    expect(remote.sent).toEqual([]);
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "Newer" }]);
  });

  test("and a failure to read the issue writes nothing over a change the Human replaced meanwhile", async () => {
    const remote = await synced();
    keep("title", "New", "Old", { askedAt: "2026-12-01T00:00:00.000Z" });
    remote.inTheWay.read = () => (keep("title", "Newer", "Old", { askedAt: "2026-12-01T00:00:01.000Z" }), status(404));
    await poll(remote);
    expect(only()).toMatchObject({ value: "Newer", state: "waiting", why: "GitHub was out of reach" });
  });
});

test("two polls at the same time send a change once", async () => {
  const remote = await synced();
  keep("title", "New", "Old");
  await Promise.all([poll(remote), poll(remote)]);
  expect(remote.sent).toEqual([{ title: "New" }]);
  expect(only().state).toBe("applied");
});

test("the listener's partial poll sends nothing, alone or beside a whole poll", async () => {
  const remote = await synced();
  keep("title", "New", "Old");
  await poll(remote, { lists: ["issues"] });
  expect(remote.sent).toEqual([]);
  await Promise.all([poll(remote), poll(remote, { lists: ["issues"] })]);
  await poll(remote);
  expect(remote.sent).toEqual([{ title: "New" }]);
});

describe("an issue that changed place or end meanwhile", () => {
  test("gone from GitHub: the change is left to the Human, saying so", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    withStore((store) => store.mirror.updateMirrored(SYNCER, "issue", issueId(), { remote_gone_at: "2026-12-01T00:00:00Z" }));
    // A 304 keeps the row gone, as GitHub no longer lists it.
    await poll(remote, { askFor: () => async (request: Request) => (request.graphql === undefined ? { sent: true, status: 200, headers: {}, body: "[]" } : remote.ask(request)) });
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "conflict", why: expect.stringContaining("gone from GitHub") });
  });

  test("moved to another repository: nothing is sent there, and the change waits", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    remote.inTheWay.read = () => ok({ ...remote.issue(), html_url: "https://github.com/trustmybot/elsewhere/issues/9" });
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "waiting", why: expect.stringContaining("moved to github.com/trustmybot/elsewhere") });
  });

  test("closed on GitHub: a title still goes, and the close stays", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    remote.change({ state: "closed", state_reason: "completed" }, "2026-12-01T00:00:00Z", "ClosedEvent");
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }]);
    expect(held()).toMatchObject({ title: "New", state: "closed" });
  });
});

describe("a change GitHub refuses for good", () => {
  test("is left to the Human with GitHub's reason, and is not sent again", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    let writes = 0;
    remote.inTheWay.write = () => (writes++, status(422));
    await poll(remote);
    await poll(remote);
    expect(writes).toBe(1);
    expect(only()).toMatchObject({ state: "conflict", sendingUntil: null, theirs: null });
    expect(only().why).not.toBe("GitHub was out of reach");
  });

  test("holds back only itself: the issue's other change is sent alone", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    keep("labels", ["b"], ["a"]);
    remote.inTheWay.write = (fields) => ("labels" in fields ? status(422) : undefined);
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }]);
    expect(changes().map(({ field, state }) => [field, state])).toEqual([["title", "applied"], ["labels", "conflict"]]);
  });

  test("a change it drops without an error is left to the Human, naming what it holds", async () => {
    const remote = await synced();
    keep("labels", ["b"], ["a"]);
    remote.inTheWay.write = () => ok(remote.issue());
    await poll(remote);
    expect(only()).toMatchObject({ state: "conflict", why: "GitHub did not take the change and holds a: your account may have no push access there" });
  });
});

test("with nothing waiting a poll asks what it asks with no writer, and a change in conflict adds nothing", async () => {
  const remote = await synced();
  const requests = async (more: Record<string, unknown> = {}) => {
    remote.asked.length = 0;
    await poll(remote, more);
    return remote.asked.map(({ path, graphql }) => [path, graphql?.query]);
  };
  await requests();
  const without = await requests({ issueWriterFor: undefined });
  expect(without.length).toBeGreaterThan(0);
  expect(await requests()).toEqual(without);
  keep("title", "Mine", "Old", { state: "conflict" });
  expect(await requests()).toEqual(without);
});

describe("a waiting priority, which is a write of its own", () => {
  const POSTED = { issue_field_values: [{ field_id: 7, value: "Low" }] };
  const isPriority = (fields: Record<string, unknown>) => "issue_field_values" in fields;
  /** GitHub and a record that read it once, with GitHub's priority High. */
  async function prioritized(): Promise<GitHub> {
    const remote = await synced();
    remote.change({ issue_field_values: [priorityValue("High")] }, "2026-11-27T00:00:00Z");
    await poll(remote);
    expect(row()).toMatchObject({ priority: "high", fields: { Priority: "High" } });
    return remote;
  }
  const row = () => withStore((store) => {
    const { title, body, priority, fields } = store.mirror.findMirrored("issue", "I1")!;
    return { title, body, priority, fields: JSON.parse(String(fields)) as unknown };
  });
  const states = () => changes().map(({ field, state }) => [field, state]);

  test("is sent after the title beside it, and both settle", async () => {
    const remote = await prioritized();
    keep("title", "New", "Old");
    keep("priority", "low", "high");
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }, POSTED]);
    expect(row()).toMatchObject({ title: "New", priority: "low", fields: { Priority: "Low" } });
    expect(states()).toEqual([["title", "applied"], ["priority", "applied"]]);
    await poll(remote);
    expect(remote.sent).toHaveLength(2);
  });

  test("that GitHub could not take waits on while the title beside it is settled, and the next sync sends it alone", async () => {
    const remote = await prioritized();
    keep("title", "New", "Old");
    keep("priority", "low", "high");
    remote.inTheWay.write = (fields) => (isPriority(fields) ? offline : undefined);
    await poll(remote);
    expect(row()).toMatchObject({ title: "New", priority: "high", fields: { Priority: "High" } });
    expect(changes()).toMatchObject([{ field: "title", state: "applied" }, { field: "priority", state: "waiting", why: expect.stringContaining("could not be reached"), sendingUntil: null }]);
    remote.inTheWay.write = undefined;
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }, POSTED]);
    expect(states()).toEqual([["title", "applied"], ["priority", "applied"]]);
  });

  test("refused for good goes to the Human with the reason, and the title beside it stays made", async () => {
    const remote = await prioritized();
    keep("title", "New", "Old");
    keep("priority", "low", "high");
    remote.inTheWay.write = (fields) => (isPriority(fields) ? status(422) : undefined);
    await poll(remote);
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }]);
    expect(row()).toMatchObject({ title: "New", priority: "high" });
    expect(changes()).toMatchObject([{ field: "title", state: "applied" }, { field: "priority", state: "conflict", why: "GitHub refused the change: no" }]);
  });

  test("beside a title GitHub refuses is tried by itself, and so is one whose option GitHub lacks", async () => {
    const remote = await prioritized();
    keep("title", "New", "Old");
    keep("priority", "low", "high");
    remote.inTheWay.write = (fields) => (isPriority(fields) ? undefined : status(422));
    await poll(remote);
    expect(remote.sent).toEqual([POSTED]);
    expect(states()).toEqual([["title", "conflict"], ["priority", "applied"]]);

    keep("body", "Text", "");
    keep("priority", "urgent", "low");
    remote.inTheWay.write = undefined;
    await poll(remote);
    expect(remote.sent.slice(1)).toEqual([{ body: "Text" }]);
    expect(changes().slice(2)).toMatchObject([{ field: "body", state: "applied" }, { field: "priority", state: "conflict", why: expect.stringContaining('has no option "urgent"') }]);
    expect(row()).toMatchObject({ body: "Text", priority: "low" });
  });

  test("whose answer was lost after GitHub took it is settled by the next sync with no second write", async () => {
    const remote = await prioritized();
    keep("priority", "low", "high");
    remote.inTheWay.writing = () => {
      throw new Error("the connection died here");
    };
    await poll(remote);
    expect(only()).toMatchObject({ state: "waiting" });
    expect(row().priority).toBe("high");
    remote.inTheWay.writing = undefined;
    await poll(remote);
    expect(remote.sent).toEqual([POSTED]);
    expect(only().state).toBe("applied");
    expect(row()).toMatchObject({ priority: "low", fields: { Priority: "Low" } });
  });

  test("meets GitHub's own change as any field does: the poll takes GitHub's value, and nothing is sent", async () => {
    const remote = await prioritized();
    keep("priority", "low", "high", { askedAt: "2026-12-02T00:00:00.000Z" });
    remote.change({ issue_field_values: [priorityValue("Someday")] }, "2026-12-01T00:00:00Z");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(row()).toMatchObject({ priority: "Someday", fields: { Priority: "Someday" } });
    expect(only()).toMatchObject({ value: "low", state: "conflict", theirs: { value: "Someday" } });
  });

  test("waits while the settings do not send fields", async () => {
    const remote = await prioritized();
    keep("priority", "low", "high");
    set("sync", { issues: { direction: "bidirectional" } });
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "waiting", why: expect.stringContaining("tmb does not send its priority") });
  });
});
