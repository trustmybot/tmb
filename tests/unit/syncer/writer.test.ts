// A change to a mirrored issue goes to its remote first, then into the record, on made-up answers in
// the shape `gh api --include` prints: no network, no `gh`, nothing written to any real repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HandlerError, OPERATIONS, openProjectStore, type RemoteIssueWriter, type Store, takeOutsideChanges } from "../../../src/engine/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { type Answer, type Ask, type Change, type Changes, createIssue, Folder, type Send, writeIssue, createComment } from "../../../src/syncer/index.ts";
import { ghSendArgs, readGhOutput } from "../../../src/syncer/transport.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const URL1 = "https://github.com/trustmybot/tmb/issues/1";
const HUMAN = { kind: "human" } as const;
const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmb-write-"));
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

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

const item = (remoteId: string, url: string, at = "2026-11-26T00:00:00Z") => ({ remote: REMOTE, remoteId, remoteUpdatedAt: at, gone: false, url, author: "octocat", createdAt: at });

/** The remote as the syncer last read it: issue 1 in milestone "Level 1", with milestone "Level 2" also open. */
function remoteNow(issue: Partial<Changes["issues"][number]> = {}): Changes {
  return {
    milestones: [
      { ...item("M1", "https://github.com/trustmybot/tmb/milestone/1"), number: 1, title: "Level 1", description: "", state: "open" },
      { ...item("M2", "https://github.com/trustmybot/tmb/milestone/2"), number: 2, title: "Level 2", description: "", state: "open" },
    ],
    issues: [
      {
        ...item("I1", URL1),
        number: 1,
        title: "Mirror the remote",
        body: "bring it in",
        state: "open",
        stateReason: null,
        status: null,
        type: null,
        labels: [],
        assignees: [],
        fields: null,
        milestoneRemoteId: "M1",
        ...issue,
      },
    ],
    comments: [],
    pullRequests: [],
  };
}

function mirrored(): string {
  new Folder(store, ".").fold(remoteNow());
  return store.listIssues()[0]!.id;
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

const writerOf = (remote: { send: Send; ask: Ask }): RemoteIssueWriter => (target, edit) => writeIssue({ ask: remote.ask, send: remote.send, target, edit, now: new Date("2026-11-28T00:00:00Z") });

const update = (actor: typeof HUMAN | typeof PLANNER, input: Record<string, unknown>, remoteIssues?: RemoteIssueWriter) =>
  OPERATIONS.issue_update.run(store, actor, input, { projectDir: dir, remoteIssues });

async function refusal(call: Promise<unknown>): Promise<HandlerError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal, but the change was made");
}

