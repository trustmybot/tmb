// The issue tools' fields beyond title and state (trustmybot/tmb#402): priority, type, labels and
// assignees on issue_create and issue_update, the label check, links on issue_update, and issue_list
// by priority. A mirrored issue keeps these fields as the remote holds them.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, history, issueCreate, issueGet, issueList, issueUpdate } from "../../../../../src/engine/tools/handlers/index.ts";
import { graphAreaUpsert } from "../../../../../src/engine/tools/handlers/graph-areas.ts";
import type { RemoteIssueWriter } from "../../../../../src/engine/tools/handlers/common.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { indexProject } from "../../../../../src/engine/workspace/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" } as Actor;

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-fields-"));
  const opened = openCopiedProjectStore(project);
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
    // No area label, so the issue is marked for triage.
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ priority: "high", type: "bug", labels: ["theme/regression", "status/triage"], assignees: ["octocat"] });

    const changed = await update({ id: created.id, priority: "urgent", type: "feature", labels: ["theme/tech-debt", "theme/docs-drift"], assignees: ["a", "b"] });
    expect(changed.changed).toEqual(["priority", "type", "labels", "assignees"]);
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ priority: "urgent", type: "feature", labels: ["theme/tech-debt", "theme/docs-drift", "status/triage"], assignees: ["a", "b"] });

    const cleared = await update({ id: created.id, priority: "", type: "", labels: [], assignees: [] });
    expect(cleared.changed).toEqual(["priority", "type", "labels", "assignees"]);
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ priority: null, type: null, labels: ["status/triage"], assignees: [] });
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
    // The default list in force at creation adds the triage mark, so the issue's labels are sent as they are.
    expect(created.labels).toEqual(["theme/regression", "status/triage"]);
    const result = await update({ id: created.id, title: "y", labels: created.labels });
    expect(result.changed).toEqual(["title"]);
    expect(result.issue).toMatchObject({ title: "y", labels: created.labels });
    expect((await update({ id: created.id, labels: created.labels })).changed).toEqual([]);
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
    expect(error.message).toContain('sync.issues.direction = "bidirectional"');
    expect(issueGet(store, HUMAN, { id }).issue.labels).toEqual(["area/billing"]);
  });

  test("an issue that lacks a type, a priority or an area is not refused", () => {
    expect(issueCreate(store, HUMAN, { title: "x", labels: ["theme/regression"] }).labels).toEqual(["theme/regression", "status/triage"]);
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

describe("a blocked_by link's stage (IP-13)", () => {
  test("link sets it, issue_get shows it, a new stage on the live link is a change, and none set reads uncertain", async () => {
    const blocker = issueCreate(store, HUMAN, { title: "blocker" });
    const other = issueCreate(store, HUMAN, { title: "other" });
    const parent = issueCreate(store, HUMAN, { title: "parent" });
    const issue = issueCreate(store, HUMAN, { title: "issue" });
    await update({ id: issue.id, link: [{ kind: "blocked_by", target: blocker.id, stage: "validation" }, { kind: "blocked_by", target: other.id }, { kind: "parent", target: parent.id }] });
    const stages = () => issueGet(store, HUMAN, { id: issue.id }).issue.links.map((link) => [link.kind, link.targetId, link.stage]);
    expect(stages()).toEqual([
      ["blocked_by", blocker.id, "validation"],
      ["blocked_by", other.id, "uncertain"],
      ["parent", parent.id, null],
    ]);
    expect((await update({ id: issue.id, link: [{ kind: "blocked_by", target: blocker.id, stage: "validation" }] })).changed).toEqual([]);
    expect((await update({ id: issue.id, link: [{ kind: "blocked_by", target: blocker.id }] })).changed).toEqual([]);
    expect((await update({ id: issue.id, link: [{ kind: "blocked_by", target: blocker.id, stage: "integration" }] })).changed).toEqual(["links"]);
    expect(stages()[0]).toEqual(["blocked_by", blocker.id, "integration"]);
  });

  test("a stage on a parent or duplicate_of link, off the list, or on an unlink is refused, and nothing of that call is written", async () => {
    const one = issueCreate(store, HUMAN, { title: "one" });
    const two = issueCreate(store, HUMAN, { title: "two" });
    const parent = await refused(update({ id: one.id, title: "renamed", link: [{ kind: "parent", target: two.id, stage: "integration" }] }));
    expect(parent.code).toBe("invalid_input");
    expect(parent.message).toContain("a stage is set on a blocked_by link only");
    expect((await refused(update({ id: one.id, link: [{ kind: "duplicate_of", target: two.id, stage: "validation" }] }))).code).toBe("invalid_input");
    expect((await refused(update({ id: one.id, link: [{ kind: "blocked_by", target: two.id, stage: "deploy" }] }))).code).toBe("invalid_input");
    await update({ id: one.id, link: [{ kind: "blocked_by", target: two.id }] });
    expect((await refused(update({ id: one.id, unlink: [{ kind: "blocked_by", target: two.id, stage: "validation" }] }))).code).toBe("invalid_input");
    expect(issueGet(store, HUMAN, { id: one.id }).issue).toMatchObject({ title: "one" });
    expect(issueGet(store, HUMAN, { id: one.id }).issue.links.map((link) => [link.kind, link.stage])).toEqual([["blocked_by", "uncertain"]]);
  });
});

describe("a mirrored issue", () => {
  test("a change to its priority, type, labels or assignees is refused, even mixed with a title, and the record is unchanged", async () => {
    const id = mirroredIssue(["bug"]);
    for (const change of [{ priority: "high" }, { type: "bug" }, { labels: [] }, { assignees: ["octocat"] }, { title: "new", labels: ["bug", "theme/regression"] }]) {
      const error = await refused(update({ id, ...change }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain("priority" in change ? "cannot write its priority to the remote yet" : 'sync.issues.direction = "bidirectional"');
    }
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "From the remote", priority: null, type: null, labels: ["bug"], assignees: [] });
    expect(history(store, HUMAN, { id })).toHaveLength(1);
  });

  test("an agent's change to what the remote holds is refused whole, naming the fields, and nothing is written here or there", async () => {
    const id = mirroredIssue(["bug"]);
    const other = issueCreate(store, HUMAN, { title: "other" });
    let asked = 0;
    const remoteIssues: RemoteIssueWriter = async () => {
      asked++;
      return { ok: false, why: "not asked" };
    };
    const changes = [{ title: "new" }, { body: "new" }, { state: "closed" }, { status: "todo" }, { milestone: "v1" }, { priority: "high" }, { labels: [] }, { status: "duplicate", link: [{ kind: "duplicate_of", target: other.id }] }];
    for (const change of changes) {
      const error = await refused(issueUpdate(store, PLANNER, { id, link: [{ kind: "parent", target: other.id }], ...change }, { projectDir: project, remoteIssues }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain(`issue ${id} lives on github.com/o/r`);
      expect(error.message).toContain("next sync");
      expect(error.message).toContain(Object.keys(change)[0]!);
      expect(error.message).not.toMatch(/\bgh\b|GitHub tool|issue_update/);
    }
    expect(asked).toBe(0);
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "From the remote", state: "open", labels: ["bug"], links: [] });
    expect(history(store, HUMAN, { id })).toHaveLength(1);
  });

  test("an agent adds and removes its links, which only the record holds, and a value it already holds changes nothing", async () => {
    const id = mirroredIssue();
    const other = issueCreate(store, HUMAN, { title: "other" });
    const link = [{ kind: "parent", target: other.id }];
    const linked = await issueUpdate(store, PLANNER, { id, title: "From the remote", link }, { projectDir: project });
    expect(linked.changed).toEqual(["links"]);
    const unlinked = await issueUpdate(store, PLANNER, { id, unlink: link }, { projectDir: project });
    expect(unlinked.issue.links).toEqual([]);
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
      return { ok: true as const, issue: { title: "new", body: "", state: "open" as const, stateReason: null, status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-12-01T00:00:00Z" } };
    };
    const error = await refused(issueUpdate(store, HUMAN, { id, title: "new", link: [{ kind: "blocked_by", target: other.id }] }, { projectDir: project, remoteIssues }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("two issues never block each other");
    expect(error.message).toContain(`The change to the title of issue ${id} already landed on github.com/o/r and is recorded; its links were not written.`);
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "new" });
    expect(issueGet(store, HUMAN, { id }).issue.links.filter((link) => link.issueId === id)).toEqual([]);
  });

  test("a new title or body holding a bare record id is refused before the remote write, naming the id, and the record is unchanged", async () => {
    const id = mirroredIssue();
    const other = issueCreate(store, HUMAN, { title: "other" }).id;
    const sent: unknown[] = [];
    const writer: RemoteIssueWriter = async (_target, edit) => {
      sent.push(edit);
      return { ok: true, issue: { title: edit.title ?? "From the remote", body: edit.body ?? "", state: "open", stateReason: null, status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-02-01T00:00:00Z" } };
    };
    for (const change of [{ title: `Follows ${other}` }, { body: `See ${other.toLowerCase()} for the decision.` }]) {
      const error = await refused(issueUpdate(store, HUMAN, { id, ...change }, { projectDir: project, remoteIssues: writer }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain(other);
      expect(error.message).toContain("name it by its title, with its GitHub link once it is on GitHub, or its dashboard link marked local only");
    }
    expect(sent).toEqual([]);
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "From the remote" });
    expect(history(store, HUMAN, { id })).toHaveLength(1);
    const linked = await issueUpdate(store, HUMAN, { id, body: `Local only: http://127.0.0.1:7477/#/issues/${other}` }, { projectDir: project, remoteIssues: writer });
    expect(linked.changed).toEqual(["body"]);
  });

  test("a local issue's text may hold a record id: it stays on this machine", async () => {
    const other = issueCreate(store, HUMAN, { title: "other" }).id;
    const local = issueCreate(store, HUMAN, { title: "local" }).id;
    const result = await update({ id: local, title: `Follows ${other}`, body: `See ${other}.` });
    expect(result.changed).toEqual(["title", "body"]);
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

const create = (input: Record<string, unknown>) => issueCreate(store, HUMAN, input, { projectDir: project });

/** Makes the project a git repo with billing and login code and a test, indexes it, and writes the areas billing and login. */
async function graphWithAreas(): Promise<void> {
  const files: Record<string, string> = {
    ".gitignore": ".tmb/\n",
    "src/billing/invoice.ts": "export function invoiceTotal(lines: number[]) { return lines.length; }\n",
    "src/billing/refund.ts": 'import { invoiceTotal } from "./invoice";\nexport function refund() { return invoiceTotal([]); }\n',
    "src/login/session.ts": "export function openSession() { return 1; }\n",
    "src/util/strings.ts": "export function pad(s: string) { return s; }\n",
    "src/billing/invoice.test.ts": 'import { invoiceTotal } from "./invoice";\ninvoiceTotal([]);\n',
  };
  git(project, "init", "-q", "-b", "main");
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "first");
  writeSetting(store, HUMAN, "base_branch", "main");
  await indexProject(project, store, { rebuild: false });
  await graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "Invoices and refunds.", include: ["src/billing"] }, { projectDir: project });
  await graphAreaUpsert(store, PLANNER, { name: "login", purpose: "Signing in and out.", include: ["src/login"] }, { projectDir: project });
}

describe("the area labels in force are the code graph's areas", () => {
  test("with no area label in the list, issue_create accepts area/<name> for each area, tests included, and refuses another, naming the allowed values", async () => {
    await graphWithAreas();
    for (const area of ["billing", "login", "tests"]) expect(create({ title: area, labels: [`area/${area}`] }).labels).toContain(`area/${area}`);
    const error = await refused(() => create({ title: "x", labels: ["area/unknown"] }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("the label area/unknown is not in the project's list; the group area allows area/tests, area/billing, area/login");
    expect(issueList(store, HUMAN, { state: "all" }).total).toBe(3);
  });

  test("issue_update checks against the same areas", async () => {
    await graphWithAreas();
    const created = create({ title: "x" });
    expect((await update({ id: created.id, labels: ["area/login"] })).issue.labels).toContain("area/login");
    expect((await refused(update({ id: created.id, labels: ["area/unknown"] }))).message).toContain("the group area allows area/tests, area/billing, area/login");
  });

  test("with no code graph yet, the area group holds only area/tests", async () => {
    expect(create({ title: "x", labels: ["area/tests"] }).labels).toContain("area/tests");
    expect((await refused(() => create({ title: "x", labels: ["area/billing"] }))).message).toContain("the group area allows area/tests");
  });

  test("a project that lists its own area labels keeps exactly those, and the code-graph areas are not added", async () => {
    await graphWithAreas();
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/payments": "Card payments." } } } });
    expect(create({ title: "x", labels: ["area/payments"] }).labels).toEqual(["area/payments"]);
    for (const label of ["area/billing", "area/tests"]) {
      expect((await refused(() => create({ title: "x", labels: [label] }))).message).toContain(`the label ${label} is not in the project's list; the group area allows area/payments`);
    }
    // A path the graph holds infers no label the project's list lacks.
    expect(create({ title: "x", body: "See src/billing/invoice.ts." }).labels).toEqual([]);
  });
});

describe("the triage mark", () => {
  test("issue_create marks a local issue that lacks a type, a priority or an area, and not one that has all three", () => {
    expect(create({ title: "x", type: "bug", priority: "high", labels: ["area/tests"] }).labels).toEqual(["area/tests"]);
    expect(create({ title: "x", priority: "high", labels: ["area/tests"] }).labels).toEqual(["area/tests", "status/triage"]);
    expect(create({ title: "x", type: "bug", labels: ["area/tests"] }).labels).toEqual(["area/tests", "status/triage"]);
    expect(create({ title: "x", type: "bug", priority: "high" }).labels).toEqual(["status/triage"]);
  });

  test("issue_update takes the mark off once the issue has all three, and puts it back when one goes, in the same write", async () => {
    const created = create({ title: "x", type: "bug" });
    expect(created.labels).toEqual(["status/triage"]);
    const done = await update({ id: created.id, priority: "low", labels: ["area/tests"] });
    expect(done.changed).toEqual(["priority", "labels"]);
    expect(done.issue.labels).toEqual(["area/tests"]);
    const cleared = await update({ id: created.id, priority: "" });
    expect(cleared.changed).toEqual(["priority", "labels"]);
    expect(cleared.issue.labels).toEqual(["area/tests", "status/triage"]);
    // One event per update: the mark is written with the change.
    expect(history(store, HUMAN, { id: created.id })).toHaveLength(3);
  });

  test("issue_update recomputes the mark when it changes the type: clearing it adds the mark, setting it back removes it", async () => {
    const created = create({ title: "x", type: "bug", priority: "high", labels: ["area/tests"] });
    expect(created.labels).toEqual(["area/tests"]);
    const cleared = await update({ id: created.id, type: "" });
    expect(cleared.changed).toEqual(["type", "labels"]);
    expect(cleared.issue.labels).toEqual(["area/tests", "status/triage"]);
    const typed = await update({ id: created.id, type: "feature" });
    expect(typed.changed).toEqual(["type", "labels"]);
    expect(typed.issue.labels).toEqual(["area/tests"]);
  });

  test("an issue missing a type with no mark keeps no mark after a title-only issue_update", async () => {
    const created = create({ title: "x", type: "bug", priority: "high", labels: ["area/tests"] });
    // The type goes without a recompute, as a write outside issue_update would leave it.
    store.updateIssue(HUMAN, created.id, { type: null });
    expect(issueGet(store, HUMAN, { id: created.id }).issue).toMatchObject({ type: null, labels: ["area/tests"] });
    const renamed = await update({ id: created.id, title: "renamed" });
    expect(renamed.changed).toEqual(["title"]);
    expect(renamed.issue.labels).toEqual(["area/tests"]);
  });

  test("an update that changes no field writes nothing, even on an issue whose mark is out of date", async () => {
    const created = create({ title: "x" });
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } } } });
    expect((await update({ id: created.id, title: "x" })).changed).toEqual([]);
    expect(history(store, HUMAN, { id: created.id })).toHaveLength(1);
  });

  test("a list in force without status/triage gets no mark, and a set one is left alone", async () => {
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } } } });
    const created = create({ title: "x" });
    expect(created.labels).toEqual([]);
    expect((await update({ id: created.id, title: "y" })).issue.labels).toEqual([]);
  });

  test("with no room left in the status group's at_most, issue_create adds no mark, and resending the labels is not refused", async () => {
    writeSetting(store, HUMAN, "labels", { groups: { status: { at_most: 1, labels: { "status/triage": "Needs triage.", "status/blocked": "Blocked." } } } });
    const created = create({ title: "x", labels: ["status/blocked"] });
    expect(created.labels).toEqual(["status/blocked"]);
    expect((await update({ id: created.id, labels: created.labels })).changed).toEqual([]);
    expect((await update({ id: created.id, title: "y" })).issue.labels).toEqual(["status/blocked"]);
    // Taking the other label off makes room, so the mark goes on in the same write.
    expect((await update({ id: created.id, labels: [] })).issue.labels).toEqual(["status/triage"]);
  });

  test("a mirrored issue is never marked or unmarked", async () => {
    const id = mirroredIssue(["status/triage"]);
    const writer: RemoteIssueWriter = async (_target, edit) => ({
      ok: true,
      issue: { title: edit.title ?? "From the remote", body: "", state: "open", stateReason: null, status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-02-01T00:00:00Z" },
    });
    const result = await issueUpdate(store, HUMAN, { id, title: "renamed" }, { projectDir: project, remoteIssues: writer });
    expect(result.changed).toEqual(["title"]);
    expect(issueGet(store, HUMAN, { id }).issue).toMatchObject({ title: "renamed", labels: ["status/triage"] });
    const bare = store.mirror.createMirrored(SYNCER, "issue", { title: "Bare", labels: [], remote: "github.com/o/r", remote_id: "I2", remote_url: "https://github.com/o/r/issues/2" });
    await issueUpdate(store, HUMAN, { id: bare, title: "renamed" }, { projectDir: project, remoteIssues: writer });
    expect(issueGet(store, HUMAN, { id: bare }).issue.labels).toEqual([]);
  });
});

