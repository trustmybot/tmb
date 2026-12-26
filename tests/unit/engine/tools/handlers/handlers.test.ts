import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discussionAppend, history, issueCreate, issueGet, issueList, issueUpdate, OPERATIONS, search, HandlerError } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, projectDbPath } from "../../../../../src/engine/index.ts";
import { type Actor, ISSUE_PAGE_DEFAULT, ISSUE_PAGE_MAX, SEARCH_LIMIT_MAX, type Store } from "../../../../../src/engine/record/index.ts";
import { writeSetting } from "../../../../../src/engine/workspace/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { refusal, asyncRefusal } from "../../../../lib/refusal.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "test-host" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-handlers-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const refusedAsync = (call: Promise<unknown>): Promise<HandlerError> => asyncRefusal(() => call);

describe("project store", () => {
  test("lives at .tmb/trajectory.db in the project", () => {
    expect(projectDbPath(project)).toBe(path.join(project, ".tmb", "trajectory.db"));
    expect(existsSync(projectDbPath(project))).toBe(true);
  });

  test("is refused as missing without create", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "tmb-empty-"));
    try {
      const opened = openProjectStore(empty, { create: false });
      expect(opened.ok).toBe(false);
      if (!opened.ok) expect(opened.error.failure).toBe("missing");
      expect(existsSync(path.join(empty, ".tmb"))).toBe(false);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("input validation", () => {
  test("refuses a field the operation does not take, naming the allowed ones", () => {
    const error = refusal(() => issueCreate(store, HUMAN, { title: "x", colour: "red" }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("does not take colour");
    expect(error.message).toContain("allowed: title, body, milestone");
  });

  test("refuses input that is not an object", () => {
    expect(refusal(() => issueList(store, HUMAN, "open")).message).toContain("takes an object");
    expect(refusal(() => issueList(store, HUMAN, null)).code).toBe("invalid_input");
  });

  test("names a missing required field", () => {
    expect(refusal(() => discussionAppend(store, HUMAN, { body: "b", kind: "note" })).message).toContain("needs issue_id");
  });

  test("refuses a blank title", () => {
    expect(refusal(() => issueCreate(store, HUMAN, { title: "   " })).message).toContain("title must be text that is not blank");
  });

  test("refuses a value of the wrong type", () => {
    expect(refusal(() => issueCreate(store, HUMAN, { title: 7 })).message).toContain("title must be");
  });

  test("names the allowed values of an enum", () => {
    expect(refusal(() => issueList(store, HUMAN, { state: "done" })).message).toContain("state must be one of open, closed");
    const id = issueCreate(store, HUMAN, { title: "x" }).id;
    expect(refusal(() => discussionAppend(store, HUMAN, { issue_id: id, body: "b", kind: "idea" })).message).toContain(
      "kind must be one of note, decision",
    );
  });

  test("refuses a malformed id and accepts one in lower case", () => {
    expect(refusal(() => issueGet(store, HUMAN, { id: "42" })).message).toContain("26-character record id");
    const id = issueCreate(store, HUMAN, { title: "x" }).id;
    expect(issueGet(store, HUMAN, { id: id.toLowerCase() }).issue.id).toBe(id);
  });

  test("bounds the search limit", () => {
    expect(refusal(() => search(store, HUMAN, { query: "x", limit: 0 })).message).toContain(`from 1 to ${SEARCH_LIMIT_MAX}`);
    expect(refusal(() => search(store, HUMAN, { query: "x", limit: 2.5 })).code).toBe("invalid_input");
    expect(refusal(() => search(store, HUMAN, { query: " " })).code).toBe("invalid_input");
  });

  test("every operation's schema forbids unknown fields and lists its required ones as properties", () => {
    for (const [name, operation] of Object.entries(OPERATIONS)) {
      expect(operation.inputSchema.additionalProperties, name).toBe(false);
      for (const field of operation.inputSchema.required) expect(Object.keys(operation.inputSchema.properties), name).toContain(field);
      expect(operation.description.length, name).toBeGreaterThan(40);
    }
  });

  test("the title of a new issue and of a new task gives its limit in words", () => {
    for (const operation of [OPERATIONS.issue_create, OPERATIONS.task_start]) {
      const { description } = operation.inputSchema.properties.title!;
      expect(description).toContain("3 to 7 words");
      expect(description).not.toContain("characters");
    }
  });
});

describe("issue_create", () => {
  test("records the issue with its actor and returns it", () => {
    const issue = issueCreate(store, WORKER, { title: "Add search", body: "Find things", milestone: "Level 1" });
    expect(issue).toMatchObject({ title: "Add search", body: "Find things", milestone: "Level 1", state: "open", createdBy: WORKER });
    expect(history(store, HUMAN, { id: issue.id })[0]?.actor).toEqual(WORKER);
  });

  test("a blank milestone means none", () => {
    expect(issueCreate(store, HUMAN, { title: "x", milestone: " " }).milestone).toBeNull();
  });
});

describe("issue_list", () => {
  test("returns the open issues by default, and the closed ones or all only when asked", async () => {
    const open = issueCreate(store, HUMAN, { title: "Open one", body: "a long body" });
    const closed = issueCreate(store, HUMAN, { title: "Closed one" });
    await issueUpdate(store, HUMAN, { id: closed.id, state: "closed" });

    expect(issueList(store, HUMAN, {})).toEqual({
      issues: [{ id: open.id, ref: null, title: "Open one", state: "open", milestone: null, snippet: "a long body", priority: null, type: null, status: "backlog", statusCategory: "backlog", active: false, labels: ["status/triage"], assignees: [], links: [], blocked: false }],
      total: 1,
    });
    expect(issueList(store, HUMAN, { state: "open" })).toEqual(issueList(store, HUMAN, {}));
    expect(issueList(store, HUMAN, { state: "closed" }).issues.map((issue) => issue.id)).toEqual([closed.id]);
    expect(issueList(store, HUMAN, { state: "all" }).issues.map((issue) => issue.id)).toEqual([closed.id, open.id]);
  });

  test("answers one page, newest first, and says how many more there are and how to read them", () => {
    const ids = Array.from({ length: ISSUE_PAGE_DEFAULT + 5 }, (_, n) => issueCreate(store, HUMAN, { title: `Issue ${n}` }).id).reverse();

    const first = issueList(store, HUMAN, {});
    expect(first.issues.map((issue) => issue.id)).toEqual(ids.slice(0, ISSUE_PAGE_DEFAULT));
    expect(first.total).toBe(ISSUE_PAGE_DEFAULT + 5);
    expect(first.more).toBe(`5 more open issues are not shown; list again with offset ${ISSUE_PAGE_DEFAULT} for the next ones.`);
    expect(first.nextOffset).toBe(ISSUE_PAGE_DEFAULT);

    const last = issueList(store, HUMAN, { offset: ISSUE_PAGE_DEFAULT });
    expect(last.issues.map((issue) => issue.id)).toEqual(ids.slice(ISSUE_PAGE_DEFAULT));
    expect(last.more).toBeUndefined();

    const two = issueList(store, HUMAN, { state: "all", limit: 2 });
    expect(two.issues).toHaveLength(2);
    expect(two.more).toStartWith(`${ISSUE_PAGE_DEFAULT + 3} more issues are not shown`);
    expect(refusal(() => issueList(store, HUMAN, { limit: ISSUE_PAGE_MAX + 1 })).code).toBe("invalid_input");
  });

  test("with the account set, only an issue assigned only to others carries assignedTo (trustmybot/tmb#411)", () => {
    writeSetting(store, HUMAN, "account", "carol");
    const theirs = issueCreate(store, HUMAN, { title: "Theirs", assignees: ["alice", "bob"] });
    const mine = issueCreate(store, HUMAN, { title: "Mine", assignees: ["alice", "CAROL"] });
    const nobody = issueCreate(store, HUMAN, { title: "Nobody's" });

    const byId = new Map(issueList(store, HUMAN, {}).issues.map((issue) => [issue.id, issue]));
    expect(byId.get(theirs.id)?.assignedTo).toEqual(["alice", "bob"]);
    expect(byId.get(mine.id)).not.toHaveProperty("assignedTo");
    expect(byId.get(nobody.id)).not.toHaveProperty("assignedTo");
  });

  test("with the account unset, no issue carries assignedTo", () => {
    issueCreate(store, HUMAN, { title: "Theirs", assignees: ["alice"] });
    expect(issueList(store, HUMAN, {}).issues[0]).not.toHaveProperty("assignedTo");
  });
});

describe("issue_get", () => {
  test("carries the comments and the newest decision", () => {
    const issue = issueCreate(store, HUMAN, { title: "Pick a store" });
    discussionAppend(store, HUMAN, { issue_id: issue.id, kind: "decision", body: "Use SQLite" });
    discussionAppend(store, WORKER, { issue_id: issue.id, kind: "note", body: "Checked FTS5" });
    const newest = discussionAppend(store, HUMAN, { issue_id: issue.id, kind: "decision", body: "Use SQLite with WAL" });

    const detail = issueGet(store, HUMAN, { id: issue.id });
    expect(detail.issue.id).toBe(issue.id);
    expect(detail.comments.map((comment) => comment.body)).toEqual(["Use SQLite", "Checked FTS5", "Use SQLite with WAL"]);
    expect(detail.newestDecision).toEqual(newest);
  });

  test("has no decision until one is recorded", () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    discussionAppend(store, HUMAN, { issue_id: issue.id, kind: "note", body: "just a note" });
    expect(issueGet(store, HUMAN, { id: issue.id }).newestDecision).toBeNull();
  });

  test("says when the issue does not exist", () => {
    const error = refusal(() => issueGet(store, HUMAN, { id: "01KA0000000000000000000000" }));
    expect(error.code).toBe("not_found");
    expect(error.message).toContain("no issue 01KA0000000000000000000000");
  });
});

describe("issue_update", () => {
  test("changes only the fields given and records the actor", async () => {
    const issue = issueCreate(store, HUMAN, { title: "Old", body: "Body", milestone: "M1" });
    const result = await issueUpdate(store, WORKER, { id: issue.id, title: "New", milestone: "" });
    expect(result.changed.sort()).toEqual(["milestone", "title"]);
    expect(result.issue).toMatchObject({ title: "New", body: "Body", milestone: null, state: "open" });
    expect(history(store, HUMAN, { id: issue.id })[1]?.actor).toEqual(WORKER);
  });

  test("records nothing when nothing changes", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    await issueUpdate(store, HUMAN, { id: issue.id, state: "closed" });
    expect((await issueUpdate(store, HUMAN, { id: issue.id, state: "closed" })).changed).toEqual([]);
    expect(history(store, HUMAN, { id: issue.id })).toHaveLength(2);
  });

  test("needs a change, and an issue that exists", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    expect((await refusedAsync(issueUpdate(store, HUMAN, { id: issue.id }))).message).toContain("at least one of state, status, title, body, milestone");
    expect((await refusedAsync(issueUpdate(store, HUMAN, { id: "01KA0000000000000000000000", state: "closed" }))).code).toBe("not_found");
    expect((await refusedAsync(issueUpdate(store, HUMAN, { id: issue.id, title: "" }))).code).toBe("invalid_input");
  });
});

describe("issue_note", () => {
  test("records a note or a decision with its actor", () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    const note = discussionAppend(store, WORKER, { issue_id: issue.id, kind: "note", body: "seen" });
    expect(note).toMatchObject({ issueId: issue.id, kind: "note", body: "seen", createdBy: WORKER });
  });

  test("refuses a missing issue and a blank body", () => {
    expect(refusal(() => discussionAppend(store, HUMAN, { issue_id: "01KA0000000000000000000000", kind: "note", body: "b" })).code).toBe(
      "not_found",
    );
    const issue = issueCreate(store, HUMAN, { title: "x" });
    expect(refusal(() => discussionAppend(store, HUMAN, { issue_id: issue.id, kind: "note", body: "\n" })).code).toBe("invalid_input");
  });
});

