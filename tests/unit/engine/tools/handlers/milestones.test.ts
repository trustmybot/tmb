// The Human's changes to a local milestone: made in a repo, its title, description and due date edited, closed
// and reopened, each one event naming who made it. One mirrored from a remote is refused every
// change, and a refused or empty change writes nothing.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createMilestone, editMilestone, HandlerError, issueCreate, type OperationContext, setMilestoneState } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { writeSetting } from "../../../../../src/engine/workspace/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/acme/shop";
const NO_SUCH_ID = "01KA0000000000000000000000";

let context: OperationContext;
let store: Store;

beforeEach(() => {
  const projectDir = mkdtempSync(path.join(tmpdir(), "tmb-milestones-"));
  context = { projectDir };
  const opened = openCopiedProjectStore(projectDir);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(context.projectDir, { recursive: true, force: true });
});

const make = (input: Record<string, unknown>) => createMilestone(store, HUMAN, input, context);
const mirrored = (title: string, more: Record<string, unknown> = {}) =>
  store.mirror.createMirrored(SYNCER, "milestone", { title, state: "open", repo_id: store.registerRepo(SYNCER, null), remote: REMOTE, remote_id: `M_${title}`, ...more });

/** The refusal of `change`, which must write no event. */
function refusal(change: () => unknown): HandlerError {
  const newest = store.newestEventId();
  let thrown: unknown;
  try {
    change();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(HandlerError);
  expect(store.newestEventId()).toBe(newest);
  return thrown as HandlerError;
}

describe("a local milestone", () => {
  test("is made open with no remote, edited, closed and reopened, each by one event of its actor", () => {
    const made = make({ title: "v1", description: "First build" });
    expect(made).toMatchObject({ title: "v1", description: "First build", state: "open", repo: null, createdBy: HUMAN });
    expect(store.mirror.rowOf("milestone", made.id)).toMatchObject({ remote: null, remote_id: null });

    const edited = editMilestone(store, HUMAN, { id: made.id, title: "First release", description: "" });
    expect(edited).toMatchObject({ milestone: { title: "First release", description: "" }, changed: ["title", "description"] });
    expect(setMilestoneState(store, HUMAN, { id: made.id, state: "closed" })).toMatchObject({ milestone: { state: "closed" }, changed: ["state"] });
    expect(setMilestoneState(store, HUMAN, { id: made.id, state: "open" }).milestone.state).toBe("open");

    const events = store.history(made.id);
    expect(events.map((event) => event.type)).toEqual(["created", "updated", "updated", "updated"]);
    expect(events.map((event) => event.actor.kind)).toEqual(["human", "human", "human", "human"]);
    expect(events.map((event) => event.recordKind)).toEqual(["milestone", "milestone", "milestone", "milestone"]);
  });

  test("shows its new title on its issues, and closes without them", () => {
    store.registerRepo(HUMAN, null);
    const issue = issueCreate(store, HUMAN, { title: "Goal", milestone: "v1" });
    const { id } = store.mirror.milestoneOfRepoTitled(store.registerRepo(HUMAN, null), "v1")!;
    editMilestone(store, HUMAN, { id, title: "v2" });
    setMilestoneState(store, HUMAN, { id, state: "closed" });
    expect(store.getIssue(issue.id)).toMatchObject({ milestone: "v2", state: "open" });
    expect(store.history(issue.id)).toHaveLength(1);
  });

  test("given what it holds already, writes no event", () => {
    const { id } = make({ title: "v1" });
    expect(editMilestone(store, HUMAN, { id, title: "v1", description: "" }).changed).toEqual([]);
    expect(setMilestoneState(store, HUMAN, { id, state: "open" }).changed).toEqual([]);
    expect(store.history(id)).toHaveLength(1);
  });
});

describe("a due date", () => {
  test("is set at the making, changed and cleared, each by one event of its actor", () => {
    const { id, dueOn } = make({ title: "v1", due_on: "2027-01-18" });
    expect(dueOn).toBe("2027-01-18");
    // A past day is taken, as on GitHub.
    expect(editMilestone(store, HUMAN, { id, due_on: "2020-02-29" })).toMatchObject({ milestone: { title: "v1", dueOn: "2020-02-29" }, changed: ["dueOn"] });
    expect(editMilestone(store, HUMAN, { id, due_on: "" })).toMatchObject({ milestone: { dueOn: null }, changed: ["dueOn"] });
    const events = store.history(id);
    expect(events.map((event) => event.data.due_on)).toEqual(["2027-01-18", "2020-02-29", null]);
    expect(events.map((event) => event.actor)).toEqual([HUMAN, HUMAN, HUMAN]);
    expect(events.slice(1).map((event) => Object.keys(event.data))).toEqual([["due_on"], ["due_on"]]);
  });

  test("is none when left out or empty, stays through another edit, and writes no event when it is held already", () => {
    expect(make({ title: "none" }).dueOn).toBeNull();
    expect(make({ title: "empty", due_on: "" }).dueOn).toBeNull();
    const { id } = make({ title: "v1", due_on: "2027-01-18" });
    expect(editMilestone(store, HUMAN, { id, title: "v2" }).milestone.dueOn).toBe("2027-01-18");
    expect(editMilestone(store, HUMAN, { id, due_on: "2027-01-18" }).changed).toEqual([]);
    expect(store.history(id)).toHaveLength(2);
  });

  test("that is no calendar day is refused, naming the form", () => {
    const { id } = make({ title: "v1" });
    for (const due_on of ["2026-02-30", "2027-13-01", "2027-01-18T00:00:00Z", "2027-1-8", "tomorrow", " "]) {
      for (const refused of [refusal(() => make({ title: "v2", due_on })), refusal(() => editMilestone(store, HUMAN, { id, due_on }))]) {
        expect(refused.code).toBe("invalid_input");
        expect(refused.message).toContain("due_on must be a calendar day as YYYY-MM-DD");
      }
    }
  });
});

describe("the repo of a new milestone", () => {
  test("is named in a workspace of several, which keeps one title per repo", () => {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    expect(refusal(() => make({ title: "v1" })).message).toContain("lint, shop");
    expect(refusal(() => make({ title: "v1", repo: "blog" })).code).toBe("not_found");
    expect(make({ title: "v1", repo: "shop" }).repo).toBe("shop");
    expect(make({ title: "v1", repo: "lint" }).repo).toBe("lint");
  });
});

describe("a title", () => {
  test("that is blank is refused", () => {
    const { id } = make({ title: "v1" });
    for (const title of ["", "  "]) {
      expect(refusal(() => make({ title })).message).toContain("title must be text that is not blank");
      expect(refusal(() => editMilestone(store, HUMAN, { id, title })).message).toContain("title must be text that is not blank");
    }
  });

  test("another milestone of the repo has, local, mirrored or gone, is refused naming it", () => {
    const { id } = make({ title: "v1" });
    make({ title: "local" });
    mirrored("mirrored");
    mirrored("gone", { remote_gone_at: "2026-01-01T00:00:00.000Z" });
    for (const title of ["local", "mirrored", "gone"]) {
      for (const refused of [refusal(() => make({ title })), refusal(() => editMilestone(store, HUMAN, { id, title }))]) {
        expect(refused.code).toBe("refused");
        expect(refused.message).toContain(`already has a milestone titled "${title}"`);
      }
    }
  });
});

describe("a milestone of the remote", () => {
  test("is refused every change, one that changes nothing too, and says to change it there", () => {
    const id = mirrored("v1");
    const changes = [
      () => editMilestone(store, HUMAN, { id, title: "v2" }),
      () => editMilestone(store, HUMAN, { id, description: "" }),
      () => editMilestone(store, HUMAN, { id, due_on: "2027-01-18" }),
      () => editMilestone(store, HUMAN, { id, due_on: "" }),
      () => setMilestoneState(store, HUMAN, { id, state: "closed" }),
      () => setMilestoneState(store, HUMAN, { id, state: "open" }),
    ];
    for (const change of changes) {
      const refused = refusal(change);
      expect(refused.code).toBe("refused");
      expect(refused.message).toContain(`mirrored from ${REMOTE}`);
      expect(refused.message).toContain("change it there");
    }
  });

  test("gone from it is not found, as is an id the record does not hold", () => {
    const gone = mirrored("v1", { remote_gone_at: "2026-01-01T00:00:00.000Z" });
    for (const id of [gone, NO_SUCH_ID]) {
      expect(refusal(() => editMilestone(store, HUMAN, { id, title: "v2" })).code).toBe("not_found");
      expect(refusal(() => setMilestoneState(store, HUMAN, { id, state: "closed" })).code).toBe("not_found");
    }
  });
});

test("an unknown field, a wrong type, a missing field and an empty edit are refused", () => {
  const { id } = make({ title: "v1" });
  const bad: [() => unknown, string][] = [
    [() => make({ title: "v2", due: "2027-01-01" }), "does not take due"],
    [() => make({ title: 2 }), "title must be text"],
    [() => make({ description: "No title" }), "needs title"],
    [() => editMilestone(store, HUMAN, { id, state: "closed" }), "does not take state"],
    [() => editMilestone(store, HUMAN, { id, description: null }), "description must be text"],
    [() => editMilestone(store, HUMAN, { id }), "at least one of title, description, due_on"],
    [() => setMilestoneState(store, HUMAN, { id, state: "done" }), "one of open, closed"],
  ];
  for (const [change, words] of bad) {
    const refused = refusal(change);
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain(words);
  }
});
