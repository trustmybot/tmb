// The write of a change to a mirrored issue on its remote: what it sends and what it answers, on made-up
// answers in the shape `gh api --include` prints: no network, no `gh`, nothing written to any real repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, type Ask, type Change, type Send, writeIssue } from "../../../src/syncer/index.ts";
import type { BeforeSend, HumanEditTarget, RemoteIssueConflict, RemoteIssueEdit } from "../../../src/engine/index.ts";
import { ghArgs, ghSendArgs, readGhOutput } from "../../../src/syncer/transport.ts";

setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const URL1 = "https://github.com/trustmybot/tmb/issues/1";

/** What `gh api --include` prints for one answer. */
const printed = (status: number, body: unknown, headers: Record<string, string> = {}): Answer =>
  readGhOutput(
    `HTTP/2.0 ${status} X\r\nContent-Type: application/json\r\n${Object.entries(headers)
      .map(([name, value]) => `${name}: ${value}\r\n`)
      .join("")}\r\n${JSON.stringify(body)}`,
    "",
  );

/** GitHub's issue as an answer gives it. */
function rawIssue(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    node_id: "I1",
    number: 1,
    html_url: URL1,
    title: "Mirror the remote",
    body: "bring it in",
    state: "open",
    state_reason: null,
    labels: [],
    assignees: [],
    milestone: { node_id: "M1", number: 1 },
    user: { login: "octocat" },
    created_at: "2026-11-26T00:00:00Z",
    updated_at: "2026-11-27T00:00:00Z",
    ...over,
  };
}

/** A remote that takes every change and answers with the issue as it is after it; it records what it was sent. */
function takingRemote(): { send: Send; ask: Ask; sent: Change[]; asked: string[] } {
  const sent: Change[] = [];
  const asked: string[] = [];
  let issue = rawIssue({ updated_at: "2026-11-26T00:00:00Z" });
  const send: Send = async (change) => {
    sent.push(change);
    const fields = change.fields as Record<string, unknown>;
    issue = { ...issue, ...fields, updated_at: "2026-11-28T00:00:00Z" };
    if (fields.state === "closed") issue.state_reason = "completed";
    if (fields.state === "open") issue.state_reason = "reopened";
    if ("milestone" in fields) issue.milestone = fields.milestone === null ? null : { node_id: `M${fields.milestone}`, number: fields.milestone };
    return printed(200, issue);
  };
  const ask: Ask = async (request) => {
    if (request.path.endsWith("/issues/1")) return printed(200, issue);
    asked.push(request.path);
    return printed(200, [
      { node_id: "M1", number: 1, title: "Level 1" },
      { node_id: "M2", number: 2, title: "Level 2" },
    ]);
  };
  return { send, ask, sent, asked };
}

const NOW = new Date("2026-11-28T00:00:00Z");
/** What the record holds of the issue as `rawIssue` gives it, read at the last sync. */
const BASE = { title: "Mirror the remote", body: "bring it in", state: { state: "open", status: null }, milestone: "M1", type: null, labels: [], assignees: [] };
const TARGET = { remote: REMOTE, url: URL1, remoteUpdatedAt: "2026-11-27T00:00:00Z", base: BASE, logins: null, shown: undefined, shownState: undefined, rebase: undefined, isStatusRead: true };

