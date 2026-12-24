// What the planner is told an issue or an open pull request lacks of its repo's `required` setting: on
// issue_create, issue_update and issue_get, and at the session start. Nothing is refused, and a value
// tmb has not read is never named.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { keepRemoteLists, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { MISSING_REQUIRED_HEADING, missingRequiredSection, openWork } from "../../../../../src/engine/session/index.ts";
import { issueCreate, issueGet, issueUpdate } from "../../../../../src/engine/tools/handlers/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { SYNC_OFF } from "../../../../lib/values.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-required-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const require = (value: unknown) => writeSetting(store, HUMAN, "required", value as never);
const section = (size = 20) => missingRequiredSection(store)(size);
const mirrored = (number: number, data: Record<string, unknown> = {}) =>
  store.mirror.createMirrored(SYNCER, "issue", {
    title: `remote ${number}`,
    body: "",
    repo_id: store.mirror.repoId(SYNCER, "."),
    remote: REMOTE,
    remote_id: `I${number}`,
    remote_url: `https://github.com/o/r/issues/${number}`,
    ...data,
  });
const pullRequest = (number: number, data: Record<string, unknown> = {}) =>
  store.mirror.createMirrored(SYNCER, "pull_request", {
    url: `https://github.com/o/r/pull/${number}`,
    repo_id: store.mirror.repoId(SYNCER, "."),
    state: "open",
    title: `pull ${number}`,
    remote: REMOTE,
    remote_id: `P${number}`,
    ...data,
  });

/** What the session start says the pull request at `url` lacks. */
const lacksAtStart = (url: string) => missingRequiredSection(store)(20).split("\n").find((line) => line.startsWith(`- ${url} `))?.split(": ").at(-1)!.split(", ") ?? [];

describe("lacks on the issue tools", () => {
  test("issue_create, issue_get and issue_update name exactly what is missing and refuse nothing", async () => {
    require({ assignees: true, type: true, milestone: true, relationships: true, development: true, fields: true });
    const created = issueCreate(store, PLANNER, { title: "Goal" });
    expect(created.lacks).toEqual(["assignee", "type", "milestone", "relationship"]);
    expect(issueGet(store, PLANNER, { id: created.id }).lacks).toEqual(created.lacks!);
    const updated = await issueUpdate(store, PLANNER, { id: created.id, type: "bug", assignees: ["me"], milestone: "Level 1" });
    expect(updated.lacks).toEqual(["relationship"]);
    const parent = issueCreate(store, PLANNER, { title: "Parent" }).id;
    const linked = await issueUpdate(store, PLANNER, { id: created.id, link: [{ kind: "parent", target: parent }] });
    expect(linked).not.toHaveProperty("lacks");
    // A link pointing at the parent counts for it too.
    expect(issueGet(store, PLANNER, { id: parent }).lacks).not.toContain("relationship");
  });

  test("a repo that requires nothing gets no `lacks` and no section", () => {
    const created = issueCreate(store, PLANNER, { title: "Goal" });
    expect(created).not.toHaveProperty("lacks");
    expect(issueGet(store, PLANNER, { id: created.id })).not.toHaveProperty("lacks");
    expect(section()).toBe("");
    require({ assignees: false, projects: false });
    expect(section()).toBe("");
  });

  test("a mirrored issue's unread fields, and links the batched ask still owes, are never named", () => {
    require({ fields: ["Priority"], relationships: true });
    const unread = mirrored(1);
    expect(issueGet(store, PLANNER, { id: unread }).lacks).toEqual(["relationship"]);
    store.mirror.putSyncRow({ remote: REMOTE, list: "details", tag: null, since: null, resume: JSON.stringify([{ kind: "issue", remoteId: "I1", close: false }]), syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null });
    expect(issueGet(store, PLANNER, { id: unread })).not.toHaveProperty("lacks");
    expect(issueGet(store, PLANNER, { id: mirrored(2, { fields: {} }) }).lacks).toEqual(["Priority", "relationship"]);
  });

  test("a value of a GitHub Project is no issue field", () => {
    require({ fields: ["Priority"] });
    expect(issueGet(store, PLANNER, { id: mirrored(3, { fields: { projects: { Roadmap: { Priority: "P0" } } } }) }).lacks).toEqual(["Priority"]);
    require({ fields: true });
    expect(issueGet(store, PLANNER, { id: mirrored(4, { fields: { projects: { Roadmap: { Priority: "P0" } } } }) }).lacks).toEqual(["field"]);
  });

  test("an issue closed as done lacks development until a finished task or a pull request closes it", async () => {
    require({ development: true });
    const local = issueCreate(store, PLANNER, { title: "Goal" }).id;
    expect((await issueUpdate(store, PLANNER, { id: local, state: "closed" })).lacks).toEqual(["development"]);
    store.appendTask(PLANNER, { issueId: local, title: "Work", state: "done" });
    expect(issueGet(store, PLANNER, { id: local })).not.toHaveProperty("lacks");
    const remote = mirrored(3, { state: "closed", state_reason: "completed" });
    expect(issueGet(store, PLANNER, { id: remote }).lacks).toEqual(["development"]);
    pullRequest(9, { state: "merged", closes: [3] });
    expect(issueGet(store, PLANNER, { id: remote })).not.toHaveProperty("lacks");
    expect(issueGet(store, PLANNER, { id: mirrored(4, { state: "closed", state_reason: "not_planned" }) })).not.toHaveProperty("lacks");
  });
});

describe("a pull request's development", () => {
  test("is lacking only once its closing list was read as empty", () => {
    require({ development: true });
    const id = pullRequest(5, { labels: [], assignees: [] });
    expect(lacksAtStart("https://github.com/o/r/pull/5")).toEqual([]);
    store.mirror.updateMirrored(SYNCER, "pull_request", id, { closes: [], closes_read: true });
    expect(lacksAtStart("https://github.com/o/r/pull/5")).toEqual(["development"]);
  });
});

