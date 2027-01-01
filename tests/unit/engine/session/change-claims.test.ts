// The claims of outside changes by planner sessions: who may claim, finish and give up one, who is told of it and how often, and the
// messages an older tmb left in the record (docs/architecture/COMMUNICATION.md, section 5).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, projectDbPath, registerNewsAtStartOnly, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { changeClaims, markClaimNewsTold, readClaimNews, readFreeClaims, routeOutsideChanges, type SessionNames, takeClaimNews, takeOutsideChanges } from "../../../../src/engine/session/index.ts";
import { CLAIMS_HEADING } from "../../../../src/engine/session/claim-news.ts";
import { WHY_MAX } from "../../../../src/engine/session/change-claims.ts";
import { POST_RULES } from "../../../../src/engine/session/outside-changes.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
/** A host that tells its session nothing at a turn. */
const QUIET_HOST = "host-quiet";
registerNewsAtStartOnly(QUIET_HOST);

let project: string;
let store: Store;
/** The host's ids of the sessions that are open. */
let connected: string[];
let a: string;
let b: string;
let c: string;

const hostOf = (name: string): string => (name.startsWith("quiet") ? QUIET_HOST : "host-a");
const open = (name: string): string => store.openSession({ host: hostOf(name), hostSessionId: name, role: "planner" });
const signs = {
  connections: () => ({ sessions: connected.map((hostSessionId) => ({ host: hostOf(hostSessionId), hostSessionId })), unnamed: false, namingHosts: ["host-a", QUIET_HOST] }),
};
const by = (id: string): Actor => ({ ...PLANNER, session: id });
const claimsOf = (id: string, on: Store = store, names?: SessionNames) => changeClaims(on, by(id), signs, names);
const lines = (text: string): string[] => text.split("\n").filter((line) => line.startsWith("- "));
/** The lines about claims the session is told at its next turn. */
const told = (id: string): string[] => lines(takeClaimNews(store, id));
/** The lines about outside changes the session is told at its next turn. */
const ask = (id: string): string[] => {
  routeOutsideChanges(store, id, signs);
  return lines(takeOutsideChanges(store, id));
};
/** A comment on GitHub that every open session is given; returns its event. */
function outsideChange(body = "Please look"): string {
  const issue = store.createIssue(PLANNER, { title: "Export", labels: [] });
  const id = store.mirror.createMirrored(SYNCER, "comment", { issue_id: issue, kind: "comment", body, url: "https://github.com/o/r/issues/1#c1", remote: "github.com/o/r", remote_id: `C${body}`, remote_author: "stranger", author_association: "NONE" });
  routeOutsideChanges(store, a, signs);
  return store.history(id)[0]!.id;
}
/** A change that every open session was told of. */
function knownChange(): string {
  const change = outsideChange();
  for (const id of [a, b, c]) ask(id);
  return change;
}

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-claims-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  [a, b, c] = ["a", "b", "c"].map(open) as [string, string, string];
  for (const [id, name] of [[a, "Alpha"], [b, "Beta"], [c, "Gamma"]] as const) store.sessions.setHostName(PLANNER, id, name);
  connected = ["a", "b", "c"];
  routeOutsideChanges(store, a, signs);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("a claim", () => {
  test("of a change told to several names them for the lead, and each that knows of the change is told of it once", () => {
    const change = outsideChange();
    const [line] = ask(b);
    expect(line).toContain(`; claim it before you act on it: change_claim claim with change ${change}`);
    ask(c);
    const claimed = claimsOf(b).claim(change);
    expect(claimed).toMatchObject({ change, held_by: "beta" });
    expect(line).toContain(claimed.line.slice(0, 60));
    expect(claimed.note).toBe(`You lead this change, which went to alpha (tmb knows no BoToB name of it), gamma (tmb knows no BoToB name of it) too: tell the user what one without a BoToB name needs to know. ${POST_RULES}`);

    const news = takeClaimNews(store, c);
    expect(news).toStartWith(CLAIMS_HEADING);
    expect(lines(news)).toEqual([expect.stringMatching(new RegExp(`^- session beta claimed the change ${change}, at \\S+\\.$`))]);
    // Not told of the change yet: its line says who has it.
    expect(ask(a)).toEqual([expect.stringContaining("; session beta claimed it")]);
    expect([told(a), told(b), told(c)]).toEqual([[], [], []]);
  });

  describe("with BoToB bindings in the record", () => {
    beforeEach(() => writeSetting(store, HUMAN, "botob", {}));

    const bind = (sessionId: string, hostSessionId: string, name: string): void =>
      void store.botobDelivery.saveBinding({ sessionId, hostSessionId, name, bindingRef: `reference-${hostSessionId}`, scope: realpathSync(project), verifiedAt: "2026-01-02T03:04:05.000Z" });

    test("the lead is given each name beside the address, and is sent to the user for a session without one", () => {
      bind(a, "a", "desk-a");
      const note = (change: string): string => claimsOf(b).claim(change).note;
      expect(note(knownChange())).toBe(`You lead this change, which went to alpha (BoToB name desk-a), gamma (tmb knows no BoToB name of it) too: tell each of them whose part the work touches with BoToB (btb send <BoToB name>), and tell the user what one without a BoToB name needs to know. ${POST_RULES}`);
      bind(c, "c", "desk-c");
      const second = outsideChange("Another one");
      for (const id of [a, b, c]) ask(id);
      expect(note(second)).toStartWith("You lead this change, which went to alpha (BoToB name desk-a), gamma (BoToB name desk-c) too: tell each of them whose part the work touches with BoToB (btb send <BoToB name>). GitHub");
    });

    test("a refusal names the holder's BoToB name, and none that another open session shares", () => {
      bind(b, "b", "desk-b");
      const change = knownChange();
      claimsOf(b).claim(change);
      const refusal = () => claimsOf(c).claim(change);
      expect(refusal).toThrow(`the change ${change} is claimed by beta, so leave the work to that session; write to it with BoToB (btb send desk-b) if you have something for it`);
      bind(a, "a", "desk-b");
      expect(refusal).toThrow("tmb knows no BoToB name of it, so tell the user");
    });
  });

  test("of a change told to one session names no lead", () => {
    connected = ["a"];
    const change = outsideChange();
    ask(a);
    expect(claimsOf(a).claim(change).note).toBe(POST_RULES);
  });

  test("shows its holder by the name the host shows", () => {
    const d = open("d");
    connected.push("d");
    const change = knownChange();
    expect(claimsOf(d, store, () => new Map([["d", "Billing work"]])).claim(change)).toMatchObject({ held_by: "billing-work" });
  });

  test("by two sessions, each on its own connection to the record, goes to exactly one, and made again by its holder it writes nothing", () => {
    const change = knownChange();
    const other = openProjectStore(project, { create: false });
    if (!other.ok) throw other.error;
    try {
      expect(claimsOf(b).claim(change).held_by).toBe("beta");
      expect(() => claimsOf(c, other.store).claim(change)).toThrow(`the change ${change} is claimed by beta, so leave the work to that session; tmb knows no BoToB name of it, so tell the user if you have something for it`);
    } finally {
      other.store.close();
    }
    const newest = store.newestEventId();
    expect(claimsOf(b).claim(change).held_by).toBe("beta");
    expect(store.newestEventId()).toBe(newest);
    expect(store.messages.openClaims()).toHaveLength(1);
  });

  test("is taken over once its holder is gone, and not from a quiet holder that is open", () => {
    const change = knownChange();
    claimsOf(b).claim(change);
    for (const id of [a, c]) told(id);
    expect(() => claimsOf(c).claim(change)).toThrow("is claimed by beta");
    expect(claimsOf(c).list().claims).toEqual([]);

    connected = ["a", "c"];
    expect(claimsOf(c).list().claims).toMatchObject([{ yours: "may_take_over", change, held_by: "beta" }]);
    expect(claimsOf(c).claim(change).held_by).toBe("gamma");
    for (const id of [a, b]) expect(told(id)).toEqual([expect.stringContaining(`session gamma took over the change ${change}, as the session that held it is not open`)]);
    expect(claimsOf(c).list()).toMatchObject({ note: POST_RULES, claims: [{ yours: "holds", change, held_by: "gamma" }] });
    connected = ["a", "b", "c"];
    expect(() => claimsOf(b).done(change)).toThrow("is claimed by gamma");
  });

  test("finished stays claimed, and its end is told once to those that know of it", () => {
    const change = knownChange();
    claimsOf(b).claim(change);
    told(a);
    expect(claimsOf(b).done(change)).toEqual({ change, state: "completed" });
    // The second heard nothing of the claim, and is told of its end alone.
    for (const id of [a, c]) expect(told(id)).toEqual([expect.stringContaining(`session beta finished the change ${change}`)]);
    expect([told(a), told(b), told(c)]).toEqual([[], [], []]);
    for (const act of [() => claimsOf(a).claim(change), () => claimsOf(b).giveUp(change, "Late")]) expect(act).toThrow(`the change ${change} is done, by beta`);
    expect(claimsOf(b).list()).toEqual({ claims: [] });
  });

  test("given up says why, and the change can be claimed again", () => {
    const change = knownChange();
    claimsOf(b).claim(change);
    expect(claimsOf(b).giveUp(change, "No database here")).toEqual({ change, state: "failed" });
    for (const id of [a, c]) expect(told(id)).toEqual([expect.stringContaining(`session beta gave up the change ${change}: "No database here". It can be claimed again`)]);
    expect(() => claimsOf(b).done(change)).toThrow(`nobody holds the change ${change}; claim it first`);
    expect(claimsOf(c).claim(change).held_by).toBe("gamma");
    for (const id of [a, b]) expect(told(id)).toEqual([expect.stringContaining(`session gamma claimed the change ${change}`)]);
  });

  test("is ended by its holder alone, with a reason of a bounded length, and only for a change some session was given", () => {
    const change = knownChange();
    expect(() => claimsOf(a).done(change)).toThrow("nobody holds the change");
    claimsOf(b).claim(change);
    const newest = store.newestEventId();
    for (const act of [() => claimsOf(a).done(change), () => claimsOf(a).giveUp(change, "Mine")]) expect(act).toThrow("is claimed by beta");
    expect(() => claimsOf(b).giveUp(change, "x".repeat(WHY_MAX + 1))).toThrow(`at most ${WHY_MAX} characters`);
    for (const unknown of [store.history(a)[0]!.id, "01KA0000000000000000000000"]) expect(() => claimsOf(a).claim(unknown)).toThrow(`no session was told of a change ${unknown}`);
    expect(store.newestEventId()).toBe(newest);
    claimsOf(b).giveUp(change, "x".repeat(WHY_MAX));
    expect(told(a)[0]).toContain(`"${"x".repeat(WHY_MAX)}"`);
  });

  test("is refused to a worker, a reviewer and a session the host gave no id for", () => {
    const task = store.appendTask(by(a), { issueId: store.createIssue(HUMAN, { title: "Work", labels: [] }), title: "Work" });
    const worker = store.openSession({ host: "host-a", hostSessionId: "w", role: "worker", startedInTask: task });
    expect(() => changeClaims(store, { ...PLANNER, role: "worker", session: a }, signs)).toThrow("only a planner's session");
    expect(() => claimsOf(worker)).toThrow("claims no change");
    expect(() => changeClaims(store, PLANNER, signs)).toThrow("no id for the session");
    expect(() => changeClaims(store, HUMAN, signs)).toThrow("only a planner's session");
  });

  test("of one check holds every check of its workflow on that commit, whichever a session names", () => {
    const failure = (name: string) => ({ remoteId: name, name, workflow: "CI", headCommit: "c3", commitPlace: 3, conclusion: "failure", endedAt: "2026-12-26T03:00:00Z", url: null, pullRequestIds: [] });
    store.mirror.remoteOf(SYNCER, "github.com/o/r");
    store.failedChecks.recordBaseFailures(SYNCER, { remote: "github.com/o/r", branch: "dev" }, ["unit", "lint"].map(failure));
    const [unit, lint] = ["unit", "lint"].map((name) => store.history(store.failedChecks.pageFailedChecks({ limit: 9, offset: 0 }).checks.find((check) => check.name === name)!.id)[0]!.id) as [string, string];
    for (const id of [a, b]) expect(ask(id)).toEqual([expect.stringContaining("2 failed checks")]);
    const claimed = claimsOf(a).claim(lint);
    expect(claimed.line).toContain("2 failed checks");
    expect(() => claimsOf(b).claim(unit)).toThrow("is claimed by alpha");
    expect(told(b)).toEqual([expect.stringContaining(`session alpha claimed the change ${lint}`)]);
    expect(claimsOf(a).done(unit)).toEqual({ change: lint, state: "completed" });
    expect(() => claimsOf(b).claim(lint)).toThrow("is done, by alpha");
  });
});

