// The syncer's later try of a change of the Human's that GitHub did not take at once: sent once, only what waits and may be sent, and
// settled whatever comes of it. GitHub is a stand-in that holds one issue: no network, no `gh`.
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { RemoteIssueWriter, Store } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type Request, syncProject, writeIssue } from "../../../src/syncer/index.ts";
import { closeIssuesIfDone, moveIssues, runTool, sendPendingChanges } from "../../lib/record.ts";
import { writeOldPublishedRecord } from "../../lib/old-publish.ts";
import { sendCheck } from "../../lib/send-check.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir, openedStore, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();
afterEach(() => void setSystemTime());

type PendingChange = ReturnType<Store["pendingChanges"]["list"]>[number];

const HUMAN = { kind: "human" } as const;
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const READ = "2026-11-26T00:00:00Z";
/** How long a send that has started may still reach GitHub: two minutes. */
const SENDING_MS = 120_000;
const status = (code: number, headers: Record<string, string> = {}): Answer => ({ sent: true, status: code, headers, body: JSON.stringify({ message: "no" }) });
const offline: Answer = { sent: false, why: "no_network", said: "no route" };

const secondsAfter = (at: string, seconds: number): string => new Date(Date.parse(at) + seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");

/** A value of the issue field Priority as an issue's answer gives it. */
const priorityValue = (name: string) => ({ issue_field_id: 7, issue_field_name: "Priority", data_type: "single_select", single_select_option: { name } });

/** How much later than the issue's `updated_at` GitHub dates the event of a change of an issue field, as measured on 2026-12-24. */
const FIELD_EVENT_DELAY_SECONDS = 2;

/**
 * GitHub with one issue, the changes it was sent, every request it was asked, and the answers a test puts in the way. A change of the
 * priority moves `updated_at` as any change does, and its event names the value set.
 */
function github() {
  let issue: Record<string, any> = {
    node_id: "I1", number: 1, html_url: `https://${REMOTE}/issues/1`, title: "Old", body: "", state: "open", state_reason: null, labels: [{ name: "a" }],
    assignees: [], milestone: null, user: { login: "ann" }, author_association: "OWNER", created_at: READ, updated_at: READ,
  };
  const timeline: { __typename: string; createdAt: string; actor: { login: string }; issueField?: { name: string }; value?: string; newValue?: string }[] = [];
  const sent: Record<string, unknown>[] = [];
  const asked: Request[] = [];
  /** `read` answers the read of the issue in its place, `write` the write; `writing` runs once the write is on its way. */
  const inTheWay: { read?: () => Answer | undefined; write?: (fields: Record<string, unknown>) => Answer | undefined | Promise<Answer | undefined>; writing?: (fields: Record<string, unknown>) => void | Promise<void>; timeline?: () => Answer | undefined } = {};
  const heldPriority = (): string | undefined => issue.issue_field_values?.[0]?.single_select_option.name;
  const change = (fields: Record<string, unknown>, at: string, event?: string, login = "bo") => {
    const before = heldPriority();
    issue = { ...issue, ...fields, updated_at: at };
    if (event !== undefined) timeline.push({ __typename: event, createdAt: at, actor: { login } });
    const now = heldPriority();
    if (now === before) return;
    const made = now === undefined ? { __typename: "IssueFieldRemovedEvent" } : before === undefined ? { __typename: "IssueFieldAddedEvent", value: now } : { __typename: "IssueFieldChangedEvent", newValue: now };
    timeline.push({ ...made, createdAt: secondsAfter(at, FIELD_EVENT_DELAY_SECONDS), actor: { login }, issueField: { name: "Priority" } });
  };
  const isFieldEvent = ({ issueField }: (typeof timeline)[number]) => issueField !== undefined;
  const ask: Ask = async (request) => {
    asked.push(request);
    if (request.graphql !== undefined) {
      const nodes = [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: timeline.filter((event) => !isFieldEvent(event)).slice(-30) }, fieldTimeline: { nodes: timeline.filter(isFieldEvent).slice(-30) } }];
      return inTheWay.timeline?.() ?? ok({ data: { nodes } });
    }
    if (request.path.startsWith("orgs/")) return ok([{ id: 7, name: "Priority", options: [{ name: "High" }, { name: "Medium" }, { name: "Low" }] }]);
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
        const refused = await inTheWay.write?.(fields);
        if (refused !== undefined) return refused;
        sent.push(fields);
        if (method === "POST") {
          change({ issue_field_values: [priorityValue((fields.issue_field_values as { value: string }[])[0]!.value)] }, secondsAfter(new Date().toISOString(), 0), undefined, "me");
          await inTheWay.writing?.(fields);
          return ok(issue.issue_field_values);
        }
        const name = typeof fields.status === "string" ? { status: { name: fields.status } } : {};
        change({ ...fields, ...name, ...(Array.isArray(fields.labels) ? { labels: fields.labels.map((name) => ({ name })) } : {}), ...(Array.isArray(fields.assignees) ? { assignees: fields.assignees.map((login) => ({ login })) } : {}) }, new Date().toISOString().replace(/\.\d+Z$/, "Z"));
        await inTheWay.writing?.(fields);
        return ok(issue);
      },
    });
  return { sent, asked, inTheWay, change, writer, ask, issue: () => issue };
}
type GitHub = ReturnType<typeof github>;

/** A whole sync of another process that begins now: `isRead` once it holds GitHub's list, made `from` this issue, which it folds only once `fold` is called. */
function syncBeside(remote: GitHub, from: () => Record<string, any> = remote.issue) {
  const [isRead, folds] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const ask: Ask = async (request) => {
    if (request.graphql !== undefined || !request.path.includes("/issues?")) return remote.ask(request);
    const answer = ok([from()]);
    isRead.resolve();
    await folds.promise;
    return answer;
  };
  const ended = poll(remote, { askFor: () => ask });
  return { isRead: isRead.promise, fold: () => (folds.resolve(), ended) };
}

const poll = (remote: GitHub, more: Record<string, unknown> = {}) => syncProject(dir, { askFor: () => remote.ask, issueWriterFor: () => remote.writer, force: true, ...more });
const issueId = () => withStore((store) => String(store.mirror.findMirrored("issue", "I1")!.id));
const held = () => withStore((store) => store.getIssue(issueId())!);
/** Every change but those a later one took the place of. */
/** Why a change is discarded once a newer edit or an answer took its place. */
const REPLACED = "the Human asked for another value later";
const changes = () => withStore((store) => store.pendingChanges.list(issueId()).filter(({ why }) => why !== REPLACED));
const guardOf = (field: string) => withStore((store) => store.remoteGuards.get(issueId(), field));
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
    expect(only()).toMatchObject({ state: "applied", why: null });
    // The time its send ended: a send of it reached GitHub.
    expect(Date.parse(only().sendingUntil!)).toBeLessThanOrEqual(Date.now());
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
  test("made after the edit: it does not win by its time, and the edit waits as a conflict with both values", async () => {
    const remote = await synced();
    keep("title", "Mine", "Old", { askedAt: "2026-12-01T00:00:00.000Z" });
    remote.change({ title: "Theirs" }, "2026-12-01T01:00:00Z", "RenamedTitleEvent");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(held().title).toBe("Theirs");
    expect(only()).toMatchObject({ value: "Mine", base: "Old", state: "conflict", theirs: { value: "Theirs", changedAt: "2026-12-01T01:00:00Z", changedBy: "bo" } });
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

  test("a status changed without its state after an earlier reopening: the issue's time is shown, and nobody is named", async () => {
    const remote = await synced();
    remote.change({ state: "closed" }, "2026-12-01T00:00:00Z", "ClosedEvent");
    remote.change({ state: "open", status: { name: "Todo" } }, "2026-12-01T01:00:00Z", "ReopenedEvent");
    remote.change({ status: { name: "In review" } }, "2026-12-03T00:00:00Z", undefined, "cy");
    keep("state", { state: "closed", status: "done" }, { state: "open", status: null }, { askedAt: "2026-12-02T00:00:00.000Z" });
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: { state: "open", status: "in_review" }, changedAt: "2026-12-03T00:00:00Z", changedBy: null } });
  });

  test("a conflict that waits names nobody once only the status changed since it was shown, and who changed the state once that did", async () => {
    const remote = await synced();
    remote.change({ state: "closed", status: { name: "Done" } }, "2026-12-01T00:00:00Z", "ClosedEvent");
    await refusal(edit(remote.writer, { status: "in_progress" }));
    expect(only()).toMatchObject({ state: "conflict", theirs: { changedAt: "2026-12-01T00:00:00Z", changedBy: "bo" } });
    remote.change({ status: { name: "Todo" } }, "2026-12-02T00:00:00Z", undefined, "cy");
    await poll(remote);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: { state: "closed", status: "todo" }, changedAt: "2026-12-02T00:00:00Z", changedBy: null } });
    remote.change({ state: "open" }, "2026-12-03T00:00:00Z", "ReopenedEvent");
    await poll(remote);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: { state: "open", status: "todo" }, changedAt: "2026-12-03T00:00:00Z", changedBy: "bo" } });
  });

  test("a body's time is the issue's, and names nobody", async () => {
    const remote = await synced();
    keep("body", "Mine", "", { askedAt: "2026-12-01T00:00:00.000Z" });
    remote.change({ body: "Theirs" }, "2026-12-01T00:00:00Z");
    await poll(remote);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: "Theirs", changedAt: "2026-12-01T00:00:00Z", changedBy: null } });
  });

  test("a label added on GitHub since is sent back with the edit's, and nobody is asked", async () => {
    const remote = await synced();
    keep("labels", ["a", "b"], ["a"], { askedAt: "2026-12-02T00:00:00.000Z" });
    remote.change({ labels: [{ name: "a" }, { name: "c" }] }, "2026-12-01T00:00:00Z", "LabeledEvent");
    await poll(remote);
    expect(remote.sent).toEqual([{ labels: ["a", "c", "b"] }]);
    expect(held().labels).toEqual(["a", "c", "b"]);
    expect(only()).toMatchObject({ value: ["a", "c", "b"], base: ["a", "c"], state: "applied", theirs: null });
  });

  test("leaves the issue's other changes to be sent in the same run", async () => {
    const remote = await synced();
    keep("title", "Mine", "Old", { askedAt: "2026-12-01T00:00:00.000Z" });
    keep("labels", ["a", "b"], ["a"]);
    remote.change({ title: "Theirs" }, "2026-12-01T01:00:00Z", "RenamedTitleEvent");
    await poll(remote);
    expect(remote.sent).toEqual([{ labels: ["a", "b"] }]);
    expect(changes().map(({ state }) => state)).toEqual(["conflict", "applied"]);
  });
});

describe("a waiting change kept as a status of its own, whose conflict is on the state and so names no change", () => {
  /** Ends a run that never stops asking, which no test timeout can. */
  const limitReads = (remote: GitHub) => {
    let reads = 0;
    remote.inTheWay.read = () => {
      if (++reads > 20) throw new Error("the issue was read more than 20 times");
      return undefined;
    };
    return () => reads;
  };
  const WHY = "GitHub reported a conflict on the issue's state, which this change to its status does not name, so the change was not sent";

  test("ends after one read of the issue, sends nothing, and waits saying why", async () => {
    const remote = await synced();
    keep("status", "done", "todo");
    const reads = limitReads(remote);
    await poll(remote);
    expect(reads()).toBe(1);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "waiting", sendingUntil: null, theirs: null, why: WHY });
  });

  test("beside a state kept as a text: the state is settled, and the status waits", async () => {
    const remote = await synced();
    keep("state", "closed", "open");
    keep("status", "done", "todo");
    const reads = limitReads(remote);
    await poll(remote);
    expect(reads()).toBe(2);
    expect(remote.sent).toEqual([]);
    expect(changes()).toMatchObject([{ field: "state", state: "conflict" }, { field: "status", state: "waiting", why: WHY }]);
  });

  test("holds back only itself: the issue's other changes are sent", async () => {
    const remote = await synced();
    keep("status", "done", "todo");
    keep("title", "New", "Old");
    keep("labels", ["b"], ["a"]);
    const reads = limitReads(remote);
    await poll(remote);
    expect(reads()).toBe(4);
    expect(remote.sent).toEqual([{ title: "New" }, { labels: ["b"] }]);
    expect(changes().map(({ field, state, why }) => [field, state, why])).toEqual([["status", "waiting", WHY], ["title", "applied", null], ["labels", "applied", null]]);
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
    remote.inTheWay.write = (fields) => (isPriority(fields) ? status(401) : undefined);
    await poll(remote);
    expect(row()).toMatchObject({ title: "New", priority: "high", fields: { Priority: "High" } });
    expect(changes()).toMatchObject([{ field: "title", state: "applied" }, { field: "priority", state: "waiting", why: expect.stringContaining("refused gh's sign-in"), sendingUntil: null }]);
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

  test("changed alone on GitHub comes in by the ordinary list and its one batched ask, named with who changed it", async () => {
    const remote = await prioritized();
    remote.asked.length = 0;
    remote.change({ issue_field_values: [priorityValue("Urgent")] }, "2026-12-01T00:00:00Z", undefined, "cy");
    await poll(remote);
    expect(row()).toMatchObject({ priority: "urgent", fields: { Priority: "Urgent" } });
    expect(withStore((store) => store.history(issueId()).at(-1)!.actor)).toMatchObject({ source: "syncer", remote: "cy" });
    expect(remote.asked.filter(({ graphql }) => graphql !== undefined)).toHaveLength(1);
    remote.asked.length = 0;
    await poll(remote);
    expect(remote.asked.filter(({ graphql }) => graphql !== undefined)).toEqual([]);
  });

  test.each([
    ["after", "2026-12-01T00:00:01.500Z"],
    ["before", "2026-11-30T23:59:59.500Z"],
  ])("asked for just %s GitHub's change waits for the Human, who is shown when that was made and not the time of its event", async (_when, askedAt) => {
    const remote = await prioritized();
    keep("priority", "low", "high", { askedAt });
    remote.change({ issue_field_values: [priorityValue("Urgent")] }, "2026-12-01T00:00:00Z");
    // Another field changed since, so the issue's own time says nothing of the priority's.
    remote.change({ title: "Theirs" }, "2026-12-01T00:10:00Z", "RenamedTitleEvent");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ value: "low", state: "conflict", theirs: { value: "urgent", changedAt: "2026-12-01T00:00:00Z", changedBy: "bo" } });
  });

  test("in conflict follows GitHub's next change, made before the event of the one shown", async () => {
    const remote = await prioritized();
    remote.change({ issue_field_values: [priorityValue("Urgent")] }, "2026-12-01T00:00:00Z");
    await refusal(edit(remote.writer, { priority: "low" }));
    remote.change({ issue_field_values: [priorityValue("Medium")] }, "2026-12-01T00:00:01Z", undefined, "cy");
    await poll(remote);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: "medium", changedAt: "2026-12-01T00:00:01Z", changedBy: "cy" } });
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

/** GitHub's time so many seconds from now, for a change made there after what a test sent. */
const later = (seconds: number): string => secondsAfter(new Date().toISOString(), seconds);
/** The Human's own issue_update, sent through `writer`. */
const edit = (writer: RemoteIssueWriter, input: Record<string, unknown>) => withStore((store) => runTool("issue_update", store, HUMAN, { id: issueId(), ...input }, { projectDir: dir, remoteIssues: writer })) as Promise<any>;
/** The refusal of a call. */
const refusal = (call: Promise<unknown>): Promise<any> => call.then(() => Promise.reject(new Error("expected a refusal")), (error: unknown) => error);
const shown = async () => ((await withStore((store) => runTool("issue_get", store, HUMAN, { id: issueId() }, { projectDir: dir }))) as any).pending;
const down: RemoteIssueWriter = async () => ({ ok: false, why: "GitHub could not be reached", temporary: true });
const dies = () => {
  throw new Error("the connection died here");
};
const names = (...labels: string[]) => labels.map((name) => ({ name }));

/** Sets the guard a conflict that was shown leaves: a list, which merges, is asked about only then. */
const guard = (field: string) => withStore((store) => store.remoteGuards.set(issueId(), field, { setAt: new Date().toISOString(), sent: false, read: false }));

/** One field as GitHub holds it: the edit, the value first held, and what GitHub's becomes, twice; `by` is null where GitHub names nobody. */
const FIELDS: { field: string; mine: PendingChange["value"]; event?: string; isGuarded?: true; by?: null; first: Record<string, unknown>; second: Record<string, unknown>; shownFirst: unknown; shownSecond: unknown }[] = [
  { field: "title", mine: "Mine", event: "RenamedTitleEvent", first: { title: "Theirs" }, second: { title: "Theirs again" }, shownFirst: "Theirs", shownSecond: "Theirs again" },
  { field: "body", mine: "Mine", by: null, first: { body: "Theirs" }, second: { body: "Theirs again" }, shownFirst: "Theirs", shownSecond: "Theirs again" },
  { field: "labels", mine: ["area/tests"], isGuarded: true, event: "LabeledEvent", first: { labels: names("a", "z1") }, second: { labels: names("a", "z1", "z2") }, shownFirst: ["a", "z1"], shownSecond: ["a", "z1", "z2"] },
  { field: "priority", mine: "low", first: { issue_field_values: [priorityValue("High")] }, second: { issue_field_values: [priorityValue("Urgent")] }, shownFirst: "high", shownSecond: "urgent" },
];