describe("a change written to the remote", () => {
  test("a close and a reopen send exactly the state, to the issue's own address", async () => {
    const remote = takingRemote();
    const to = { host: "github.com", path: "repos/trustmybot/tmb/issues/1", method: "PATCH" as const };
    const closed = await writeIssue({ ask: remote.ask, send: remote.send, target: TARGET, edit: { state: "closed" }, now: NOW });
    // The author goes back too: an attribution line counts only on the account's own post.
    expect(closed).toMatchObject({ ok: true, issue: { state: "closed", stateReason: "completed", author: "octocat" } });
    const reopened = await writeIssue({ ask: remote.ask, send: remote.send, target: { ...TARGET, base: { state: { state: "closed", status: null } } }, edit: { state: "open" }, now: NOW });
    expect(reopened).toMatchObject({ ok: true, issue: { state: "open", stateReason: "reopened" } });
    expect(remote.sent).toEqual([
      { ...to, fields: { state: "closed" } },
      { ...to, fields: { state: "open" } },
    ]);
  });

  test("a milestone is sent by its number on the remote, found by its id, and null takes it off", async () => {
    const remote = takingRemote();
    const set = await writeIssue({ ask: remote.ask, send: remote.send, target: TARGET, edit: { milestone: { remoteId: "M2" } }, now: NOW });
    expect(set).toMatchObject({ ok: true, issue: { milestoneRemoteId: "M2" } });
    expect(remote.asked).toEqual(["repos/trustmybot/tmb/milestones?state=all&per_page=100"]);
    expect(remote.sent[0]!.fields).toEqual({ milestone: 2 });
    await writeIssue({ ask: remote.ask, send: remote.send, target: { ...TARGET, base: { milestone: "M2" } }, edit: { milestone: null }, now: NOW });
    expect(remote.sent[1]!.fields).toEqual({ milestone: null });
  });

  test("one the remote does not take says why", async () => {
    const answers: [Answer, RegExp][] = [
      [{ sent: false, why: "no_client", said: "gh is not installed" }, /gh, GitHub's command line, is not installed/],
      [{ sent: false, why: "no_sign_in", said: "run gh auth login" }, /gh is not signed in to GitHub; run `gh auth login`/],
      [{ sent: false, why: "no_network", said: "dial tcp: no such host" }, /GitHub could not be reached/],
      [printed(403, { message: "Resource not accessible by integration" }), /no write access there/],
      [printed(404, { message: "Not Found" }), /deleted, or your account cannot see it/],
      [printed(410, { message: "This issue was deleted" }), /deleted on GitHub/],
      [printed(403, { message: "API rate limit exceeded" }, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1795910400" }), /rate limit is reached; try again after 2026-/],
      [printed(422, { message: "Validation Failed" }), /GitHub refused the change: Validation Failed/],
    ];
    for (const [answer, why] of answers) {
      const written = await writeIssue({ ask: takingRemote().ask, send: async () => answer, target: TARGET, edit: { state: "closed" }, now: NOW });
      expect(written).toMatchObject({ ok: false, why: expect.stringMatching(why) });
    }
  });
});

describe("tmb's own close", () => {
  test("of an issue GitHub shows closed sends nothing, so the reason it was closed with stays", async () => {
    const sent: Change[] = [];
    const updated_at = "2026-11-27T00:00:00Z";
    const own = { remote: REMOTE, url: URL1, remoteUpdatedAt: updated_at };
    const close = (issue: Record<string, unknown>) =>
      writeIssue({ ask: async () => printed(200, rawIssue({ updated_at, ...issue })), send: async (change) => (sent.push(change), printed(200, rawIssue({ state: "closed", state_reason: "completed" }))), target: own, edit: { state: "closed" }, now: NOW });
    // Closed within the second of the last sync's read, so GitHub's time is the same.
    expect(await close({ state: "closed", state_reason: "not_planned" })).toMatchObject({ ok: true, unsent: true, wrote: [], issue: { state: "closed", stateReason: "not_planned" } });
    expect(sent).toEqual([]);
    expect(await close({ state: "open" })).toMatchObject({ ok: true, issue: { state: "closed" } });
    expect(sent.map(({ fields }) => fields)).toEqual([{ state: "closed" }]);
  });
});

describe("a status written to a mirrored issue", () => {
  const target = { remote: REMOTE, url: URL1, remoteUpdatedAt: null };
  const now = new Date("2026-11-28T00:00:00Z");
  const asking = (issue: Record<string, unknown>, paths: string[] = []): Ask => async (request) => (paths.push(request.path), printed(200, issue));
  const sending = (sent: Change[], answer: Record<string, unknown>): Send => async (change) => (sent.push(change), printed(200, answer));

  test("goes in the same PATCH as GitHub's name for it, and the answer carries the status the remote shows", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({ ask: asking(rawIssue()), send: sending(sent, rawIssue({ status: { name: "In progress", category: "started" } })), target: TARGET, edit: { status: "in_progress", title: "T" }, now });
    expect(sent.map((change) => change.fields)).toEqual([{ title: "T", status: "In progress" }]);
    expect(answer).toMatchObject({ ok: true, issue: { status: "in_progress", statusCategory: "started" } });
  });

  test("with onlyFrom, reads the issue once and writes when the remote shows a status of the list, or none when the list holds null", async () => {
    const sent: Change[] = [];
    const paths: string[] = [];
    const edit = { status: "in_review" as const, onlyFrom: ["todo", "in_progress", null] };
    const first = await writeIssue({ ask: asking(rawIssue({ status: { name: "In progress" } }), paths), send: sending(sent, rawIssue({ status: { name: "In review" } })), target, edit, now });
    expect(first).toMatchObject({ ok: true, issue: { status: "in_review" } });
    await writeIssue({ ask: asking(rawIssue({ status: null }), paths), send: sending(sent, rawIssue({ status: null })), target, edit, now });
    expect(sent.map((change) => change.fields)).toEqual([{ status: "In review" }, { status: "In review" }]);
    expect(paths).toEqual(["repos/trustmybot/tmb/issues/1", "repos/trustmybot/tmb/issues/1"]);
    // An answer that leaves the status out says nothing of it, so one set by hand is not replaced.
    await writeIssue({ ask: asking(rawIssue()), send: sending(sent, rawIssue()), target, edit, now });
    expect(sent).toHaveLength(2);
  });

  test("with onlyFrom, sends nothing for a status off the list, and answers what the remote holds", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({
      ask: asking(rawIssue({ status: { name: "Done" }, state: "open" })),
      send: sending(sent, rawIssue()),
      target,
      edit: { status: "in_progress", onlyFrom: ["backlog", "todo"] },
      now,
    });
    expect(sent).toEqual([]);
    expect(answer).toMatchObject({ ok: true, issue: { state: "open", status: "done" } });
  });

  test("with onlyFrom, sends nothing for a closed issue even when its status is on the list", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({
      ask: asking(rawIssue({ state: "closed", state_reason: "completed", status: { name: "Backlog" } })),
      send: sending(sent, rawIssue()),
      target,
      edit: { status: "in_progress", onlyFrom: ["backlog"] },
      now,
    });
    expect(sent).toEqual([]);
    expect(answer).toMatchObject({ ok: true, issue: { state: "closed", stateReason: "completed", status: "backlog" } });
  });

  test("with onlyFrom, the answer carries the update time the read showed, written or not", async () => {
    const before = "2026-11-27T00:00:00Z";
    for (const onlyFrom of [["todo"], ["backlog"]]) {
      const answer = await writeIssue({
        ask: asking(rawIssue({ status: { name: "Todo" }, updated_at: before })),
        send: sending([], rawIssue({ status: { name: "In progress" }, updated_at: "2026-11-28T00:00:00Z" })),
        target,
        edit: { status: "in_progress", onlyFrom },
        now,
      });
      expect(answer).toMatchObject({ ok: true, remoteUpdatedAtBeforeWrite: before });
    }
  });

  test("with onlyFrom and a remote time to compare, makes one read, not two", async () => {
    const paths: string[] = [];
    const sent: Change[] = [];
    const answer = await writeIssue({
      ask: asking(rawIssue({ status: { name: "Todo" } }), paths),
      send: sending(sent, rawIssue({ status: { name: "In progress" } })),
      target: { ...target, remoteUpdatedAt: "2026-11-27T00:00:00Z" },
      edit: { status: "in_progress", onlyFrom: ["todo"] },
      now,
    });
    expect(paths).toEqual(["repos/trustmybot/tmb/issues/1"]);
    expect(answer).toMatchObject({ ok: true, issue: { status: "in_progress" } });
    expect(sent).toHaveLength(1);
  });
});

