// The write of a change to a mirrored issue on its remote: what it sends and what it answers, on made-up
// answers in the shape `gh api --include` prints: no network, no `gh`, nothing written to any real repository.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, type Ask, type Change, type Send, writeIssue } from "../../../src/syncer/index.ts";
import { ghSendArgs, readGhOutput } from "../../../src/syncer/transport.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
const TARGET = { remote: REMOTE, url: URL1, remoteUpdatedAt: null };

describe("a change written to the remote", () => {
  test("a close and a reopen send exactly the state, to the issue's own address", async () => {
    const remote = takingRemote();
    const to = { host: "github.com", path: "repos/trustmybot/tmb/issues/1", method: "PATCH" as const };
    const closed = await writeIssue({ ask: remote.ask, send: remote.send, target: TARGET, edit: { state: "closed" }, now: NOW });
    // The author goes back too: an attribution line counts only on the account's own post.
    expect(closed).toMatchObject({ ok: true, issue: { state: "closed", stateReason: "completed", author: "octocat" } });
    const reopened = await writeIssue({ ask: remote.ask, send: remote.send, target: TARGET, edit: { state: "open" }, now: NOW });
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
    await writeIssue({ ask: remote.ask, send: remote.send, target: TARGET, edit: { milestone: null }, now: NOW });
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

describe("a status written to a mirrored issue", () => {
  const target = { remote: REMOTE, url: URL1, remoteUpdatedAt: null };
  const now = new Date("2026-11-28T00:00:00Z");
  const asking = (issue: Record<string, unknown>, paths: string[] = []): Ask => async (request) => (paths.push(request.path), printed(200, issue));
  const sending = (sent: Change[], answer: Record<string, unknown>): Send => async (change) => (sent.push(change), printed(200, answer));

  test("goes in the same PATCH as GitHub's name for it, and the answer carries the status the remote shows", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({ ask: asking(rawIssue()), send: sending(sent, rawIssue({ status: { name: "In progress", category: "started" } })), target, edit: { status: "in_progress", title: "T" }, now });
    expect(sent.map((change) => change.fields)).toEqual([{ title: "T", status: "In progress" }]);
    expect(answer).toMatchObject({ ok: true, issue: { status: "in_progress", statusCategory: "started" } });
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
});

describe("labels, a type and assignees written to a mirrored issue", () => {
  const sending = (sent: Change[], answer: Record<string, unknown>): Send => async (change) => (sent.push(change), printed(200, answer));
  const noAsk: Ask = async () => {
    throw new Error("nothing is read for this change");
  };
  // A whole-list write needs the remote's update time from the last sync; the read before the write finds it unchanged.
  const synced = { ...TARGET, remoteUpdatedAt: "2026-11-27T00:00:00Z" };
  const unchanged: Ask = async () => printed(200, rawIssue());
  // GitHub answers labels and assignees as objects and the type as an object with its name.
  const held = rawIssue({ labels: [{ name: "bug", color: "d73a4a", description: null }, { name: "area/sync" }], assignees: [{ login: "octocat" }], type: { id: 1, node_id: "IT_1", name: "Bug", description: null }, updated_at: "2026-11-28T00:00:00Z" });

  test("go in one PATCH, each list whole and the type by its name, and the answer carries what the remote holds", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({ ask: unchanged, send: sending(sent, held), target: synced, edit: { labels: ["area/sync", "bug"], assignees: ["octocat"], type: "Bug" }, now: NOW });
    expect(sent).toEqual([{ host: "github.com", path: "repos/trustmybot/tmb/issues/1", method: "PATCH", fields: { labels: ["area/sync", "bug"], assignees: ["octocat"], type: "Bug" } }]);
    expect(answer).toMatchObject({ ok: true, issue: { labels: ["bug", "area/sync"], assignees: ["octocat"], type: "Bug", remoteUpdatedAt: "2026-11-28T00:00:00Z" } });
  });

  test("an empty list and a null type are sent as they are, to clear each", async () => {
    const sent: Change[] = [];
    const answer = await writeIssue({ ask: unchanged, send: sending(sent, rawIssue({ type: null })), target: synced, edit: { labels: [], assignees: [], type: null }, now: NOW });
    expect(sent[0]!.fields).toEqual({ labels: [], assignees: [], type: null });
    expect(answer).toMatchObject({ ok: true, issue: { labels: [], assignees: [], type: null } });
  });

  test("an edit that names none of them sends none of them", async () => {
    const sent: Change[] = [];
    await writeIssue({ ask: noAsk, send: sending(sent, held), target: TARGET, edit: { title: "T" }, now: NOW });
    expect(sent[0]!.fields).toEqual({ title: "T" });
  });

  test("one the remote refuses, or that fails on the way, says why", async () => {
    const answers: [Answer, RegExp][] = [
      [printed(422, { message: "Validation Failed" }), /GitHub refused the change: Validation Failed/],
      [printed(403, { message: "Must have admin rights to Repository." }), /no write access there/],
      [{ sent: false, why: "no_network", said: "dial tcp: no such host" }, /GitHub could not be reached/],
    ];
    for (const [answer, why] of answers) {
      const written = await writeIssue({ ask: unchanged, send: async () => answer, target: synced, edit: { labels: ["bug"], type: "Bug", assignees: ["octocat"] }, now: NOW });
      expect(written).toMatchObject({ ok: false, why: expect.stringMatching(why) });
    }
  });

  test("labels or assignees for a record with no remote update time are refused before anything is read or sent, saying what to do", async () => {
    const sent: Change[] = [];
    for (const [edit, lists] of [
      [{ labels: ["bug"] }, "labels"],
      [{ assignees: ["octocat"] }, "assignees"],
      [{ title: "T", labels: [], assignees: [] }, "labels or assignees"],
    ] as const) {
      const answer = await writeIssue({ ask: noAsk, send: sending(sent, held), target: TARGET, edit, now: NOW });
      expect(answer).toEqual({ ok: false, why: `the record holds no update time for it from the remote, so tmb cannot tell whether its ${lists} changed there since the last sync; run \`tmb sync\`, then make the change again` });
    }
    expect(sent).toEqual([]);
  });

  test("a type, title, body, state, status or milestone for a record with no remote update time is written as before, with no read of the issue", async () => {
    const sent: Change[] = [];
    const milestones = takingRemote();
    for (const edit of [{ type: "Bug" }, { type: null }, { title: "T" }, { body: "B" }, { state: "closed" }, { status: "in_progress" }, { milestone: null }] as const) {
      const answer = await writeIssue({ ask: noAsk, send: sending(sent, held), target: TARGET, edit, now: NOW });
      expect(answer.ok).toBe(true);
    }
    expect((await writeIssue({ ask: milestones.ask, send: sending(sent, held), target: TARGET, edit: { milestone: { remoteId: "M2" } }, now: NOW })).ok).toBe(true);
    expect(sent.map((change) => change.fields)).toEqual([{ type: "Bug" }, { type: null }, { title: "T" }, { body: "B" }, { state: "closed" }, { status: "In progress" }, { milestone: null }, { milestone: 2 }]);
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