describe("a mapped label", () => {
  const mapped = () => {
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing", "area/cli": "CLI" } } }, mapping: { "Billing Bug": "area/billing" } } as never);
    require({ labels: ["area"] });
  };

  test("counts as its target in what issue_create, issue_get and a pull request lack", () => {
    mapped();
    const created = issueCreate(store, PLANNER, { title: "Goal", labels: ["Billing Bug"] });
    expect(created).not.toHaveProperty("lacks");
    expect(issueGet(store, PLANNER, { id: created.id })).not.toHaveProperty("lacks");
    pullRequest(2, { labels: ["Billing Bug"], assignees: [] });
    expect(lacksAtStart("https://github.com/o/r/pull/2")).toEqual([]);
    expect(section()).toBe("");
  });

  test("puts an issue and a pull request in its area for a session that owns it, and out of another's", () => {
    mapped();
    require({ type: true });
    mirrored(1, { labels: ["Billing Bug"] });
    pullRequest(2, { labels: ["Billing Bug"], assignees: [] });
    pullRequest(3, { labels: [], assignees: [], closes: [1] });
    require({ type: true, assignees: true });
    const owned = missingRequiredSection(store, ["area/billing"])(20);
    for (const named of ["issues/1", "pull/2", "pull/3"]) expect(owned).toContain(named);
    expect(missingRequiredSection(store, ["area/cli"])(20)).not.toContain("issues/1");
    expect(openWork(store, 20, undefined, ["area/billing"])).toContain("remote 1");
    expect(openWork(store, 20, undefined, ["area/cli"])).toContain("No open issues in its areas.");
    // Owning the project's own label is owning its target, named as the Human gave it.
    expect(missingRequiredSection(store, ["Billing Bug"])(20)).toBe(owned);
    expect(openWork(store, 20, undefined, ["Billing Bug"])).toBe(openWork(store, 20, undefined, ["area/billing"]).replace("owns area/billing", "owns Billing Bug"));
  });
});

describe("the session start's section", () => {
  test("lists open issues and pull requests newest first, with link or id, title and what each lacks, and says projects is not checked", () => {
    require({ labels: true, type: true, projects: true, development: true });
    const local = issueCreate(store, PLANNER, { title: "Local goal" }).id;
    mirrored(1, { remote_created_at: "2000-01-01T00:00:00Z", labels: ["x"] });
    pullRequest(2, { labels: [], assignees: [], closes: [], closes_read: true });
    // Not read by the sync yet: nothing is named for it.
    store.mirror.createMirrored(SYNCER, "pull_request", { url: "https://github.com/o/r/pull/3", repo_id: store.mirror.repoId(SYNCER, "."), state: "open" });
    expect(section()).toBe(
      [
        MISSING_REQUIRED_HEADING,
        "",
        '- https://github.com/o/r/pull/2 "pull 2": label, development',
        `- ${local} "Local goal": type`,
        '- https://github.com/o/r/issues/1 "remote 1": type',
        "projects is required too, and tmb does not check it.",
      ].join("\n"),
    );
    expect(lacksAtStart("https://github.com/o/r/pull/3")).toEqual([]);
  });

  test("orders pull requests by when each was opened on the remote, else by the row's own time", () => {
    require({ type: true, development: true });
    mirrored(1, { remote_created_at: "2001-01-01T00:00:00Z" });
    pullRequest(2, { closes: [], closes_read: true, remote_created_at: "2000-01-01T00:00:00Z" });
    pullRequest(3, { closes: [], closes_read: true, remote_created_at: "2002-01-01T00:00:00Z" });
    pullRequest(4, { closes: [], closes_read: true });
    const names = section().split("\n").flatMap((line) => /\/(pull|issues)\/\d+/.exec(line)?.[0] ?? []);
    expect(names).toEqual(["/pull/4", "/pull/3", "/issues/1", "/pull/2"]);
  });

  test("names at most 10, and never more than the list size", () => {
    require({ type: true });
    for (let n = 0; n < 12; n += 1) issueCreate(store, PLANNER, { title: `goal ${n}` });
    expect(section(20).split("\n").filter((line) => line.startsWith("- "))).toHaveLength(11);
    expect(section(20)).toEndWith("- …and 2 more");
    expect(section(3).split("\n").filter((line) => line.startsWith("- "))).toHaveLength(4);
    expect(section(3)).toEndWith("- …and 9 more");
  });
});

test("a repo with no open milestone or issue type is never told an issue or a pull request lacks one", () => {
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/o/r.git"]);
  require({ type: true, milestone: true, assignees: true });
  keepRemoteLists(store, REMOTE, { labels: [], types: [], fields: null, openMilestone: false });
  expect(issueCreate(store, PLANNER, { title: "Goal" }).lacks).toEqual(["assignee"]);
  pullRequest(1, { labels: "[]", assignees: "[]" });
  expect(lacksAtStart("https://github.com/o/r/pull/1")).toEqual(["assignee"]);
  expect(section()).not.toContain("milestone");
});

test("with issue sync off, no poll refreshes the kept lists, so the setting holds as it is", () => {
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/o/r.git"]);
  require({ milestone: true });
  keepRemoteLists(store, "github.com/o/r", { labels: [], types: null, fields: null, openMilestone: false });
  expect(issueCreate(store, PLANNER, { title: "Read" }).lacks ?? []).toEqual([]);
  writeSetting(store, HUMAN, "sync", SYNC_OFF);
  expect(issueCreate(store, PLANNER, { title: "Kept" }).lacks).toEqual(["milestone"]);
});