describe.each(FIELDS)("a conflict of the $field, with a sync between the showing and the answer", ({ field, mine, event, isGuarded, by = "bo", first, second, shownFirst, shownSecond }) => {
  async function conflicted() {
    const remote = await synced();
    remote.change({ issue_field_values: [priorityValue("Someday")] }, "2026-11-27T00:00:00Z");
    await poll(remote);
    if (isGuarded) guard(field);
    remote.change(first, "2026-12-01T00:00:00Z", event);
    const error = await refusal(edit(remote.writer, { [field]: mine }));
    expect(error.conflicts).toMatchObject([{ field, theirs: shownFirst }]);
    remote.change(second, "2026-12-02T00:00:00Z", event);
    await poll(remote);
    return { remote, old: error.conflicts[0].token as string };
  }

  test("shows GitHub's newest value with its token, and the token shown before replaces nothing", async () => {
    const { remote, old } = await conflicted();
    const [now] = await shown();
    expect(now).toMatchObject({ field, state: "conflict", theirs: shownSecond, theirsChangedAt: "2026-12-02T00:00:00Z", theirsChangedBy: by });
    expect(now.token).not.toBe(old);
    const again = await refusal(edit(remote.writer, { [field]: mine, replace_remote: { [field]: old } }));
    expect(again.conflicts).toMatchObject([{ theirs: shownSecond, token: now.token }]);
    expect(remote.sent).toEqual([]);
    await edit(remote.writer, { [field]: mine, replace_remote: { [field]: now.token } });
    expect(remote.sent).toHaveLength(1);
    expect(only().state).toBe("applied");
  });

  test("a new edit with no token is a conflict too, also when GitHub is out of reach as it is made", async () => {
    const { remote, old } = await conflicted();
    const kept = await edit(down, { [field]: mine });
    expect(kept.pending).toMatchObject([{ field, state: "conflict", theirs: shownSecond }]);
    await edit(down, { [field]: mine, replace_remote: { [field]: old } });
    await poll(remote);
    expect((await refusal(edit(remote.writer, { [field]: mine }))).conflicts).toMatchObject([{ theirs: shownSecond }]);
    expect(remote.sent).toEqual([]);
  });

  test("an answer kept while GitHub is out of reach replaces the value shown, and never a newer one", async () => {
    const { remote } = await conflicted();
    const answer = async () => edit(down, { [field]: mine, replace_remote: { [field]: (await shown())[0].token } });
    expect((await answer()).pending).toMatchObject([{ field, state: "waiting" }]);
    remote.change(first, later(60), event);
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: shownFirst }, why: "GitHub's value is not one you chose to replace, so it waits for your answer" });
  });
});

test("an answer kept while GitHub is out of reach is sent by the next sync, where GitHub still holds the value shown", async () => {
  const remote = await synced();
  remote.change({ title: "Theirs" }, "2026-12-01T00:00:00Z", "RenamedTitleEvent");
  const { conflicts } = await refusal(edit(remote.writer, { title: "Mine" }));
  await edit(down, { title: "Mine", replace_remote: { title: conflicts[0].token } });
  await poll(remote);
  expect(remote.sent).toEqual([{ title: "Mine" }]);
  expect(only().state).toBe("applied");
});

test("a conflict GitHub itself goes back from is asked about again, never written over with no token", async () => {
  const remote = await synced();
  remote.change({ title: "Theirs" }, "2026-12-01T00:00:00Z", "RenamedTitleEvent");
  await refusal(edit(remote.writer, { title: "Mine" }));
  remote.change({ title: "Old" }, "2026-12-02T00:00:00Z", "RenamedTitleEvent");
  expect((await refusal(edit(remote.writer, { title: "Mine" }))).conflicts).toMatchObject([{ theirs: "Old" }]);
  expect(remote.sent).toEqual([]);
});

describe("a send whose answer was lost", () => {
  /** Each field: the edit, what GitHub held before it, the row's words for both, and the event of a change of it. */
  const SENDS: { field: string; mine: PendingChange["value"]; base: PendingChange["value"]; back: Record<string, unknown>; event?: string }[] = [
    { field: "title", mine: "New", base: "Old", back: { title: "Old" }, event: "RenamedTitleEvent" },
    { field: "labels", mine: ["area/tests"], base: ["a"], back: { labels: names("a") }, event: "UnlabeledEvent" },
    { field: "priority", mine: "low", base: "high", back: { issue_field_values: [priorityValue("High")] } },
    { field: "state", mine: { state: "closed" }, base: { state: "open", status: null }, back: { state: "open" }, event: "ReopenedEvent" },
    { field: "milestone", mine: null, base: "M1", back: { milestone: { node_id: "M1", number: 1, title: "One" } }, event: "MilestonedEvent" },
  ];
  async function ready(): Promise<GitHub> {
    const remote = await synced();
    withStore((store) => store.mirror.createMirrored(SYNCER, "milestone", { title: "One", state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: "M1", remote_url: `https://${REMOTE}/milestone/1` }));
    remote.change({ issue_field_values: [priorityValue("High")], milestone: { node_id: "M1", number: 1, title: "One" } }, "2026-11-27T00:00:00Z");
    await poll(remote);
    return remote;
  }
  /** The input of an edit to this value. */
  const inputOf = (field: string, value: PendingChange["value"]): Record<string, unknown> => (field === "state" ? (value as Record<string, unknown>) : { [field]: value ?? "" });
  const MAY_HAVE_ARRIVED = "an earlier send of it may have reached GitHub and been changed back since, so it waits for your answer";
  /** The answer of the next send is lost `after` GitHub took it, or it is lost on the way, `before`. */
  const lost = (remote: GitHub, at: "after" | "before") => {
    if (at === "after") remote.inTheWay.writing = dies;
    else remote.inTheWay.write = () => offline;
  };
  const back = (remote: GitHub) => Object.assign(remote.inTheWay, { writing: undefined, write: undefined });

  test.each(SENDS)("of a waiting $field GitHub took and someone changed back since: the Human is asked, with no second send", async ({ field, mine, base, back: before, event }) => {
    const remote = await ready();
    keep(field, mine, base);
    lost(remote, "after");
    await poll(remote);
    expect(only().state).toBe("waiting");
    back(remote);
    remote.change(before, later(60), event);
    await poll(remote);
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    expect(only()).toMatchObject({ state: "conflict", why: MAY_HAVE_ARRIVED, theirs: { changedAt: expect.any(String), changedBy: "bo" } });
  });

  test.each(SENDS)("of a waiting $field that never arrived is not sent again: GitHub's value is shown, and its token sends it", async ({ field, mine, base }) => {
    const remote = await ready();
    keep(field, mine, base);
    lost(remote, "before");
    await poll(remote);
    expect(only().state).toBe("waiting");
    back(remote);
    await poll(remote);
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "conflict", why: MAY_HAVE_ARRIVED });
    await edit(remote.writer, { ...inputOf(field, mine), replace_remote: { [field]: only().theirs!.token } });
    expect(remote.sent).toHaveLength(1);
    expect(only().state).toBe("applied");
    expect(guardOf(field)).toBeNull();
  });

  test.each(SENDS)("of the user's own edit of the $field is judged so too", async ({ field, mine, back: before, event }) => {
    const remote = await ready();
    lost(remote, "after");
    const input = inputOf(field, mine);
    expect((await edit(remote.writer, input)).pending).toMatchObject([{ field, state: "waiting" }]);
    back(remote);
    remote.change(before, later(60), event);
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    expect(only().state).toBe("conflict");
  });

  describe.each(["before the write lands", "after it landed"] as const)("while a sync in another process read the issue %s", (when) => {
    test.each(
      SENDS.flatMap((send) => [
        { ...send, end: "the answer is lost", folds: "during the send" },
        { ...send, end: "the answer is lost", folds: "after it" },
        { ...send, end: "the run is killed", folds: "during the send" },
      ]),
    )("and folded it $folds, and $end: the $field someone changed back is not written over", async ({ field, mine, back: before, event, end, folds }) => {
      const remote = await ready();
      const old = structuredClone(remote.issue());
      let beside: ReturnType<typeof syncBeside> | undefined;
      remote.inTheWay.writing = async () => {
        await Bun.sleep(5);
        beside = syncBeside(remote, when === "after it landed" ? remote.issue : () => old);
        await beside.isRead;
        if (folds === "during the send") await beside.fold();
        if (end === "the answer is lost") dies();
      };
      const killed: RemoteIssueWriter = async (...asked) => (await remote.writer(...asked), Promise.reject(new Error("killed")));
      if (end === "the run is killed") expect(await refusal(edit(killed, inputOf(field, mine)))).toMatchObject({ message: "killed" });
      else await edit(remote.writer, inputOf(field, mine));
      back(remote);
      expect(guardOf(field)).toMatchObject({ sent: true, read: false });
      remote.change(before, later(60), event);
      await beside!.fold();
      expect(guardOf(field)).not.toBeNull();
      await poll(remote);
      expect(remote.sent).toHaveLength(1);
      if (end === "the run is killed") {
        // For the rest of its two minutes the write counts as on its way, so the change waits, and the Human is asked after that.
        expect((await edit(remote.writer, inputOf(field, mine))).pending).toMatchObject([{ field, state: "waiting" }]);
        await poll(remote);
        expect(only().state).toBe("waiting");
        await poll(remote, { now: () => new Date(Date.now() + SENDING_MS + 1_000) });
        expect(only().state).toBe("conflict");
      } else expect((await refusal(edit(remote.writer, inputOf(field, mine)))).conflicts).toMatchObject([{ field }]);
      expect(remote.sent).toHaveLength(1);
    });
  });

  test.each(["never arrived", "arrived", "arrived and was changed back"])("by a run that was killed is judged once its mark runs out; it %s", async (how) => {
    const remote = await synced();
    keep("title", "New", "Old");
    // The process ends right after the mark, so nothing of it runs on.
    const killed: RemoteIssueWriter = async (target, change, beforeSend) => {
      expect(beforeSend!(sendCheck(target, change))).toEqual([]);
      if (how !== "never arrived") remote.change({ title: "New" }, later(0), "RenamedTitleEvent");
      throw new Error("killed");
    };
    await poll(remote, { issueWriterFor: () => killed });
    expect(only()).toMatchObject({ state: "waiting", sendingUntil: expect.any(String) });
    expect(guardOf("title")).toMatchObject({ sent: true, read: false });
    if (how === "arrived and was changed back") remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
    await poll(remote);
    expect(only().state).toBe("waiting");
    await poll(remote, { now: () => new Date(Date.now() + 3_600_000) });
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe(how === "arrived" ? "applied" : "conflict");
  });

  test("of a state with its status is settled as one: made once GitHub holds both, and asked about while one of them differs", async () => {
    const remote = await synced();
    remote.change({ status: { name: "Todo" } }, "2026-11-27T00:00:00Z");
    await poll(remote);
    keep("state", { state: "closed", status: "done" }, { state: "open", status: "todo" });
    lost(remote, "after");
    await poll(remote);
    expect(remote.sent).toEqual([{ state: "closed", status: "Done" }]);
    back(remote);
    remote.change({ status: { name: "Todo" } }, later(60));
    await poll(remote);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: { state: "closed", status: "todo" } } });
    remote.change({ status: { name: "Done" } }, later(120));
    await edit(remote.writer, { state: "closed", status: "done" });
    expect(remote.sent).toHaveLength(1);
    expect(only().state).toBe("applied");
  });

  test("of a newer edit by a run that was killed is asked about, and the earlier change is not sent, once GitHub changed the field back", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    const killed: RemoteIssueWriter = async (target, change, beforeSend) => {
      beforeSend!(sendCheck(target, change));
      remote.change({ title: change.title }, later(0), "RenamedTitleEvent");
      throw new Error("killed");
    };
    await edit(killed, { title: "Newer" }).catch(() => {});
    remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
    await poll(remote, { now: () => new Date(Date.now() + 3_600_000) });
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ value: "Newer", state: "conflict" });
  });

  test("and then taken back is sent by no sync, and the row says it may have reached GitHub", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    lost(remote, "before");
    await poll(remote);
    back(remote);
    await edit(remote.writer, { take_remote: ["title"] });
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "discarded", why: "the user kept GitHub's value; an earlier send of it may have reached GitHub" });
  });

  test("of an issue closed or moved on GitHub since: the Human is asked about the closed one, and nothing goes to another repository", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    lost(remote, "before");
    await poll(remote);
    back(remote);
    remote.inTheWay.read = () => ok({ ...remote.issue(), html_url: "https://github.com/trustmybot/elsewhere/issues/9" });
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe("waiting");
    expect(guardOf("title")).toMatchObject({ sent: true });
    remote.inTheWay.read = undefined;
    remote.change({ state: "closed", state_reason: "completed" }, later(60), "ClosedEvent");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: "Old" } });
  });

  test("where GitHub does not say when the field changed, the Human is asked, and the token shown settles it", async () => {
    const remote = await synced();
    keep("body", "Mine", "");
    lost(remote, "after");
    await poll(remote);
    back(remote);
    remote.change({ body: "" }, later(60));
    await poll(remote);
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    expect(only()).toMatchObject({ state: "conflict", why: expect.stringContaining("may have reached GitHub"), theirs: { value: "", token: expect.any(String) } });
    await edit(remote.writer, { body: "Mine", replace_remote: { body: only().theirs!.token } });
    expect(remote.sent).toHaveLength(2);
    expect(only().state).toBe("applied");
  });

  test("where the issue is still read as before it, though it arrived, is asked about and not sent twice", async () => {
    const remote = await ready();
    keep("priority", "low", "high");
    const before = remote.issue().issue_field_values;
    lost(remote, "after");
    await poll(remote);
    back(remote);
    remote.inTheWay.read = () => ok({ ...remote.issue(), issue_field_values: before });
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: "high" } });
  });

  test("that GitHub answered with an error of its own is one too, whatever else changed there since", async () => {
    const remote = await synced();
    remote.inTheWay.write = () => status(502);
    await edit(remote.writer, { title: "New" });
    back(remote);
    remote.change({ labels: names("a", "b") }, later(60), "LabeledEvent");
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ field: "title", state: "conflict" });
  });

  describe("then the Human edits the field again before a sync", () => {
    /** Each field's second edit: the same one, and another value where it has one that is not GitHub's. */
    const OTHER: Record<string, Record<string, unknown>> = { title: { title: "New2" }, labels: { labels: ["area/tests", "status/triage"] }, priority: { priority: "medium" }, state: { status: "done" } };
    const AGAIN = SENDS.flatMap(({ mine, ...send }) => {
      const first = inputOf(send.field, mine);
      return [{ ...send, first, again: first, value: "the same" }, ...(OTHER[send.field] === undefined ? [] : [{ ...send, first, again: OTHER[send.field]!, value: "another" }])];
    });
    const HELD: Record<string, unknown> = { title: "Old", labels: ["a"], priority: "high", state: { state: "open", status: null }, milestone: "One" };

    test.each(AGAIN)("$field, $value value: GitHub's change made since is shown, and nothing is sent", async ({ field, first, again, back: before, event }) => {
      const remote = await ready();
      lost(remote, "after");
      await edit(remote.writer, first);
      back(remote);
      const at = later(60);
      remote.change(before, at, event);
      const error = await refusal(edit(remote.writer, again));
      const shown = error.conflicts.find((each: { field: string }) => each.field === field);
      expect(shown).toMatchObject({ theirs: HELD[field], changedAt: at, changedBy: "bo" });
      expect(error.message).toContain(`The answer to an earlier send of its ${field} never came, so GitHub may have held your value and been changed since.`);
      expect(remote.sent).toHaveLength(1);
      await poll(remote);
      expect(remote.sent).toHaveLength(1);
      // Once shown, the answer replaces it.
      if (again !== first) return;
      await edit(remote.writer, { ...again, replace_remote: { [field]: shown.token } });
      expect(remote.sent).toHaveLength(2);
    });

    test.each(AGAIN)("$field, $value value: with nothing changed on GitHub since it is asked about too, as nothing says the send never arrived", async ({ field, first, again }) => {
      const remote = await ready();
      lost(remote, "before");
      await edit(remote.writer, first);
      back(remote);
      const { conflicts } = await refusal(edit(remote.writer, again));
      expect(conflicts).toMatchObject([{ field, theirs: HELD[field] }]);
      expect(remote.sent).toEqual([]);
      expect(only().state).toBe("conflict");
    });

    test("another value, where GitHub still holds the one that arrived: that one is shown, as it is not the record's", async () => {
      const remote = await ready();
      lost(remote, "after");
      await edit(remote.writer, { title: "New" });
      back(remote);
      expect((await refusal(edit(remote.writer, { title: "New2" }))).conflicts).toMatchObject([{ field: "title", theirs: "New" }]);
      expect(remote.sent).toHaveLength(1);
    });

    test("where GitHub does not say, it is a conflict too", async () => {
      const remote = await ready();
      lost(remote, "after");
      await edit(remote.writer, { body: "Mine" });
      back(remote);
      remote.change({ body: "" }, later(60));
      expect((await refusal(edit(remote.writer, { body: "Mine too" }))).conflicts).toMatchObject([{ field: "body", theirs: "" }]);
      expect(remote.sent).toHaveLength(1);
    });

    test("a status alone, after a close GitHub took and undid, is judged with the state it goes with", async () => {
      const remote = await synced();
      remote.change({ status: { name: "Todo" } }, "2026-11-27T00:00:00Z");
      await poll(remote);
      lost(remote, "after");
      await edit(remote.writer, { state: "closed" });
      back(remote);
      remote.change({ state: "open", status: { name: "Todo" } }, later(60), "ReopenedEvent");
      expect((await refusal(edit(remote.writer, { status: "in_progress" }))).conflicts).toMatchObject([{ field: "state", mine: { state: "open", status: "in_progress" }, theirs: { state: "open", status: "todo" } }]);
      expect(remote.sent).toHaveLength(1);
    });

    test("a close taken back, of which only the state was sent as GitHub's status was Done already: the reopening since is shown, and nothing is sent", async () => {
      const remote = await synced();
      remote.change({ status: { name: "Todo" } }, "2026-11-27T00:00:00Z");
      await poll(remote);
      remote.change({ status: { name: "Done" } }, "2026-11-28T00:00:00Z");
      await poll(remote);
      lost(remote, "after");
      await edit(remote.writer, { state: "closed" });
      back(remote);
      expect(remote.sent).toEqual([{ state: "closed" }]);
      expect(await shown()).toMatchObject([{ field: "state", value: { state: "closed" }, inDoubt: true }]);
      await edit(remote.writer, { take_remote: ["state"] });
      const at = later(60);
      remote.change({ state: "open" }, at, "ReopenedEvent");
      expect((await refusal(edit(remote.writer, { status: "done" }))).conflicts).toMatchObject([{ field: "state", theirs: { state: "open", status: "done" }, changedAt: at, changedBy: "bo" }]);
      await poll(remote);
      expect(remote.sent).toHaveLength(1);
    });

    test("the refusal says what it would replace: GitHub's value after a lost send, one the record had not read, or both", async () => {
      const GUARDED = "a value on GitHub that, after an earlier send or conflict, waits for your answer";
      const UNREAD = "a value on GitHub that the record had not read";
      const remote = await synced();
      lost(remote, "after");
      await edit(remote.writer, { title: "New" });
      back(remote);
      remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
      expect((await refusal(edit(remote.writer, { title: "New" }))).message).toContain(`was not changed: it would replace ${GUARDED}, so nothing was sent.`);
      remote.change({ body: "Theirs" }, later(120));
      expect((await refusal(edit(remote.writer, { body: "Mine" }))).message).toContain(`was not changed: it would replace ${UNREAD}, so nothing was sent.`);

      await edit(remote.writer, { take_remote: ["title", "body"] });
      await poll(remote);
      lost(remote, "after");
      await edit(remote.writer, { title: "New" });
      back(remote);
      remote.change({ title: "Old", body: "Theirs again" }, later(180), "RenamedTitleEvent");
      const both = await refusal(edit(remote.writer, { title: "New", body: "Mine" }));
      expect(both.message).toContain(`was not changed: it would replace ${UNREAD}, and ${GUARDED}, so nothing was sent.`);
      expect(both.conflicts.every((each: object) => !("asRead" in each))).toBe(true);
    });

    test("while GitHub is out of reach, the next sync still judges the earlier send, a status in place of the state too", async () => {
      const remote = await synced();
      remote.change({ status: { name: "Todo" } }, "2026-11-27T00:00:00Z");
      await poll(remote);
      lost(remote, "after");
      await edit(remote.writer, { state: "closed", title: "New" });
      back(remote);
      remote.change({ state: "open", title: "Old" }, later(60), "ReopenedEvent");
      remote.change({}, later(61), "RenamedTitleEvent");
      await edit(down, { status: "in_progress", title: "New2" });
      await poll(remote);
      expect(remote.sent).toHaveLength(1);
      expect(changes().filter(({ state }) => state === "applied" || state === "waiting")).toEqual([]);
    });

    test.each([
      ["take_remote", { take_remote: ["title"] }],
      ["the value the issue shows", { title: "Old" }],
    ])("after taking the first back by %s: GitHub's change is shown", async (_how, taken) => {
      const remote = await synced();
      lost(remote, "after");
      await edit(remote.writer, { title: "New" });
      back(remote);
      await edit(remote.writer, taken);
      remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
      const { conflicts } = await refusal(edit(remote.writer, { title: "New" }));
      expect(conflicts).toMatchObject([{ field: "title", theirs: "Old", changedBy: "bo" }]);
      expect(remote.sent).toHaveLength(1);
      await edit(remote.writer, { title: "New", replace_remote: { title: conflicts[0].token } });
      expect(remote.sent).toHaveLength(2);
    });

    test("after taking the first back, and a sync that read what GitHub holds since: it goes out", async () => {
      const remote = await synced();
      lost(remote, "after");
      await edit(remote.writer, { title: "New" });
      back(remote);
      await edit(remote.writer, { take_remote: ["title"] });
      remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
      await poll(remote);
      await edit(remote.writer, { title: "New" });
      expect(remote.sent).toHaveLength(2);
    });

    test("after a refusal of a later try that GitHub was not compared for: the doubt is still judged", async () => {
      const remote = await synced();
      lost(remote, "after");
      await edit(remote.writer, { title: "New" });
      back(remote);
      remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
      remote.inTheWay.read = () => status(404);
      await poll(remote);
      expect(only()).toMatchObject({ state: "conflict", theirs: null });
      remote.inTheWay.read = undefined;
      expect((await refusal(edit(remote.writer, { title: "New" }))).conflicts).toMatchObject([{ theirs: "Old" }]);
      expect(remote.sent).toHaveLength(1);
    });

    test("an answer with the token whose own send was lost is judged so too", async () => {
      const remote = await synced();
      remote.change({ title: "Theirs" }, "2026-12-01T00:00:00Z", "RenamedTitleEvent");
      const { conflicts } = await refusal(edit(remote.writer, { title: "Mine" }));
      const answer = { title: "Mine", replace_remote: { title: conflicts[0].token } };
      lost(remote, "after");
      await edit(remote.writer, answer);
      back(remote);
      remote.change({ title: "Theirs" }, later(60), "RenamedTitleEvent");
      expect((await refusal(edit(remote.writer, answer))).conflicts).toMatchObject([{ theirs: "Theirs", changedBy: "bo" }]);
      expect(remote.sent).toHaveLength(1);
    });
  });

  test.each(["poll", "edit"] as const)("by another process between the read of the issue and the write is met as if before the read (%s)", async (by) => {
    const remote = await synced();
    keep("title", "New", "Old");
    const beside: RemoteIssueWriter = (target, change, beforeSend) =>
      remote.writer(target, change, (check) => (withStore((store) => store.remoteGuards.set(issueId(), "title", { setAt: new Date().toISOString(), sent: true, read: false })), beforeSend!(check)));
    if (by === "poll") await poll(remote, { issueWriterFor: () => beside });
    else expect((await refusal(edit(beside, { title: "New" }))).conflicts).toMatchObject([{ field: "title", theirs: "Old" }]);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ state: "conflict", sendingUntil: null });
  });

  test("and left to the Human since: a newer value a sync reads is what the answer replaces, and settles the doubt", async () => {
    const remote = await synced();
    lost(remote, "after");
    await edit(remote.writer, { title: "New" });
    back(remote);
    remote.inTheWay.read = () => status(404);
    await poll(remote);
    remote.inTheWay.read = undefined;
    remote.change({ title: "Theirs" }, later(60), "RenamedTitleEvent");
    await poll(remote);
    const [now] = await shown();
    expect(now).toMatchObject({ state: "conflict", theirs: "Theirs" });
    await edit(remote.writer, { title: "New", replace_remote: { title: now.token } });
    expect(remote.sent).toHaveLength(2);
  });

  test("then taken back is answered as dropped, and as one GitHub may already hold; one never sent is only dropped", async () => {
    const remote = await synced();
    lost(remote, "after");
    await edit(remote.writer, { title: "New" });
    back(remote);
    expect(await shown()).toMatchObject([{ field: "title", inDoubt: true }]);
    const answer = await edit(remote.writer, { take_remote: ["title"] });
    expect(answer.dropped).toBe("Your earlier change to its title is dropped, as you asked. GitHub may already hold it, as the answer to a send of it never came: the next sync shows what GitHub holds.");
    keep("labels", ["b"], ["a"]);
    const besides = await edit(remote.writer, { body: "Text", take_remote: ["labels"] });
    expect(besides).toMatchObject({ changed: ["body"], dropped: "Your earlier change to its labels is dropped, as you asked." });
  });

  test("then taken back with issue sync off sends the Human to GitHub, as no sync shows what it holds", async () => {
    const remote = await synced();
    lost(remote, "after");
    await edit(remote.writer, { title: "New" });
    back(remote);
    set("sync", { issues: { enabled: false } });
    expect((await edit(remote.writer, { take_remote: ["title"] })).dropped).toBe(
      "Your earlier change to its title is dropped, as you asked. GitHub may already hold it, as the answer to a send of it never came: issue sync is off for this project, so look on GitHub for what it holds.",
    );
  });

  test("is in doubt no more once GitHub's answer names the value it holds instead", async () => {
    const remote = await ready();
    const priorityHigh = remote.issue().issue_field_values;
    for (const asked of [{ labels: ["area/tests"] }, { priority: "low" }]) {
      const [field, value] = Object.entries(asked)[0]!;
      lost(remote, "before");
      await edit(remote.writer, asked);
      expect(await shown()).toMatchObject([{ field, inDoubt: true }]);
      const { conflicts } = await refusal(edit(remote.writer, asked));
      expect(await shown()).not.toHaveProperty("0.inDoubt");
      remote.inTheWay.write = () => ok(field === "labels" ? remote.issue() : priorityHigh);
      await refusal(edit(remote.writer, { ...asked, replace_remote: { [field]: conflicts[0].token } }));
      expect(await shown()).toMatchObject([{ field, value }]);
      expect(guardOf(field)).toBeNull();
      back(remote);
      await edit(remote.writer, { take_remote: [field] });
    }
  });

  test("a refusal GitHub gave for sure is no lost answer: the next sync sends it, whatever else changed", async () => {
    const remote = await synced();
    keep("body", "Mine", "");
    remote.inTheWay.write = () => status(401);
    await poll(remote);
    expect(only().state).toBe("waiting");
    expect(guardOf("body")).toBeNull();
    back(remote);
    remote.change({}, later(60));
    await poll(remote);
    expect(remote.sent).toEqual([{ body: "Mine" }]);
  });

  test("and then answered with a token GitHub refuses for sure keeps the guard of the value that was shown", async () => {
    const remote = await synced();
    lost(remote, "before");
    await edit(remote.writer, { title: "Mine" });
    back(remote);
    const { conflicts } = await refusal(edit(remote.writer, { title: "Mine" }));
    const guard = guardOf("title");
    expect(guard).toMatchObject({ sent: false });
    remote.inTheWay.write = () => status(422);
    await refusal(edit(remote.writer, { title: "Mine", replace_remote: { title: conflicts[0].token } }));
    expect(guardOf("title")).toEqual(guard);
  });

  describe("in a call of two writes", () => {
    const priority = (fields: Record<string, unknown>) => "issue_field_values" in fields;
    const both = async (remote: GitHub, by: "poll" | "edit") => {
      if (by === "edit") return void (await edit(remote.writer, { title: "New", priority: "low" }));
      keep("title", "New", "Old");
      keep("priority", "low", "high");
      await poll(remote);
    };
    const states = () => Object.fromEntries(changes().map(({ field, state }) => [field, state]));

    test.each(["poll", "edit"] as const)("the first: the title is judged by GitHub's change of it, and the priority, never sent, goes out (%s)", async (by) => {
      const remote = await ready();
      lost(remote, "after");
      await both(remote, by);
      expect(remote.sent).toEqual([{ title: "New" }]);
      back(remote);
      remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
      await poll(remote);
      expect(remote.sent.slice(1)).toEqual([{ issue_field_values: [{ field_id: 7, value: "Low" }] }]);
      expect(states()).toEqual({ title: "conflict", priority: "applied" });
    });

    test("by a run killed between the two: the title is settled, and the priority goes out", async () => {
      const remote = await ready();
      keep("title", "New", "Old");
      keep("priority", "low", "high");
      const killed: RemoteIssueWriter = async (target, _change, beforeSend) => {
        beforeSend!(sendCheck(target, { title: "New" }));
        remote.change({ title: "New" }, later(0), "RenamedTitleEvent");
        throw new Error("killed");
      };
      await poll(remote, { issueWriterFor: () => killed });
      await poll(remote, { now: () => new Date(Date.now() + 3_600_000) });
      expect(remote.sent).toEqual([{ issue_field_values: [{ field_id: 7, value: "Low" }] }]);
      expect(states()).toEqual({ title: "applied", priority: "applied" });
    });

    test.each(["poll", "edit"] as const)("the second: the title is made, and the priority GitHub changed back is not sent again (%s)", async (by) => {
      const remote = await ready();
      remote.inTheWay.writing = (fields) => (priority(fields) ? dies() : undefined);
      await both(remote, by);
      expect(remote.sent).toHaveLength(2);
      back(remote);
      remote.change({ issue_field_values: [priorityValue("High")] }, later(60));
      await poll(remote);
      expect(remote.sent).toHaveLength(2);
      expect(states().priority).toBe("conflict");
      expect(held().title).toBe("New");
    });
  });
});

