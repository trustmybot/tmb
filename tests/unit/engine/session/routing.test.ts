// Which planner sessions hear of a change made outside their chats: the rules, each change once to each session picked, the
// session it waits for, and the position an older tmb kept (trustmybot/tmb#1146).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, openProjectStore, projectDbPath, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { oneWordName, routeOutsideChanges, takeOutsideChanges, takePendingNews } from "../../../../src/engine/session/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

let project: string;
let store: Store;
/** The sessions whose tool server is connected: the open ones. */
let connected: string[];
let a: string;
let b: string;
let c: string;

const session = (name: string): string => store.openSession({ host: "host-a", hostSessionId: name, role: "planner" });
const by = (id: string): Actor => ({ ...PLANNER, session: id }) as Actor;
const connections = () => ({ sessions: connected.map((hostSessionId) => ({ host: "host-a", hostSessionId })), unnamed: false, namingHosts: ["host-a"] });
const ask = (id: string, on: Store = store): string => {
  routeOutsideChanges(on, id, { connections });
  return takeOutsideChanges(on, id);
};
const lines = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("- "));

function onDatabase<T>(work: (db: Database) => T): T {
  const db = new Database(projectDbPath(project));
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** Who has a delivery of the newest change and by which rule, once `a` asked. */
function routedTo(): Record<string, string | null> {
  routeOutsideChanges(store, a, { connections });
  const newest = store.history(changed).at(-1)!.id;
  return Object.fromEntries(store.deliveries.ofEvents([newest]).map(({ sessionId, rule }) => [store.getSession(sessionId)!.hostSessionId, rule]));
}
let changed = "";
/** The user's note on an issue, the change most tests route. */
const note = (issueId: string, body = "Look at this"): void => {
  changed = store.appendComment(HUMAN, { issueId, kind: "note", body });
};
/** A comment on the remote, by an account with this association to the repo. */
const comment = (issueId: string, body: string, association: string, author = "mia"): void => {
  changed = store.mirror.createMirrored(SYNCER, "comment", { issue_id: issueId, kind: "comment", body, url: `https://${REMOTE}/issues/1#c${body.length}${author}`, remote: REMOTE, remote_id: `C${body}${author}`, remote_author: author, author_association: association });
};
const issue = (title = "Export", labels: string[] = []): string => store.createIssue(HUMAN, { title, labels });
const task = (id: string, issueId: string, extra: { state?: string; featureId?: string } = {}): string => store.appendTask(by(id), { issueId, title: "Work", ...extra });

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-routing-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  [a, b, c] = ["a", "b", "c"].map(session) as [string, string, string];
  connected = ["a", "b", "c"];
  ask(a);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("the rules, combined", () => {
  test("only_open: the one open session gets it, whatever a closed one did", () => {
    const id = issue();
    task(b, id);
    connected = ["a"];
    note(id, "for bro:b");
    expect(routedTo()).toEqual({ a: "only_open" });
  });

  test("only_open and all with no connection to read: recent activity says who is open", () => {
    note(issue());
    routeOutsideChanges(store, a);
    expect(store.deliveries.ofEvents([store.newestEventId()!]).map(({ rule }) => rule)).toEqual(["all", "all", "all"]);
  });

  test("named: the user, the project's account and a member reach the session by its name or its host's name; a stranger reaches nobody by it", () => {
    store.sessions.setName(PLANNER, b, "Billing", "user");
    store.sessions.setHostName(PLANNER, c, "Code Review");
    const id = issue();
    note(id, "bro:billing, please look");
    expect(routedTo()).toEqual({ b: "named" });
    note(id, "ask BRO:code-review.");
    expect(routedTo()).toEqual({ c: "named" });
    note(id, "bro:billing and bro:code-review");
    expect(routedTo()).toEqual({ b: "named", c: "named" });
    comment(id, "bro:billing as a member", "MEMBER");
    expect(routedTo()).toEqual({ b: "named" });
    writeSetting(store, HUMAN, "account", "zax");
    comment(id, "bro:billing as the account", "NONE", "zax");
    expect(routedTo()).toEqual({ b: "named" });
    task(a, id);
    comment(id, "bro:billing as a stranger", "NONE");
    expect(routedTo()).toEqual({ a: "doing" });
    note(id, "bro:nobody and embro:billing");
    expect(routedTo()).toEqual({ a: "doing" });
  });

  test("named: a name in any script, and a closed session by its exact name, which each open one is told of", () => {
    store.sessions.setName(PLANNER, b, "计费", "user");
    store.sessions.setHostName(PLANNER, c, "Code Review");
    const id = issue();
    note(id, "请 bro:计费 看一下");
    expect(routedTo()).toEqual({ b: "named" });
    connected = ["a"];
    session("d");
    connected = ["a", "d"];
    note(id, "bro:计费");
    expect(routedTo()).toEqual({ a: "waits_for_other", b: "named", d: "waits_for_other" });
    note(id, "bro:code-review");
    expect(routedTo()).toEqual({ a: "all", d: "all" });
  });

  test("combined: named, doing and label each add their sessions, once each under the first rule, and past work adds none beside a named or doing one", () => {
    store.sessions.setName(PLANNER, a, "alpha", "user");
    store.setSessionAreas(PLANNER, a, ["area/dashboard"]);
    store.setSessionAreas(PLANNER, b, ["area/dashboard"]);
    session("d");
    connected.push("d");
    const id = issue("Both", ["area/dashboard"]);
    store.appendComment(by(c), { issueId: id, kind: "note", body: "Seen" });
    note(id);
    expect(routedTo()).toEqual({ c: "worked", a: "label", b: "label" });
    task(a, id);
    note(id);
    expect(routedTo()).toEqual({ a: "doing", b: "label" });
    note(id, "bro:alpha");
    expect(routedTo()).toEqual({ a: "named", b: "label" });
  });

  test("combined: a closed session the text names has it waiting beside the open ones picked, unless an open one goes by that name", () => {
    store.sessions.setName(PLANNER, b, "billing", "user");
    session("d");
    connected = ["a", "c", "d"];
    const id = issue();
    task(a, id);
    note(id, "bro:billing");
    expect(routedTo()).toEqual({ a: "doing", b: "named" });
    store.sessions.setHostName(PLANNER, c, "Billing");
    note(id, "bro:billing");
    expect(routedTo()).toEqual({ a: "doing", c: "named" });
  });

  test("the one-word form keeps letters and digits of any script and joins the rest with one hyphen", () => {
    expect(["Code Review", " --Fix #12: it! ", "计费 看板", "Été_2"].map(oneWordName)).toEqual(["code-review", "fix-12-it", "计费-看板", "été-2"]);
  });

  test("doing: an unfinished task, an open feature branch or a claimed request, each on the item", () => {
    const [one, two, three] = [issue("One"), issue("Two"), issue("Three")];
    task(b, one);
    note(one);
    expect(routedTo()).toEqual({ b: "doing" });
    // A done task leaves its feature branch open, which another session started.
    const featureId = store.createFeature(by(c), { name: "feat/two", baseBranch: "main", baseCommit: "abc1234" });
    task(b, two, { state: "done", featureId });
    note(two);
    expect(routedTo()).toEqual({ c: "doing" });
    const pullRequest = store.mirror.createMirrored(SYNCER, "pull_request", { repo_id: store.mirror.repoId(SYNCER, "."), url: `https://${REMOTE}/pull/7`, state: "open", checks: "pending", remote: REMOTE, remote_id: "P7", feature_id: featureId, link_source: "tmb" });
    changed = pullRequest;
    store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { checks: "success" });
    expect(routedTo()).toEqual({ c: "doing" });
    note(three);
    store.messages.claimChange(PLANNER, { aboutEvent: store.newestEventId()! }, b);
    expect(routedTo()).toEqual({ b: "doing" });
  });

  test("doing: each of several sessions gets it, and an abandoned or done task counts for none of them", () => {
    const id = issue();
    task(a, id);
    task(b, id);
    task(c, id, { state: "abandoned" });
    note(id);
    expect(routedTo()).toEqual({ a: "doing", b: "doing" });
  });

  test("worked: the latest task, note or decision on the issue, its parent or a sub-issue wins, and a label changes nothing", () => {
    const [parent, child, sub] = [issue("Parent"), issue("Child"), issue("Sub")];
    store.linkIssues(child, "parent", parent, HUMAN);
    store.linkIssues(sub, "parent", child, HUMAN);
    task(b, child, { state: "done" });
    note(child);
    expect(routedTo()).toEqual({ b: "worked" });
    store.appendComment(by(c), { issueId: parent, kind: "decision", body: "Ship it" });
    note(child);
    expect(routedTo()).toEqual({ c: "worked" });
    store.appendComment(by(b), { issueId: sub, kind: "note", body: "Seen" });
    store.updateIssue(by(c), child, { labels: ["bug"] });
    note(child);
    expect(routedTo()).toEqual({ b: "worked" });
  });

  test("label: the open sessions that own a label of the issue, tmb's or the user's own through the mapping", () => {
    store.setSessionAreas(PLANNER, b, ["area/dashboard"]);
    note(issue("Mine", ["area/dashboard"]));
    expect(routedTo()).toEqual({ b: "label" });
    note(issue("No label"));
    expect(routedTo()).toEqual({ a: "all", b: "all", c: "all" });
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/dashboard": "The pages" } } }, mapping: { "team: web": "area/dashboard" } } as never);
    store.setSessionAreas(PLANNER, c, ["area/dashboard"]);
    note(issue("Theirs", ["team: web"]));
    expect(routedTo()).toEqual({ b: "label", c: "label" });
  });

  test("all: a line says how many other sessions got it", () => {
    note(issue());
    expect(lines(ask(a))[0]).toEndWith("; also told to 2 other sessions");
  });

  test("counted: old items go to the open session active last, once", () => {
    // The record keeps times in milliseconds, so b's event gets one of its own.
    Bun.sleepSync(5);
    store.createIssue(by(b), { title: "b is active last" });
    store.mirror.createMirrored(SYNCER, "issue", { title: "Old", state: "open", remote: REMOTE, remote_id: "OLD", remote_url: `https://${REMOTE}/issues/99`, past: true });
    expect([a, c].map((id) => ask(id))).toEqual(["", ""]);
    expect(ask(b)).toContain("brought in 1 issue");
    expect(ask(b)).toBe("");
  });
});