describe("an area inferred from the paths an issue names", () => {
  test("a file or a folder the graph holds, named in the title or body, adds its files' main area", async () => {
    await graphWithAreas();
    expect(create({ title: "x", body: "The total in `src/billing/invoice.ts` is wrong." }).labels).toEqual(["area/billing", "status/triage"]);
    expect(create({ title: "Sessions in src/login/ expire early", type: "bug", priority: "high" }).labels).toEqual(["area/login"]);
    expect(create({ title: "x", body: "Both (./src/login/session.ts, src/billing/refund.ts)." }).labels).toEqual(["area/billing", "area/login", "status/triage"]);
  });

  test("a path the graph does not hold, or one whose files are in no area, adds none", async () => {
    await graphWithAreas();
    expect(create({ title: "x", body: "See src/payments/card.ts and docs/README.md." }).labels).toEqual(["status/triage"]);
    expect(create({ title: "x", body: "The pad in src/util/strings.ts is wrong." }).labels).toEqual(["status/triage"]);
  });

  test("inferred areas the list would refuse are dropped, never refusing issue_create: the issue stores only its given labels", async () => {
    await graphWithAreas();
    writeSetting(store, HUMAN, "labels", { groups: { status: { at_most: 1, labels: { "status/triage": "Needs triage." } }, area: { at_most: 1, labels: {} } } });
    expect(create({ title: "x", body: "src/billing/invoice.ts and src/login/session.ts" }).labels).toEqual(["status/triage"]);
    expect(create({ title: "x", body: "everything under src/" }).labels).toEqual(["status/triage"]);
    expect(create({ title: "x", type: "bug", priority: "high", body: "src/billing/invoice.ts" }).labels).toEqual(["area/billing"]);
    expect(issueList(store, HUMAN, { state: "all" }).total).toBe(3);
  });

  test("given labels that break the list still refuse issue_create with the same message, whatever is inferred", async () => {
    await graphWithAreas();
    writeSetting(store, HUMAN, "labels", { groups: { status: { at_most: 1, labels: { "status/triage": "Needs triage." } }, area: { at_most: 1, labels: {} } } });
    const error = await refused(() => create({ title: "x", body: "src/billing/invoice.ts and src/login/session.ts", labels: ["area/billing", "area/login"] }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toBe("the labels are refused and nothing was written:\n- 2 labels of the group area (area/billing, area/login), which allows at most 1");
    expect(issueList(store, HUMAN, { state: "all" }).total).toBe(0);
  });

  test("a given area label is kept as given, and issue_update infers nothing", async () => {
    await graphWithAreas();
    const given = create({ title: "x", body: "src/billing/invoice.ts", labels: ["area/login"] });
    expect(given.labels).toEqual(["area/login", "status/triage"]);
    const plain = create({ title: "x" });
    expect((await update({ id: plain.id, body: "src/billing/invoice.ts" })).issue.labels).toEqual(["status/triage"]);
  });
});