describe("an edit the Human takes back in a call that also asks GitHub", () => {
  /** A writer beside which another process sends what waits, before it asks GitHub itself. */
  const beside = (remote: GitHub): RemoteIssueWriter => async (...asked) => (await poll(remote), remote.writer(...asked));

  test.each([
    ["take_remote", { take_remote: ["title"] }],
    ["the value the issue shows", { title: "Old" }],
  ])("by %s is sent by no process", async (_how, taken) => {
    const remote = await synced();
    keep("title", "New", "Old");
    await edit(beside(remote), { ...taken, body: "Text" });
    await poll(remote);
    expect(remote.sent).toEqual([{ body: "Text" }]);
    expect(changes()[0]).toMatchObject({ field: "title", state: "discarded" });
  });

  test.each(["a conflict", "a refusal"])("is sent by none either when the call ends in %s, and the answer says it is dropped", async (end) => {
    const remote = await synced();
    keep("title", "New", "Old");
    if (end === "a refusal") remote.inTheWay.write = (fields) => ("body" in fields ? status(422) : undefined);
    const writer: RemoteIssueWriter = async (...asked) => {
      await poll(remote);
      if (end === "a conflict") remote.change({ body: "Theirs" }, "2026-12-01T00:00:00Z");
      return remote.writer(...asked);
    };
    const { message } = await refusal(edit(writer, { take_remote: ["title"], body: "Mine" }));
    expect(message).toContain("Your earlier change to its title is dropped, as you asked.");
    expect(remote.sent).toEqual([]);
    expect(changes()[0]).toMatchObject({ field: "title", state: "discarded" });
  });

  test("while it is being sent already says so, and nothing of the call is done", async () => {
    const remote = await synced();
    keep("title", "New", "Old", { sendingUntil: new Date(Date.now() + 60_000).toISOString() });
    const { message } = await refusal(edit(remote.writer, { take_remote: ["title"], body: "Text" }));
    expect(message).toMatch(/an earlier change to its title is being sent to GitHub now/);
    expect(message).not.toContain("dropped");
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe("waiting");
  });

  test.each(["called off right before the write", "out of reach"])("is said to be dropped too when the call's own change is %s and waits, as an earlier one is being sent", async (how) => {
    const remote = await synced();
    keep("title", "New", "Old");
    const id = keep("body", "First", "");
    const writer: RemoteIssueWriter = async (...asked) => {
      const until = new Date(Date.now() + 60_000).toISOString();
      withStore((store) => (store.pendingChanges.update(SYNCER, id, { sendingUntil: until }), store.remoteGuards.set(issueId(), "body", { setAt: until, sent: true, read: false })));
      return how === "out of reach" ? down(...asked) : remote.writer(...asked);
    };
    const { dropped, changed, pending } = await edit(writer, { take_remote: ["title"], body: "Mine" });
    expect(dropped).toContain("Your earlier change to its title is dropped, as you asked.");
    expect(changed).toEqual([]);
    expect(pending).toMatchObject([{ field: "body", value: "Mine", state: "waiting" }]);
    expect(remote.sent).toEqual([]);
  });

  test("is said to be dropped too when the call's links are refused after the write", async () => {
    const remote = await synced();
    keep("title", "New", "Old");
    const blocker = withStore((store) => store.createIssue(HUMAN, { title: "Blocker" }));
    const writer: RemoteIssueWriter = async (...asked) => {
      const answer = await remote.writer(...asked);
      // Another process links the two the other way round meanwhile.
      withStore((store) => store.linkIssues(blocker, "blocked_by", issueId(), HUMAN));
      return answer;
    };
    const { message } = await refusal(edit(writer, { take_remote: ["title"], body: "Mine", link: [{ kind: "blocked_by", target: blocker }] }));
    expect(message).toContain("its links were not written.");
    expect(message).toContain("Your earlier change to its title is dropped, as you asked.");
  });
});

