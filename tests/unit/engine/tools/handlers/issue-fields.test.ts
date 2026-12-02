// The issue tools' fields beyond title and state (trustmybot/tmb#402): priority, type, labels and
// assignees on issue_create and issue_update, the label check, links on issue_update, and issue_list
// by priority. A mirrored issue keeps these fields as the remote holds them.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, history, issueCreate, issueGet, issueList, issueUpdate } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-fields-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

async function refused(call: Promise<unknown> | (() => unknown)): Promise<HandlerError> {
  try {
    await (typeof call === "function" ? call() : call);
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

const update = (input: Record<string, unknown>) => issueUpdate(store, HUMAN, input, { projectDir: project });

function mirroredIssue(labels: string[] = []): string {
  return store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", labels, remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
}

describe("priority, type, labels and assignees", () => {
  test("issue_create sets them, issue_get reads them back, and issue_update changes and clears them", async () => {
    const created = issueCreate(store, HUMAN, { title: "x", priority: "high", type: "bug", labels: ["theme/regression"], assignees: ["octocat"] });
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ priority: "high", type: "bug", labels: ["theme/regression"], assignees: ["octocat"] });

    const changed = await update({ id: created.id, priority: "urgent", type: "feature", labels: ["theme/tech-debt", "theme/docs-drift"], assignees: ["a", "b"] });
    expect(changed.changed).toEqual(["priority", "type", "labels", "assignees"]);
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ priority: "urgent", type: "feature", labels: ["theme/tech-debt", "theme/docs-drift"], assignees: ["a", "b"] });

    const cleared = await update({ id: created.id, priority: "", type: "", labels: [], assignees: [] });
    expect(cleared.changed).toEqual(["priority", "type", "labels", "assignees"]);
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ priority: null, type: null, labels: [], assignees: [] });
  });

  test("only the fields that differ are recorded", async () => {
    const created = issueCreate(store, HUMAN, { title: "x", priority: "low", labels: ["theme/regression"] });
    expect((await update({ id: created.id, priority: "low", labels: ["theme/regression"] })).changed).toEqual([]);
    expect(history(store, HUMAN, { id: created.id })).toHaveLength(1);
  });

  test("a priority outside urgent, high, medium and low is refused", async () => {
    expect((await refused(() => issueCreate(store, HUMAN, { title: "x", priority: "P0" }))).message).toContain("priority must be one of urgent, high, medium, low");
    const created = issueCreate(store, HUMAN, { title: "x" });
    expect((await refused(update({ id: created.id, priority: "critical" }))).code).toBe("invalid_input");
    expect(issueGet(store, HUMAN, { id: created.id }).issue.priority).toBeNull();
  });

  test("any of them counts as a field issue_update needs", async () => {
    const created = issueCreate(store, HUMAN, { title: "x" });
    expect((await update({ id: created.id, assignees: ["octocat"] })).changed).toEqual(["assignees"]);
    expect((await refused(update({ id: created.id }))).message).toContain("priority, type, labels, assignees, link, unlink");
  });
});

describe("the label check", () => {
  test("a label off the project's list, or a group over its limit, fails issue_create with every reason, and nothing is written", async () => {
    const error = await refused(() => issueCreate(store, HUMAN, { title: "x", labels: ["bug", "decision/needs-human", "decision/reviewed"] }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("the label bug names no group in the project's list");
    expect(error.message).toContain("2 labels of the group decision (decision/needs-human, decision/reviewed), which allows at most 1");
    expect(issueList(store, HUMAN, { state: "all" }).total).toBe(0);
  });

  test("issue_update checks the new list against the list in force, and writes nothing when it is refused", async () => {
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } } } });
    const created = issueCreate(store, HUMAN, { title: "x", labels: ["area/billing"] });
    const error = await refused(update({ id: created.id, title: "y", labels: ["area/billing", "theme/regression"] }));
    expect(error.message).toContain("the label theme/regression names no group in the project's list; the groups are area (area/billing)");
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ title: "x", labels: ["area/billing"] });
  });

  test("issue_update sent the issue's labels unchanged, after the list was narrowed so one is off it, succeeds and records nothing for labels", async () => {
    const created = issueCreate(store, HUMAN, { title: "x", labels: ["theme/regression"] });
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } } } });
    const result = await update({ id: created.id, title: "y", labels: ["theme/regression"] });
    expect(result.changed).toEqual(["title"]);
    expect(result.issue).toMatchObject({ title: "y", labels: ["theme/regression"] });
    expect((await update({ id: created.id, labels: ["theme/regression"] })).changed).toEqual([]);
    expect(history(store, HUMAN, { id: created.id })).toHaveLength(2);
  });

  test("on a local issue, changed labels with an off-list label are refused as invalid_input and nothing is written", async () => {
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } } } });
    const created = issueCreate(store, HUMAN, { title: "x", labels: ["area/billing"] });
    const error = await refused(update({ id: created.id, title: "y", labels: ["theme/regression"] }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("the label theme/regression names no group in the project's list");
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ title: "x", labels: ["area/billing"] });
    expect(history(store, HUMAN, { id: created.id })).toHaveLength(1);
  });

  test("on a mirrored issue, changed labels with an off-list label get the mirrored refusal, not a label refusal", async () => {
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } } } });
    const id = mirroredIssue(["area/billing"]);
    const error = await refused(update({ id, labels: ["area/billing", "theme/regression"] }));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("cannot write its labels to the remote yet");
    expect(issueGet(store, HUMAN, { id }).issue.labels).toEqual(["area/billing"]);
  });

  test("an issue that lacks a type, a priority or an area is not refused", () => {
    expect(issueCreate(store, HUMAN, { title: "x", labels: ["theme/regression"] }).labels).toEqual(["theme/regression"]);
  });
});