test("the session start names the claims that the list says may be taken over, and no other", () => {
  const changes = ["one", "two", "three"].map((body) => outsideChange(body));
  for (const id of [a, b, c]) ask(id);
  for (const [at, id] of [a, b, c].entries()) claimsOf(id).claim(changes[at]!);
  const named = () => lines(readFreeClaims(store, c, signs, new Date()).full).map((line) => /change (\w{26})/.exec(line)![1]!);
  const listed = () => claimsOf(c).list().claims.filter(({ yours }) => yours === "may_take_over").map(({ change }) => change);
  for (const [open, free] of [[["a", "b", "c"], []], [["b", "c"], [changes[0]!]], [["c"], changes.slice(0, 2)]] as const) {
    connected = [...open];
    expect(listed()).toEqual([...free]);
    expect(named().toSorted()).toEqual([...free].toSorted());
  }
});

describe("the news of claims", () => {
  test("a budget keeps whole lines, oldest first, and leaves the rest for the next turn", () => {
    const changes = ["one", "two"].map((body) => outsideChange(body));
    ask(b);
    for (const change of changes) claimsOf(a).claim(change);
    const whole = readClaimNews(store, b).fit();
    expect(lines(whole.text).map((line) => changes.findIndex((change) => line.includes(change)))).toEqual([0, 1]);
    expect(lines(takeClaimNews(store, b, whole.text.length - 1))).toEqual([expect.stringContaining(changes[0]!)]);
    expect(told(b)).toEqual([expect.stringContaining(changes[1]!)]);
  });

  test("a claim that ended while its line was read is told as ended at the next turn", () => {
    const change = knownChange();
    claimsOf(b).claim(change);
    const read = readClaimNews(store, c).fit();
    claimsOf(b).done(change);
    // The end is told in the place of the claim, once.
    markClaimNewsTold(store, c, read.told);
    expect(told(c)).toEqual([expect.stringContaining(`session beta finished the change ${change}`)]);
    expect(told(c)).toEqual([]);
  });
});