describe("the guard of a value on GitHub", () => {
  const back = (remote: GitHub) => Object.assign(remote.inTheWay, { writing: undefined, write: undefined });
  /** The Human's edit, whose send GitHub took and whose answer was lost. */
  const editLost = async (remote: GitHub, input: Record<string, unknown>) => {
    remote.inTheWay.writing = dies;
    await edit(remote.writer, input);
    back(remote);
  };

  /** GitHub and a record that hold the issue open, its status Todo. */
  async function todo(): Promise<GitHub> {
    const remote = await synced();
    remote.change({ status: { name: "Todo" } }, "2026-11-27T00:00:00Z");
    await poll(remote);
    return remote;
  }

  test("is set by no edit that never left: made out of reach, it is sent once by the next sync, with no question", async () => {
    const remote = await todo();
    await edit(down, { title: "New", status: "in_progress" });
    expect([guardOf("title"), guardOf("state")]).toEqual([null, null]);
    await poll(remote);
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New", status: "In progress" }]);
    expect(changes().map(({ state }) => state)).toEqual(["applied", "applied"]);
    expect([guardOf("title"), guardOf("state")]).toEqual([null, null]);
  });

  test("of a conflict that was shown stands over an edit made again, also once the change is taken back, until a sync read the issue", async () => {
    const remote = await synced();
    remote.change({ title: "Theirs" }, "2026-12-01T00:00:00Z", "RenamedTitleEvent");
    await refusal(edit(remote.writer, { title: "Mine" }));
    expect(guardOf("title")).toMatchObject({ sent: false });
    await edit(remote.writer, { take_remote: ["title"] });
    remote.change({ title: "Old" }, "2026-12-02T00:00:00Z", "RenamedTitleEvent");
    expect((await refusal(edit(remote.writer, { title: "Mine" }))).conflicts).toMatchObject([{ theirs: "Old" }]);
    await edit(remote.writer, { take_remote: ["title"] });
    await poll(remote);
    expect(guardOf("title")).toBeNull();
    await edit(remote.writer, { title: "Mine" });
    expect(remote.sent).toEqual([{ title: "Mine" }]);
  });

  test("is not ended by a sync whose list GitHub made before the send", async () => {
    const remote = await synced();
    let isFirst = true;
    const ask: Ask = async (request) => {
      const answer = await remote.ask(request);
      if (request.path.includes("/issues?") && isFirst) {
        isFirst = false;
        await editLost(remote, { title: "New" });
        await edit(remote.writer, { take_remote: ["title"] });
        remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
      }
      return answer;
    };
    await poll(remote, { askFor: () => ask });
    expect(guardOf("title")).toMatchObject({ sent: true, read: false });
    expect((await refusal(edit(remote.writer, { title: "New 2" }))).conflicts).toMatchObject([{ theirs: "Old", changedBy: "bo" }]);
    expect(remote.sent).toHaveLength(1);
  });

  test("is not ended by a write of another field, nor by a change taken back", async () => {
    const remote = await synced();
    await editLost(remote, { title: "New" });
    await edit(remote.writer, { take_remote: ["title"] });
    remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
    await edit(remote.writer, { labels: ["area/tests"] });
    expect((await refusal(edit(remote.writer, { title: "New" }))).conflicts).toMatchObject([{ field: "title", theirs: "Old" }]);
    expect(remote.sent).toHaveLength(2);
  });

  test("goes once a read began after the send was over, so a later edit is sent with no question", async () => {
    const remote = await synced();
    remote.inTheWay.writing = async () => (await poll(remote), dies());
    await edit(remote.writer, { title: "New" });
    back(remote);
    await edit(remote.writer, { take_remote: ["title"] });
    expect(guardOf("title")).toMatchObject({ sent: true });
    remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
    await poll(remote);
    expect(guardOf("title")).toBeNull();
    await edit(remote.writer, { title: "New" });
    expect(remote.sent).toHaveLength(2);
  });

  test("of a run that was killed stands until the time of its send ran out; the next sync then shows what GitHub holds and asks about the edit", async () => {
    const remote = await synced();
    const killed: RemoteIssueWriter = async (...asked) => (await remote.writer(...asked), Promise.reject(new Error("killed")));
    await refusal(edit(killed, { title: "New" }));
    await poll(remote);
    expect(guardOf("title")).toMatchObject({ sent: true, read: false });
    remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
    expect(only()).toMatchObject({ value: "New", state: "sending" });
    await poll(remote, { now: () => new Date(Date.now() + SENDING_MS + 1_000) });
    expect(guardOf("title")).toMatchObject({ sent: false });
    expect(only()).toMatchObject({ value: "New", state: "conflict", theirs: { value: "Old" } });
    expect(remote.sent).toHaveLength(1);
  });

  test("an edit whose run was killed before it was sent is sent by the first sync after its mark ran out, and by none before", async () => {
    const remote = await synced();
    await refusal(edit(() => Promise.reject(new Error("killed")), { title: "New" }));
    expect(await shown()).toBeUndefined();
    await poll(remote);
    expect(remote.sent).toEqual([]);
    setSystemTime(new Date(Date.now() + SENDING_MS + 1_000));
    expect(await shown()).toMatchObject([{ value: "New", state: "waiting" }]);
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }]);
    expect(only().state).toBe("applied");
  });

  describe("beside whose send another edit of the value is made", () => {
    /** An edit of the title whose send ends so, and beside which, before it lands, another one is kept and nobody is asked. */
    const madeDuring = async (end: () => Answer | undefined): Promise<GitHub> => {
      const remote = await synced();
      let kept: unknown;
      remote.inTheWay.write = async () => {
        remote.inTheWay.write = undefined;
        kept = (await edit(remote.writer, { title: "Mine" })).pending;
        return end();
      };
      await edit(remote.writer, { title: "New" }).catch(() => {});
      expect(kept).toMatchObject([{ value: "Mine", state: "waiting", why: "another change of yours to it is being sent to GitHub now", inDoubt: true }]);
      return remote;
    };

    test("still says the send may have arrived, once its answer is lost", async () => {
      await madeDuring(() => offline);
      expect(guardOf("title")).toMatchObject({ sent: true, read: false });
      expect(await shown()).toMatchObject([{ field: "title", value: "Mine", inDoubt: true }]);
    });

    test.each(["refuses the send", "names the value in its answer"])("goes once GitHub %s", async (how) => {
      await madeDuring(() => (how === "refuses the send" ? status(422) : undefined));
      expect(guardOf("title")).toBeNull();
      expect(await shown()).toMatchObject([{ value: "Mine", state: "waiting" }]);
    });
  });

  test("of a conflict a sync shows while an edit that began after it was found is on its way stands once GitHub refuses that edit", async () => {
    const remote = await synced();
    remote.change({ title: "Theirs" }, "2026-12-01T00:00:00Z", "RenamedTitleEvent");
    keep("title", "Mine", "Old");
    const [isFound, isSent, isShown] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const slow: RemoteIssueWriter = async (...asked) => {
      const answer = await remote.writer(...asked);
      isFound.resolve();
      await isSent.promise;
      return answer;
    };
    const sync = poll(remote, { issueWriterFor: () => slow }).finally(() => isShown.resolve());
    await isFound.promise;
    remote.inTheWay.write = async () => (isSent.resolve(), await isShown.promise, status(422));
    await refusal(edit(remote.writer, { title: "Mine 2" }));
    await sync;
    expect(changes()).toMatchObject([{ value: "Mine", state: "conflict", theirs: { value: "Theirs" } }, { value: "Mine 2", state: "refused" }]);
    expect(guardOf("title")).toMatchObject({ sent: false });
  });

  test("of a second send holds, when the first, whose time ran out, ends without an answer while that one is on its way", async () => {
    const remote = await synced();
    const [isSent, ends] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    remote.inTheWay.writing = async () => (isSent.resolve(), await ends.promise, dies());
    const first = edit(remote.writer, { title: "New" });
    await isSent.promise;
    setSystemTime(new Date(Date.now() + SENDING_MS + 1_000));
    const { conflicts } = await refusal(edit(remote.writer, { title: "New 2" }));
    remote.inTheWay.writing = async () => {
      const guard = guardOf("title");
      ends.resolve();
      await first;
      expect(guard).toMatchObject({ sent: true });
      expect(guardOf("title")).toEqual(guard);
    };
    await edit(remote.writer, { title: "New 2", replace_remote: { title: conflicts[0].token } });
    expect(remote.sent).toHaveLength(2);
  });

  test.each(["the send", "the sync"])("is ended by no sync that began during the send, or before it, when the clock is put back during %s", async (during) => {
    const remote = await synced();
    let beside: ReturnType<typeof syncBeside> | undefined;
    const putBack = () => void setSystemTime(new Date(Date.now() - 3_600_000));
    if (during === "the sync") {
      beside = syncBeside(remote);
      await beside.isRead;
      putBack();
    }
    remote.inTheWay.writing = async () => {
      if (during === "the send") {
        await Bun.sleep(5);
        beside = syncBeside(remote);
        await beside.isRead;
        putBack();
      }
      dies();
    };
    await edit(remote.writer, { title: "New" });
    back(remote);
    await edit(remote.writer, { take_remote: ["title"] });
    await beside!.fold();
    expect(guardOf("title")).toMatchObject({ sent: true, read: false });
  });

  test("stands over a value typed in place of the lost one while GitHub is out of reach", async () => {
    const remote = await synced();
    await editLost(remote, { title: "New" });
    await edit(down, { title: "New 2" });
    remote.change({ title: "Old" }, later(60), "RenamedTitleEvent");
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    expect(only()).toMatchObject({ value: "New 2", state: "conflict", theirs: { value: "Old" } });
  });

  test("is of the state and the status as one: someone's change of either alone is shown with both, and a token for them is stale once either changed again", async () => {
    const remote = await todo();
    remote.change({ status: { name: "In review" } }, "2026-12-01T00:00:00Z");
    const first = await refusal(edit(remote.writer, { state: "closed" }));
    expect(first.conflicts).toMatchObject([{ field: "state", mine: { state: "closed" }, theirs: { state: "open", status: "in_review" } }]);
    remote.change({ status: { name: "Todo" } }, "2026-12-02T00:00:00Z");
    const second = await refusal(edit(remote.writer, { state: "closed", replace_remote: { status: first.conflicts[0].token } }));
    expect(second.conflicts).toMatchObject([{ field: "state", theirs: { state: "open", status: "todo" } }]);
    expect(remote.sent).toEqual([]);
    await edit(remote.writer, { state: "closed", replace_remote: { status: second.conflicts[0].token } });
    expect(remote.sent).toEqual([{ state: "closed" }]);
    expect(only().state).toBe("applied");
  });

  test("stands after an answer that was lost, though only the state was changed back since", async () => {
    const done = { status: "done" };
    for (const by of ["poll", "edit"] as const) {
      const remote = await todo();
      await editLost(remote, done);
      remote.change({ status: { name: "Todo" } }, later(60));
      const { conflicts } = await refusal(edit(remote.writer, done));
      expect(conflicts).toMatchObject([{ theirs: { state: "closed", status: "todo" } }]);
      await editLost(remote, { ...done, replace_remote: { state: conflicts[0].token } });
      remote.change({ state: "open" }, later(120), "ReopenedEvent");
      const { length } = remote.sent;
      if (by === "poll") await poll(remote);
      else expect((await refusal(edit(remote.writer, done))).conflicts).toMatchObject([{ theirs: { state: "open", status: "done" } }]);
      expect(remote.sent).toHaveLength(length);
      expect(changes().at(-1)).toMatchObject({ state: "conflict" });
      await edit(remote.writer, { take_remote: ["status"] });
      remote.change({ state: "open", status: { name: "Todo" } }, later(180), "ReopenedEvent");
      await poll(remote);
    }
  });

  test("of a status sent alone stands over a close and a reopening by someone since", async () => {
    const remote = await todo();
    await editLost(remote, { status: "in_progress" });
    expect(remote.sent).toEqual([{ status: "In progress" }]);
    remote.change({ state: "closed", status: { name: "Done" } }, later(60), "ClosedEvent");
    const at = later(120);
    remote.change({ state: "open", status: { name: "Todo" } }, at, "ReopenedEvent");
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    // The status was sent and the state was not, so nothing says that the state is what changed.
    expect(only()).toMatchObject({ state: "conflict", theirs: { value: { state: "open", status: "todo" }, changedAt: at, changedBy: null } });
  });

  test("stands where a close was lost and another status was asked for out of reach", async () => {
    const remote = await todo();
    await editLost(remote, { status: "done" });
    await edit(down, { status: "in_progress" });
    await edit(down, { status: "done" });
    remote.change({ state: "open", status: { name: "Todo" } }, later(60), "ReopenedEvent");
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
    expect(only()).toMatchObject({ value: { state: "closed", status: "done" }, state: "conflict", theirs: { value: { state: "open", status: "todo" } } });
  });
});

test.each(["close", "reopen"] as const)("an issue made in tmb, and published by an older tmb to a server that names no status: a %s is sent, with nothing asked", async (move) => {
  const remote = github();
  withStore((store) => {
    const { issueId } = writeOldPublishedRecord({ store, path: join(dir, ".tmb", "trajectory.db") });
    store.mirror.updateMirrored(SYNCER, "issue", issueId, { remote: REMOTE, remote_url: `https://${REMOTE}/issues/1` });
    expect(store.getIssue(issueId)!.status).not.toBeNull();
  });
  if (move === "reopen") remote.change({ state: "closed", state_reason: "completed" }, "2026-11-27T00:00:00Z", "ClosedEvent");
  await poll(remote);
  await edit(remote.writer, { state: move === "close" ? "closed" : "open" });
  expect(remote.sent).toEqual([{ state: move === "close" ? "closed" : "open" }]);
  expect(held().state).toBe(move === "close" ? "closed" : "open");
  expect(changes().map(({ state }) => state)).toEqual(["applied"]);
});

test("one an older tmb has synced since, with its status kept, and that did not change on GitHub after: its close is sent", async () => {
  const remote = github();
  withStore((store) => {
    const { issueId } = writeOldPublishedRecord({ store, path: join(dir, ".tmb", "trajectory.db") });
    store.mirror.updateMirrored(SYNCER, "issue", issueId, { title: "Old" });
  });
  await poll(remote);
  // What the older tmb's sync left: it wrote no event of the status, and kept it.
  const db = new Database(join(dir, ".tmb", "trajectory.db"));
  db.run("UPDATE issues SET status = 'todo'");
  db.close();
  expect(held().status).toBe("todo");
  // No sync reads it again, as GitHub's list names only what changed since the last one.
  expect(await edit(remote.writer, { state: "closed" })).toMatchObject({ changed: ["state"] });
  expect(remote.sent).toEqual([{ state: "closed" }]);
});

test("one that no sync read since shows GitHub's state with its token, and never waits for a status that server does not name", async () => {
  const remote = github();
  withStore((store) => void writeOldPublishedRecord({ store, path: join(dir, ".tmb", "trajectory.db") }));
  const close = (more: Record<string, unknown> = {}) => withStore((store) => runTool("issue_update", store, HUMAN, { id: store.listIssues({})[0]!.id, state: "closed", ...more }, { projectDir: dir, remoteIssues: remote.writer }));
  const { conflicts } = await close().then(() => ({ conflicts: [] }), (error) => error as { conflicts: { token: string }[] });
  await close({ replace_remote: { state: conflicts[0]!.token } });
  expect(remote.sent).toEqual([{ state: "closed" }]);
});