describe("checks that fail after a merge", () => {
  const DEV = { remote: REMOTE, branch: "dev" };
  const failure = (remoteId: string, headCommit: string, pullRequestIds: string[]) => ({ remoteId, name: "test", workflow: "CI", headCommit, conclusion: "failure", endedAt: null, url: null, pullRequestIds });
  /** The pull request of a feature branch the session started. */
  const pullRequestOf = (id: string, number: number): string => {
    const feature_id = store.createFeature(by(id), { name: `feat/${number}`, baseBranch: "dev", baseCommit: "abc1234" });
    return store.mirror.createMirrored(SYNCER, "pull_request", { repo_id: store.mirror.repoId(SYNCER, "."), url: `https://${REMOTE}/pull/${number}`, state: "open", remote: REMOTE, remote_id: `P${number}`, feature_id, link_source: "tmb" });
  };
  const failed = () => store.failedChecks.pageFailedChecks({ limit: 10, offset: 0 }).checks[0]!;

  test("a base branch failure and its pass go to every open session, each with the change to claim", () => {
    const pull = pullRequestOf(b, 7);
    ask(a);
    store.failedChecks.recordBaseFailures(SYNCER, DEV, [failure("CR1", "c1", [pull])]);
    const claim = () => `claim it before you act on it: session_message claim with change ${store.history(failed().id).at(-1)!.id}; also told to 2 other sessions`;
    for (const id of [a, b, c]) {
      expect(lines(ask(id))).toEqual([expect.stringContaining(claim())]);
      expect(ask(id)).toBe("");
    }
    store.failedChecks.recordPasses(SYNCER, failed().id, { lastPass: null, nextPass: { commit: "c2", at: "2026-12-26T00:00:00Z" }, noPass: false });
    for (const id of [a, b, c]) expect(lines(ask(id))).toEqual([expect.stringMatching(/passes again on commit "c2"; .*claim with change /)]);
  });

  test("a merge queue failure goes to the sessions of each of its pull requests, once each, also when one is read later", () => {
    const [one, two, three] = [pullRequestOf(a, 7), pullRequestOf(b, 8), pullRequestOf(c, 9)];
    ask(a);
    store.failedChecks.recordQueueFailures(SYNCER, DEV, [failure("CR1", "c1", [one, two])]);
    changed = failed().id;
    expect(routedTo()).toEqual({ a: "doing", b: "doing" });
    expect(lines(ask(a))).toHaveLength(1);
    store.failedChecks.recordQueueFailures(SYNCER, DEV, [failure("CR1", "c1", [three])]);
    expect(routedTo()).toEqual({ c: "doing" });
    expect(ask(a)).toBe("");
    for (const id of [b, c]) expect(lines(ask(id))).toHaveLength(1);
  });

  test("a merge queue failure waits for the closed session of one pull request while the open one of another is told", () => {
    const pulls = [pullRequestOf(a, 7), pullRequestOf(b, 8)];
    ask(a);
    connected = ["a", "c"];
    store.failedChecks.recordQueueFailures(SYNCER, DEV, [failure("CR1", "c1", pulls)]);
    changed = failed().id;
    expect(routedTo()).toEqual({ a: "doing", b: "doing", c: "waits_for_other" });
  });
});