describe("labels, a type and assignees written to a mirrored issue", () => {
  const sending = (sent: Change[], answer: Record<string, unknown>): Send => async (change) => (sent.push(change), printed(200, answer));
  const unchanged: Ask = async () => printed(200, rawIssue());
  // GitHub answers labels and assignees as objects and the type as an object with its name.
  const held = rawIssue({ labels: [{ name: "bug", color: "d73a4a", description: null }, { name: "area/sync" }], assignees: [{ login: "octocat" }], type: { id: 1, node_id: "IT_1", name: "Bug", description: null }, updated_at: "2026-11-28T00:00:00Z" });

  test("go in one PATCH, each list whole and the type by its name, and the answer carries what the remote holds", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({ ask: unchanged, send: sending(sent, held), target: TARGET, edit: { labels: ["area/sync", "bug"], assignees: ["octocat"], type: "Bug" }, now: NOW });
    expect(sent).toEqual([{ host: "github.com", path: "repos/trustmybot/tmb/issues/1", method: "PATCH", fields: { labels: ["area/sync", "bug"], assignees: ["octocat"], type: "Bug" } }]);
    expect(answer).toMatchObject({ ok: true, issue: { labels: ["bug", "area/sync"], assignees: ["octocat"], type: "Bug", remoteUpdatedAt: "2026-11-28T00:00:00Z" } });
  });

  test("one taken only in part, or not at all, is answered with what the remote held before and holds since; one its answer leaves out is not", async () => {
    const { type: _type, ...after } = rawIssue({ labels: [{ name: "bug" }], assignees: [{ login: "octocat" }] });
    const answer = await writeIssue({ ask: async () => printed(200, held), send: sending([], after), target: { ...TARGET, base: { labels: ["bug", "area/sync"], assignees: ["octocat"], type: "Bug" } }, edit: { labels: ["bug", "gone"], assignees: ["ghost"], type: "Task" }, now: NOW });
    expect((answer as { wrote: unknown }).wrote).toMatchObject([
      { field: "labels", before: { value: ["bug", "area/sync"] }, after: { value: ["bug"] } },
      { field: "assignees", before: { value: ["octocat"] }, after: { value: ["octocat"] } },
    ]);
  });

  test("cleared, an answer that leaves them out does not say they are cleared", async () => {
    const { type: _type, labels: _labels, assignees: _assignees, ...after } = rawIssue();
    const answer = await writeIssue({ ask: async () => printed(200, held), send: sending([], after), target: { ...TARGET, base: { labels: ["bug", "area/sync"], assignees: ["octocat"], type: "Bug" } }, edit: { labels: [], assignees: [], type: null }, now: NOW });
    const { issue } = answer as Extract<typeof answer, { ok: true }>;
    expect([issue.labels, issue.assignees, issue.type]).toEqual([undefined, undefined, undefined]);
    // A null in place of a list names none of its items either.
    const nulls = await writeIssue({ ask: async () => printed(200, held), send: sending([], rawIssue({ labels: null, assignees: null })), target: { ...TARGET, base: { labels: ["bug", "area/sync"], assignees: ["octocat"] } }, edit: { labels: [], assignees: [] }, now: NOW });
    const { issue: unsaid, wrote } = nulls as Extract<typeof nulls, { ok: true }>;
    expect([unsaid.labels, unsaid.assignees, wrote]).toEqual([undefined, undefined, []]);
  });

  test.each([["title", { title: "New" }], ["milestone", { milestone: null }]] as const)("an answer that leaves out the %s it was sent is no word on it: the change may have arrived", async (field, edit) => {
    const { [field]: _left, ...after } = rawIssue();
    expect(await writeIssue({ ask: unchanged, send: sending([], after), target: TARGET, edit, now: NOW })).toMatchObject({ ok: false, temporary: true, unheard: true, why: expect.stringContaining(`leaves out its ${field}`) });
  });

  test("an empty list and a null type are sent as they are, to clear each", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({ ask: async () => printed(200, held), send: sending(sent, rawIssue({ type: null })), target: { ...TARGET, base: { labels: ["bug", "area/sync"], assignees: ["octocat"], type: "Bug" } }, edit: { labels: [], assignees: [], type: null }, now: NOW });
    expect(sent[0]!.fields).toEqual({ labels: [], assignees: [], type: null });
    expect(answer).toMatchObject({ ok: true, issue: { labels: [], assignees: [], type: null } });
  });

  test("an edit that names none of them sends none of them", async () => {
    const sent: Change[] = [];
    await writeIssue({ ask: unchanged, send: sending(sent, held), target: TARGET, edit: { title: "T" }, now: NOW });
    expect(sent[0]!.fields).toEqual({ title: "T" });
  });

  test("one the remote refuses, or that fails on the way, says why", async () => {
    const answers: [Answer, RegExp][] = [
      [printed(422, { message: "Validation Failed" }), /GitHub refused the change: Validation Failed/],
      [printed(403, { message: "Must have admin rights to Repository." }), /no write access there/],
      [{ sent: false, why: "no_network", said: "dial tcp: no such host" }, /GitHub could not be reached/],
    ];
    for (const [answer, why] of answers) {
      const written = await writeIssue({ ask: unchanged, send: async () => answer, target: TARGET, edit: { labels: ["bug"], type: "Bug", assignees: ["octocat"] }, now: NOW });
      expect(written).toMatchObject({ ok: false, why: expect.stringMatching(why) });
    }
  });
});

describe("a write with no value of the record to compare, as tmb's own close, for an issue that changed on GitHub since the last sync", () => {
  const target = { remote: REMOTE, url: URL1, remoteUpdatedAt: "2026-11-27T00:00:00Z" };
  const now = new Date("2026-11-28T00:00:00Z");
  const asking = (issue: Record<string, unknown>, paths: string[] = []): Ask => async (request) => (paths.push(request.path), printed(200, issue));

  test("reads the remote issue first and sends no PATCH when its updated_at differs from the record's", async () => {
    const sent: Change[] = [];
    const paths: string[] = [];
    const send: Send = async (change) => (sent.push(change), printed(200, rawIssue()));
    const answer = await writeIssue({ ask: asking(rawIssue({ updated_at: "2026-11-27T12:00:00Z" }), paths), send, target, edit: { state: "closed" }, now });
    expect(answer).toEqual({ ok: false, why: "the issue changed on GitHub since the last sync; reload after the next sync, then make the change again" });
    expect(paths).toEqual(["repos/trustmybot/tmb/issues/1"]);
    expect(sent).toEqual([]);
  });

  test("writes as before when the remote is unchanged since the last sync", async () => {
    const sent: Change[] = [];
    const send: Send = async (change) => (sent.push(change), printed(200, rawIssue({ body: "mine", updated_at: "2026-11-28T00:00:00Z" })));
    const answer = await writeIssue({ ask: asking(rawIssue()), send, target, edit: { body: "mine" }, now });
    expect(answer).toMatchObject({ ok: true, issue: { body: "mine" } });
    expect(sent.map((change) => change.fields)).toEqual([{ body: "mine" }]);
  });

  test("a remote the read cannot reach keeps the usual refusal and sends nothing", async () => {
    const sent: Change[] = [];
    const send: Send = async (change) => (sent.push(change), printed(200, rawIssue()));
    const ask: Ask = async () => printed(404, { message: "Not Found" });
    const answer = await writeIssue({ ask, send, target, edit: { body: "mine" }, now });
    expect(answer).toMatchObject({ ok: false, why: expect.stringContaining("deleted, or your account cannot see it") });
    expect(sent).toEqual([]);
  });

  test("with no remote time either, every field that differs is a conflict and nothing is sent", async () => {
    const sent: Change[] = [];
    const send: Send = async (change) => (sent.push(change), printed(200, rawIssue()));
    const answer = await writeIssue({ ask: asking(rawIssue()), send, target: { ...target, remoteUpdatedAt: null }, edit: { body: "mine", title: "Mirror the remote" }, now });
    expect(answer).toMatchObject({ ok: false, conflicts: [{ field: "body", theirs: "bring it in" }] });
    expect(sent).toEqual([]);
  });
});