describe("links", () => {
  test("link and unlink add and remove links, shown on both issues, and a block by an open issue shows as blocked", async () => {
    const blocker = issueCreate(store, HUMAN, { title: "blocker" });
    const parent = issueCreate(store, HUMAN, { title: "parent" });
    const issue = issueCreate(store, HUMAN, { title: "issue" });
    const linked = await update({ id: issue.id, link: [{ kind: "blocked_by", target: blocker.id }, { kind: "parent", target: parent.id.toLowerCase() }] });
    expect(linked.changed).toEqual(["links"]);
    expect(linked.issue.blocked).toBe(true);

    const detail = issueGet(store, HUMAN, { id: issue.id }).issue;
    expect(detail.links.map((link) => [link.issueId, link.kind, link.targetId])).toEqual([
      [issue.id, "blocked_by", blocker.id],
      [issue.id, "parent", parent.id],
    ]);
    expect(issueGet(store, HUMAN, { id: blocker.id }).issue.links.map((link) => [link.issueId, link.kind, link.targetId])).toEqual([[issue.id, "blocked_by", blocker.id]]);
    expect(issueGet(store, HUMAN, { id: blocker.id }).issue.blocked).toBe(false);
    expect(issueList(store, HUMAN, {}).issues.find((listed) => listed.id === issue.id)?.blocked).toBe(true);

    expect((await update({ id: issue.id, link: [{ kind: "parent", target: parent.id }] })).changed).toEqual([]);
    await update({ id: blocker.id, state: "closed" });
    expect(issueGet(store, HUMAN, { id: issue.id }).issue.blocked).toBe(false);

    const unlinked = await update({ id: issue.id, unlink: [{ kind: "blocked_by", target: blocker.id }] });
    expect(unlinked.changed).toEqual(["links"]);
    expect(unlinked.issue.links.map((link) => link.kind)).toEqual(["parent"]);
  });

  test("a self-link or a mutual block is refused, and no part of that call is written", async () => {
    const one = issueCreate(store, HUMAN, { title: "one" });
    const two = issueCreate(store, HUMAN, { title: "two" });
    const self = await refused(update({ id: one.id, title: "renamed", link: [{ kind: "duplicate_of", target: one.id }] }));
    expect(self.code).toBe("invalid_input");
    expect(self.message).toContain("cannot link to itself");
    expect(issueGet(store, HUMAN, { id: one.id }).issue).toMatchObject({ title: "one", links: [] });

    await update({ id: one.id, link: [{ kind: "blocked_by", target: two.id }] });
    const mutual = await refused(update({ id: two.id, priority: "high", link: [{ kind: "parent", target: one.id }, { kind: "blocked_by", target: one.id }] }));
    expect(mutual.message).toContain("two issues never block each other");
    expect(issueGet(store, HUMAN, { id: two.id }).issue).toMatchObject({ priority: null, blocked: false });
    expect(issueGet(store, HUMAN, { id: two.id }).issue.links).toHaveLength(1);
  });

  test("an unlink of no live link and a link entry off the schema are refused", async () => {
    const one = issueCreate(store, HUMAN, { title: "one" });
    const two = issueCreate(store, HUMAN, { title: "two" });
    expect((await refused(update({ id: one.id, unlink: [{ kind: "parent", target: two.id }] }))).message).toContain("has no live parent link");
    const off = await refused(update({ id: one.id, link: [{ kind: "related", target: two.id }] }));
    expect(off.code).toBe("invalid_input");
    expect(off.message).toContain("link must be a list, each item an object with kind (one of parent, blocked_by, duplicate_of)");
    expect((await refused(update({ id: one.id, link: [{ kind: "parent" }] }))).code).toBe("invalid_input");
  });
});

