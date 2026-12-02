// How a tool names an issue (docs/architecture/ISSUES.md): an input takes a published or mirrored
// issue's reference, owner/repo#N or #N, beside its record id, and an answer carries `ref`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { discussionAppend, HandlerError, history, issueCreate, issueGet, issueList, issueUpdate, search } from "../../../../../src/engine/tools/handlers/index.ts";
import { resolveIssueRef } from "../../../../../src/engine/tools/handlers/operations.ts";
import { openProjectStore } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "test-host" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-issue-ref-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** A local issue published on github.com/owner/repo as number N. */
function published(title: string, owner: string, repo: string, number: number): string {
  const id = issueCreate(store, HUMAN, { title, body: `${title} body` }).id;
  store.publishIssue(HUMAN, id, { remote: `github.com/${owner}/${repo}`, remoteId: `I_${owner}_${repo}_${number}`, remoteUrl: `https://github.com/${owner}/${repo}/issues/${number}` });
  return id;
}

/** An issue the syncer mirrored from github.com/owner/repo as number N. */
function mirrored(title: string, owner: string, repo: string, number: number): string {
  return store.mirror.createMirrored(SYNCER, "issue", {
    title,
    body: "",
    state: "open",
    remote: `github.com/${owner}/${repo}`,
    remote_id: `I_m_${owner}_${repo}_${number}`,
    remote_url: `https://github.com/${owner}/${repo}/issues/${number}`,
    remote_updated_at: "2026-12-01T00:00:00Z",
  });
}