describe("each edited field compared with GitHub", () => {
  const LATER = "2026-11-27T12:00:00Z";
  const LINE = "Posted by Claude via [Trust My Bot](https://trustmy.bot)";
  type Event = [type: string, at: string, login: string | null];

  /** Writes `edit` over a GitHub that holds `now` since the last sync; answers what was sent and asked too. */
  async function write(now: Record<string, unknown>, edit: RemoteIssueEdit, over: Partial<HumanEditTarget> = {}, timeline: Event[] | Answer = []) {
    const sent: Record<string, unknown>[] = [];
    let timelineReads = 0;
    const issue = rawIssue({ updated_at: LATER, ...now });
    const ask: Ask = async (request) => {
      if (request.path.includes("/milestones?")) return printed(200, [{ node_id: "M1", number: 1 }, { node_id: "M2", number: 2 }, { node_id: "M3", number: 3 }]);
      if (request.graphql === undefined) return printed(200, issue);
      timelineReads += 1;
      if (!Array.isArray(timeline)) return timeline;
      return printed(200, { data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: timeline.map(([type, createdAt, login]) => ({ __typename: type, createdAt, actor: login === null ? null : { login } })) } }] } });
    };
    const send: Send = async (change) => (sent.push(change.fields), printed(200, { ...issue, updated_at: "2026-11-28T00:00:00Z" }));
    const answer = await writeIssue({ ask, send, target: { ...TARGET, ...over }, edit, now: NOW });
    return { answer, sent, timelineReads, conflicts: answer.ok ? undefined : answer.conflicts };
  }

  test("an edit goes through when only other fields changed, with GitHub's time before the write and no read of the timeline", async () => {
    const { answer, sent, timelineReads } = await write({ title: "Theirs", labels: [{ name: "bug" }] }, { body: "mine", assignees: ["octocat"] });
    expect(sent).toEqual([{ body: "mine", assignees: ["octocat"] }]);
    expect(answer).toMatchObject({ ok: true, remoteUpdatedAtBeforeWrite: LATER });
    expect(timelineReads).toBe(0);
  });

  const CASES: [string, Record<string, unknown>, RemoteIssueEdit, Partial<RemoteIssueConflict>][] = [
    ["title", { title: "Theirs" }, { title: "Mine" }, { theirs: "Theirs" }],
    ["body", { body: "theirs" }, { body: "mine" }, { theirs: "theirs" }],
    ["body, emptied", { body: null }, { body: "mine" }, { theirs: "" }],
    ["status", { status: { name: "In review" } }, { status: "todo" }, { field: "state", theirs: { state: "open", status: "in_review" } }],
    ["status the record does not know", { status: { name: "Building" } }, { status: "todo" }, { field: "state", theirs: { state: "open", status: "Building" } }],
    ["status, with mine of the state alone", { status: { name: "In review" } }, { state: "closed" }, { field: "state", theirs: { state: "open", status: "in_review" } }],
    ["state, with mine of the status alone", { state: "closed", status: { name: "Done" } }, { status: "todo" }, { field: "state", theirs: { state: "closed", status: "done" } }],
    ["milestone", { milestone: { node_id: "M3", number: 3, title: "Level 3" } }, { milestone: { remoteId: "M2" } }, { theirs: "Level 3" }],
    ["milestone, removed", { milestone: null }, { milestone: { remoteId: "M2" } }, { theirs: null }],
    ["milestone, with mine to remove it", { milestone: { node_id: "M3", number: 3, title: "Level 3" } }, { milestone: null }, { theirs: "Level 3" }],
    ["type", { type: { name: "Bug" } }, { type: "Feature" }, { theirs: "Bug" }],
    ["labels, one added", { labels: [{ name: "urgent" }] }, { labels: ["bug"] }, { theirs: ["urgent"] }],
    ["labels, one added beside the one asked for", { labels: [{ name: "bug" }, { name: "urgent" }] }, { labels: ["bug"] }, { theirs: ["bug", "urgent"] }],
    ["assignees", { assignees: [{ login: "ann" }] }, { assignees: ["octocat"] }, { theirs: ["ann"] }],
  ];
  test.each(CASES)("%s changed on both sides is a conflict: nothing is sent, and its token lets the write through", async (_name, now, edit, expected) => {
    const first = await write(now, edit);
    expect(first.sent).toEqual([]);
    expect(first.conflicts).toEqual([{ field: Object.keys(edit)[0], changedAt: LATER, changedBy: null, token: expect.stringMatching(/^[0-9a-f]{16}$/), ...expected } as RemoteIssueConflict]);
    const { field, token } = first.conflicts![0]!;
    const second = await write(now, edit, { shown: { [field]: token } });
    expect(second.answer.ok).toBe(true);
    if (field !== "state") expect(Object.keys(second.sent[0]!)).toEqual([field]);
  });

  test("a type, a list or a milestone removed on GitHub is a conflict with a new one", async () => {
    const base = { type: "Bug", labels: ["bug"], assignees: ["ann"] };
    const { sent, conflicts } = await write({ type: null }, { type: "Feature", labels: ["bug", "area/sync"], assignees: ["ann", "bo"] }, { base });
    expect(sent).toEqual([]);
    expect(conflicts!.map(({ field, theirs }) => [field, theirs])).toEqual([["type", null], ["labels", []], ["assignees", []]]);
  });

  test("two fields edited and one in conflict sends neither", async () => {
    const { sent, conflicts } = await write({ title: "Theirs" }, { title: "Mine", labels: ["bug"] });
    expect(sent).toEqual([]);
    expect(conflicts!.map(({ field }) => field)).toEqual(["title"]);
  });

  test("a field GitHub already holds as asked is not sent; with nothing left to send there is no write, and the answer is what GitHub holds", async () => {
    const now = { title: "Mine", labels: [{ name: "Area/Sync" }, { name: "bug" }], body: "a\r\nb\r\n" };
    const same = { title: "Mine", labels: ["bug", "area/sync"], body: "a\nb" };
    const none = await write(now, same);
    expect(none.sent).toEqual([]);
    expect(none.answer).toMatchObject({ ok: true, issue: { title: "Mine", labels: ["Area/Sync", "bug"], remoteUpdatedAt: LATER }, remoteUpdatedAtBeforeWrite: LATER });
    expect((await write(now, { ...same, type: "Bug" })).sent).toEqual([{ type: "Bug" }]);
    expect((await write(now, same, { remoteUpdatedAt: null, base: {} })).answer.ok).toBe(true);
  });

  test("a list in another order or letter case, a type's case, a body's line endings and trailing white space are no change", async () => {
    const now = { labels: [{ name: "Bug" }, { name: "area/sync" }], assignees: [{ login: "Ann" }, { login: "bo" }], type: { name: "bug" }, body: "one\r\ntwo\r\n\r\n", title: "Mirror the remote " };
    const base = { labels: ["area/sync", "bug"], assignees: ["bo", "ann"], type: "Bug", body: "one\ntwo", title: "Mirror the remote" };
    const edit = { labels: ["bug"], assignees: ["bo"], type: "Feature", body: "three", title: "Mine" };
    const { sent } = await write(now, edit, { base });
    expect(sent).toEqual([edit]);
  });

  test("a body that differs inside is a change, white space at the start of a line too", async () => {
    const { conflicts } = await write({ body: "- one\n  - two" }, { body: "mine" }, { base: { body: "- one\n- two" } });
    expect(conflicts).toHaveLength(1);
  });

  test("a body is compared and shown without the account's own attribution line", async () => {
    const own = { logins: new Set(["octocat"]) };
    const edit = { body: `mine\n\n${LINE}` };
    expect((await write({ body: `bring it in\r\n\r\n${LINE}` }, edit, own)).sent).toEqual([edit]);
    expect((await write({ body: "bring it in" }, edit, own)).sent).toEqual([edit]);
    expect((await write({ body: "mine" }, edit, own)).sent).toEqual([]);
    expect((await write({ body: `theirs\n\n${LINE}` }, edit, own)).conflicts).toMatchObject([{ field: "body", theirs: "theirs" }]);
    // The line alone may change: the text is still the record's.
    const human = { body: "bring it in\n\nPowered by [Trust My Bot](https://trustmy.bot)" };
    expect((await write({ body: `bring it in\n\n${LINE}` }, human, own)).sent).toEqual([human]);
  });

  test("the attribution words in another person's body, or with no account set, are text that changed", async () => {
    const now = { body: `bring it in\n\n${LINE}` };
    expect((await write({ ...now, user: { login: "someone" } }, { body: "mine" }, { logins: new Set(["octocat"]) })).conflicts).toMatchObject([{ theirs: now.body }]);
    expect((await write(now, { body: "mine" }, { logins: null })).conflicts).toMatchObject([{ theirs: now.body }]);
    // Read with its line, before the account was set, it is the record's still.
    expect((await write(now, { body: "mine" }, { logins: new Set(["octocat"]), base: now })).sent).toEqual([{ body: "mine" }]);
  });

  test("a field the record never read is a conflict, even an empty one, unless GitHub holds what is asked", async () => {
    for (const [edit, theirs] of [[{ labels: ["bug"] }, []], [{ title: "Mine" }, "Mirror the remote"], [{ state: "closed" }, { state: "open", status: null }]] as const) {
      const { sent, conflicts } = await write({}, edit, { remoteUpdatedAt: null, base: {} });
      expect(sent).toEqual([]);
      expect(conflicts).toMatchObject([{ theirs }]);
    }
    expect((await write({}, { state: "open" }, { remoteUpdatedAt: null, base: {} })).answer.ok).toBe(true);
  });

  test("an answer that leaves out a list to replace sends nothing", async () => {
    const { answer, sent } = await write({ labels: undefined }, { labels: ["bug"] });
    expect(answer).toMatchObject({ ok: false, why: expect.stringContaining("leaves out its labels") });
    expect(sent).toEqual([]);
  });

  test("no type asked for is not taken as held where the read leaves the type out: nothing is sent, and the change can be tried again", async () => {
    for (const base of [{ ...BASE, type: "Bug" }, {}]) {
      const { answer, sent } = await write({}, { type: null }, { base });
      expect(answer).toMatchObject({ ok: false, temporary: true, why: expect.stringContaining("leaves out its type") });
      expect(sent).toEqual([]);
    }
    // Nor is another type sent over one the read does not show; over none, as on a server without types, it is.
    expect((await write({}, { type: "Task" }, { base: { ...BASE, type: "Bug" } })).answer).toMatchObject({ ok: false, temporary: true });
    expect((await write({}, { type: "Task" })).sent).toEqual([{ type: "Task" }]);
    expect((await write({ type: null }, { type: null }, { base: { ...BASE, type: "Bug" } })).answer).toMatchObject({ ok: true, issue: { type: null } });
  });

  test("a token is good for its own value, field and issue only, and one of a value GitHub no longer holds replaces nothing", async () => {
    const edit = { title: "Mine" };
    const { token } = (await write({ title: "Theirs" }, edit)).conflicts![0]!;
    const again = await write({ title: "Theirs again" }, edit, { shown: { title: token } });
    expect(again.sent).toEqual([]);
    expect(again.conflicts).toMatchObject([{ theirs: "Theirs again" }]);
    expect(again.conflicts![0]!.token).not.toBe(token);
    expect((await write({ body: "Theirs" }, { body: "Mine" }, { shown: { title: token, body: token } })).sent).toEqual([]);
    const other = await write({ title: "Theirs" }, edit, { url: "https://github.com/trustmybot/tmb/issues/2", shown: { title: token } });
    expect(other.conflicts).toHaveLength(1);
    // GitHub is back to the record's value, which is not the one the token was given for.
    const back = await write({}, edit, { shown: { title: token } });
    expect(back.sent).toEqual([]);
    expect(back.conflicts).toMatchObject([{ field: "title", theirs: "Mirror the remote" }]);
    expect((await write({ title: "Mine" }, edit, { shown: { title: token } })).answer.ok).toBe(true);
    expect((await write({}, edit, { shown: { labels: token } })).sent).toEqual([edit]);
    const beside = await write({ title: "Theirs", labels: [{ name: "urgent" }] }, { title: "Mine", labels: ["bug"] }, { shown: { title: token } });
    expect(beside.sent).toEqual([]);
    expect(beside.conflicts!.map(({ field }) => field)).toEqual(["labels"]);
  });

  test("when and by whom come from the newest event that sets the field, since the last sync; a body, a status and a type take the issue's time", async () => {
    const now = { title: "Theirs", body: "theirs", labels: [{ name: "urgent" }], milestone: null, assignees: [{ login: "ann" }], type: { name: "Bug" } };
    const edit = { title: "Mine", body: "mine", labels: ["bug"], milestone: { remoteId: "M2" }, assignees: ["bo"], type: "Feature" };
    const { conflicts, timelineReads } = await write(now, edit, {}, [
      ["RenamedTitleEvent", "2026-11-27T01:00:00Z", "ann"],
      ["RenamedTitleEvent", "2026-11-27T02:00:00Z", "bo"],
      ["LabeledEvent", "2026-11-27T03:00:00Z", null],
      ["MilestonedEvent", "2026-11-27T04:00:00Z", "ann"],
      ["DemilestonedEvent", "2026-11-27T05:00:00Z", "cy"],
      ["AssignedEvent", "2026-11-26T05:00:00Z", "cy"],
    ]);
    expect(Object.fromEntries(conflicts!.map(({ field, changedAt, changedBy }) => [field, [changedAt, changedBy]]))).toEqual({
      title: ["2026-11-27T02:00:00Z", "bo"],
      body: [LATER, null],
      milestone: ["2026-11-27T05:00:00Z", "cy"],
      type: [LATER, null],
      labels: ["2026-11-27T03:00:00Z", null],
      assignees: [LATER, null],
    });
    expect(timelineReads).toBe(1);
    expect((await write(now, { body: "mine" })).timelineReads).toBe(0);
  });

  test("a state's time and login come from the timeline only where the state is not the one to be replaced; a status changed without it takes the issue's time", async () => {
    const reopened: [string, string, string | null][] = [["ClosedEvent", "2026-11-27T01:00:00Z", "ann"], ["ReopenedEvent", "2026-11-27T02:00:00Z", "ann"]];
    const inReview = { state: "open", status: { name: "In review" } };
    const by = async (more: Partial<HumanEditTarget>) => (await write(inReview, { status: "done" }, more, reopened)).conflicts;
    expect(await by({ base: { state: { state: "open", status: "todo" } } })).toMatchObject([{ changedAt: LATER, changedBy: null }]);
    expect(await by({ base: { state: { state: "closed", status: "done" } } })).toMatchObject([{ changedAt: "2026-11-27T02:00:00Z", changedBy: "ann" }]);
    // The value shown and answered is the one to be replaced, whatever the record held before it.
    expect(await by({ base: { state: { state: "closed", status: "done" } }, shown: { state: "stale" }, shownState: { state: "open", status: "todo" } })).toMatchObject([{ changedAt: LATER, changedBy: null }]);
    expect(await by({ base: {} })).toMatchObject([{ changedAt: LATER, changedBy: null }]);
  });

  test("a timeline that cannot be read leaves the conflict shown, with the issue's update time", async () => {
    for (const answer of [{ sent: false, why: "no_network", said: "dial tcp" }, printed(500, { message: "x" }), printed(200, { data: null, errors: [{ message: "x" }] })] as Answer[]) {
      const { conflicts, sent } = await write({ title: "Theirs" }, { title: "Mine" }, {}, answer);
      expect(sent).toEqual([]);
      expect(conflicts).toMatchObject([{ field: "title", theirs: "Theirs", changedAt: LATER, changedBy: null }]);
    }
  });
});