describe("two writes of one value at a time", () => {
  type Values = Record<string, unknown>;
  /** Each value: the edit on its way, a later one of the same value, what a write of the later one sends, and someone's own change on GitHub. */
  const VALUES: { field: string; first: Values; second: Values; sent: Values; theirs: Values; event?: string }[] = [
    { field: "title", first: { title: "First" }, second: { title: "Second" }, sent: { title: "Second" }, theirs: { title: "Theirs" }, event: "RenamedTitleEvent" },
    { field: "body", first: { body: "First" }, second: { body: "Second" }, sent: { body: "Second" }, theirs: { body: "Theirs" } },
    { field: "priority", first: { priority: "medium" }, second: { priority: "low" }, sent: { issue_field_values: [{ field_id: 7, value: "Low" }] }, theirs: { issue_field_values: [priorityValue("Urgent")] } },
    { field: "state", first: { status: "done" }, second: { status: "in_progress" }, sent: { state: "open", status: "In progress" }, theirs: { status: { name: "In review" } } },
  ];
  /** GitHub and a record that hold the issue open, its status Todo and its priority High. */
  async function ready(): Promise<GitHub> {
    const remote = await synced();
    remote.change({ status: { name: "Todo" }, issue_field_values: [priorityValue("High")] }, "2026-11-27T00:00:00Z");
    await poll(remote);
    return remote;
  }
  const live = () => changes().filter(({ state }) => state === "waiting" || state === "conflict");

  /** The first edit, whose write ends so, and beside which, before it lands or once it landed, the second is made. Answers what the first's call says. */
  async function overlapping(remote: GitHub, { first, second }: (typeof VALUES)[number], at: "write" | "writing", end: () => Answer | undefined): Promise<string> {
    const beside = async (): Promise<any> => {
      remote.inTheWay[at] = undefined;
      const { changed, pending } = await edit(remote.writer, second);
      expect(changed).toEqual([]);
      expect(pending).toMatchObject([{ state: "waiting" }]);
      return end();
    };
    remote.inTheWay[at] = beside;
    const said = await edit(remote.writer, first).then(() => "", ({ message }) => message);
    remote.inTheWay[at] = undefined;
    return said;
  }

  test.each(VALUES)("the later $field is kept while the first is on its way, and sent with no question once that one landed or was refused", async (each) => {
    const remote = await ready();
    for (const at of ["write", "writing"] as const) {
      const sentBefore = remote.sent.length;
      expect(await overlapping(remote, each, at, () => undefined)).toBe("");
      expect(live()).toMatchObject([{ state: "waiting", sendingUntil: null }]);
      await poll(remote);
      expect(remote.sent.slice(sentBefore)).toHaveLength(2);
      expect(remote.sent.at(-1)).toMatchObject(each.field === "state" ? { status: "In progress" } : each.sent);
      expect(live()).toEqual([]);
      expect(changes().at(-1)!.state).toBe("applied");
      remote.change({ title: "Old", body: "", state: "open", status: { name: "Todo" }, issue_field_values: [priorityValue("High")] }, later(60));
      await poll(remote);
    }
    const sentBefore = remote.sent.length;
    expect(await overlapping(remote, each, "write", () => status(422))).not.toBe("");
    expect(live()).toMatchObject([{ state: "waiting" }]);
    await poll(remote);
    expect(remote.sent.slice(sentBefore)).toHaveLength(1);
    expect(changes().at(-1)!.state).toBe("applied");
  });

  test.each(VALUES)("the later $field stays, and the first is said not to be kept, once the first's answer is lost", async (each) => {
    const remote = await ready();
    const said = await overlapping(remote, each, "write", () => offline);
    expect(said).toMatch(/is not kept: another change of yours to it was made while this one was on its way/);
    expect(said).toContain("may have reached GitHub");
    const [kept] = live();
    expect(kept).toMatchObject({ state: "waiting" });
    // Nobody can tell whether the first arrived, so the value is guarded and the Human is asked.
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ value: kept!.value, state: "conflict" });
  });

  test.each(VALUES)("somebody's own $field after the first landed is not written over by the later one", async (each) => {
    const remote = await ready();
    await overlapping(remote, each, "writing", () => undefined);
    remote.change(each.theirs, later(60), each.event);
    const sentBefore = remote.sent.length;
    await poll(remote);
    expect(remote.sent).toHaveLength(sentBefore);
    expect(changes().map(({ state }) => state)).toEqual(["applied", "conflict"]);
  });

  test.each(["out of reach", "in conflict"])("an older edit that was never sent, %s, leaves the newer title and says what of it is kept", async (how) => {
    const remote = await ready();
    if (how === "in conflict") remote.change({ title: "Theirs" }, later(0), "RenamedTitleEvent");
    const slow: RemoteIssueWriter = async (...asked) => {
      const answer = await (how === "in conflict" ? remote.writer : down)(...asked);
      await edit(down, { title: "Second" });
      return answer;
    };
    const error = await refusal(edit(slow, { title: "First", body: "Text" }));
    expect(error.conflicts).toBeUndefined();
    expect(error.message).toContain("Your change to its title is not kept: another change of yours");
    expect(error.message).toContain("Your change to its body is kept, and the next sync sends it.");
    expect(live().map(({ value }) => value).sort()).toEqual(["Second", "Text"]);
  });

  test.each([
    ["labels", { labels: ["area/tests"] }, { labels: [{ name: "a" }] }],
    ["assignees", { assignees: ["ann"] }, { assignees: [{ login: "bo" }] }],
  ])("a change to its %s with no update time of the issue in the record reads that issue, shows what it holds, and the answer is made", async (field, input, held) => {
    const remote = await ready();
    remote.change(held, later(0));
    const id = issueId();
    withStore((store) => store.mirror.updateMirrored(SYNCER, "issue", id, { remote_updated_at: null }));
    remote.asked.length = 0;
    const error = await refusal(edit(remote.writer, input));
    expect(remote.asked[0]!.path).toMatch(/\/issues\/1$/);
    expect(error.message).not.toContain("tmb sync");
    expect(error.message).toContain("replace_remote");
    expect(error.conflicts).toMatchObject([{ field, theirs: [field === "labels" ? "a" : "bo"] }]);
    await edit(remote.writer, { ...input, replace_remote: { [field]: error.conflicts[0].token } });
    expect(remote.sent).toEqual([input]);
    expect(live()).toEqual([]);
  });

  test("a type or a label is recorded as GitHub's answer names it, and refused where GitHub refuses it, whichever GitHub does with a name it lacks", async () => {
    const remote = await ready();
    remote.change({ type: { name: "Task" } }, later(0));
    await poll(remote);
    // GitHub matches the type in another letter case, and makes the label.
    remote.inTheWay.write = (fields) => (remote.change({ ...(fields.type === undefined ? {} : { type: { name: "Bug" } }), ...(fields.labels === undefined ? {} : { labels: [{ name: "area/tests" }] }) }, later(0)), ok(remote.issue()));
    await edit(remote.writer, { type: "bug", labels: ["area/tests"] });
    expect(withStore((store) => store.getIssue(issueId()))).toMatchObject({ type: "Bug", labels: ["area/tests"] });
    // GitHub takes neither.
    remote.inTheWay.write = () => status(422);
    for (const input of [{ type: "task" }, { labels: ["theme/docs-drift"] }]) expect((await refusal(edit(remote.writer, input))).message).toContain("GitHub refused the change: no");
    expect(withStore((store) => store.getIssue(issueId()))).toMatchObject({ type: "Bug", labels: ["area/tests"] });
    expect(live()).toEqual([]);
  });

  test("labels GitHub takes only in part are what the later labels replace", async () => {
    const remote = await ready();
    remote.inTheWay.writing = async () => {
      remote.inTheWay.writing = undefined;
      await edit(remote.writer, { labels: [] });
      remote.change({ labels: [{ name: "area/tests" }] }, later(0));
    };
    expect((await refusal(edit(remote.writer, { labels: ["area/tests", "theme/docs-drift"] }))).message).toContain("did not take the change to its labels (it holds area/tests)");
    expect(live()[0]).toMatchObject({ value: [], base: ["area/tests"], state: "waiting" });
    await poll(remote);
    expect(remote.sent.at(-1)).toEqual({ labels: [] });
    expect(live()).toEqual([]);
  });

  test("a sync beside the first write leaves the later one waiting", async () => {
    const remote = await ready();
    remote.inTheWay.writing = async () => {
      remote.inTheWay.writing = undefined;
      await edit(remote.writer, { title: "Second" });
      await poll(remote);
      expect(only()).toMatchObject({ value: "Second", state: "waiting" });
    };
    await edit(remote.writer, { title: "First" });
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "First" }, { title: "Second" }]);
  });

  test("the end of a form's write leaves the mark of another write's send of its second field", async () => {
    const remote = await ready();
    const sendingUntil = new Date(Date.now() + 60_000).toISOString();
    remote.inTheWay.writing = () => {
      remote.inTheWay.writing = undefined;
      keep("priority", "low", "high", { sendingUntil });
    };
    const { message } = await refusal(edit(remote.writer, { title: "First", priority: "medium" }));
    expect(message).toContain("The remote did take its title");
    expect(message).toMatch(/change to its priority is not kept/);
    expect(live()).toMatchObject([{ field: "priority", value: "low", state: "waiting", sendingUntil }]);
  });

  test("a write whose time ran out leaves its change to the sync that took it up", async () => {
    const remote = await ready();
    let mark = "";
    remote.inTheWay.writing = () => {
      remote.inTheWay.writing = undefined;
      setSystemTime(new Date(Date.now() + SENDING_MS + 1_000));
      mark = new Date(Date.now() + 60_000).toISOString();
      withStore((store) => {
        const { id } = store.pendingChanges.newest(issueId())[0]!;
        store.pendingChanges.update(SYNCER, id, { state: "waiting" });
        store.pendingChanges.update(SYNCER, id, { sendingUntil: mark });
      });
    };
    await edit(remote.writer, { title: "First" });
    expect(only()).toMatchObject({ value: "First", state: "waiting", sendingUntil: mark });
  });

  test("a call made earlier that ends later without having landed is not kept, and says so: the one that landed stands", async () => {
    const remote = await ready();
    const slow: RemoteIssueWriter = async (...asked) => {
      await Bun.sleep(5);
      setSystemTime(new Date(Date.now() + 5_000));
      await edit(remote.writer, { title: "Later" });
      return down(...asked);
    };
    expect((await refusal(edit(slow, { title: "Earlier" }))).message).toContain("Your change to its title is not kept: another change of yours to it was made while this one was on its way");
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "Later" }]);
    expect(only()).toMatchObject({ value: "Later", state: "applied" });
  });
});

describe("a newer edit GitHub takes only in part, or not at all, over an older change", () => {
  type Values = Record<string, unknown>;
  const names = (key: "name" | "login", list: string[]) => list.map((name) => ({ [key]: name }));
  /** GitHub and a record that hold it open and Todo, with the assignee ann and the label area/tests. */
  async function ready(): Promise<GitHub> {
    const remote = await synced();
    remote.change({ status: { name: "Todo" }, assignees: names("login", ["ann"]), labels: names("name", ["area/tests"]) }, "2026-11-27T00:00:00Z");
    await poll(remote);
    return remote;
  }
  /** GitHub takes of the next write only this, and answers with what it holds. */
  const takes = (remote: GitHub, part: Values) => {
    remote.inTheWay.write = () => {
      remote.inTheWay.write = undefined;
      if (Object.keys(part).length > 0) remote.change(part, later(0));
      return ok(remote.issue());
    };
  };
  const rowsOf = (field: string) => withStore((store) => store.pendingChanges.list(issueId()).filter((row) => row.field === field).map(({ state }) => state));
  const REPLACED_IT = "is over and no sync sends it: you asked for another value later, and GitHub holds a part of that one.";

  const TAKEN: { field: string; how: string; older: Values; newer: Values; part: Values; holds: string }[] = [
    { field: "state", how: "a close without its status", older: { status: "in_progress" }, newer: { status: "done" }, part: { state: "closed" }, holds: "it holds todo, with the issue closed" },
    { field: "assignees", how: "one of two assignees", older: { assignees: ["ann", "bob"] }, newer: { assignees: ["cy", "ghost"] }, part: { assignees: names("login", ["cy"]) }, holds: "assignees (it holds cy)" },
    { field: "labels", how: "one of two labels", older: { labels: [] }, newer: { labels: ["area/tests", "theme/docs-drift", "theme/tech-debt"] }, part: { labels: names("name", ["area/tests", "theme/docs-drift"]) }, holds: "labels (it holds area/tests, theme/docs-drift)" },
    { field: "assignees", how: "only the removal of an assignee", older: { assignees: ["ann", "bob"] }, newer: { assignees: ["ghost"] }, part: { assignees: [] }, holds: "assignees (it holds none)" },
    { field: "state", how: "nothing, but the issue is open already, which the older close would undo", older: { status: "done" }, newer: { status: "in_progress" }, part: {}, holds: "it holds todo, with the issue open" },
  ];
  test.each(TAKEN)("of a $field, $how: the older change is over, no sync sends it, and the refusal says so", async ({ field, older, newer, part, holds }) => {
    const remote = await ready();
    await edit(down, older);
    takes(remote, part);
    const { message } = await refusal(edit(remote.writer, newer));
    expect(message).toContain(holds);
    expect(message).toMatch(/Your earlier change to its [a-z, ]+ is over/);
    expect(message).toContain(REPLACED_IT);
    expect(message).not.toContain("still waits");
    expect(rowsOf(field)).toEqual(["discarded", "applied_in_part"]);
    const held = structuredClone(remote.issue());
    for (let sync = 0; sync < 2; sync++) await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(remote.issue()).toEqual(held);
  });

  test.each([
    { field: "state", older: { status: "in_progress" }, newer: { status: "in_review" }, sent: { status: "In progress" } },
    { field: "assignees", older: { assignees: ["ann", "bob"] }, newer: { assignees: ["Ann", "ghost"] }, sent: { assignees: ["ann", "bob"] } },
    { field: "labels", older: { labels: ["area/tests", "theme/docs-drift"] }, newer: { labels: ["area/tests", "theme/tech-debt"] }, sent: { labels: ["area/tests", "theme/docs-drift"] } },
  ])("of a $field, nothing: the older change still waits, and the next sync sends it", async ({ field, older, newer, sent }) => {
    const remote = await ready();
    await edit(down, older);
    takes(remote, {});
    expect((await refusal(edit(remote.writer, newer))).message).toEndWith(`Your earlier change to its ${field} is kept and still waits.`);
    expect(rowsOf(field)).toEqual(["waiting", "refused"]);
    await poll(remote);
    expect(remote.sent).toEqual([sent]);
  });

  /** What an answer that leaves a sent field out does, by field: docs/architecture/TRAJECTORY.md, "An answer that leaves a sent field out". `from` is what GitHub and the record hold besides. */
  const LEFT_OUT: { group: string; field: string; older: PendingChange["value"]; base: PendingChange["value"]; newer: Values; from?: Values; states: PendingChange["state"][] }[] = [
    { group: "waits", field: "title", older: "Older", base: "Old", newer: { title: "Newer" }, states: ["discarded", "waiting"] },
    { group: "waits", field: "body", older: "Older", base: "", newer: { body: "Newer" }, states: ["discarded", "waiting"] },
    { group: "waits", field: "state", older: { state: "closed" }, base: { state: "open", status: "todo" }, newer: { status: "in_progress" }, states: ["discarded", "waiting"] },
    { group: "waits", field: "milestone", older: "M2", base: "M1", newer: { milestone: "" }, from: { milestone: { node_id: "M1", number: 1, title: "v1" } }, states: ["discarded", "waiting"] },
    { group: "is refused", field: "labels", older: ["area/tests", "theme/docs-drift"], base: ["area/tests"], newer: { labels: ["theme/docs-drift"] }, states: ["waiting", "refused"] },
    { group: "is refused", field: "assignees", older: ["ann", "bob"], base: ["ann"], newer: { assignees: ["cy"] }, states: ["waiting", "refused"] },
    { group: "is refused", field: "type", older: "Bug", base: "Task", newer: { type: "Feature" }, from: { type: { name: "Task" } }, states: ["waiting", "refused"] },
  ];
  test.each(LEFT_OUT)("$field, where GitHub's answer leaves it out, $group, and the next sync asks before it sends one", async ({ field, older, base, newer, from = {}, states }) => {
    const remote = await ready();
    withStore((store) => {
      if (field === "type") store.mirror.updateMirrored(SYNCER, "issue", issueId(), { type: "Task" });
      if (field !== "milestone") return;
      const milestone_id = store.mirror.createMirrored(SYNCER, "milestone", { title: "v1", state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: "M1", remote_url: `https://${REMOTE}/milestone/1` });
      store.mirror.updateMirrored(SYNCER, "issue", issueId(), { milestone_id });
    });
    remote.change(from, remote.issue().updated_at);
    keep(field, older, base);
    remote.inTheWay.write = () => {
      remote.inTheWay.write = undefined;
      const { [field]: _leftOut, ...answer } = remote.issue();
      return ok(answer);
    };
    const said = await edit(remote.writer, newer).catch((error: Error) => error);
    expect(said instanceof Error).toBe(states[1] === "refused");
    expect(rowsOf(field)).toEqual(states);
    expect(guardOf(field)).toMatchObject({ sent: true });
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(rowsOf(field)).toEqual(states.map((state) => (state === "waiting" ? "conflict" : state)));
  });

  test("an answer that leaves a title out keeps the call's labels waiting too, though it names them", async () => {
    const remote = await ready();
    remote.inTheWay.write = () => {
      const { title: _leftOut, ...answer } = remote.issue();
      return ok(answer);
    };
    await edit(remote.writer, { title: "Newer", labels: ["theme/docs-drift"] });
    expect([rowsOf("title"), rowsOf("labels")]).toEqual([["waiting"], ["waiting"]]);
  });

  test("an answer that leaves the status out says nothing of it, so the edit waits, and the next sync finds it made", async () => {
    const remote = await ready();
    remote.change({ status: { name: "Todo" } }, later(0));
    await poll(remote);
    keep("state", { state: "open", status: "in_review" }, { state: "open", status: "todo" });
    remote.inTheWay.write = () => {
      const { status: _leftOut, ...answer } = remote.issue();
      return ok(answer);
    };
    expect(await edit(remote.writer, { status: "in_progress" })).toMatchObject({ changed: [], pending: [{ state: "waiting", why: expect.stringContaining("leaves out its status") }] });
    expect(rowsOf("state")).toEqual(["discarded", "waiting"]);
    expect(guardOf("state")).toMatchObject({ sent: true });
    remote.inTheWay.write = undefined;
    remote.change({ status: { name: "In progress" } }, later(60));
    await poll(remote);
    expect(rowsOf("state")).toEqual(["discarded", "applied"]);
  });

  test("a status is not written over one GitHub's answer leaves out, and a server that names no status takes a state as before", async () => {
    const remote = await ready();
    const { status: _none, ...unnamed } = remote.issue();
    await edit(remote.writer, { state: "closed" });
    expect(remote.sent).toEqual([{ state: "closed" }]);
    remote.change({ ...unnamed, state: "open", status: { name: "Todo" } }, later(0));
    await poll(remote);
    remote.inTheWay.read = () => ok(unnamed);
    expect(await edit(remote.writer, { status: "in_progress" })).toMatchObject({ changed: [], pending: [{ state: "waiting", why: expect.stringContaining("leaves out its status, so tmb cannot tell") }] });
    expect(remote.sent).toHaveLength(1);
    remote.inTheWay.read = undefined;
    await poll(remote);
    expect(remote.sent.slice(1)).toEqual([{ status: "In progress" }]);
    expect(held().status).toBe("in_progress");
  });

  test("a priority its write's answer leaves out waits, and the older change is over", async () => {
    const remote = await ready();
    remote.change({ issue_field_values: [priorityValue("High")] }, later(0));
    await poll(remote);
    keep("priority", "medium", "high");
    remote.inTheWay.write = () => ok([]);
    await edit(remote.writer, { priority: "low" });
    expect(rowsOf("priority")).toEqual(["discarded", "waiting"]);
    expect(guardOf("priority")).toMatchObject({ sent: true });
  });

  /** An edit of the assignees to bob that met someone adding cy to ann, and its token. */
  async function inConflict(): Promise<{ remote: GitHub; token: string }> {
    const remote = await ready();
    guard("assignees");
    remote.change({ assignees: names("login", ["ann", "cy"]) }, later(0), "AssignedEvent");
    const { conflicts } = await refusal(edit(remote.writer, { assignees: ["bob"] }));
    return { remote, token: conflicts[0].token };
  }

  test.each([{ how: "a part", part: { assignees: names("login", ["dan"]) }, answer: ["dan", "ghost"] }, { how: "a part GitHub held already", part: {}, answer: ["ann", "ghost"] }])("an answer to a conflict taken in $how leaves no conflict with the value and token from before it", async ({ part, answer }) => {
    const { remote, token } = await inConflict();
    takes(remote, part);
    expect((await refusal(edit(remote.writer, { assignees: answer, replace_remote: { assignees: token } }))).message).toContain(REPLACED_IT);
    expect(rowsOf("assignees")).toEqual(["discarded", "applied_in_part"]);
    await poll(remote);
    expect(remote.sent).toEqual([]);
  });

  test("an answer a sync sends, taken in part, waits for the Human without the value and token from before it", async () => {
    const { remote, token } = await inConflict();
    await edit(down, { assignees: ["dan", "ghost"], replace_remote: { assignees: token } });
    takes(remote, { assignees: names("login", ["dan"]) });
    await poll(remote);
    expect(only()).toMatchObject({ state: "conflict", why: expect.stringContaining("holds dan"), theirs: null });
  });

  test.each(["is refused for good", "lands"])("an edit that ended out of reach while a newer one was on its way: it waits beneath that one, which %s", async (end) => {
    const remote = await ready();
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const older = edit(async (...asked) => (await first.promise, down(...asked)), { title: "First" });
    const newer = edit(async (...asked) => (await second.promise, remote.writer(...asked)), { title: "Second" }).catch((error: Error) => error);
    first.resolve();
    expect((await older).pending).toMatchObject([{ value: "First", state: "waiting", why: expect.stringContaining("a newer change of yours to it is on its way") }]);
    if (end !== "lands") remote.inTheWay.write = () => ((remote.inTheWay.write = undefined), status(422));
    second.resolve();
    await newer;
    expect(rowsOf("title")).toEqual(end === "lands" ? ["discarded", "applied"] : ["waiting", "refused"]);
    await poll(remote);
    expect(remote.issue().title).toBe(end === "lands" ? "Second" : "First");
  });

  test.each(["a call", "a sync"])("a send of %s that GitHub takes in part after a newer edit began to wait says so, and the newer one still waits", async (by) => {
    const remote = await ready();
    if (by === "a sync") await edit(down, { assignees: ["cy", "ghost"] });
    remote.inTheWay.write = async () => {
      remote.inTheWay.write = undefined;
      await edit(down, { assignees: ["dan"] });
      remote.change({ assignees: names("login", ["cy"]) }, later(0));
      return ok(remote.issue());
    };
    if (by === "a sync") await poll(remote);
    else await refusal(edit(remote.writer, { assignees: ["cy", "ghost"] }));
    expect(rowsOf("assignees")).toEqual(["applied_in_part", "waiting"]);
  });

  test("a send that lands after a newer edit began to wait is applied, a sync's too", async () => {
    const remote = await ready();
    const waitBeside = (title: string) => {
      remote.inTheWay.writing = async () => {
        remote.inTheWay.writing = undefined;
        await edit(down, { title });
      };
    };
    waitBeside("Newer");
    expect((await edit(remote.writer, { title: "First" })).changed).toEqual(["title"]);
    expect(rowsOf("title")).toEqual(["applied", "waiting"]);
    waitBeside("Newest");
    await poll(remote);
    expect(rowsOf("title")).toEqual(["applied", "applied", "waiting"]);
  });
});