describe("telling", () => {
  test("each session picked is told once and the others never, in any order of asking", () => {
    for (const order of [[a, b, c], [c, b, a], [b, a, c]]) {
      const id = issue("Shared");
      task(a, id);
      task(b, id);
      order.forEach((each) => ask(each));
      note(id, "for both");
      const told = new Map(order.map((each) => [each, ask(each)]));
      expect(lines(told.get(a)!)).toEqual([expect.stringMatching(/"for both".*; also told to 1 other session$/)]);
      expect(lines(told.get(b)!)).toHaveLength(1);
      expect(told.get(c)).toBe("");
      expect(order.map((each) => ask(each))).toEqual(["", "", ""]);
    }
  });

  test("a change on an issue one session works on and another owns the label of reaches both, each told to claim it first, and no third", () => {
    store.setSessionAreas(PLANNER, b, ["area/dashboard"]);
    const id = issue("Shared", ["area/dashboard"]);
    task(a, id);
    [a, b, c].forEach((each) => ask(each));
    note(id, "for both");
    for (const each of [a, b]) expect(lines(ask(each))).toEqual([expect.stringMatching(/"for both".*; claim it before you act on it: session_message claim with change \w+; also told to 1 other session$/)]);
    expect([a, b, c].map((each) => ask(each))).toEqual(["", "", ""]);
  });

  test("two sessions asking at once route a change once", () => {
    note(issue());
    const events = store.outsideEvents(store.routedThrough()!, ["issue", "comment"]).length;
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    const other = opened.store;
    try {
      // The other session read the old position and waits for the lock while this one routes.
      const transaction = other.transaction.bind(other);
      let raced = false;
      other.transaction = ((work: () => unknown) => {
        if (!raced) {
          raced = true;
          routeOutsideChanges(store, a, { connections });
        }
        return transaction(work);
      }) as typeof other.transaction;
      routeOutsideChanges(other, b, { connections });
      expect(raced).toBe(true);
    } finally {
      other.close();
    }
    expect(onDatabase((db) => db.query("SELECT count(*) AS n FROM deliveries").get())).toEqual({ n: 3 * events });
    expect([a, b, c].map((id) => lines(ask(id)).length)).toEqual([events, events, events]);
  });

  test("a thread's state is compared with the state before the session's first untold change", () => {
    const pullRequest = store.mirror.createMirrored(SYNCER, "pull_request", { repo_id: store.mirror.repoId(SYNCER, "."), url: `https://${REMOTE}/pull/8`, state: "open", remote: REMOTE, remote_id: "P8" });
    const post = store.mirror.createMirrored(SYNCER, "comment", { pull_request_id: pullRequest, kind: "comment", body: "Why?", url: `https://${REMOTE}/pull/8#r1`, remote: REMOTE, remote_id: "R1", remote_author: "mia", author_association: "MEMBER", review_comment: true, minimized: false, thread_resolved: false });
    [a, b, c].forEach((id) => ask(id));
    store.mirror.updateMirrored(SYNCER, "comment", post, { thread_resolved: true });
    expect(ask(a)).toContain("review thread resolved");
    store.mirror.updateMirrored(SYNCER, "comment", post, { thread_resolved: false });
    expect(lines(ask(a))).toEqual([expect.stringContaining("review thread no longer resolved")]);
    expect(lines(ask(b))).toEqual([expect.stringContaining("review thread resolved"), expect.stringContaining("review thread no longer resolved")]);
  });
});