describe("search", () => {
  test("finds issues and comments by their words", () => {
    const issue = issueCreate(store, HUMAN, { title: "Ranking snippets" });
    const decision = discussionAppend(store, HUMAN, { issue_id: issue.id, kind: "decision", body: "Rank with bm25 weights" });
    const hits = search(store, HUMAN, { query: "bm25" });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "comment", id: decision.id, issueId: issue.id, title: "Ranking snippets" });
    expect(search(store, HUMAN, { query: "snippets", limit: 1 })[0]?.id).toBe(issue.id);
  });
});

describe("history", () => {
  test("lists every event of the record, oldest first, and refuses an unknown id", async () => {
    const issue = issueCreate(store, HUMAN, { title: "x" });
    await issueUpdate(store, WORKER, { id: issue.id, state: "closed" });
    expect(history(store, HUMAN, { id: issue.id }).map((event) => [event.type, event.actor.kind])).toEqual([
      ["created", "human"],
      ["updated", "agent"],
    ]);
    expect(refusal(() => history(store, HUMAN, { id: "01KA0000000000000000000000" })).code).toBe("not_found");
  });

  test("of an extension leaves the credentials out of the source an older tmb recorded with them", () => {
    const recorded = (address: string) => ({ kind: "skill" as const, name: "pdf-forms", source: `${address}#pdf@abc`, attachments: [{ roles: ["worker"] }] });
    const { id } = store.recordExtensionInstall(recorded("https://ana:made-up-secret@example.com/o/r.git"), HUMAN);
    const events = history(store, HUMAN, { id });
    expect(events[0]!.data).toMatchObject({ ...recorded("https://example.com/o/r.git"), state: "installed" });
    expect(JSON.stringify(events)).not.toContain("made-up-secret");
  });
});