describe("a close that waits while tmb itself moves the issue's status", () => {
  const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
  const move = async (remote: GitHub, to: "in_progress" | "in_review") => {
    const opened = openedStore();
    await moveIssues(opened, LIFECYCLE, [issueId()], to, remote.writer);
  };
  async function waiting(): Promise<GitHub> {
    const remote = await synced();
    remote.change({ status: { name: "Todo" } }, "2026-11-27T00:00:00Z");
    await poll(remote);
    await edit(down, { status: "done" });
    return remote;
  }

  test("is sent by the next sync, also when something else of the issue changed that no sync read", async () => {
    const remote = await waiting();
    remote.change({ labels: [] }, later(30), "UnlabeledEvent");
    setSystemTime(new Date(Date.now() + 60_000));
    await move(remote, "in_progress");
    await move(remote, "in_review");
    expect(only()).toMatchObject({ state: "waiting", base: { state: "open", status: "in_review" } });
    await poll(remote);
    expect(remote.issue()).toMatchObject({ state: "closed", status: { name: "Done" } });
    expect(only().state).toBe("applied");
  });

  test("answered already to replace somebody's value, it replaces the one tmb set over that", async () => {
    const remote = await waiting();
    remote.change({ status: { name: "Backlog" } }, "2026-11-28T00:00:00Z");
    const { conflicts } = await refusal(edit(remote.writer, { status: "done" }));
    await edit(down, { status: "done", replace_remote: { state: conflicts[0].token } });
    setSystemTime(new Date(Date.now() + 60_000));
    await move(remote, "in_progress");
    await poll(remote);
    expect(remote.issue()).toMatchObject({ state: "closed" });
  });

  test("waits for the Human after somebody's change, though tmb moved the status after it", async () => {
    const remote = await waiting();
    remote.change({ status: { name: "Backlog" } }, later(30));
    setSystemTime(new Date(Date.now() + 60_000));
    await move(remote, "in_progress");
    await poll(remote);
    expect(remote.issue()).toMatchObject({ state: "open", status: { name: "In progress" } });
    expect(only()).toMatchObject({ state: "conflict", base: { status: "todo" } });
  });

  test("a move that lands between a sync's read of the change and its write leaves it waiting for the next sync", async () => {
    const remote = await waiting();
    setSystemTime(new Date(Date.now() + 60_000));
    const beside: RemoteIssueWriter = async (...asked) => (await move(remote, "in_progress"), remote.writer(...asked));
    await poll(remote, { issueWriterFor: () => beside });
    expect(only().state).toBe("waiting");
    await poll(remote);
    expect(only().state).toBe("applied");
  });
});

describe("an issue whose work is merged", () => {
  const TICKED = "## Required outcomes\n- [x] a";
  /** GitHub and a record that read it, with a body, and its one task's work on the base branch. */
  async function merged(body: string): Promise<GitHub> {
    const remote = await synced();
    remote.change({ body, issue_field_values: [priorityValue("High")] }, "2026-11-27T00:00:00Z");
    await poll(remote);
    withStore((store) => {
      const task = store.appendTask(HUMAN, { issueId: issueId(), title: "t", state: "in_progress", featureId: null });
      store.updateTask(HUMAN, task, { reviewMode: "truest" });
      store.updateTask(HUMAN, task, { state: "done", move: { cause: "merged", causeRef: null } });
    });
    return remote;
  }
  const OPEN = "## Required outcomes\n- [ ] a";
  /** GitHub's clock goes on between a call's two writes. */
  const goOn = (remote: GitHub) => (remote.inTheWay.write = () => void setSystemTime(new Date(Date.now() + 2_000)));

  test.each(["the call", "a sync"])("is closed by %s that sends the body that settles it and a priority", async (by) => {
    const remote = await merged(OPEN);
    if (by === "a sync") await edit(down, { body: TICKED, priority: "low" });
    goOn(remote);
    if (by === "a sync") await poll(remote);
    else await edit(remote.writer, { body: TICKED, priority: "low" });
    expect(remote.issue()).toMatchObject({ state: "closed", body: TICKED });
    expect(held()).toMatchObject({ state: "closed", priority: "low" });
  });

  test("is closed at once though GitHub refuses the priority beside the body", async () => {
    const remote = await merged(OPEN);
    remote.inTheWay.write = (fields) => ("issue_field_values" in fields ? status(422) : undefined);
    expect((await refusal(edit(remote.writer, { body: TICKED, priority: "low" }))).message).toContain("its priority was not changed");
    expect(remote.issue().state).toBe("closed");
  });

  test("is not closed at once where someone changed it between the two writes: the next sync reads that first", async () => {
    const remote = await merged(OPEN);
    remote.inTheWay.write = (fields) => {
      if (!("issue_field_values" in fields)) return undefined;
      remote.change({ title: "Theirs" }, later(5), "RenamedTitleEvent");
      setSystemTime(new Date(Date.now() + 10_000));
      return undefined;
    };
    await edit(remote.writer, { body: TICKED, priority: "low" });
    expect(remote.issue()).toMatchObject({ state: "open", title: "Theirs" });
    remote.inTheWay.write = undefined;
    await poll(remote);
    expect(held()).toMatchObject({ state: "closed", title: "Theirs" });
  });

  test("and which someone closed as not planned since the last read keeps that reason", async () => {
    const remote = await merged(TICKED);
    remote.change({ state: "closed", state_reason: "not_planned" }, "2026-11-27T00:00:00Z", "ClosedEvent");
    const store = openedStore();
    await closeIssuesIfDone(store, SYNCER, [issueId()], remote.writer);
    expect(remote.sent).toEqual([]);
    expect(held().state).toBe("open");
    await poll(remote);
    expect(withStore((each) => each.mirror.rowOf("issue", issueId()))).toMatchObject({ state: "closed", state_reason: "not_planned" });
  });
});

describe("a value set back while its change is on its way", () => {
  test("that had answered a conflict no sync had read: the value set last is sent over tmb's own write", async () => {
    const remote = await synced();
    remote.change({ title: "Theirs" }, secondsAfter(new Date().toISOString(), -60), "RenamedTitleEvent");
    const { conflicts } = await edit(remote.writer, { title: "New" }).then(() => ({ conflicts: [] }), (error) => error as { conflicts: { token: string }[] });
    remote.inTheWay.writing = async () => {
      remote.inTheWay.writing = undefined;
      expect(await edit(remote.writer, { title: "Old" })).toMatchObject({ pending: [{ state: "waiting" }] });
    };
    await edit(remote.writer, { title: "New", replace_remote: { title: conflicts[0]!.token } });
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }, { title: "Old" }]);
    expect(held().title).toBe("Old");
  });

  test.each([["at once", undefined], ["after a third value, which waits", { title: "Third" }]] as const)("%s, with a sync before that write lands: the sync takes nothing GitHub holds then for its end", async (_how, between) => {
    const remote = await synced();
    remote.inTheWay.write = async () => {
      remote.inTheWay.write = undefined;
      if (between !== undefined) await edit(remote.writer, between);
      expect(await edit(remote.writer, { title: "Old" })).toMatchObject({ pending: [{ state: "waiting" }] });
      await poll(remote);
      return undefined;
    };
    await edit(remote.writer, { title: "New" });
    await poll(remote);
    expect(remote.sent).toEqual([{ title: "New" }, { title: "Old" }]);
    expect(held().title).toBe("Old");
  });

  test.each([
    ["title", { title: "New" }, { title: "Old" }],
    ["body", { body: "New" }, { body: "" }],
    ["labels", { labels: ["area/tests"] }, { labels: ["a"] }],
    ["priority", { priority: "low" }, { priority: "high" }],
  ] as const)("of the %s ends with the value set last", async (field, first, second) => {
    const remote = await synced();
    remote.change({ issue_field_values: [priorityValue("High")] }, "2026-11-27T00:00:00Z");
    await poll(remote);
    remote.inTheWay.writing = async () => {
      remote.inTheWay.writing = undefined;
      expect(await edit(remote.writer, second)).toMatchObject({ changed: [], pending: [{ field, state: "waiting" }] });
      // A sync meanwhile sends nothing: what GitHub holds now is not how that write ends.
      await poll(remote);
      expect(remote.sent).toHaveLength(1);
    };
    await edit(remote.writer, first);
    await poll(remote);
    expect(remote.sent).toHaveLength(2);
    expect(held()).toMatchObject(second);
    expect(withStore((store) => store.pendingChanges.live(issueId()))).toEqual([]);
  });
});

test("a list of GitHub's that never ends for one issue holds back no other issue's change", async () => {
  const remote = await synced();
  const store = openedStore();
  const second = store.mirror.createMirrored(SYNCER, "issue", { title: "Old", body: "", state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: "I2", remote_url: `https://${REMOTE}/issues/2`, remote_updated_at: READ });
  keep("milestone", "M9", null);
  store.pendingChanges.keep(HUMAN, { issueId: second, field: "title", value: "New", base: "Old", baseUpdatedAt: READ, askedAt: new Date().toISOString(), state: "waiting", why: null, theirs: null });
  let pages = 0;
  const ask: Ask = async (request) => {
    if (!request.path.includes("milestones")) return ok({ ...remote.issue(), node_id: request.path.endsWith("/2") ? "I2" : "I1" });
    pages += 1;
    return { ...ok([]), headers: { link: `<https://api.github.com/repos/trustmybot/tmb/milestones?page=${pages + 1}>; rel="next"` } } as Answer;
  };
  const sent: string[] = [];
  await sendPendingChanges(store, REMOTE, (target, change, beforeSend) =>
    writeIssue({ target, edit: change, beforeSend, ask, send: async ({ path, fields }) => (sent.push(path), ok({ ...remote.issue(), node_id: "I2", ...fields })) }));
  expect(pages).toBe(100);
  expect(sent).toEqual(["repos/trustmybot/tmb/issues/2"]);
  expect(store.pendingChanges.list(second)).toMatchObject([{ state: "applied" }]);
  expect(only()).toMatchObject({ state: "waiting", why: expect.stringContaining("could not be read to its end") });
});