describe("waiting", () => {
  test("with no session asking, a change waits, and the next that asks routes it", () => {
    note(issue());
    connected = [];
    expect(lines(ask(b)).at(-1)).toContain("Look at this");
    expect([a, c].map((id) => store.deliveries.untold(id))).toEqual([[], []]);
  });

  test("a closed session that alone fits has it when it returns, and each open one gets a line that names it", () => {
    const id = issue();
    [a, b, c].forEach((each) => ask(each));
    task(b, id);
    store.sessions.setName(PLANNER, b, "billing", "user");
    connected = ["a", "c"];
    note(id);
    for (const open of [a, c]) expect(lines(ask(open))).toEqual([expect.stringMatching(/"Look at this".*; it waits for session "billing", not told of it yet$/)]);
    connected = ["a", "b", "c"];
    expect(lines(ask(b))).toEqual([expect.stringMatching(/"Look at this", by the user at \S+; claim it before you act on it: session_message claim with change \w+$/)]);
    expect([a, b, c].map((each) => ask(each))).toEqual(["", "", ""]);
  });

  test("an open session that worked on it or owns its label comes before a closed one that is doing it", () => {
    const id = issue();
    task(b, id);
    store.appendComment(by(c), { issueId: id, kind: "note", body: "Seen" });
    connected = ["a", "c"];
    note(id);
    expect(routedTo()).toEqual({ c: "worked" });
  });
});