describe("a change to a mirrored issue", () => {
  test("the Human's close goes to the remote first, then is recorded as the Human's", async () => {
    const id = mirrored();
    const remote = takingRemote();
    const result = (await update(HUMAN, { id, state: "closed" }, writerOf(remote))) as { changed: string[] };
    expect(result.changed).toEqual(["state"]);
    expect(remote.sent).toEqual([{ host: "github.com", path: "repos/trustmybot/tmb/issues/1", method: "PATCH", fields: { state: "closed" } }]);
    expect(store.getIssue(id)!.state).toBe("closed");
    const last = store.history(id).at(-1)!;
    expect(last.actor).toEqual(HUMAN);
    expect(last.data).toEqual({ state: "closed", state_reason: "completed", remote_updated_at: "2026-11-28T00:00:00Z" });
  });

  test("the next poll finds the change already in the record and writes no event for it", async () => {
    const id = mirrored();
    await update(HUMAN, { id, state: "closed", title: "Mirror it", milestone: "Level 2" }, writerOf(takingRemote()));
    const events = store.history(id).length;
    const count = new Folder(store, ".").fold(
      remoteNow({ state: "closed", stateReason: "completed", title: "Mirror it", milestoneRemoteId: "M2", remoteUpdatedAt: "2026-11-28T00:00:00Z" }),
    );
    expect(count.updated).toBe(0);
    expect(store.history(id)).toHaveLength(events);
  });

  test("the planner's change takes the same path and names the planner", async () => {
    const id = mirrored();
    const remote = takingRemote();
    const session = new ToolSession(dir, "claude-code", false, undefined, undefined, undefined, undefined, writerOf(remote));
    try {
      const answer = await session.call("issue_update", { id, body: "a new body" });
      expect(answer.isError).toBeUndefined();
    } finally {
      session.close();
    }
    expect(remote.sent.map((change) => change.fields)).toEqual([{ body: "a new body" }]);
    expect(store.getIssue(id)!.body).toBe("a new body");
    expect(store.history(id).at(-1)!.actor).toEqual(PLANNER);
  });

  test("a milestone is sent by its number on the remote, found by its id, and recorded by its row", async () => {
    const id = mirrored();
    const remote = takingRemote();
    await update(HUMAN, { id, milestone: "Level 2" }, writerOf(remote));
    expect(remote.asked).toEqual(["repos/trustmybot/tmb/milestones?state=all&per_page=100"]);
    expect(remote.sent[0]!.fields).toEqual({ milestone: 2 });
    expect(store.getIssue(id)!.milestone).toBe("Level 2");
    takeOutsideChanges(store);
    await update(HUMAN, { id, milestone: "" }, writerOf(remote));
    expect(remote.sent[1]!.fields).toEqual({ milestone: null });
    expect(store.getIssue(id)!.milestone).toBeNull();
    expect(takeOutsideChanges(store)).toContain(": milestone removed, by the Human");
  });

  test("a milestone the record does not hold for that remote is refused before anything is sent", async () => {
    const id = mirrored();
    const remote = takingRemote();
    const refused = await refusal(update(HUMAN, { id, milestone: "Level 9" }, writerOf(remote)));
    expect(refused.message).toContain('no milestone named "Level 9"');
    expect(remote.sent).toEqual([]);
  });

  test("a change the remote does not take is refused, says why, and leaves the record unchanged", async () => {
    const id = mirrored();
    const before = store.history(id).length;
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
      const send: Send = async () => answer;
      const refused = await refusal(update(HUMAN, { id, state: "closed" }, writerOf({ send, ask: takingRemote().ask })));
      expect(refused.code).toBe("refused");
      expect(refused.message).toMatch(why);
      expect(refused.message).toContain("The record is unchanged.");
    }
    expect(store.getIssue(id)!.state).toBe("open");
    expect(store.history(id)).toHaveLength(before);
  });

  test("with no way to the remote, or once the issue is gone from it, nothing is changed", async () => {
    const id = mirrored();
    expect((await refusal(update(HUMAN, { id, state: "closed" }))).message).toContain("cannot reach the remote");
    store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "issue", id, { remote_gone_at: "2026-11-27T00:00:00Z" });
    const remote = takingRemote();
    expect((await refusal(update(HUMAN, { id, state: "closed" }, writerOf(remote)))).message).toContain("gone from the remote");
    expect(remote.sent).toEqual([]);
    expect(store.getIssue(id)!.state).toBe("open");
  });
});