describe("both sides' changes to a list or a body", () => {
  const [ADDED, ADDED_LATER] = ["area/tests", "theme/docs-drift"];
  const logins = (...list: string[]) => list.map((login) => ({ login }));
  const CHECKLIST = "Intro\n\n- [ ] one\n- [ ] two\n\nEnd";
  const MINE = CHECKLIST.replace("[ ] one", "[x] one");
  const THEIRS = CHECKLIST.replace("[ ] two", "[x] two").replace("End", "Their end");
  const BOTH = THEIRS.replace("[ ] one", "[x] one");
  /** GitHub and a record that hold the labels a and theme/tech-debt, the assignees ann and bo, and a checklist. */
  async function ready(): Promise<GitHub> {
    const remote = await synced();
    remote.change({ body: CHECKLIST, labels: names("a", "theme/tech-debt"), assignees: logins("ann", "bo") }, "2026-11-27T00:00:00Z");
    await poll(remote);
    return remote;
  }
  const guarded = () => withStore((store) => store.pendingChanges.live(issueId()));

  const MERGES = [
    { how: "a label added on each side", mine: { labels: ["a", "theme/tech-debt", ADDED] }, theirs: { labels: names("a", "theme/tech-debt", "x") }, both: { labels: ["a", "theme/tech-debt", "x", ADDED] } },
    { how: "a label taken off here and one added on GitHub", mine: { labels: ["a"] }, theirs: { labels: names("a", "theme/tech-debt", "x") }, both: { labels: ["a", "x"] } },
    { how: "an assignee added here and one taken off on GitHub", mine: { assignees: ["ann", "bo", "cy"] }, theirs: { assignees: logins("bo") }, both: { assignees: ["bo", "cy"] } },
    { how: "two neighbouring items ticked, one on each side", mine: { body: MINE }, theirs: { body: THEIRS }, both: { body: BOTH } },
  ];

  test.each(MERGES)("$how all stand in an edit made at once, and nobody is asked", async ({ mine, theirs, both }) => {
    const remote = await ready();
    remote.change(theirs, later(0));
    const answer = await edit(remote.writer, mine);
    expect(remote.sent).toEqual([both]);
    expect(held()).toMatchObject(both);
    expect(answer.issue).toMatchObject(both);
    expect(guarded()).toEqual([]);
  });

  test.each(MERGES)("$how all stand in an edit made offline before GitHub's change, which the next sync sends", async ({ mine, theirs, both }) => {
    const remote = await ready();
    await edit(down, mine);
    remote.change(theirs, later(60));
    await poll(remote);
    expect(remote.sent).toEqual([both]);
    expect(held()).toMatchObject(both);
    expect(only()).toMatchObject({ value: Object.values(both)[0], state: "applied" });
    await poll(remote);
    expect(remote.sent).toHaveLength(1);
  });

  test("the history keeps the value as typed, and the change the one that was sent", async () => {
    const remote = await ready();
    await edit(down, { labels: ["a", ADDED] });
    remote.change({ labels: names("a", "theme/tech-debt", "x") }, later(60));
    await poll(remote);
    expect(only().value).toEqual(["a", "x", ADDED]);
    const events = withStore((store) => store.history(only().id));
    expect(events[0]!.data).toMatchObject({ value: JSON.stringify(["a", ADDED]) });
  });

  test.each<[string, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>]>([
    ["another label instead", { labels: ["a", "theme/tech-debt", ADDED] }, { labels: ["a", "theme/tech-debt", ADDED_LATER] }, { labels: ["a", "theme/tech-debt", "x", ADDED_LATER] }],
    ["the label off again", { labels: ["a", "theme/tech-debt", ADDED] }, { labels: ["a", "theme/tech-debt"] }, { labels: ["a", "theme/tech-debt", "x"] }],
    ["another assignee instead", { assignees: ["ann", "bo", "cy"] }, { assignees: ["ann", "bo", "di"] }, { assignees: ["ann", "bo", "x", "di"] }],
    ["the tick off again and another line changed", { body: MINE }, { body: CHECKLIST.replace("Intro", "My intro") }, { body: THEIRS.replace("Intro", "My intro") }],
  ])("%s, set while the first edit is on its way: what that edit merged in from GitHub stays", async (_how, first, second, last) => {
    const remote = await ready();
    const [field] = Object.keys(first) as ["labels" | "assignees" | "body"];
    remote.change({ labels: names("a", "theme/tech-debt", "x"), assignees: logins("ann", "bo", "x"), body: THEIRS }, later(0));
    remote.inTheWay.writing = async () => {
      remote.inTheWay.writing = undefined;
      expect(await edit(remote.writer, second).catch((error) => error)).toMatchObject({ pending: [{ field, state: "waiting" }] });
    };
    await edit(remote.writer, first);
    await poll(remote);
    expect(remote.sent).toHaveLength(2);
    expect(remote.sent[1]).toEqual(last);
    expect(held()).toMatchObject(last);
    expect(guarded()).toEqual([]);
  });

  test("one line changed differently is asked about once: what is shown, kept and sent by the answer is the one text, with GitHub's other edits", async () => {
    const remote = await ready();
    const theirs = THEIRS.replace("Intro", "Their intro");
    const merged = theirs.replace("Their intro", "My intro");
    remote.change({ body: theirs }, later(0));
    const { conflicts, pending } = await refusal(edit(remote.writer, { body: CHECKLIST.replace("Intro", "My intro") }));
    expect(conflicts).toEqual([{ field: "body", mine: merged, theirs, changedAt: expect.any(String), changedBy: null, token: expect.any(String) }]);
    expect(pending).toMatchObject([{ field: "body", value: merged, state: "conflict", theirs }]);
    expect(remote.sent).toEqual([]);
    await edit(remote.writer, { body: conflicts[0].mine, replace_remote: { body: conflicts[0].token } });
    expect(remote.sent).toEqual([{ body: merged }]);
  });

  test("a text that waits for the answer takes in GitHub's next edits of other lines, and its answer sends them", async () => {
    const remote = await ready();
    remote.change({ body: CHECKLIST.replace("Intro", "Their intro") }, later(0));
    await refusal(edit(remote.writer, { body: CHECKLIST.replace("Intro", "My intro") }));
    remote.change({ body: THEIRS.replace("Intro", "Their intro") }, later(5));
    await poll(remote);
    const merged = THEIRS.replace("Intro", "My intro");
    const [now] = await shown();
    expect(now).toMatchObject({ value: merged, state: "conflict", theirs: THEIRS.replace("Intro", "Their intro") });
    await edit(remote.writer, { body: now.value, replace_remote: { body: now.token } });
    expect(remote.sent).toEqual([{ body: merged }]);
  });

  test("an edit made offline, of a line GitHub changed later, waits for the answer with both texts", async () => {
    const remote = await ready();
    await edit(down, { body: CHECKLIST.replace("Intro", "My intro") });
    remote.change({ body: THEIRS.replace("Intro", "Their intro") }, later(60));
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ value: THEIRS.replace("Intro", "My intro"), state: "conflict", theirs: { value: THEIRS.replace("Intro", "Their intro") } });
  });

  test("a newer edit after a send whose answer never came is asked about, without what that send added and with what GitHub got since", async () => {
    const remote = await ready();
    remote.inTheWay.writing = dies;
    await edit(remote.writer, { labels: ["a", "theme/tech-debt", ADDED] });
    remote.inTheWay.writing = undefined;
    remote.change({ labels: names("a", "theme/tech-debt", ADDED, "x") }, later(5));
    const { conflicts } = await refusal(edit(remote.writer, { labels: ["a", "theme/tech-debt", ADDED_LATER] }));
    expect(conflicts).toMatchObject([{ mine: ["a", "theme/tech-debt", "x", ADDED_LATER], theirs: ["a", "theme/tech-debt", ADDED, "x"] }]);
    expect(remote.sent).toHaveLength(1);
  });

  test("a label of a lost send that the newest edit, made while an answer is being sent, lacks stays off, and what GitHub got since stays", async () => {
    const remote = await ready();
    remote.inTheWay.writing = dies;
    await edit(remote.writer, { labels: ["a", "theme/tech-debt", ADDED] });
    remote.inTheWay.writing = undefined;
    remote.change({ labels: names("a", "theme/tech-debt", ADDED, "x") }, later(5));
    const { conflicts } = await refusal(edit(remote.writer, { labels: ["a", "theme/tech-debt", ADDED_LATER] }));
    remote.inTheWay.writing = async () => {
      remote.inTheWay.writing = undefined;
      expect(await edit(remote.writer, { labels: ["a", "theme/tech-debt"] })).toMatchObject({ pending: [{ field: "labels", state: "waiting" }] });
    };
    await edit(remote.writer, { labels: conflicts[0].mine, replace_remote: { labels: conflicts[0].token } });
    await poll(remote);
    const end = { labels: ["a", "theme/tech-debt", "x"] };
    expect(remote.sent).toHaveLength(3);
    expect(remote.sent[2]).toEqual(end);
    expect(held()).toMatchObject(end);
    expect(guarded()).toEqual([]);
  });

  test.each<[string, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>]>([
    ["labels", { labels: names("a", "theme/tech-debt", "x", ADDED) }, { labels: ["a", "theme/tech-debt", ADDED_LATER] }, { labels: ["a", "theme/tech-debt", ADDED] }],
    ["body", { body: THEIRS.replace("Intro", "Their intro") }, { body: CHECKLIST.replace("Intro", "My intro") }, { body: CHECKLIST.replace("Intro", "Their intro") }],
  ])("an edit of the %s to what GitHub holds, with no token after a conflict was shown, is made with nothing asked or sent", async (field, theirs, first, second) => {
    const remote = await ready();
    if (field === "labels") guard(field);
    remote.change(theirs, later(0));
    await refusal(edit(remote.writer, first));
    await edit(remote.writer, second);
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe("applied");
  });

  describe.each([["at once"], ["out of reach"]])("made %s", (writes) => {
    test.each<[string, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>, unknown]>([
      ["labels", { labels: names("a", "theme/tech-debt", "x") }, { labels: names("a", "x", "y") }, { labels: ["a", "theme/tech-debt", ADDED] }, ["a", "x", "y", ADDED]],
      ["body", { body: CHECKLIST.replace("Intro", "Their intro") }, { body: THEIRS.replace("Intro", "Their intro") }, { body: CHECKLIST.replace("Intro", "My intro") }, THEIRS.replace("Intro", "My intro")],
    ])("an answer about the %s with the token shown before a sync keeps what GitHub got since, and is asked about with the new token", async (field, first, second, mine, merged) => {
      const remote = await ready();
      if (field === "labels") guard(field);
      remote.change(first, later(0));
      const { conflicts } = await refusal(edit(remote.writer, mine));
      remote.change(second, later(5));
      await poll(remote);
      const answer = { [field]: conflicts[0].mine, replace_remote: { [field]: conflicts[0].token } };
      if (writes === "at once") expect((await refusal(edit(remote.writer, answer))).conflicts).toMatchObject([{ mine: merged }]);
      else await edit(down, answer);
      const [now] = await shown();
      expect(now).toMatchObject({ field, value: merged, state: "conflict" });
      expect(now.token).not.toBe(conflicts[0].token);
      await edit(remote.writer, { [field]: now.value, replace_remote: { [field]: now.token } });
      expect(remote.sent).toEqual([{ [field]: merged }]);
    });
  });

  test("an answer with a token that was never shown is refused, and the change that waits stays as it was", async () => {
    const remote = await ready();
    remote.change({ body: THEIRS.replace("Intro", "Their intro") }, later(0));
    await refusal(edit(remote.writer, { body: CHECKLIST.replace("Intro", "My intro") }));
    const before = await shown();
    const { message } = await refusal(edit(remote.writer, { body: CHECKLIST.replace("Intro", "My other intro"), replace_remote: { body: "0000" } }));
    expect(message).toContain("the token given for its body stands for no value of GitHub's that you were shown");
    expect(await shown()).toEqual(before);
    expect(remote.sent).toEqual([]);
  });

  test("a value GitHub holds while an answer that replaces it is being sent is not made yet: it waits, and is set after it", async () => {
    const remote = await ready();
    guard("labels");
    remote.change({ labels: names("a", "theme/tech-debt", ADDED) }, later(0));
    const { conflicts } = await refusal(edit(remote.writer, { labels: ["a", ADDED_LATER] }));
    remote.inTheWay.write = async () => {
      remote.inTheWay.write = undefined;
      expect(await edit(remote.writer, { labels: ["a", "theme/tech-debt", ADDED] })).toMatchObject({ changed: [], pending: [{ state: "waiting" }] });
      return undefined;
    };
    await edit(remote.writer, { labels: conflicts[0].mine, replace_remote: { labels: conflicts[0].token } });
    await poll(remote);
    expect([...held().labels].sort()).toEqual(["a", ADDED, "theme/tech-debt"].sort());
  });

  test("lines of a lost send that somebody changed with others around them are asked about, with the user's newest text as they typed it", async () => {
    const remote = await ready();
    remote.inTheWay.writing = dies;
    await edit(remote.writer, { body: CHECKLIST.replace("- [ ] one\n", "") });
    remote.inTheWay.writing = undefined;
    const theirs = CHECKLIST.replace("- [ ] one\n- [ ] two", "- [ ] two of theirs\n- [ ] three").replace("End", "Their end");
    remote.change({ body: theirs }, later(5));
    const { conflicts } = await refusal(edit(remote.writer, { body: CHECKLIST.replace("Intro", "My intro") }));
    expect(conflicts).toMatchObject([{ mine: CHECKLIST.replace("Intro", "My intro"), theirs }]);
  });

  describe.each<[string, string]>([
    ["line added", CHECKLIST.replace("- [ ] one\n", "- [ ] one\n- [ ] one and a half\n")],
    ["line taken off", CHECKLIST.replace("- [ ] two\n", "")],
  ])("a %s by a lost send, beside a neighbour somebody changed", (_part, first) => {
    const theirs = CHECKLIST.replace("[ ] one", "[x] one").replace("End", "Their end");
    const further = (body: string) => body.replace("Intro", "Intro\nMore");
    describe.each([["never landed", false], ["landed, and somebody undid it", true]])("that %s", (_fate, hasLanded) => {
      test.each<[string, string, string]>([
        ["made again at once", "at once", first],
        ["made again offline, then synced", "offline", first],
        ["made again at once with a further line", "at once", further(first)],
        ["made again offline with a further line, then synced", "offline", further(first)],
        ["replaced at once by a further line alone", "at once", further(CHECKLIST)],
      ])("and %s asks the user, with their newest text as they typed it", async (_how, when, mine) => {
        const remote = await ready();
        if (hasLanded) remote.inTheWay.writing = dies;
        else remote.inTheWay.write = () => offline;
        await edit(remote.writer, { body: first });
        remote.inTheWay.writing = remote.inTheWay.write = undefined;
        remote.change({ body: theirs }, later(5));
        const sent = remote.sent.length;
        if (when === "at once") expect((await refusal(edit(remote.writer, { body: mine }))).conflicts).toMatchObject([{ mine, theirs }]);
        else await edit(down, { body: mine });
        await poll(remote);
        await poll(remote);
        expect(only()).toMatchObject({ value: mine, state: "conflict", theirs: { value: theirs } });
        expect(remote.sent).toHaveLength(sent);
        const [{ token }] = await shown();
        await edit(remote.writer, { body: mine, replace_remote: { body: token } });
        expect(remote.issue().body).toBe(mine);
      });

      test.each([["GitHub's neighbour changed", theirs], ["GitHub holding that text", CHECKLIST]])("and taken back while it was being sent, with %s, is asked about unless GitHub holds it as asked", async (_what, now) => {
        const remote = await ready();
        const takeBack = async () => {
          remote.inTheWay.write = remote.inTheWay.writing = undefined;
          expect(await edit(remote.writer, { body: CHECKLIST })).toMatchObject({ pending: [{ state: "waiting" }] });
        };
        if (hasLanded) remote.inTheWay.writing = async () => (await takeBack(), dies());
        else remote.inTheWay.write = async () => (await takeBack(), offline);
        expect((await refusal(edit(remote.writer, { body: first }))).message).toContain("another change of yours to it was made while this one was on its way");
        if (remote.issue().body !== now) remote.change({ body: now }, later(5));
        const sent = remote.sent.length;
        await poll(remote);
        await poll(remote);
        expect(remote.sent).toHaveLength(sent);
        expect(remote.issue().body).toBe(now);
        const taken = changes().at(-1)!;
        if (now === CHECKLIST) expect(taken).toMatchObject({ value: CHECKLIST, state: "applied" });
        else expect(taken).toMatchObject({ value: CHECKLIST, state: "conflict", theirs: { value: theirs } });
      });
    });
  });

  const text = (letters: string): string => letters.replaceAll(",", "\n");
  const EIGHT = text("a,b,c,d,e,f,g,h");
  /** The body, the first edit, which lands, and what somebody then makes of it. */
  const LANDED: [string, string, string, string][] = [
    ["reworded that same line", EIGHT, EIGHT.replace("c", "MINE"), EIGHT.replace("c", "theirs")],
    ["deleted the line above it and inserted one below", EIGHT, EIGHT.replace("c", "MINE"), text("a,MINE,theirs,d,e,f,g,h")],
    ["inserted an item above it and deleted the one below", "- [ ] one\n- [ ] two\nend", "- [ ] one, mine\n- [ ] two\nend", "- [ ] new\n- [ ] one, mine\nend"],
  ];

  test.each(LANDED)("a line reworded by a lost send and set back meanwhile, where somebody %s, is asked about", async (_how, before, first, theirs) => {
    const remote = await ready();
    remote.change({ body: before }, later(-60));
    await poll(remote);
    remote.inTheWay.writing = async () => {
      remote.inTheWay.writing = undefined;
      expect(await edit(remote.writer, { body: before })).toMatchObject({ pending: [{ state: "waiting" }] });
      dies();
    };
    await refusal(edit(remote.writer, { body: first }));
    remote.change({ body: theirs }, later(5));
    await poll(remote);
    await poll(remote);
    expect(remote.issue().body).toBe(theirs);
    expect(changes().at(-1)).toMatchObject({ value: before, state: "conflict", theirs: { value: theirs } });
  });

  test("an edit made while an answer is being sent, over a lost send whose neighbours somebody changed, is asked about with none of that send's text", async () => {
    const remote = await ready();
    remote.change({ body: EIGHT }, later(-60));
    await poll(remote);
    remote.inTheWay.writing = dies;
    await edit(remote.writer, { body: EIGHT.replace("c", "MINE") });
    remote.inTheWay.writing = undefined;
    remote.change({ body: text("a,MINE,theirs,d,e,f,g,h") }, later(5));
    const { conflicts } = await refusal(edit(remote.writer, { body: EIGHT.replace("c", "MINE").replace("h", "answer") }));
    const newest = EIGHT.replace("g", "V");
    remote.inTheWay.write = async () => {
      remote.inTheWay.write = undefined;
      expect(await edit(remote.writer, { body: newest })).toMatchObject({ pending: [{ state: "waiting" }] });
      return undefined;
    };
    await edit(remote.writer, { body: conflicts[0].mine, replace_remote: { body: conflicts[0].token } });
    const answered = remote.issue().body;
    await poll(remote);
    await poll(remote);
    expect(remote.issue().body).toBe(answered);
    expect(changes().at(-1)).toMatchObject({ value: newest, state: "conflict", theirs: { value: answered } });
  });

  const paragraphs = (...all: string[]): string => all.join("\n\n");
  const TASKS = "- [ ] one\n- [ ] two";
  const NOTED = paragraphs("Intro", "Old note", "Steps", "More", "End");
  const SECTIONS = paragraphs("## Tasks", "- [ ] one", "## Notes", "- [ ] two", "## Later", "End");

  /** The body, the user's delete of a paragraph, whose send gets no answer, whether it landed, and what GitHub holds after somebody else's edit. */
  const DELETED: [string, string, string, boolean, string][] = [
    ["adds an item above it", paragraphs("Tasks", TASKS, "Old note", "End"), paragraphs("Tasks", TASKS, "End"), false, paragraphs("Tasks", `${TASKS}\n- [ ] three`, "Old note", "End")],
    ["deletes the paragraph above it", NOTED, NOTED.replace("Old note\n\n", ""), false, NOTED.replace("Intro\n\n", "")],
    ["deletes the section above it", SECTIONS, paragraphs("## Tasks", "- [ ] one", "## Later", "End"), false, paragraphs("## Notes", "- [ ] two", "## Later", "End")],
    ["puts it back without the one above", NOTED, NOTED.replace("Old note\n\n", ""), true, NOTED.replace("Intro\n\n", "")],
  ];

  describe.each(DELETED)("a paragraph deleted by a lost send, where somebody %s", (_how, before, deleted, hasLanded, theirs) => {
    test.each([["at once"], ["offline, then synced"]])("and deleted again %s, is asked about with nothing sent, and gone once the user keeps theirs", async (when) => {
      const remote = await ready();
      remote.change({ body: before }, later(-60));
      await poll(remote);
      if (hasLanded) remote.inTheWay.writing = dies;
      else remote.inTheWay.write = () => offline;
      await edit(remote.writer, { body: deleted });
      remote.inTheWay.writing = remote.inTheWay.write = undefined;
      remote.change({ body: theirs }, later(5));
      const sent = remote.sent.length;
      if (when === "at once") expect((await refusal(edit(remote.writer, { body: deleted }))).conflicts).toMatchObject([{ mine: deleted, theirs }]);
      else await edit(down, { body: deleted });
      await poll(remote);
      await poll(remote);
      expect(only()).toMatchObject({ value: deleted, state: "conflict", theirs: { value: theirs } });
      expect(remote.sent).toHaveLength(sent);
      await edit(remote.writer, { body: deleted, replace_remote: { body: (await shown())[0].token } });
      expect(remote.issue().body).toBe(deleted);
    });
  });

  test.each([
    ["set back", NOTED],
    ["set back with another edit", NOTED.replace("More", "More of mine")],
  ])("a paragraph deleted by a lost send and %s while the answer about it is being sent is asked about, with no line twice", async (_how, newest) => {
    const remote = await ready();
    remote.change({ body: NOTED }, later(-60));
    await poll(remote);
    const deleted = NOTED.replace("Old note\n\n", "");
    remote.inTheWay.write = () => offline;
    await edit(remote.writer, { body: deleted });
    remote.inTheWay.write = undefined;
    remote.change({ body: NOTED.replace("Intro\n\n", "") }, later(5));
    const { conflicts } = await refusal(edit(remote.writer, { body: deleted.replace("End", "End, mine") }));
    remote.inTheWay.write = async () => {
      remote.inTheWay.write = undefined;
      expect(await edit(remote.writer, { body: newest })).toMatchObject({ pending: [{ state: "waiting" }] });
      return undefined;
    };
    await edit(remote.writer, { body: conflicts[0].mine, replace_remote: { body: conflicts[0].token } });
    const answered = remote.issue().body;
    await poll(remote);
    await poll(remote);
    expect(remote.sent).toEqual([{ body: answered }]);
    expect(changes().at(-1)).toMatchObject({ value: newest, state: "conflict", theirs: { value: answered } });
  });

  describe.each([
    ["landed", true],
    ["never landed", false],
  ])("over a lost delete of a paragraph that %s, with nothing else changed on GitHub,", (_fate, hasLanded) => {
    const deleted = NOTED.replace("Old note\n\n", "");
    const lost = async () => {
      const remote = await ready();
      remote.change({ body: NOTED }, later(-60));
      await poll(remote);
      return remote;
    };

    test.each([
      ["the same delete", deleted],
      ["the delete with a further edit", deleted.replace("Intro", "My intro")],
      ["an edit without the delete", NOTED.replace("Intro", "My intro")],
    ])("%s made next is what the user asked for, and is made with one answer at most", async (_what, second) => {
      const remote = await lost();
      if (hasLanded) remote.inTheWay.writing = dies;
      else remote.inTheWay.write = () => offline;
      await edit(remote.writer, { body: deleted });
      remote.inTheWay.writing = remote.inTheWay.write = undefined;
      const isHeld = remote.issue().body === second;
      if (isHeld) await edit(remote.writer, { body: second });
      else {
        const { conflicts } = await refusal(edit(remote.writer, { body: second }));
        expect(conflicts).toMatchObject([{ mine: second }]);
        await edit(remote.writer, { body: second, replace_remote: { body: conflicts[0].token } });
      }
      expect(remote.issue().body).toBe(second);
      expect(changes().at(-1)).toMatchObject({ value: second, state: "applied" });
    });

    test("an edit made while an answer is being sent is sent with nothing asked", async () => {
      const remote = await lost();
      if (hasLanded) remote.inTheWay.writing = dies;
      else remote.inTheWay.write = () => offline;
      await edit(remote.writer, { body: deleted });
      remote.inTheWay.writing = remote.inTheWay.write = undefined;
      const { conflicts } = await refusal(edit(remote.writer, { body: deleted.replace("End", "End, mine") }));
      const newest = NOTED.replace("More", "More of mine");
      remote.inTheWay.write = async () => {
        remote.inTheWay.write = undefined;
        await edit(remote.writer, { body: newest });
        return undefined;
      };
      await edit(remote.writer, { body: conflicts[0].mine, replace_remote: { body: conflicts[0].token } });
      await poll(remote);
      expect(remote.issue().body).toBe(newest);
      expect(changes().at(-1)).toMatchObject({ value: newest, state: "applied" });
    });
  });

  test("an answer that keeps a label only GitHub had, and which is outside the project's list, is sent", async () => {
    const remote = await ready();
    guard("labels");
    remote.change({ labels: names("a", "theme/tech-debt", "x") }, later(0));
    const { conflicts } = await refusal(edit(remote.writer, { labels: ["a", "theme/tech-debt", ADDED] }));
    await edit(remote.writer, { labels: conflicts[0].mine, replace_remote: { labels: conflicts[0].token } });
    expect(remote.sent).toEqual([{ labels: ["a", "theme/tech-debt", "x", ADDED] }]);
  });

  test("the same change on both sides is made with nothing sent", async () => {
    const remote = await ready();
    remote.change({ labels: names("a", "theme/tech-debt", ADDED), body: MINE }, later(0));
    await edit(remote.writer, { labels: ["a", "theme/tech-debt", ADDED], body: MINE });
    expect(remote.sent).toEqual([]);
    expect(changes().map(({ state }) => state)).toEqual(["applied", "applied"]);
  });

  test("a body git cannot merge is asked about whole, and nothing is lost", async () => {
    const remote = await ready();
    remote.change({ body: THEIRS }, later(0));
    const path = process.env.PATH;
    process.env.PATH = "/nonexistent";
    try {
      const { conflicts } = await refusal(edit(remote.writer, { body: MINE }));
      expect(conflicts).toMatchObject([{ field: "body", mine: MINE, theirs: THEIRS }]);
    } finally {
      process.env.PATH = path;
    }
    expect(remote.sent).toEqual([]);
    expect(only()).toMatchObject({ value: MINE, base: CHECKLIST, state: "conflict" });
  });

  test.each([
    ["title", { title: "Agreed" }, { title: "Agreed" }],
    ["state", { status: "done" }, { state: "closed", status: { name: "Done" } }],
    ["priority", { priority: "low" }, { issue_field_values: [priorityValue("Low")] }],
    ["type", { type: "Bug" }, { type: { name: "Bug" } }],
  ])("a %s set to the same value on both sides is made with nothing asked or sent", async (_field, mine, theirs) => {
    const remote = await ready();
    await edit(down, mine);
    remote.change(theirs, later(60));
    await poll(remote);
    expect(remote.sent).toEqual([]);
    expect(only().state).toBe("applied");
  });
});