describe("who asks, and from where", () => {
  test("a record upgraded from the old position tells what was untold and nothing twice", () => {
    const id = issue();
    note(id, "told by the older tmb");
    const told = store.newestEventId()!;
    note(id, "still untold");
    onDatabase((db) => {
      db.run("DELETE FROM meta WHERE key = 'routed_through'");
      db.query("INSERT INTO meta (key, value) VALUES ('planner_told_through', json_quote(?))").run(told);
    });
    expect(store.plannerToldThrough()).toBe(told);
    for (const each of [a, b, c]) expect(lines(ask(each))).toEqual([expect.stringContaining("still untold")]);
    expect(store.plannerToldThrough()).toBeNull();
    expect([a, b, c].map((each) => ask(each))).toEqual(["", "", ""]);
  });

  test("a worker's, a reviewer's, an unknown session's ask and one from a task's worktree route and tell nothing, and none is picked", () => {
    const id = issue();
    ask(a);
    const worktree = store.openSession({ host: "host-a", hostSessionId: "in-worktree", role: "planner", startedInTask: task(a, id, { state: "done" }) });
    const others = [...["worker", "reviewer"].map((role) => store.openSession({ host: "host-a", hostSessionId: role, role })), worktree];
    connected = ["a", "b", "c", "worker", "reviewer", "in-worktree"];
    const before = store.routedThrough();
    note(id);
    for (const each of others) expect(ask(each)).toBe("");
    expect(takeOutsideChanges(store, null)).toBe("");
    routeOutsideChanges(store, null, { connections });
    expect(handleEvent({ type: "planner-turn", projectDir: project, host: "host-a", hostSessionId: "not-in-the-record" }).context).toBe("");
    expect(store.routedThrough()).toBe(before);
    ask(a);
    expect(store.deliveries.ofEvents([store.newestEventId()!]).map(({ sessionId }) => sessionId).toSorted()).toEqual([a]);
    expect(others.map((each) => store.deliveries.untold(each))).toEqual([[], [], []]);
  });

  test("a session start and a turn of two sessions each tell it once", () => {
    note(issue("Told at the start"));
    const event = { projectDir: project, host: "host-a", connections } as const;
    const start = handleEvent({ type: "session-start", ...event, hostSessionId: "a", unattended: false }).context;
    expect(start).toContain("Look at this");
    expect(handleEvent({ type: "planner-turn", ...event, hostSessionId: "a" }).context).toBe("");
    expect(handleEvent({ type: "planner-turn", ...event, hostSessionId: "b", runner: "worker" }).context).toBe("");
    expect(handleEvent({ type: "planner-turn", ...event, hostSessionId: "b" }).context).toContain("Look at this");
  });
});