describe("a status written to a mirrored issue", () => {
  const target = { remote: REMOTE, url: URL1, remoteUpdatedAt: null };
  const now = new Date("2026-11-28T00:00:00Z");
  const asking = (issue: Record<string, unknown>, paths: string[] = []): Ask => async (request) => (paths.push(request.path), printed(200, issue));
  const sending = (sent: Change[], answer: Record<string, unknown>): Send => async (change) => (sent.push(change), printed(200, answer));

  test("goes in the same PATCH as GitHub's name for it, and the answer carries the status the remote shows", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({ ask: asking(rawIssue()), send: sending(sent, rawIssue({ status: { name: "In progress" } })), target, edit: { status: "in_progress", title: "T" }, now });
    expect(sent.map((change) => change.fields)).toEqual([{ title: "T", status: "In progress" }]);
    expect(answer).toMatchObject({ ok: true, issue: { status: "in_progress" } });
  });

  test("with onlyFrom, reads the issue once and writes when the remote shows a status of the list, or none when the list holds null", async () => {
    const sent: Change[] = [];
    const paths: string[] = [];
    const edit = { status: "in_review" as const, onlyFrom: ["todo", "in_progress", null] };
    const first = await writeIssue({ ask: asking(rawIssue({ status: { name: "In progress" } }), paths), send: sending(sent, rawIssue({ status: { name: "In review" } })), target, edit, now });
    expect(first).toMatchObject({ ok: true, issue: { status: "in_review" } });
    await writeIssue({ ask: asking(rawIssue(), paths), send: sending(sent, rawIssue()), target, edit, now });
    expect(sent.map((change) => change.fields)).toEqual([{ status: "In review" }, { status: "In review" }]);
    expect(paths).toEqual(["repos/trustmybot/tmb/issues/1", "repos/trustmybot/tmb/issues/1"]);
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
        send: sending([], rawIssue({ updated_at: "2026-11-28T00:00:00Z" })),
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

  test("a close recorded from the remote's answer brings its status in at once", async () => {
    const id = mirrored();
    const done = { ...takingRemote(), send: (async () => printed(200, rawIssue({ state: "closed", state_reason: "completed", status: { name: "Done" }, updated_at: "2026-11-28T00:00:00Z" }))) as Send };
    await update(HUMAN, { id, state: "closed" }, writerOf(done));
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ state: "closed", status: "done" });
  });

  test("a close answered with a status off the list is recorded without it, and does not throw", async () => {
    const id = mirrored();
    const odd = { ...takingRemote(), send: (async () => printed(200, rawIssue({ state: "closed", state_reason: "completed", status: { name: "Shipped" }, updated_at: "2026-11-28T00:00:00Z" }))) as Send };
    await update(HUMAN, { id, state: "closed" }, writerOf(odd));
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ state: "closed", status: null });
  });
});