describe("an edit typed over an older value, which it names as its base", () => {
  const OPENED = "Intro\n\nMiddle\n\nEnd";
  const NEWER = OPENED.replace("End", "Their end");
  const logins = (...list: string[]) => list.map((login) => ({ login }));
  /** The user opened the issue at one value, and the record read a newer one since. */
  async function opened(newer: Record<string, unknown>): Promise<GitHub> {
    const remote = await synced();
    remote.change({ body: OPENED, assignees: logins("ann") }, "2026-11-27T00:00:00Z");
    await poll(remote);
    remote.change(newer, later(0));
    await poll(remote);
    return remote;
  }
  const EDITS = [
    { field: "body", newer: { body: NEWER }, base: OPENED, mine: OPENED.replace("Intro", "My intro"), both: NEWER.replace("Intro", "My intro") },
    { field: "labels", newer: { labels: names("a", "x") }, base: ["a"], mine: ["a", "area/tests"], both: ["a", "x", "area/tests"] },
    { field: "assignees", newer: { assignees: logins("ann", "bo") }, base: ["ann"], mine: ["cy"], both: ["bo", "cy"] },
  ];

  test.each(EDITS)("$field: sent at once, it holds the newer change and the user's, and so does the answer", async ({ field, newer, base, mine, both }) => {
    const remote = await opened(newer);
    const answer = await edit(remote.writer, { [field]: mine, base: { [field]: base } });
    expect(remote.sent).toEqual([{ [field]: both }]);
    expect(answer).toMatchObject({ changed: [field], issue: { [field]: both } });
    expect(held()).toMatchObject({ [field]: both });
  });

  test.each(EDITS)("$field: kept offline, the next sync sends it with the newer change", async ({ field, newer, base, mine, both }) => {
    const remote = await opened(newer);
    expect((await edit(down, { [field]: mine, base: { [field]: base } })).pending).toMatchObject([{ field, value: both, state: "waiting" }]);
    await poll(remote);
    expect(remote.sent).toEqual([{ [field]: both }]);
    expect(only()).toMatchObject({ state: "applied" });
  });

  test.each(EDITS)("$field: with nothing of the user's own in it, nothing is sent", async ({ field, newer, base }) => {
    const remote = await opened(newer);
    expect((await edit(remote.writer, { [field]: base, base: { [field]: base } })).changed).toEqual([]);
    expect(remote.sent).toEqual([]);
    expect(changes()).toEqual([]);
  });

  test("a base that is the record's value is as none: the list is replaced", async () => {
    const remote = await opened({ labels: names("a", "x") });
    await edit(remote.writer, { labels: ["a"], base: { labels: ["x", "A"] } });
    expect(remote.sent).toEqual([{ labels: ["a"] }]);
  });

  const MINE = OPENED.replace("Intro", "My intro");
  const THEIRS = NEWER.replace("Intro", "Their intro");
  const MERGED = NEWER.replace("Intro", "My intro");

  test("the same line changed on both sides is asked about, with nothing sent, and the token answers it", async () => {
    const remote = await opened({ body: THEIRS });
    const { conflicts, pending } = await refusal(edit(remote.writer, { body: MINE, base: { body: OPENED } }));
    expect(conflicts).toEqual([{ field: "body", mine: MERGED, theirs: THEIRS, changedAt: expect.any(String), changedBy: null, token: expect.any(String) }]);
    expect(pending).toMatchObject([{ field: "body", value: MERGED, state: "conflict", theirs: THEIRS }]);
    expect(remote.sent).toEqual([]);
    expect(held().body).toBe(THEIRS);
    await edit(remote.writer, { body: conflicts[0].mine, replace_remote: { body: conflicts[0].token } });
    expect(remote.sent).toEqual([{ body: MERGED }]);
  });

  test("the same line changed on both sides is kept offline over the base given, and the next sync asks", async () => {
    const remote = await opened({ body: THEIRS });
    expect((await edit(down, { body: MINE, base: { body: OPENED } })).pending).toMatchObject([{ value: MINE, base: OPENED, state: "waiting" }]);
    await poll(remote);
    expect(remote.sent).toEqual([]);
    const [now] = await shown();
    expect(now).toMatchObject({ value: MERGED, state: "conflict", theirs: THEIRS });
    await edit(remote.writer, { body: now.value, replace_remote: { body: now.token } });
    expect(remote.sent).toEqual([{ body: MERGED }]);
  });

  test("a body git cannot merge is asked about", async () => {
    const remote = await opened({ body: NEWER });
    const path = process.env.PATH;
    process.env.PATH = "/nonexistent";
    try {
      expect((await refusal(edit(remote.writer, { body: MINE, base: { body: OPENED } }))).conflicts).toMatchObject([{ mine: MINE, theirs: NEWER }]);
    } finally {
      process.env.PATH = path;
    }
    expect(remote.sent).toEqual([]);
  });

  test.each([
    ["labels", ["a", "area/tests"], ["a", "area/tests", "theme/docs-drift"]],
    ["body", MINE, MINE.replace("Middle", "My middle")],
  ])("%s: made over the user's own change that still waits, it holds that change too", async (field, first, second) => {
    const remote = await opened({});
    await edit(down, { [field]: first });
    await edit(remote.writer, { [field]: second, base: { [field]: first } });
    expect(remote.sent).toEqual([{ [field]: second }]);
  });

  test("made over the user's own kept answer, what GitHub holds and the record has not read is no change of theirs", async () => {
    const remote = await opened({});
    remote.change({ body: OPENED.replace("Intro", "Their intro") }, later(0));
    const { conflicts } = await refusal(edit(remote.writer, { body: MINE }));
    const second = MINE.replace("End", "My end");
    await refusal(edit(remote.writer, { body: second, base: { body: conflicts[0].mine } }));
    const [now] = await shown();
    expect(now).toMatchObject({ value: second, state: "conflict" });
    expect(remote.sent).toEqual([]);
  });

  describe("where the base is the user's own change, which tmb merged with somebody else's", () => {
    const paragraphs = (...texts: string[]) => texts.join("\n\n");
    const OWN = [
      {
        field: "assignees",
        opened: ["ann"],
        theirs: { assignees: logins("ann", "bo") },
        steps: [["ann", "me1"], ["ann", "me1", "me2"], ["ann", "me1", "me2", "me3"]],
        ends: [["ann", "bo", "me1"], ["ann", "bo", "me1", "me2"], ["ann", "bo", "me1", "me2", "me3"]],
        without: ["ann", "bo", "me2"],
      },
      {
        field: "body",
        opened: OPENED,
        theirs: { body: NEWER },
        steps: [paragraphs("My intro", "Middle", "End"), paragraphs("My intro", "My middle", "End"), paragraphs("Mine first", "My intro", "My middle", "End")],
        ends: [paragraphs("My intro", "Middle", "Their end"), paragraphs("My intro", "My middle", "Their end"), paragraphs("Mine first", "My intro", "My middle", "Their end")],
        without: paragraphs("Intro", "My middle", "Their end"),
      },
    ];
    const holds = (remote: GitHub, field: string) => (field === "body" ? remote.issue().body : remote.issue().assignees.map(({ login }: { login: string }) => login));
    const step = (writer: RemoteIssueWriter, field: string, mine: unknown, base: unknown) => edit(writer, { [field]: mine, base: { [field]: base } });
    /** Runs `work` once, while the first write is on its way: before it lands, or before its answer comes. */
    const during = (remote: GitHub, when: "write" | "writing", work: () => Promise<unknown>): void => {
      remote.inTheWay[when] = async () => {
        remote.inTheWay[when] = undefined;
        setSystemTime(new Date(later(1)));
        await work();
        return undefined;
      };
    };
    const syncTwice = async (remote: GitHub) => {
      for (const seconds of [300, 600]) {
        setSystemTime(new Date(later(seconds)));
        await poll(remote);
      }
    };

    const SENDS = OWN.flatMap((each) => (["write", "writing"] as const).flatMap((when) => ([true, false] as const).map((isOnline) => ({ ...each, when, isOnline }))));
    test.each(SENDS)("$field: an edit made while the first is sent ($when, online $isOnline) keeps the first and theirs", async ({ field, opened: first, theirs, steps, ends, when, isOnline }) => {
      const remote = await opened({});
      setSystemTime(new Date(later(60)));
      remote.change(theirs, later(0));
      during(remote, when, () => step(isOnline ? remote.writer : down, field, steps[1], steps[0]));
      await step(remote.writer, field, steps[0], first);
      await syncTwice(remote);
      expect(holds(remote, field)).toEqual(ends[1]);
      expect(await shown()).toBeUndefined();
    });

    test.each(OWN)("$field: three edits offline, each typed over the one before, are all kept", async ({ field, opened: first, theirs, steps, ends }) => {
      const remote = await opened(theirs);
      for (const [at, mine] of steps.entries()) expect((await step(down, field, mine, at === 0 ? first : steps[at - 1])).pending).toMatchObject([{ value: ends[at], state: "waiting" }]);
      await syncTwice(remote);
      expect(holds(remote, field)).toEqual(ends[2]);
    });

    test.each(OWN)("$field: a change a sync merged before it could be sent is kept in the next edit", async ({ field, opened: first, theirs, steps, ends }) => {
      const remote = await opened({});
      await step(down, field, steps[0], first);
      remote.change(theirs, later(0));
      remote.inTheWay.write = () => status(429);
      await poll(remote);
      remote.inTheWay.write = undefined;
      expect(only()).toMatchObject({ value: ends[0], state: "waiting" });
      await step(down, field, steps[1], steps[0]);
      await syncTwice(remote);
      expect(holds(remote, field)).toEqual(ends[1]);
    });

    test.each(OWN)("$field: a change that landed and was read stands in the next edit, and is not made again once somebody took it off", async ({ field, opened: first, theirs, steps, ends, without }) => {
      const remote = await opened(theirs);
      await step(remote.writer, field, steps[0], first);
      expect(holds(remote, field)).toEqual(ends[0]);
      await step(remote.writer, field, steps[1], steps[0]);
      expect(holds(remote, field)).toEqual(ends[1]);
      remote.change(theirs, later(120));
      await poll(remote);
      await step(remote.writer, field, steps[1], steps[0]);
      expect(holds(remote, field)).toEqual(without);
    });

    test.each(OWN)("$field: a change whose answer was lost is kept in the question about the next edit", async ({ field, opened: first, theirs, steps, ends }) => {
      const remote = await opened(theirs);
      remote.inTheWay.writing = () => {
        throw new Error("died");
      };
      await step(remote.writer, field, steps[0], first);
      remote.inTheWay.writing = undefined;
      setSystemTime(new Date(later(300)));
      expect((await refusal(step(remote.writer, field, steps[1], steps[0]))).conflicts).toMatchObject([{ mine: ends[1], theirs: ends[0] }]);
    });

    test.each(OWN)("$field: a change the user took back is not made again", async ({ field, opened: first, theirs, steps, without }) => {
      const remote = await opened(theirs);
      await step(down, field, steps[0], first);
      await edit(remote.writer, { take_remote: [field] });
      await step(remote.writer, field, steps[1], steps[0]);
      expect(holds(remote, field)).toEqual(without);
    });

    test.each(OWN)("$field: a change that the user's own edit from an older page took off is kept, as with no base", async ({ field, opened: first, steps }) => {
      const remote = await opened({});
      const [other, all] = field === "body" ? [OPENED.replace("End", "Other end"), paragraphs("My intro", "My middle", "Other end")] : [["ann", "cy"], ["ann", "cy", "me1", "me2"]];
      during(remote, "write", () => step(down, field, other, first));
      await step(remote.writer, field, steps[0], first);
      await syncTwice(remote);
      expect(holds(remote, field)).toEqual(other);
      await step(remote.writer, field, steps[1], steps[0]);
      expect(holds(remote, field)).toEqual(all);
    });

    test("assignees: each name of the change is judged by itself, by who took it out", async () => {
      const remote = await opened({ assignees: logins("ann", "bo", "cy") });
      const first = ["ann", "bo", "me1"];
      during(remote, "write", () => step(down, "assignees", ["ann", "bo", "cy", "di"], ["ann", "bo", "cy"]));
      await step(remote.writer, "assignees", first, ["ann", "bo", "cy"]);
      remote.change({ assignees: logins("ann", "bo") }, later(120));
      await syncTwice(remote);
      expect(holds(remote, "assignees")).toEqual(["ann", "bo", "cy", "di"]);
      await step(remote.writer, "assignees", [...first, "me2"], first);
      expect(holds(remote, "assignees")).toEqual(["ann", "bo", "di", "me2"]);
    });

    test.each(OWN)("$field: a change that the late answer to an older send took out of the record is kept", async ({ field, opened: first, steps }) => {
      const remote = await opened({});
      remote.inTheWay.write = async () => {
        remote.inTheWay.write = undefined;
        remote.change(field === "body" ? { body: steps[0] } : { assignees: logins(...(steps[0] as string[])) }, later(0));
        const answer = ok(remote.issue());
        await step(remote.writer, field, steps[1], steps[0]);
        await poll(remote);
        return answer;
      };
      await step(remote.writer, field, steps[0], first);
      const last = steps[2]!;
      await step(remote.writer, field, last, steps[1]);
      await syncTwice(remote);
      expect(holds(remote, field)).toEqual(last);
    });
  });
});