function refusal(call: () => unknown): HandlerError {
  try {
    call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

async function asyncRefusal(call: () => Promise<unknown>): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

describe("an input names an issue by its reference", () => {
  test("issue_get takes owner/repo#N and #N and reads the same issue as its record id", () => {
    const id = published("Goal", "acme", "app", 12);
    const byId = issueGet(store, PLANNER, { id });
    expect(issueGet(store, PLANNER, { id: "acme/app#12" })).toEqual(byId);
    expect(issueGet(store, PLANNER, { id: "#12" })).toEqual(byId);
    expect(issueGet(store, PLANNER, { id: id.toLowerCase() })).toEqual(byId);
  });

  test("a mirrored issue resolves by its reference too", () => {
    const id = mirrored("From the remote", "acme", "app", 7);
    expect(issueGet(store, PLANNER, { id: "acme/app#7" }).issue.id).toBe(id);
    expect(resolveIssueRef(store, "#7")).toBe(id);
  });

  test("the owner and repo match without regard to case, and a reference never matches a longer number", () => {
    const id = published("Goal", "Acme", "App", 12);
    published("Other", "acme", "lib", 112);
    expect(resolveIssueRef(store, "acme/app#12")).toBe(id);
  });

  test("issue_update takes a reference for the issue and for its link and unlink targets", async () => {
    const a = published("A", "acme", "app", 1);
    const b = published("B", "acme", "app", 2);
    const linked = await issueUpdate(store, PLANNER, { id: "acme/app#1", link: [{ kind: "blocked_by", target: "#2" }] });
    expect(linked.issue.id).toBe(a);
    expect(linked.changed).toEqual(["links"]);
    expect(linked.issue.links.map((link) => link.targetId)).toEqual([b]);
    const unlinked = await issueUpdate(store, PLANNER, { id: a, unlink: [{ kind: "blocked_by", target: "acme/app#2" }] });
    expect(unlinked.issue.links).toEqual([]);
  });

  test("issue_note writes on the issue its reference names", () => {
    const id = published("Goal", "acme", "app", 3);
    const note = discussionAppend(store, PLANNER, { issue_id: "acme/app#3", kind: "note", body: "by reference" });
    expect(note.issueId).toBe(id);
  });

  test("issue_history reads the issue's events by its reference, and still takes a discussion's id", () => {
    const id = published("Goal", "acme", "app", 4);
    expect(history(store, PLANNER, { id: "#4" })).toEqual(history(store, PLANNER, { id }));
    const note = discussionAppend(store, PLANNER, { issue_id: id, kind: "note", body: "a note" });
    expect(history(store, PLANNER, { id: note.id }).length).toBeGreaterThan(0);
  });

  test("a #N that issues of several remotes hold is refused naming each full reference", () => {
    published("App's", "acme", "app", 9);
    published("Lib's", "acme", "lib", 9);
    const refused = refusal(() => issueGet(store, PLANNER, { id: "#9" }));
    expect(refused.code).toBe("invalid_input");
    expect(refused.message).toContain("acme/app#9");
    expect(refused.message).toContain("acme/lib#9");
    // The full reference still names one of them.
    expect(issueGet(store, PLANNER, { id: "acme/lib#9" }).issue.title).toBe("Lib's");
  });

  test("a reference that issues on two hosts hold under the same owner/repo is refused naming each remote address", () => {
    mirrored("On github.com", "acme", "app", 8);
    store.mirror.createMirrored(SYNCER, "issue", {
      title: "On the enterprise host",
      body: "",
      state: "open",
      remote: "ghe.example.com/acme/app",
      remote_id: "I_ghe_acme_app_8",
      remote_url: "https://ghe.example.com/acme/app/issues/8",
      remote_updated_at: "2026-12-01T00:00:00Z",
    });
    for (const named of ["#8", "acme/app#8"]) {
      const refused = refusal(() => resolveIssueRef(store, named));
      expect(refused.code).toBe("invalid_input");
      expect(refused.message).toContain("https://github.com/acme/app/issues/8");
      expect(refused.message).toContain("https://ghe.example.com/acme/app/issues/8");
    }
  });

  test("a 26-character input that is not a valid record id is refused as invalid input, saying what it takes", () => {
    const id = published("Goal", "acme", "app", 10);
    for (const named of ["01KA00000000000000000000U0", "81KA0000000000000000000000"]) {
      const refused = refusal(() => issueGet(store, PLANNER, { id: named }));
      expect(refused.code).toBe("invalid_input");
      expect(refused.message).toContain(named);
      expect(refused.message).toContain("an issue's 26-character record id, or a published issue's reference such as owner/repo#12 or #12");
    }
    expect(resolveIssueRef(store, id.toLowerCase())).toBe(id);
  });

  test("a reference no issue holds is refused as not found, naming it", async () => {
    published("Goal", "acme", "app", 5);
    for (const named of ["acme/app#6", "other/app#5", "#6"]) {
      const refused = refusal(() => issueGet(store, PLANNER, { id: named }));
      expect(refused.code).toBe("not_found");
      expect(refused.message).toContain(named);
    }
    expect(refusal(() => discussionAppend(store, PLANNER, { issue_id: "#6", kind: "note", body: "x" })).code).toBe("not_found");
    expect(refusal(() => history(store, PLANNER, { id: "#6" })).code).toBe("not_found");
    const update = await asyncRefusal(() => issueUpdate(store, PLANNER, { id: "acme/app#5", link: [{ kind: "parent", target: "#6" }] }));
    expect(update.code).toBe("not_found");
  });

  test("a local issue has no reference and still works by its record id", async () => {
    const id = issueCreate(store, HUMAN, { title: "Local" }).id;
    expect(issueGet(store, PLANNER, { id }).issue.ref).toBeNull();
    expect((await issueUpdate(store, PLANNER, { id, title: "Still local" })).issue.title).toBe("Still local");
    expect(discussionAppend(store, PLANNER, { issue_id: id, kind: "note", body: "n" }).issueId).toBe(id);
    expect(refusal(() => issueGet(store, PLANNER, { id: "#1" })).code).toBe("not_found");
  });

  test("text that is neither an id nor a reference is refused by the schema, saying what it takes", () => {
    for (const named of ["acme/app", "app#x", "a/b/c#1"]) {
      const refused = refusal(() => issueGet(store, PLANNER, { id: named }));
      expect(refused.code).toBe("invalid_input");
      expect(refused.message).toContain("owner/repo#12");
    }
  });
});

describe("an answer carries the issue's reference", () => {
  test("issue_get, issue_list, issue_update and issue_search answers carry ref for a published or mirrored issue, null for a local one", async () => {
    const pub = published("Widget published", "acme", "app", 21);
    const mir = mirrored("Widget mirrored", "acme", "app", 22);
    const local = issueCreate(store, HUMAN, { title: "Widget local" }).id;
    const refs = new Map([
      [pub, "acme/app#21"],
      [mir, "acme/app#22"],
      [local, null],
    ]);
    for (const [id, ref] of refs) expect(issueGet(store, PLANNER, { id }).issue.ref).toBe(ref);
    const listed = issueList(store, PLANNER, {}).issues;
    expect(new Map(listed.map((issue) => [issue.id, issue.ref]))).toEqual(refs);
    expect((await issueUpdate(store, PLANNER, { id: local, title: "Widget local two" })).issue.ref).toBeNull();
    expect((await issueUpdate(store, PLANNER, { id: pub, link: [{ kind: "parent", target: local }] })).issue.ref).toBe("acme/app#21");
    const hits = search(store, PLANNER, { query: "widget" });
    expect(new Map(hits.map((hit) => [hit.id, "ref" in hit ? hit.ref : undefined]))).toEqual(refs);
  });

  test("issue_create answers with ref null for the local issue it makes", () => {
    expect(issueCreate(store, PLANNER, { title: "New" }).ref).toBeNull();
  });
});