describe("a mirrored issue", () => {
  test("a change to its priority, type, labels or assignees is refused, even mixed with a title, and the record is unchanged", async () => {
    const id = mirroredIssue(["bug"]);
    for (const change of [{ priority: "high" }, { type: "bug" }, { labels: [] }, { assignees: ["octocat"] }, { title: "new", labels: ["bug", "theme/regression"] }]) {
      const error = await refused(update({ id, ...change }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain("cannot write its");
      expect(error.message).toContain("to the remote yet");
    }
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "From the remote", priority: null, type: null, labels: ["bug"], assignees: [] });
    expect(history(store, HUMAN, { id })).toHaveLength(1);
  });

  test("its labels from the remote pass the check, and links stay local and are allowed", async () => {
    const id = mirroredIssue(["bug"]);
    const other = issueCreate(store, HUMAN, { title: "other" });
    const result = await update({ id, labels: ["bug"], link: [{ kind: "parent", target: other.id }] });
    expect(result.changed).toEqual(["links"]);
    expect(result.issue.links.map((link) => link.targetId)).toEqual([other.id]);
  });

  test("a call whose remote write or link is refused writes none of its links", async () => {
    const id = mirroredIssue();
    const other = issueCreate(store, HUMAN, { title: "other" });
    expect((await refused(update({ id, title: "new", link: [{ kind: "parent", target: id }] }))).code).toBe("invalid_input");
    const unreachable = await refused(update({ id, title: "new", link: [{ kind: "parent", target: other.id }] }));
    expect(unreachable.code).toBe("refused");
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "From the remote", links: [] });
  });

  test("a link refused after the remote took the change keeps its code and says the remote change landed and the links were not written", async () => {
    const id = mirroredIssue();
    const other = issueCreate(store, HUMAN, { title: "other" });
    const remoteIssues = async () => {
      // While the remote write is awaited, the other issue comes to block this one.
      await update({ id: other.id, link: [{ kind: "blocked_by", target: id }] });
      return { ok: true as const, issue: { title: "new", body: "", state: "open" as const, stateReason: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-12-01T00:00:00Z" } };
    };
    const error = await refused(issueUpdate(store, HUMAN, { id, title: "new", link: [{ kind: "blocked_by", target: other.id }] }, { projectDir: project, remoteIssues }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("two issues never block each other");
    expect(error.message).toContain(`The change to the title of issue ${id} already landed on github.com/o/r and is recorded; its links were not written.`);
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "new" });
    expect(issueGet(store, HUMAN, { id }).issue.links.filter((link) => link.issueId === id)).toEqual([]);
  });
});

describe("issue_list by priority", () => {
  test("lists urgent before high, medium, low and none, and its paging gives the right next offset", () => {
    const none = issueCreate(store, HUMAN, { title: "none" });
    const low = issueCreate(store, HUMAN, { title: "low", priority: "low" });
    const urgent = issueCreate(store, HUMAN, { title: "urgent", priority: "urgent" });
    const medium = issueCreate(store, HUMAN, { title: "medium", priority: "medium" });
    const high = issueCreate(store, HUMAN, { title: "high", priority: "high" });
    const expected = [urgent, high, medium, low, none].map((issue) => issue.id);

    expect(issueList(store, HUMAN, { order: "priority" }).issues.map((issue) => issue.id)).toEqual(expected);
    const first = issueList(store, HUMAN, { order: "priority", limit: 2 });
    expect(first.issues.map((issue) => issue.id)).toEqual(expected.slice(0, 2));
    expect(first.nextOffset).toBe(2);
    const second = issueList(store, HUMAN, { order: "priority", limit: 2, offset: first.nextOffset });
    expect(second.issues.map((issue) => issue.id)).toEqual(expected.slice(2, 4));
    expect(second.nextOffset).toBe(4);
    const last = issueList(store, HUMAN, { order: "priority", limit: 2, offset: second.nextOffset });
    expect(last.issues.map((issue) => issue.id)).toEqual(expected.slice(4));
    expect(last.nextOffset).toBeUndefined();

    expect(issueList(store, HUMAN, { order: "id" }).issues.map((issue) => issue.id)).toEqual([high, medium, urgent, low, none].map((issue) => issue.id));
    expect(issueList(store, HUMAN, {})).toEqual(issueList(store, HUMAN, { order: "id" }));
  });
});