describe("a change to a mirrored issue that a teammate changed on GitHub since the last sync", () => {
  const target = { remote: REMOTE, url: URL1, remoteUpdatedAt: "2026-11-27T00:00:00Z" };
  const now = new Date("2026-11-28T00:00:00Z");
  const asking = (issue: Record<string, unknown>, paths: string[] = []): Ask => async (request) => (paths.push(request.path), printed(200, issue));

  test("reads the remote issue first and sends no PATCH when its updated_at differs from the record's", async () => {
    const sent: Change[] = [];
    const paths: string[] = [];
    const send: Send = async (change) => (sent.push(change), printed(200, rawIssue()));
    const answer = await writeIssue({ ask: asking(rawIssue({ updated_at: "2026-11-27T12:00:00Z" }), paths), send, target, edit: { body: "mine" }, now });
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

  test("a record with no remote time to compare writes without reading the issue", async () => {
    const paths: string[] = [];
    const send: Send = async () => printed(200, rawIssue());
    const answer = await writeIssue({ ask: asking(rawIssue(), paths), send, target: { ...target, remoteUpdatedAt: null }, edit: { body: "mine" }, now });
    expect(answer.ok).toBe(true);
    expect(paths).toEqual([]);
  });

  test("through the engine, the record keeps its text and its time", async () => {
    const id = mirrored();
    const before = store.history(id).length;
    const remote = takingRemote();
    const ask: Ask = async () => printed(200, rawIssue({ updated_at: "2026-11-27T12:00:00Z" }));
    const refused = await refusal(update(HUMAN, { id, body: "mine" }, writerOf({ send: remote.send, ask })));
    expect(refused.code).toBe("refused");
    expect(refused.message).toContain("changed on GitHub since the last sync");
    expect(remote.sent).toEqual([]);
    expect(store.history(id)).toHaveLength(before);
  });
});

describe("a local issue", () => {
  test("is recorded only: nothing is sent", async () => {
    const id = store.createIssue(HUMAN, { title: "Mine" });
    const remote = takingRemote();
    await update(HUMAN, { id, state: "closed", title: "Still mine" }, writerOf(remote));
    expect(remote.sent).toEqual([]);
    expect(store.getIssue(id)).toMatchObject({ state: "closed", title: "Still mine" });
  });

  test("a note or a decision on a mirrored issue stays local", async () => {
    const id = mirrored();
    const remote = takingRemote();
    const session = new ToolSession(dir, "claude-code", false, undefined, undefined, undefined, undefined, writerOf(remote));
    try {
      await session.call("issue_note", { issue_id: id, kind: "decision", body: "keep it local" });
    } finally {
      session.close();
    }
    expect(remote.sent).toEqual([]);
    expect(store.listComments(id).map((one) => one.kind)).toEqual(["decision"]);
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

describe("creating a local issue on its remote (trustmybot/tmb#409)", () => {
  const repo = { host: "github.com", owner: "trustmybot", name: "tmb" };
  const now = new Date("2026-11-28T00:00:00Z");
  const create = (send: Send, ask: Ask = async () => printed(200, []), milestone: { remoteId: string } | null = null, more: { labels?: string[]; assignees?: string[] } = {}) =>
    createIssue({ ask, send, repo, issue: { title: "Publish me", body: "the body", milestone, labels: more.labels ?? [], assignees: more.assignees ?? [] }, now });

  test("POSTs the title and body only, and answers the new issue's node id, number and url", async () => {
    const sent: Change[] = [];
    const answer = await create(async (change) => (sent.push(change), printed(201, { node_id: "I_9", number: 9, html_url: "https://github.com/trustmybot/tmb/issues/9" })));
    expect(sent).toEqual([{ host: "github.com", path: "repos/trustmybot/tmb/issues", method: "POST", fields: { title: "Publish me", body: "the body" } }]);
    expect(answer).toEqual({ ok: true, published: { remote: REMOTE, remoteId: "I_9", remoteUrl: "https://github.com/trustmybot/tmb/issues/9", number: 9, labels: [], assignees: [] } });
  });

  test("labels go by name and assignees by login, and the answer names the ones the created issue shows", async () => {
    const sent: Change[] = [];
    const send: Send = async (change) => (
      sent.push(change), printed(201, { node_id: "I_9", number: 9, html_url: "u", labels: [{ id: 1, name: "bug" }, { id: 2, name: "area/cli" }], assignees: [{ login: "octocat" }] })
    );
    const answer = await create(send, undefined, null, { labels: ["bug", "area/cli"], assignees: ["octocat", "ghost"] });
    expect(sent[0]?.fields).toEqual({ title: "Publish me", body: "the body", labels: ["bug", "area/cli"], assignees: ["octocat", "ghost"] });
    expect(answer).toEqual({ ok: true, published: { remote: REMOTE, remoteId: "I_9", remoteUrl: "u", number: 9, labels: ["bug", "area/cli"], assignees: ["octocat"] } });
  });

  test("an answer with no label or assignee lists, or odd entries in them, shows none", async () => {
    const bare = await create(async () => printed(201, { node_id: "I_9", number: 9, html_url: "u" }), undefined, null, { labels: ["bug"] });
    expect(bare).toMatchObject({ ok: true, published: { labels: [], assignees: [] } });
    const odd = await create(async () => printed(201, { node_id: "I_9", number: 9, html_url: "u", labels: ["bug", null, { name: 3 }], assignees: {} }), undefined, null, { labels: ["bug"] });
    expect(odd).toMatchObject({ ok: true, published: { labels: [], assignees: [] } });
  });

  test("a milestone is sent by its number, found by its id; one gone from the remote stops the create", async () => {
    const sent: Change[] = [];
    const ask: Ask = async () => printed(200, [{ node_id: "M2", number: 2 }]);
    const send: Send = async (change) => (sent.push(change), printed(201, { node_id: "I_9", number: 9, html_url: "u" }));
    expect((await create(send, ask, { remoteId: "M2" })).ok).toBe(true);
    expect(sent[0]?.fields).toEqual({ title: "Publish me", body: "the body", milestone: 2 });
    expect(await create(send, ask, { remoteId: "M9" })).toEqual({ ok: false, why: "the milestone is gone from GitHub; the next sync brings that in" });
    expect(sent).toHaveLength(1);
  });

  test("a refusal names its cause: no gh, no sign-in, no repository, no write access, a throw", async () => {
    expect(await create(async () => ({ sent: false, why: "no_client", said: "" }))).toMatchObject({ ok: false, why: expect.stringContaining("is not installed") });
    expect(await create(async () => ({ sent: false, why: "no_sign_in", said: "" }))).toMatchObject({ ok: false, why: expect.stringContaining("not signed in") });
    expect(await create(async () => printed(404, { message: "Not Found" }))).toMatchObject({ ok: false, why: expect.stringContaining("does not show trustmybot/tmb to your account") });
    expect(await create(async () => printed(403, { message: "Forbidden" }))).toMatchObject({ ok: false, why: expect.stringContaining("no write access") });
    expect(await create(async () => printed(410, { message: "Issues are disabled" }))).toMatchObject({ ok: false, why: "issues are turned off in trustmybot/tmb on GitHub" });
    expect(
      await create(async () => {
        throw new Error("spawn failed");
      }),
    ).toEqual({ ok: false, why: "gh failed: spawn failed" });
  });

  test("an answer that names no issue says the issue may be on the remote already", async () => {
    const answer = await create(async () => printed(201, { message: "odd" }));
    expect(answer).toMatchObject({ ok: false, why: expect.stringContaining("may have been created on trustmybot/tmb") });
  });

  test("sends the fields as JSON on stdin with POST, never as flags", () => {
    expect(ghSendArgs({ host: "github.com", path: "repos/o/r/issues", method: "POST", fields: { title: "-f x" } })).toEqual(["api", "--include", "--hostname", "github.com", "--method", "POST", "--input", "-", "repos/o/r/issues"]);
  });
});

describe("posting a note or a decision as a comment on its published issue (trustmybot/tmb#409)", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const COMMENT_URL = `${URL1}#issuecomment-42`;
  const post = (send: Send, url: string | null = URL1, remote = REMOTE) => createComment({ send, target: { remote, url }, body: "**the** note\n\nas written", now });

  test("POSTs the body unchanged to the issue's comments, and answers the comment's node id and url", async () => {
    const sent: Change[] = [];
    const answer = await post(async (change) => (sent.push(change), printed(201, { node_id: "IC_42", html_url: COMMENT_URL })));
    expect(sent).toEqual([{ host: "github.com", path: "repos/trustmybot/tmb/issues/1/comments", method: "POST", fields: { body: "**the** note\n\nas written" } }]);
    expect(answer).toEqual({ ok: true, published: { remote: REMOTE, remoteId: "IC_42", remoteUrl: COMMENT_URL } });
  });

  test("an issue with no address on the remote sends nothing", async () => {
    const sent: Change[] = [];
    const send: Send = async (change) => (sent.push(change), printed(201, {}));
    expect(await post(send, null)).toEqual({ ok: false, why: "the record holds no address for its issue on the remote" });
    expect(await post(send, URL1, "not-a-remote")).toEqual({ ok: false, why: "the record holds no address for its issue on the remote" });
    expect(sent).toEqual([]);
  });

  test("a refusal names its cause: no gh, no sign-in, a deleted issue, no write access, a throw", async () => {
    expect(await post(async () => ({ sent: false, why: "no_client", said: "" }))).toMatchObject({ ok: false, why: expect.stringContaining("is not installed") });
    expect(await post(async () => ({ sent: false, why: "no_sign_in", said: "" }))).toMatchObject({ ok: false, why: expect.stringContaining("not signed in") });
    expect(await post(async () => printed(404, { message: "Not Found" }))).toMatchObject({ ok: false, why: expect.stringContaining("does not show this issue to your account") });
    expect(await post(async () => printed(403, { message: "Forbidden" }))).toMatchObject({ ok: false, why: expect.stringContaining("no write access") });
    expect(await post(async () => printed(410, { message: "Gone" }))).toEqual({ ok: false, why: "the issue was deleted on GitHub" });
    expect(
      await post(async () => {
        throw new Error("spawn failed");
      }),
    ).toEqual({ ok: false, why: "gh failed: spawn failed" });
  });

  test("an answer that names no comment says the comment may be on the remote already", async () => {
    expect(await post(async () => printed(201, { message: "odd" }))).toMatchObject({ ok: false, why: expect.stringContaining("may have been created on trustmybot/tmb#1") });
  });
});
