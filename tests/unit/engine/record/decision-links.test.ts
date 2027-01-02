// The links from a decision or a note to what it concerns: what each kind may point at, what is refused, and that the history and a
// rebuild keep a removed link. Schema version 85 adds their table, empty, to an older record.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { type Actor, type DecisionLinkKind, openStore, SCHEMA_VERSION, type Store, ValueError } from "../../../../src/engine/record/index.ts";
import { mirrorRow } from "../../../lib/mirrored-rows.ts";
import { allStoredEvents, dbPath, downgradeDecisionLinksToV84, eventCount, expectRebuildEqual, HUMAN, openTestStore, peek, PLANNER, snapshot, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

let store: Store;
useStoreFixture(() => store.close());

const BY = { user: { decidedBy: "human", family: null }, planner: { decidedBy: "planner", family: "Claude" }, nobody: null } as const;
const REMOTE = "github.com/o/r";
let issue: string;
let task: string;
let pullRequest: string;

beforeEach(() => {
  store = openTestStore();
  issue = store.createIssue(PLANNER, { title: "An issue" });
  task = store.appendTask(PLANNER, { issueId: issue, title: "A task", state: "in_progress" });
  pullRequest = mirrorRow(store, REMOTE, "pull_request", "P8", { url: `https://${REMOTE}/pull/8`, state: "open", closes: [], assignees: [] });
});

const entry = (by: keyof typeof BY = "planner", kind: "decision" | "note" = "decision") => store.appendComment(PLANNER, { issueId: issue, kind, body: "An entry", attribution: BY[by] });
const add = (from: string, kind: DecisionLinkKind, targetId: string, reason = "because", actor: Actor = PLANNER) => store.decisionLinks.add(actor, from, { kind, targetId, reason });
const remove = (from: string, kind: DecisionLinkKind, targetId: string) => store.decisionLinks.remove(PLANNER, from, kind, targetId);
const rows = () => peek((db) => db.query("SELECT id, removed_at IS NOT NULL AS removed, reason FROM decision_links ORDER BY id").all());

/** The write is refused with `why`, and no event is written. */
function refused(write: () => void, why: string): void {
  const before = eventCount();
  expect(write).toThrow(ValueError);
  expect(write).toThrow(why);
  expect(eventCount()).toBe(before);
}

describe("what a link points at", () => {
  /** The targets each kind takes; every other one is refused. */
  const TAKES: Record<DecisionLinkKind, readonly string[]> = {
    replaces: ["decision", "note"],
    narrows: ["decision", "note"],
    conflicts_with: ["decision", "note"],
    waits_on: ["issue"],
    applies_to: ["issue", "task", "pull request"],
  };

  test.each(Object.keys(TAKES) as DecisionLinkKind[])("%s takes its own targets and refuses the others", (kind) => {
    const comment = mirrorRow(store, REMOTE, "comment", "C1", { issue_id: issue, body: "theirs" });
    const targets = { decision: entry(), note: entry("planner", "note"), issue, task, "pull request": pullRequest, comment };
    for (const [name, id] of Object.entries(targets)) {
      const from = entry("planner", "note");
      if (!TAKES[kind].includes(name)) refused(() => add(from, kind, id), `a ${kind} link points at`);
      else {
        const link = add(from, kind, id, "one reason");
        expect(store.decisionLinks.touching([from])).toEqual([{ id: link, kind, entryId: from, targetKind: name === "decision" || name === "note" ? "comment" : name === "pull request" ? "pull_request" : name as "issue", targetId: id, reason: "one reason", createdBy: PLANNER, createdAt: expect.any(String) }]);
      }
    }
  });
});

describe("a refused link writes nothing", () => {
  const ABSENT = "01KA0000000000000000000000";

  test("one from or to a record that is not there, to itself, of an unknown kind, or with no one-line reason", () => {
    const [from, other] = [entry(), entry()];
    refused(() => add(ABSENT, "waits_on", issue), "no decision or note");
    refused(() => add(issue, "waits_on", issue), "no decision or note");
    refused(() => add(from, "applies_to", ABSENT), "holds no target");
    refused(() => add(from, "conflicts_with", from), "cannot link to itself");
    refused(() => add(from, "extends" as DecisionLinkKind, other), "kind");
    for (const reason of ["", "  ", "two\nlines"]) refused(() => add(from, "waits_on", issue, reason), "one line");
  });

  test("a replaces link that closes a circle, of two or of more, until a link of the circle is removed", () => {
    const [a, b, c] = [entry(), entry(), entry()];
    add(b, "replaces", a);
    refused(() => add(a, "replaces", b), "already");
    add(c, "replaces", b);
    refused(() => add(a, "replaces", c), "already");
    remove(b, "replaces", a);
    add(c, "replaces", a);
  });

  test("an entry never replaces one recorded after it; narrowing goes either way", () => {
    const [older, newer] = [entry(), entry()];
    refused(() => add(older, "replaces", newer), "was recorded after");
    add(older, "narrows", newer);
    add(newer, "narrows", older);
    add(newer, "replaces", older);
  });

  test.each(["replaces", "narrows"] as const)("only the user's entry %s the user's; the planner's and one with no recorded author are refused, and may conflict with it", (kind) => {
    const [users, earlier, unsigned] = [entry("user"), entry("planner"), entry("nobody")];
    const [planners, nobodys] = [entry("planner"), entry("nobody")];
    refused(() => add(planners, kind, users), "only the user");
    refused(() => add(nobodys, kind, users), "no recorded author");
    refused(() => add(nobodys, kind, users), "record it again with the user's line");
    for (const by of ["user", "planner", "nobody"] as const) for (const target of [earlier, unsigned]) add(entry(by), kind, target);
    add(entry("user"), kind, users);
    for (const by of ["planner", "nobody"] as const) add(entry(by), "conflicts_with", users);
    expect([users, unsigned].map((id) => store.decisionLinks.lacksAuthor(id))).toEqual([false, true]);
  });
});

describe("a link that says what the user's decisions are", () => {
  test.each(["replaces", "narrows"] as const)("one that %s the user's entry from another of theirs is never removed, and the refusal says what to do", (kind) => {
    const [older, newer] = [entry("user"), entry("user")];
    const id = add(newer, kind, older);
    for (const actor of [PLANNER, HUMAN]) refused(() => store.decisionLinks.remove(actor, newer, kind, older), "record the user's answer as a new decision with their line and link that");
    expect(rows()).toEqual([{ id, removed: 0, reason: "because" }]);
  });

  test("every other link is removed as before", () => {
    const [users, others] = [entry("user"), entry("user")];
    add(others, "conflicts_with", users);
    add(others, "waits_on", issue);
    remove(others, "conflicts_with", users);
    remove(others, "waits_on", issue);
    for (const kind of ["replaces", "narrows"] as const) {
      for (const [by, target] of [["user", "planner"], ["user", "nobody"], ["planner", "planner"], ["nobody", "planner"]] as const) {
        const [older, newer] = [entry(target), entry(by)];
        add(newer, kind, older);
        remove(newer, kind, older);
        expect(store.decisionLinks.touching([newer])).toEqual([]);
        refused(() => remove(newer, kind, older), "no live");
      }
    }
  });
});

describe("a link the rule on authors would refuse now", () => {
  const SYNCER: Actor = { kind: "tmb", source: "syncer" };
  let posts = 0;
  /** A decision posted on the remote, whose text the user may edit there. */
  const posted = (by: "planner" | "nobody"): string => mirrorRow(store, REMOTE, "comment", `D${++posts}`, { issue_id: issue, kind: "decision", body: "An entry", ...(by === "planner" ? { decided_by: "planner", agent_family: "Claude" } : {}) });
  const sign = (id: string) => store.mirror.takeEditedText(SYNCER, "comment", id, { body: "Signed", decided_by: "human", agent_family: null }, null);

  test.each([["replaces", "planner"], ["replaces", "nobody"], ["narrows", "planner"], ["narrows", "nobody"]] as const)("one that %s, from an entry by %s, reads as a conflict once the user signs its target, and may be removed until they sign both", (kind, by) => {
    const [target, from] = [posted("planner"), posted(by)];
    const id = add(from, kind, target);
    expect(store.decisionLinks.counting([target])).toMatchObject([{ id, kind }]);
    expect(store.decisionLinks.touching([target])[0]).not.toHaveProperty("readsAs");
    sign(target);
    for (const end of [target, from]) expect(store.decisionLinks.counting([end])).toMatchObject([{ id, kind: "conflicts_with", entryId: from, targetId: target, reason: "because" }]);
    expect(store.decisionLinks.touching([target])).toMatchObject([{ id, kind, readsAs: "conflicts_with" }]);
    remove(from, kind, target);
    expect(store.decisionLinks.touching([target])).toEqual([]);
    sign(from);
    add(from, kind, target);
    refused(() => remove(from, kind, target), "new decision");
  });

  test("reads as written once the user signs both ends", () => {
    const [target, from] = [posted("planner"), posted("planner")];
    const id = add(from, "replaces", target);
    sign(target);
    sign(from);
    expect(store.decisionLinks.counting([target])).toMatchObject([{ id, kind: "replaces" }]);
  });

  test("leaves its target's own links counting, and stops once the user's own entry replaces either end", () => {
    const [target, from] = [posted("planner"), posted("planner")];
    add(target, "waits_on", issue);
    add(from, "replaces", target);
    expect(store.decisionLinks.counting([target]).map(({ kind }) => kind)).toEqual(["replaces"]);
    sign(target);
    expect(store.decisionLinks.counting([target]).map(({ kind }) => kind)).toEqual(["waits_on", "conflicts_with"]);
    add(entry("user"), "replaces", from);
    expect(store.decisionLinks.counting([target]).map(({ kind }) => kind)).toEqual(["waits_on"]);
  });
});

describe("adding and removing", () => {
  test("a removed link keeps its row, and adding it again brings it back with the new reason; the same link again writes nothing", () => {
    const from = entry();
    const id = add(from, "waits_on", issue);
    remove(from, "waits_on", issue);
    expect(store.decisionLinks.touching([from, issue])).toEqual([]);
    expect(rows()).toEqual([{ id, removed: 1, reason: "because" }]);
    refused(() => remove(from, "waits_on", issue), "no live waits_on link");
    expect(add(from, "waits_on", issue, "again")).toBe(id);
    expect(rows()).toEqual([{ id, removed: 0, reason: "again" }]);
    const before = eventCount();
    add(from, "waits_on", issue, "again");
    expect(eventCount()).toBe(before);
    expect(store.history(id).map(({ type }) => type)).toEqual(["created", "updated", "updated"]);
  });

  test("a conflict is one link from whichever end it is named", () => {
    const [a, b] = [entry(), entry()];
    const id = add(a, "conflicts_with", b);
    expect(add(b, "conflicts_with", a)).toBe(id);
    remove(b, "conflicts_with", a);
    expect(rows()).toEqual([{ id, removed: 1, reason: "because" }]);
  });
});

test("a rebuild from events gives the same links, a removed one included", () => {
  const [a, b] = [entry(), entry()];
  add(b, "replaces", a);
  add(b, "applies_to", task);
  remove(b, "applies_to", task);
  const before = rows();
  expect(before).toHaveLength(2);
  expectRebuildEqual(store);
  expect(rows()).toEqual(before);
});

test("the upgrade from version 84 keeps every row and event, and starts with no links", () => {
  store.appendComment(PLANNER, { issueId: issue, kind: "decision", body: `This replaces ${entry("user")}` });
  store.close();
  const db = new Database(dbPath);
  downgradeDecisionLinksToV84(db);
  db.run("PRAGMA user_version = 84");
  const before: Record<string, unknown[]> = { ...snapshot(db), events: allStoredEvents(db) };
  db.close();
  const opened = openStore(dbPath, { create: false });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  expect(peek((now) => now.query("PRAGMA user_version").get())).toEqual({ user_version: SCHEMA_VERSION });
  const after: Record<string, unknown[]> = peek((now) => ({ ...snapshot(now), events: allStoredEvents(now) }));
  expect(after).toEqual({ ...before, decision_links: [] });
  expectRebuildEqual(store);
  const earlier = entry("user");
  add(entry("user"), "replaces", earlier, "because", HUMAN);
  expect(rows()).toHaveLength(1);
});