test("a session whose host raises no turn reads the changes in its list, once, with how to claim them", () => {
  const quiet = open("quiet");
  connected = ["quiet"];
  const change = outsideChange();
  const listed = claimsOf(quiet).list();
  expect(listed.changes).toContain(`change ${change}`);
  expect(claimsOf(quiet).list()).toEqual({ claims: [] });
  expect(claimsOf(quiet).claim(change)).toMatchObject({ change });
  connected = ["a"];
  outsideChange("Another");
  expect(claimsOf(a).list().changes).toBeUndefined();
});

describe("what an older tmb left in the record", () => {
  /** Every row of the messages and of what was told of them. */
  const rows = (): unknown => {
    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      return [db.query("SELECT * FROM messages ORDER BY id").all(), db.query("SELECT * FROM deliveries WHERE message_id IS NOT NULL ORDER BY event_id, session_id").all()];
    } finally {
      db.close();
    }
  };
  /** Gives the message's newest act to these sessions, none told of it yet. */
  const deliver = (messageId: string, ...sessions: string[]): void => store.deliveries.add(store.history(messageId).at(-1)!.id, sessions.map((sessionId) => ({ sessionId, messageId })));

  test("notices, requests, answers and a Broadcast, open and untold, are told, listed and counted nowhere, and stay as they are", () => {
    const issueId = store.createIssue(HUMAN, { title: "Export", labels: [] });
    const { messages } = store;
    const notice = messages.create(by(a), { kind: "notice", fromSession: a, body: "I hold the release branch" });
    const broadcast = messages.create(HUMAN, { kind: "notice", fromSession: null, body: "Stop starting tasks" });
    const asked = messages.create(by(a), { kind: "request", fromSession: a, body: "Run the tests", toSession: b, issueId });
    const held = messages.create(by(a), { kind: "request", fromSession: a, body: "Fix the check", issueId });
    messages.claim(by(b), held.id, b);
    const answer = messages.create(by(b), { kind: "answer", threadId: asked.id, fromSession: b, toSession: a, body: "Which ones?" });
    for (const { id } of [notice, broadcast, asked, held]) deliver(id, b, c);
    deliver(answer.id, a);
    const before = rows();

    for (const id of [a, b, c]) {
      expect(takeClaimNews(store, id)).toBe("");
      expect(claimsOf(id).list()).toEqual({ claims: [] });
      expect(() => claimsOf(id).claim(asked.id)).toThrow("no session was told of a change");
    }
    const note = store.history(store.appendComment(HUMAN, { issueId, kind: "note", body: "Look at this" }))[0]!.id;
    routeOutsideChanges(store, a, signs);
    // Holding a request about the issue makes no session the one that does its work.
    expect(new Set(store.deliveries.ofEvents([note]).map(({ rule }) => rule))).toEqual(new Set(["all"]));
    expect(rows()).toEqual(before);
  });

  test("a change held since then is finished or given up by its holder", () => {
    const [finished, givenUp] = [outsideChange("one"), outsideChange("two")];
    ask(c);
    for (const change of [finished, givenUp]) store.messages.claimChange(by(b), { aboutEvent: change }, b);
    expect(claimsOf(b).list().claims.map(({ change, yours }) => [change, yours])).toEqual([[finished, "holds"], [givenUp, "holds"]]);
    expect(claimsOf(b).done(finished).state).toBe("completed");
    expect(claimsOf(b).giveUp(givenUp, "No time").state).toBe("failed");
    expect(told(c)).toEqual([expect.stringContaining("finished"), expect.stringContaining("gave up")]);
    expect(claimsOf(c).claim(givenUp).held_by).toBe("gamma");
  });

  test("a change handed over and not taken up can be claimed by any planner session", () => {
    const change = knownChange();
    const { id } = store.messages.create(by(a), { kind: "request", fromSession: a, aboutEvent: change, toSession: b });
    expect(claimsOf(c).list().claims).toMatchObject([{ yours: "may_take_over", change, held_by: null }]);
    expect(() => claimsOf(b).done(change)).toThrow("nobody took up the change");
    expect(claimsOf(c).claim(change)).toMatchObject({ change, held_by: "gamma" });
    expect(store.messages.get(id)).toMatchObject({ state: "working", heldBy: c });
    expect(() => claimsOf(b).claim(change)).toThrow("is claimed by gamma");
  });
});