describe("a refusal says whether its cause can pass", () => {
  type Way = { read?: Answer; write?: Answer; edit?: RemoteIssueEdit };
  const refusal = async ({ read, write, edit = { title: "Mine" } }: Way) =>
    writeIssue({ target: TARGET, edit, now: NOW, ask: async (request) => (request.path.endsWith("/issues/1") ? (read ?? printed(200, rawIssue())) : printed(200, [])), send: async () => write ?? printed(200, rawIssue()) });
  const unsent = (why: "no_network" | "no_sign_in" | "no_client"): Answer => ({ sent: false, why, said: "" });
  const unreadable: Answer = { sent: true, status: 200, headers: {}, body: "<html>" };

  test("no network, no sign-in, no gh, a 5xx, a rate limit and an unreadable answer can pass, before the write and after it", async () => {
    const passing = [unsent("no_network"), unsent("no_sign_in"), unsent("no_client"), printed(500, {}), printed(503, {}), printed(401, {}), printed(429, {}), printed(403, {}, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1796000000" }), unreadable];
    for (const answer of passing) {
      expect(await refusal({ read: answer })).toMatchObject({ ok: false, temporary: true });
      expect(await refusal({ write: answer })).toMatchObject({ ok: false, temporary: true });
    }
  });

  test("a rate limit names the time to wait until", async () => {
    expect(await refusal({ write: printed(429, {}, { "retry-after": "600" }) })).toMatchObject({ temporary: true, waitUntil: "2026-11-28T00:10:00.000Z" });
  });

  test("no access, gone, a value GitHub refuses and a milestone it no longer has cannot", async () => {
    const lasting: Way[] = [{ read: printed(404, {}) }, { read: printed(410, {}) }, { write: printed(403, {}) }, { write: printed(422, {}) }, { edit: { milestone: { remoteId: "M9" } } }];
    for (const way of lasting) {
      const answer = await refusal(way);
      expect(answer.ok).toBe(false);
      expect(answer).not.toHaveProperty("temporary");
    }
  });
});

describe("the question right before the write", () => {
  test("is asked after the issue was read, with the repository it is in and what it would send over what; no sends nothing", async () => {
    const remote = takingRemote();
    const asked: unknown[] = [];
    const answer = await writeIssue({ target: TARGET, edit: { title: "Mine" }, ask: remote.ask, send: remote.send, beforeSend: (held) => (asked.push(held), false) });
    expect(asked).toEqual([{ remote: REMOTE, differing: [{ field: "title", over: "base" }], sending: ["title"], body: "bring it in" }]);
    expect(answer).toMatchObject({ ok: false, stopped: true });
    expect(remote.sent).toEqual([]);
  });

  test("answered with a field sends nothing, and gives that field's value on GitHub as a conflict, marked where the record holds it too", async () => {
    const remote = takingRemote();
    const answer = await writeIssue({ target: TARGET, edit: { title: "Mine", labels: ["bug"] }, ask: remote.ask, send: remote.send, beforeSend: () => ["title"] });
    expect(answer).toMatchObject({ ok: false, conflicts: [{ field: "title", theirs: "Mirror the remote", asRead: true, token: expect.any(String) }] });
    expect(remote.sent).toEqual([]);
  });

  test("is not asked when GitHub already holds the value", async () => {
    const remote = takingRemote();
    const never = () => {
      throw new Error("asked");
    };
    expect(await writeIssue({ target: TARGET, edit: { title: "Mirror the remote" }, ask: remote.ask, send: remote.send, beforeSend: never })).toMatchObject({ ok: true });
  });
});

describe("the write through gh", () => {
  test("sends the fields as JSON on stdin with PATCH, never as flags", () => {
    expect(ghSendArgs({ host: "github.com", path: "repos/o/r/issues/1", method: "PATCH", fields: { title: "-f x=@/etc/passwd" } })).toEqual([
      "api",
      "--include",
      "--hostname",
      "github.com",
      "--method",
      "PATCH",
      "--input",
      "-",
      "repos/o/r/issues/1",
    ]);
  });
});

describe("the priority, GitHub's issue field Priority", () => {
  const VERSION = "2026-03-10";
  const VALUES = "repos/trustmybot/tmb/issues/1/issue-field-values";
  const FIELDS = [
    { id: 9, name: "Effort", data_type: "number", options: null },
    { id: 7, name: "Priority", data_type: "single_select", options: [{ id: 71, name: "Urgent" }, { id: 72, name: "High" }, { id: 73, name: "Low" }] },
  ];
  const valueOf = (name: string) => ({ issue_field_id: 7, issue_field_name: "Priority", data_type: "single_select", value: 72, single_select_option: { id: 72, name } });
  const EFFORT = { issue_field_id: 9, issue_field_name: "Effort", data_type: "number", value: 5 };
  const NO_NETWORK: Answer = { sent: false, why: "no_network", said: "no route" };
  const base = (priority: string | null) => ({ ...BASE, priority });

  type InTheWay = { fields?: Answer; patch?: Answer; value?: Answer; events?: Record<string, unknown>[]; issue?: Record<string, unknown> };
  /** A GitHub whose issue holds Effort, and `held` as its Priority; `inTheWay` answers a request in its place. */
  function github(held: string | null, inTheWay: InTheWay = {}) {
    const requests: string[] = [];
    const sent: Change[] = [];
    let issue = rawIssue({ issue_field_values: [EFFORT, ...(held === null ? [] : [valueOf(held)])], ...inTheWay.issue });
    const ask: Ask = async (request) => {
      requests.push(`GET ${request.path}${request.apiVersion === undefined ? "" : ` ${request.apiVersion}`}`);
      if (request.graphql !== undefined) return printed(200, { data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, fieldTimeline: { nodes: inTheWay.events ?? [] } }] } });
      return request.path.startsWith("orgs/") ? (inTheWay.fields ?? printed(200, FIELDS)) : printed(200, issue);
    };
    const send: Send = async (change) => {
      sent.push(change);
      requests.push(`${change.method} ${change.path}`);
      const instead = change.method === "PATCH" ? inTheWay.patch : inTheWay.value;
      if (instead !== undefined) return instead;
      if (change.method === "PATCH") issue = { ...issue, ...change.fields };
      if (change.method === "POST") issue = { ...issue, issue_field_values: [EFFORT, valueOf((change.fields.issue_field_values as { value: string }[])[0]!.value)] };
      if (change.method === "DELETE") issue = { ...issue, issue_field_values: [EFFORT] };
      return change.method === "POST" ? printed(200, issue.issue_field_values) : change.method === "DELETE" ? readGhOutput("HTTP/2.0 204 No Content\r\n\r\n", "") : printed(200, issue);
    };
    const write = (edit: RemoteIssueEdit, target: Partial<HumanEditTarget> = {}, beforeSend?: BeforeSend) => writeIssue({ beforeSend, ask, send, target: { ...TARGET, base: base(held?.toLowerCase() ?? null), ...target }, edit, now: NOW });
    return { write, requests, sent, holds: (values: unknown[]) => (issue = { ...issue, issue_field_values: values }) };
  }

  test.each([[null, "urgent", "Urgent"], ["High", "low", "Low"]])("held as %p and set to %s sends one POST with that field's id and the option's own name", async (held, wanted, option) => {
    const remote = github(held);
    const answer = await remote.write({ priority: wanted });
    expect(remote.sent).toEqual([{ host: "github.com", path: VALUES, apiVersion: VERSION, method: "POST", fields: { issue_field_values: [{ field_id: 7, value: option }] } }]);
    expect(remote.requests).toEqual(["GET repos/trustmybot/tmb/issues/1", `GET orgs/trustmybot/issue-fields ${VERSION}`, `POST ${VALUES}`]);
    expect(answer).toMatchObject({ ok: true, issue: { fields: { Effort: "5", Priority: option } } });
    expect(answer).not.toHaveProperty("left");
  });

  test("cleared sends one DELETE of that one field, and reads no organization's fields", async () => {
    const remote = github("High");
    const answer = await remote.write({ priority: null });
    expect(remote.sent).toEqual([{ host: "github.com", path: `${VALUES}/7`, apiVersion: VERSION, method: "DELETE", fields: {} }]);
    expect(remote.requests).toEqual(["GET repos/trustmybot/tmb/issues/1", `DELETE ${VALUES}/7`]);
    expect(answer.ok && answer.issue.fields).toEqual({ Effort: "5" });
  });

  test("goes to gh with the REST version that has issue field values, and a DELETE with no body", () => {
    const to = { host: "github.com", path: VALUES, apiVersion: VERSION, fields: {} };
    const version = ["-H", `X-GitHub-Api-Version: ${VERSION}`];
    expect(ghSendArgs({ ...to, method: "POST" })).toEqual(["api", "--include", "--hostname", "github.com", "--method", "POST", ...version, "--input", "-", VALUES]);
    expect(ghSendArgs({ ...to, method: "DELETE" })).toEqual(["api", "--include", "--hostname", "github.com", "--method", "DELETE", ...version, VALUES]);
    expect(ghArgs({ host: "github.com", path: "orgs/o/issue-fields", apiVersion: VERSION })).toEqual(["api", "--include", "--hostname", "github.com", "--method", "GET", ...version, "orgs/o/issue-fields"]);
  });

  test("beside other fields is a write of its own after theirs, and theirs names no issue field", async () => {
    const remote = github("High");
    expect(await remote.write({ title: "New", labels: ["bug"], priority: "low" })).toMatchObject({ ok: true, issue: { title: "New", fields: { Priority: "Low" } } });
    expect(remote.sent.map(({ method, fields }) => [method, fields])).toEqual([
      ["PATCH", { title: "New", labels: ["bug"] }],
      ["POST", { issue_field_values: [{ field_id: 7, value: "Low" }] }],
    ]);
  });

  test("that GitHub already holds, in any letter case, is not written, nor are the fields asked for", async () => {
    const remote = github("HIGH", { issue: { title: "Theirs" } });
    expect(await remote.write({ priority: "high" }, { base: base("low") })).toMatchObject({ ok: true, issue: { fields: { Priority: "HIGH" } } });
    expect(await github(null).write({ priority: null })).toMatchObject({ ok: true });
    expect(remote.requests).toEqual(["GET repos/trustmybot/tmb/issues/1"]);
  });

  const field = (typename: string, name: string, createdAt: string, login: string, set?: string) => ({ __typename: typename, createdAt, actor: { login }, issueField: { name }, ...(set === undefined ? {} : { newValue: set }) });
  test("changed on both sides holds the whole call back, with when and who from that field's own events; its token lets the write through", async () => {
    const updated_at = "2026-11-27T12:00:00Z";
    const events = [field("IssueFieldChangedEvent", "Priority", "2026-11-27T10:00:02Z", "ann", "Low"), field("IssueFieldChangedEvent", "Priority", "2026-11-27T10:30:02Z", "cy", "Urgent"), field("IssueFieldChangedEvent", "Effort", "2026-11-27T11:00:02Z", "eve", "Low")];
    const remote = github("Low", { events, issue: { updated_at } });
    const first = await remote.write({ title: "New", priority: "urgent" }, { base: base("high") });
    expect(first).toMatchObject({ ok: false, conflicts: [{ field: "priority", theirs: "low", changedAt: "2026-11-27T10:00:00Z", changedBy: "ann" }] });
    expect(remote.sent).toEqual([]);
    expect(remote.requests.some((request) => request.includes("issue-fields"))).toBe(false);
    const { token } = (first as { conflicts: readonly RemoteIssueConflict[] }).conflicts[0]!;
    expect(await remote.write({ priority: "urgent" }, { base: base("high"), shown: { priority: token } })).toMatchObject({ ok: true });
    expect(remote.sent.map(({ method }) => method)).toEqual(["POST"]);
  });

  test("no event tells of is dated by the issue's update time, under no login", async () => {
    const events = [field("IssueFieldChangedEvent", "Priority", "2026-11-27T10:00:02Z", "ann", "High")];
    const remote = github("Low", { events, issue: { updated_at: "2026-11-27T12:00:00Z" } });
    expect(await remote.write({ priority: "urgent" }, { base: base("high") })).toMatchObject({ conflicts: [{ theirs: "low", changedAt: "2026-11-27T12:00:00Z", changedBy: null }] });
  });

  test("is asked about by itself right before its own write; a conflict or a call-off then leaves it, for the next sync, and the title stays made", async () => {
    for (const held of [["priority"], false] as const) {
      const remote = github("High");
      const asked: unknown[] = [];
      const answer = await remote.write({ title: "New", priority: "low" }, {}, ({ differing, sending }) => (asked.push([differing.map(({ field }) => field), sending]), sending[0] === "priority" ? held : []));
      expect(asked).toEqual([[["title", "priority"], []], [["title"], ["title"]], [["priority"], ["priority"]]]);
      expect(answer).toMatchObject({ ok: true, issue: { title: "New" }, left: { field: "priority", temporary: true } });
      expect(answer).not.toHaveProperty("left.unheard");
      expect(remote.sent.map(({ method }) => method)).toEqual(["PATCH"]);
    }
  });

  test("removed on GitHub is a conflict with a new one, dated by the removal; a value off tmb's list is shown as GitHub words it", async () => {
    const remote = github(null, { events: [field("IssueFieldRemovedEvent", "Priority", "2026-11-27T10:00:02Z", "ann")], issue: { updated_at: "2026-11-27T12:00:00Z" } });
    expect(await remote.write({ priority: "low" }, { base: base("high") })).toMatchObject({ conflicts: [{ theirs: null, changedAt: "2026-11-27T10:00:00Z", changedBy: "ann" }] });
    expect(await github("Someday").write({ priority: "low" }, { base: base("high") })).toMatchObject({ conflicts: [{ theirs: "Someday" }] });
  });

  test.each<[string, InTheWay, string]>([
    ["an owner with no issue fields", { fields: printed(404, { message: "Not Found" }) }, "GitHub shows your account no issue fields of trustmybot, so its priority has no field Priority to be written to, and tmb makes none: a personal account has none, and reading an organization's needs the token scope read:org (`gh auth refresh -s read:org`)"],
    ["a login that may not read them", { fields: printed(403, { message: "Forbidden" }) }, "your GitHub account may not read the issue fields of trustmybot, which writing a priority needs: it takes the token scope read:org (`gh auth refresh -s read:org`)"],
    ["an organization with no such field", { fields: printed(200, [FIELDS[0], { ...FIELDS[1], name: "priority level" }]) }, "trustmybot has no issue field named Priority on GitHub, so its priority has nowhere to be written, and tmb makes none: an owner of the organization adds one in its settings"],
    ["a field without that option", {}, 'GitHub\'s issue field Priority of trustmybot has no option "medium", and tmb makes none: its options are Urgent, High, Low'],
    ["a field that is no list of options", { fields: printed(200, [{ id: 7, name: "Priority", data_type: "text", options: null }]) }, 'GitHub\'s issue field Priority of trustmybot has no option "medium", and tmb makes none: it has no options'],
    ["an answer with no issue fields", { issue: { issue_field_values: undefined } }, "GitHub's answer gives no issue fields for it, so its priority has no field Priority to be written to: the repository has none, or its server is too old"],
  ])("%s is refused for good, with what is missing, and nothing of the call is sent", async (_what, inTheWay, why) => {
    const remote = github(null, inTheWay);
    expect(await remote.write({ title: "New", priority: "medium" })).toEqual({ ok: false, why });
    expect(remote.sent).toEqual([]);
  });

  test.each<[string, Answer, Record<string, unknown>]>([
    ["no network", NO_NETWORK, {}],
    ["a rate limit", printed(403, { message: "API rate limit exceeded" }, { "retry-after": "60" }), { waitUntil: "2026-11-28T00:01:00.000Z" }],
    ["an error of GitHub's", printed(502, {}), {}],
    ["an answer cut off", { sent: true, status: 200, headers: {}, body: "[{" }, {}],
  ])("%s while the fields are read can pass, and nothing of the call is sent", async (_what, fields, more) => {
    const remote = github(null, { fields });
    expect(await remote.write({ title: "New", priority: "low" })).toMatchObject({ ok: false, temporary: true, ...more });
    expect(remote.sent).toEqual([]);
  });

  test("the fields are read page by page, until the field is found", async () => {
    const pages: string[] = [];
    const ask: Ask = async ({ path }) => {
      if (!path.includes("orgs/")) return printed(200, rawIssue({ issue_field_values: [] }));
      pages.push(path);
      return pages.length === 1 ? printed(200, [FIELDS[0]], { link: '<https://api.github.com/orgs/trustmybot/issue-fields?page=2>; rel="next"' }) : printed(200, [FIELDS[1]]);
    };
    expect(await writeIssue({ ask, send: async () => printed(200, [valueOf("Low")]), target: { ...TARGET, base: base(null) }, edit: { priority: "low" }, now: NOW })).toMatchObject({ ok: true });
    expect(pages).toEqual(["orgs/trustmybot/issue-fields", "https://api.github.com/orgs/trustmybot/issue-fields?page=2"]);
  });

  test.each<[string, (page: number) => number, number]>([
    ["names the page it was read from", () => 2, 2],
    ["goes round in a circle", (page) => (page === 3 ? 2 : page + 1), 3],
    ["always names a new page", (page) => page + 1, 100],
  ])("a list of fields whose next page %s ends, says so, and nothing is sent", async (_what, nextOf, reads) => {
    let asked = 0;
    const ask: Ask = async ({ path }) => {
      if (!path.includes("orgs/")) return printed(200, rawIssue({ issue_field_values: [] }));
      if (++asked > 200) throw new Error("the list was read more than 200 times");
      const page = Number(/page=(\d+)/.exec(path)?.[1] ?? 1);
      return printed(200, [FIELDS[0]], { link: `<https://api.github.com/orgs/trustmybot/issue-fields?page=${nextOf(page)}>; rel="next"` });
    };
    const sent: Change[] = [];
    const answer = await writeIssue({ ask, send: async (change) => (sent.push(change), printed(200, [])), target: { ...TARGET, base: base(null) }, edit: { priority: "low" }, now: NOW });
    expect(answer).toEqual({ ok: false, why: "GitHub's list of issue fields could not be read to its end: its pages go on without one", temporary: true });
    expect(asked).toBe(reads);
    expect(sent).toEqual([]);
  });

  test("is not sent when the write of the other fields is not taken", async () => {
    for (const [patch, more] of [[NO_NETWORK, { temporary: true }], [printed(403, {}), {}]] as const) {
      const remote = github(null, { patch });
      const answer = await remote.write({ title: "New", priority: "low" });
      expect(answer).toMatchObject({ ok: false, ...more });
      expect(answer).not.toHaveProperty("left");
      expect(remote.sent.map(({ method }) => method)).toEqual(["PATCH"]);
    }
  });

  const PASSING = { temporary: true };
  test.each<[string, Answer, Record<string, unknown>]>([
    ["lost", NO_NETWORK, PASSING],
    ["one that cannot be read", { sent: true, status: 200, headers: {}, body: "<html>" }, PASSING],
    ["one that leaves the priority out", printed(200, [EFFORT]), PASSING],
    ["a rate limit", printed(429, {}, { "retry-after": "60" }), { ...PASSING, waitUntil: "2026-11-28T00:01:00.000Z" }],
    ["another value", printed(200, [valueOf("High")]), { why: 'GitHub did not take the priority: it holds "High"' }],
    ["not found", printed(404, {}), { why: "GitHub did not find the issue or its field Priority to write to: your account may have no write access to trustmybot/tmb" }],
    ["a refusal", printed(422, { message: "Invalid value" }), { why: "GitHub refused the change: Invalid value" }],
  ])("whose own answer is %s is left, beside the fields the first write made", async (_what, value, left) => {
    const answer = await github(null, { value }).write({ title: "New", priority: "low" });
    expect(answer).toMatchObject({ ok: true, issue: { title: "New", fields: { Effort: "5" } }, left: { field: "priority", ...left } });
    expect("left" in answer && "temporary" in answer.left!).toBe("temporary" in left);
    // With no other field asked for, nothing was made.
    expect(await github(null, { value }).write({ priority: "low" })).toMatchObject({ ok: false, ...left });
  });

  test("a removal GitHub answers as not found is made when the issue holds none by then, and refused when it still does", async () => {
    const gone = github("High", { value: printed(404, {}) });
    const removed = gone.write({ priority: null });
    gone.holds([EFFORT]);
    // The first read has the value, the read after the 404 has not.
    expect(await removed).toMatchObject({ ok: true, issue: { fields: { Effort: "5" } } });
    const kept = await github("High", { value: printed(404, {}) }).write({ priority: null });
    expect(kept).toEqual({ ok: false, why: "GitHub did not find the issue or its field Priority to write to: your account may have no write access to trustmybot/tmb" });
  });

  test("called off right before the first write sends neither", async () => {
    const remote = github(null);
    const ask: Ask = async (request) => (request.path.startsWith("orgs/") ? printed(200, FIELDS) : printed(200, rawIssue({ issue_field_values: [] })));
    const answer = await writeIssue({ ask, send: async () => (remote.sent.push({} as Change), printed(200, {})), target: { ...TARGET, base: base(null) }, edit: { title: "New", priority: "low" }, now: NOW, beforeSend: () => false });
    expect(answer).toMatchObject({ ok: false, stopped: true });
    expect(remote.sent).toEqual([]);
  });
});