describe("the user's changes that GitHub did not take", () => {
  const mirroredIssue = (): { issueId: string } => {
    const remoteId = `I${store.newestEventId()}`;
    return { issueId: store.mirror.createMirrored(SYNCER, "issue", { title: "Export", state: "open", remote: REMOTE, remote_id: remoteId, remote_url: `https://${REMOTE}/issues/${remoteId}` }) };
  };
  /** A mirrored issue with a change of its title. */
  const edit = (state: "waiting" | "sending" = "waiting"): { issueId: string; id: string } => {
    const { issueId } = mirroredIssue();
    const sendingUntil = state === "sending" ? new Date(Date.now() + 60_000).toISOString() : undefined;
    return { issueId, id: store.pendingChanges.keep(HUMAN, { issueId, field: "title", value: "Mine", base: "Old", baseUpdatedAt: null, askedAt: new Date().toISOString(), state, why: null, theirs: null, sendingUntil }).id };
  };
  const giveWay = (id: string): void => store.pendingChanges.update(SYNCER, id, { state: "superseded", why: "newer" });
  const askPending = (id: string): string => {
    routeOutsideChanges(store, id, { connections });
    return takePendingNews(store, id, false);
  };
  /** The record as an older tmb left it, with these positions and no other. */
  const setPositions = (positions: Record<string, string>): void =>
    onDatabase((db) => {
      db.run("DELETE FROM meta WHERE key LIKE '%_through'");
      for (const [key, at] of Object.entries(positions)) db.query("INSERT INTO meta (key, value) VALUES (?, json_quote(?))").run(key, at);
    });

  test("one that began to wait and one that gave way are told once to the session the rules pick by its issue, and to no other", () => {
    const { issueId, id } = edit("sending");
    task(b, issueId);
    expect([a, b, c].map(askPending)).toEqual(["", "", ""]);
    store.pendingChanges.update(HUMAN, id, { state: "waiting" });
    expect(askPending(a)).toBe("");
    expect(askPending(b)).toContain("Waiting for GitHub: 1.");
    expect([a, b, c].map(askPending)).toEqual(["", "", ""]);
    giveWay(id);
    expect(askPending(c)).toBe("");
    // The other news of the session neither tells it nor marks it told.
    takeOutsideChanges(store, b);
    expect(lines(askPending(b))).toEqual([expect.stringContaining(`title of ${issueId}`)]);
    expect([a, b, c].map(askPending)).toEqual(["", "", ""]);
    expect(store.deliveries.ofEvents(store.history(id).map((event) => event.id)).map(({ sessionId, rule }) => [sessionId, rule])).toEqual([[b, "doing"], [b, "doing"]]);
  });

  test("somebody else's edit of a title or of a comment is told once to the session the rules pick by its issue, and to no other", () => {
    const { issueId } = mirroredIssue();
    task(b, issueId);
    const commentId = store.appendComment(HUMAN, { issueId, kind: "note", body: "Mine" });
    for (const [owner, field] of [[{ issueId }, "title"], [{ commentId }, "body"]] as const) {
      store.remoteEdits.arrive(SYNCER, owner, { field, inForce: "Mine", theirs: "Theirs", attribution: { decided_by: null, agent_family: null }, address: "a", remoteUpdatedAt: null });
      expect([a, b, c].map(askPending)).toEqual(["", "", ""]);
      store.remoteEdits.judge(SYNCER, store.remoteEdits.liveOf(owner, field)!, { state: "open", editors: [{ login: "ann", at: "2026-12-01T00:00:00Z", yours: false }], sure: true });
      expect([a, c].map(askPending)).toEqual(["", ""]);
      expect(lines(askPending(b))).toEqual([expect.stringContaining('"ann" edited the')]);
      expect(askPending(b)).toBe("");
    }
  });

  test("one that no rule gives to fewer sessions is told once to each open one; one GitHub took gets no delivery", () => {
    const taken = edit("sending").id;
    store.pendingChanges.update(HUMAN, taken, { state: "applied" });
    const { issueId, id } = edit();
    giveWay(id);
    connected = ["a", "b"];
    for (const each of [a, b]) expect(lines(askPending(each))).toEqual([expect.stringContaining(`title of ${issueId}`)]);
    expect([a, b].map(askPending)).toEqual(["", ""]);
    expect(store.deliveries.ofEvents(store.history(taken).map((event) => event.id))).toEqual([]);
  });

  test("a record upgraded from both old positions tells each untold change of either kind once, and keeps one position", () => {
    const [told, untold] = [edit(), edit()];
    note(untold.issueId, "outside, told");
    const outsideTold = store.newestEventId()!;
    giveWay(told.id);
    // Between the two old positions: each kind starts at its own, not at the other's.
    note(untold.issueId, "outside, untold");
    const pendingTold = store.newestEventId()!;
    giveWay(untold.id);
    setPositions({ planner_told_through: outsideTold, pending_told_through: pendingTold });
    for (const each of [a, b, c]) {
      expect(lines(askPending(each))).toEqual([expect.stringContaining(`title of ${untold.issueId}`)]);
      expect(lines(takeOutsideChanges(store, each))).toEqual([expect.stringContaining("outside, untold")]);
    }
    expect(onDatabase((db) => db.query("SELECT key, json_extract(value, '$') AS at FROM meta WHERE key LIKE '%_through'").all())).toEqual([{ key: "routed_through", at: store.newestEventId() }]);
    expect([a, b, c].map((each) => askPending(each) + ask(each))).toEqual(["", "", ""]);
    // From here the one position covers both kinds.
    const later = edit();
    for (const each of [a, b, c]) ask(each);
    giveWay(later.id);
    note(later.issueId, "outside, later");
    for (const each of [a, b, c]) {
      expect(lines(askPending(each))).toEqual([expect.stringContaining(`title of ${later.issueId}`)]);
      expect(lines(takeOutsideChanges(store, each))).toEqual([expect.stringContaining("outside, later")]);
    }
  });

  test("a record whose older tmb told none of them tells them all, once", () => {
    const { issueId, id } = edit();
    giveWay(id);
    setPositions({ planner_told_through: store.newestEventId()! });
    for (const each of [a, b, c]) expect(lines(askPending(each))).toEqual([expect.stringContaining(`title of ${issueId}`)]);
    expect([a, b, c].map(askPending)).toEqual(["", "", ""]);
  });
});
