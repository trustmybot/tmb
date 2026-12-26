// Which writes queue a local issue, a note or a decision to be posted on the remote. A post is public there, so most of these say what is
// never queued: anything the settings in force do not name at that moment.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { type Store, writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { type PostKind, postsNotSent } from "../../../../../src/engine/tools/handlers/fields-sent.ts";
import { closeIssuesIfDone } from "../../../../../src/engine/tools/handlers/issue-close.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { AT_NEXT_SYNC, dropPostsNotNamed, ISSUE_STAYS, UNQUEUED_ISSUE_STAYS } from "../../../../../src/engine/tools/handlers/pending-posts.ts";
import { configFilePath, readSettings, type SyncSettings } from "../../../../../src/engine/workspace/index.ts";
import { openRecord, type TestRecord } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
const ALL: PostKind[] = ["issues", "notes", "decisions"];
const QUEUED = { state: "waiting", why: AT_NEXT_SYNC } as const;
type Push = NonNullable<NonNullable<SyncSettings["issues"]>["push"]>;
type Answer = Record<string, unknown> & { id: string; posting?: unknown };

let record: TestRecord;
let store: Store;

function clone(folder: string, url: string): void {
  spawnSync("git", ["init", "-q", folder]);
  spawnSync("git", ["-C", folder, "remote", "add", "origin", url]);
}

beforeEach(() => {
  record = openRecord();
  store = record.store;
  clone(record.dir, "https://github.com/o/r.git");
});
afterEach(() => record.close());

const push = (...kinds: Push) => writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: kinds } });
const run = async (name: "issue_create" | "issue_update" | "issue_note" | "issue_get" | "issue_list", input: Record<string, unknown>, actor: Actor = PLANNER) =>
  (await OPERATIONS[name].run(store, actor, input, { projectDir: record.dir })) as Answer;
const create = (input: Record<string, unknown> = {}, actor?: Actor) => run("issue_create", { title: "Mine", ...input }, actor);
const update = (id: string, input: Record<string, unknown>, actor?: Actor) => run("issue_update", { id, ...input }, actor);
const write = (issue_id: string, kind: "note" | "decision" = "note", actor?: Actor) => run("issue_note", { issue_id, kind, body: `A ${kind}` }, actor);
const mirrored = (data: Record<string, unknown> = {}, repo = ".") =>
  store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", body: "", state: "open", repo_id: store.mirror.repoId(SYNCER, repo), remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", ...data });
/** How many rows were ever queued, settled ones too. */
const queued = () => store.recentEventKinds(1000).filter((kind) => kind === "pending_post created").length;

describe("a local issue", () => {
  test("made while the setting names issues has one live row, and the answer and the reads say so", async () => {
    push("issues");
    const made = await create();
    expect(made.posting).toEqual(QUEUED);
    expect(store.pendingPosts.liveOn(made.id)).toMatchObject([{ issueId: made.id, state: "waiting", askedBy: PLANNER }]);
    expect((await run("issue_get", { id: made.id })).posting).toEqual({ state: "waiting", why: null });
    expect((await run("issue_list", {})).issues).toMatchObject([{ id: made.id, posting: { state: "waiting", why: null } }]);
  });

  test.each([
    { title: "New" }, { body: "New" }, { type: "bug" }, { priority: "high" }, { milestone: "Level 1" }, { labels: ["area/tests"] }, { assignees: ["octocat"] },
  ])("made before and then edited with %j is queued, once", async (change) => {
    const { id } = await create();
    push("issues");
    expect((await update(id, change, HUMAN)).posting).toEqual(QUEUED);
    expect((await update(id, { title: "Newer" })).posting).toEqual(QUEUED);
    expect(store.pendingPosts.liveOn(id)).toMatchObject([{ issueId: id, askedBy: HUMAN }]);
  });

  test("written before the setting named issues is queued by the user's edit alone; an agent's queues nothing and says so", async () => {
    const { id } = await create();
    push("issues");
    for (const change of [{ assignees: ["octocat"] }, { body: "## Required outcomes\n- [ ] it works" }, { title: "New" }]) {
      expect(await update(id, change)).toMatchObject({ notPosted: UNQUEUED_ISSUE_STAYS });
    }
    expect(queued()).toBe(0);
    const edited = await update(id, { title: "Mine again" }, HUMAN);
    expect(edited.posting).toEqual(QUEUED);
    expect(edited.notPosted).toBeUndefined();
    expect(store.pendingPosts.liveOn(id)).toMatchObject([{ issueId: id, askedBy: HUMAN }]);
  });

  test("written before is not explained where the settings post no issue, on an edit that posts nothing, or once it is closed", async () => {
    const { id } = await create();
    expect((await update(id, { title: "New" })).notPosted).toBeUndefined();
    push("issues");
    expect((await update(id, { status: "todo" })).notPosted).toBeUndefined();
    expect((await update(id, { state: "closed" })).notPosted).toBeUndefined();
    expect(queued()).toBe(0);
  });

  test("whose post was dropped, as it was closed, stays when an agent reopens it, says why, and is queued by the user's edit", async () => {
    push("issues");
    const { id } = await create();
    await update(id, { state: "closed" });
    const reopened = await update(id, { state: "open" });
    expect([reopened.posting, reopened.notPosted]).toEqual([undefined, UNQUEUED_ISSUE_STAYS]);
    expect((await update(id, { title: "Mine again" }, HUMAN)).posting).toEqual(QUEUED);
  });

  test.each([["no longer names issues", () => push("notes")], ["pulls", () => writeSetting(store, HUMAN, "sync", { issues: { direction: "pull" } })]] as const)("written to while the setting %s drops what waits or was refused at once, its notes too", async (_, leave) => {
    for (const write_ of [(id: string) => update(id, { title: "Private" }), (id: string) => update(id, { title: "Private" }, HUMAN), (id: string) => write(id)]) {
      for (const state of ["waiting", "refused"] as const) {
        push(...ALL);
        const { id } = await create();
        await write(id);
        const rows = store.pendingPosts.liveOn(id);
        store.pendingPosts.update(SYNCER, rows[0]!.id, { state });
        leave();
        expect((await write_(id)).posting).toBeUndefined();
        expect(rows.map((row) => store.pendingPosts.get(row.id))).toMatchObject(Array(2).fill({ state: "dropped", why: expect.stringContaining("sync.issues.") }));
        expect(store.pendingPosts.liveOn(id)).toEqual([]);
      }
    }
  });

  test("written to while sync is off keeps what waits", async () => {
    push("issues");
    const { id } = await create();
    writeSetting(store, HUMAN, "sync", { enabled: false, issues: { direction: "bidirectional", push: ["issues"] } });
    await update(id, { title: "New" });
    expect(store.pendingPosts.liveOn(id)).toMatchObject([{ state: "waiting" }]);
  });

  test("reopened by the user is queued; closed, it queues nothing and drops what waited, its notes too", async () => {
    push(...ALL);
    const { id } = await create();
    await write(id);
    const rows = store.pendingPosts.liveOn(id);
    expect(rows).toHaveLength(2);
    expect((await update(id, { title: "Done", state: "closed" })).posting).toBeUndefined();
    expect(rows.map((row) => store.pendingPosts.get(row.id)!.state)).toEqual(["dropped", "dropped"]);
    expect((await update(id, { title: "Edited while closed" })).posting).toBeUndefined();
    expect((await write(id)).posting).toBeUndefined();
    expect(store.pendingPosts.liveOn(id)).toEqual([]);
    expect((await update(id, { state: "open" }, HUMAN)).posting).toEqual(QUEUED);
    expect(store.pendingPosts.liveOn(id)).toHaveLength(1);
  });

  test("closed while the setting no longer names issues still drops what waited", async () => {
    push("issues");
    const { id } = await create();
    push("fields");
    await update(id, { status: "not_planned" });
    expect(store.pendingPosts.liveOn(id)).toEqual([]);
  });

  test("closed by tmb as its work is done drops what waited, also in the edit that settles its outcomes", async () => {
    push("issues");
    const body = (mark: string) => `## Required outcomes\n- [${mark}] it works`;
    const finish = (issueId: string) => store.updateTask(PLANNER, store.appendTask(PLANNER, { issueId, title: "t", state: "in_progress" }), { state: "done", move: { cause: "merged_locally", causeRef: null }, reviewMode: "agile" });
    const settled = await create({ body: body("x") });
    finish(settled.id);
    await closeIssuesIfDone(store, LIFECYCLE, [settled.id]);
    const edited = await create({ body: body(" ") });
    finish(edited.id);
    expect((await update(edited.id, { body: body("x") })).posting).toBeUndefined();
    for (const { id } of [settled, edited]) {
      expect(store.getIssue(id)!.state).toBe("closed");
      expect(store.pendingPosts.liveOn(id)).toEqual([]);
    }
  });

  test("refused by the remote waits again once an agent edits it", async () => {
    push("issues");
    const { id } = await create();
    const [row] = store.pendingPosts.liveOn(id);
    store.pendingPosts.update(SYNCER, row!.id, { state: "refused", why: "the title is too long" });
    expect((await run("issue_get", { id })).posting).toEqual({ state: "refused", why: "the title is too long" });
    expect((await update(id, { title: "Short" })).posting).toEqual(QUEUED);
    expect(store.pendingPosts.liveOn(id)).toMatchObject([{ id: row!.id, state: "waiting", why: null }]);
  });

  test("is not queued by an edit that changes nothing, only its links or only its status", async () => {
    const { id } = await create();
    const other = await create({ title: "Other" });
    push(...ALL);
    await update(id, { title: "Mine" });
    await update(id, { link: [{ kind: "blocked_by", target: other.id }] });
    await update(id, { status: "todo" });
    expect(queued()).toBe(0);
  });

  test("a refused call queues nothing, as the row stands or falls with the write", async () => {
    const { id } = await create();
    push(...ALL);
    await expect(update(id, { title: "New", link: [{ kind: "parent", target: id }] })).rejects.toThrow();
    expect(store.getIssue(id)!.title).toBe("Mine");
    expect(queued()).toBe(0);
  });
});

describe("a note or a decision", () => {
  test.each([["note", "notes"], ["decision", "decisions"]] as const)("a %s is queued under %s alone, on an issue on GitHub", async (kind, name) => {
    const id = mirrored();
    push(...ALL.filter((each) => each !== name), "fields");
    expect((await write(id, kind)).posting).toBeUndefined();
    expect(queued()).toBe(0);
    push(name);
    const made = await write(id, kind);
    expect(made.posting).toEqual(QUEUED);
    expect(store.pendingPosts.liveOn(id)).toMatchObject([{ commentId: made.id, issueId: null }]);
    const read = (await run("issue_get", { id })) as unknown as { comments: Answer[]; posting?: unknown };
    expect(read.comments.map(({ posting }) => posting)).toEqual([undefined, { state: "waiting", why: null }]);
    expect(read.posting).toBeUndefined();
  });

  test("is queued on a local issue only while that issue is itself queued", async () => {
    const { id } = await create();
    push(...ALL);
    for (const kind of ["note", "decision"] as const) {
      const made = await write(id, kind);
      expect(made.posting).toBeUndefined();
      expect(made.notPosted).toBe(ISSUE_STAYS);
    }
    expect(queued()).toBe(0);
    await update(id, { title: "New" }, HUMAN);
    expect(store.pendingPosts.liveOn(id)).toHaveLength(1);
    expect((await write(id)).posting).toEqual(QUEUED);
    push("issues");
    const unnamed = await write(id);
    expect([unnamed.posting, unnamed.notPosted]).toEqual([undefined, undefined]);
  });

  test("is not queued on an issue gone from GitHub", async () => {
    push(...ALL);
    await write(mirrored({ remote_gone_at: "2026-12-01T00:00:00Z" }));
    expect(queued()).toBe(0);
  });
});

/** Makes and edits an issue, and writes a note and a decision on it and on one on GitHub. */
async function writeEverything(repo?: string): Promise<void> {
  const made = await create(repo === undefined ? {} : { repo });
  await update(made.id, { title: "New", body: "New" }, HUMAN);
  for (const id of [made.id, mirrored({}, repo ?? ".")]) for (const kind of ["note", "decision"] as const) expect((await write(id, kind)).posting).toBeUndefined();
}

describe("nothing is queued", () => {
  test.each<[string, SyncSettings | null]>([
    ["with sync not set", null],
    ["with push empty", { issues: { direction: "bidirectional", push: [] } }],
    ["with fields alone", { issues: { direction: "bidirectional", push: ["fields"] } }],
    ["under pull", { issues: { direction: "pull" } }],
    ["while sync is off", { enabled: false, issues: { direction: "bidirectional", push: ["fields", ...ALL] } }],
  ])("%s", async (_when, sync) => {
    if (sync !== null) writeSetting(store, HUMAN, "sync", sync);
    await writeEverything();
    expect(queued()).toBe(0);
  });

  test("where the settings file cannot be read, and a note is still recorded", async () => {
    push(...ALL);
    const id = mirrored();
    writeFileSync(configFilePath(store.folder), "sync.issues.push = [");
    expect((await write(id)).posting).toBeUndefined();
    expect(store.listComments(id)).toHaveLength(1);
    expect(queued()).toBe(0);
  });

  test("of a local issue whose repo has no remote", async () => {
    push(...ALL);
    spawnSync("git", ["-C", record.dir, "remote", "remove", "origin"]);
    const { id, posting } = await create();
    expect(posting).toBeUndefined();
    await write(id);
    expect(queued()).toBe(0);
  });

  test("of what tmb writes itself: a status that moves with a task, and its own notes", async () => {
    const local = await create();
    push(...ALL);
    const onGitHub = mirrored();
    store.updateIssue(LIFECYCLE, local.id, { status: "in_progress" });
    for (const issueId of [local.id, onGitHub]) store.appendComment(LIFECYCLE, { issueId, kind: "note", body: "tmb's own" });
    await expect(write(onGitHub, "note", LIFECYCLE)).rejects.toThrow("tmb may not add a note");
    expect(queued()).toBe(0);
  });

  test("of the issues and notes written before the setting named them", async () => {
    const { id } = await create();
    await write(id);
    await write(mirrored());
    push(...ALL);
    await run("issue_list", {});
    await run("issue_get", { id });
    expect(queued()).toBe(0);
    await update(id, { title: "New" }, HUMAN);
    expect(store.pendingPosts.liveOn(id)).toMatchObject([{ issueId: id }]);
  });

  test("of a comment on a pull request", async () => {
    push(...ALL);
    const pullRequestId = store.mirror.createMirrored(SYNCER, "pull_request", { title: "PR", state: "open", url: "https://github.com/o/r/pull/9", repo_id: store.mirror.repoId(SYNCER, "."), remote: "github.com/o/r", remote_id: "P9" });
    store.appendComment(PLANNER, { pullRequestId, kind: "note", body: "On the pull request" });
    await expect(write(pullRequestId)).rejects.toThrow();
    expect(queued()).toBe(0);
  });
});

describe("two repos on one remote", () => {
  const POSTS: SyncSettings = { issues: { direction: "bidirectional", push: ALL } };
  const HOLDS: SyncSettings = { issues: { direction: "bidirectional", push: ["fields"] } };
  beforeEach(() => {
    for (const repo of ["api", "web"]) clone(`${record.dir}/${repo}`, "https://github.com/o/r.git");
  });
  const repos = (api: SyncSettings, web: SyncSettings) => writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", sync: api }, web: { base_branch: "main", sync: web } });

  test.each([["the deciding repo", HOLDS, POSTS], ["the issue's own repo", POSTS, HOLDS]] as const)("%s holds back a post the other allows", async (_which, api, web) => {
    repos(api, web);
    await writeEverything("web");
    expect(queued()).toBe(0);
  });

  test("both must allow it, and the reason names the one that does not", async () => {
    repos(POSTS, POSTS);
    expect((await create({ repo: "web" })).posting).toEqual(QUEUED);
    expect((await write(mirrored({}, "web"))).posting).toEqual(QUEUED);
    const why = () => postsNotSent(record.dir, readSettings(store), "web", "github.com/o/r", "notes");
    expect(why()).toBeNull();
    repos(HOLDS, POSTS);
    expect(why()).toEqual({ why: `while the repo api's sync.issues.push does not hold "notes", as api decides for the remote,`, ways: 'set sync.issues.push = ["fields", "notes"] for the repo api' });
  });
});

describe("while posts are only held back", () => {
  const POSTS: SyncSettings = { issues: { direction: "bidirectional", push: ALL } };
  const repo = (sync: SyncSettings) => ({ base_branch: "main", sync });
  const names = { api: repo(POSTS), web: repo(POSTS) };
  test.each([
    ["sync is switched off", { api: repo(POSTS), web: repo({ enabled: false, ...POSTS }) }],
    ["the repo is exempt", { api: repo(POSTS), web: { exempt: true } }],
    ["only another repo on the remote does not name the kind", { api: repo({ issues: { direction: "bidirectional", push: ["fields"] } }), web: repo(POSTS) }],
  ])("as %s, a queued issue keeps its place with what is written to it, and a new issue or note is not queued", async (_, held) => {
    for (const name of ["api", "web"]) clone(`${record.dir}/${name}`, "https://github.com/o/r.git");
    push(...ALL);
    writeSetting(store, HUMAN, "repos", names);
    const { id } = await create({ repo: "web" });
    await write(id);
    const before = store.pendingPosts.liveOn(id);
    writeSetting(store, HUMAN, "repos", held);
    await update(id, { title: "Written meanwhile" });
    if ("exempt" in held.web) await expect(create({ repo: "web" })).rejects.toThrow("exempt");
    else expect((await create({ repo: "web" })).posting).toBeUndefined();
    expect((await write(id)).posting).toBeUndefined();
    dropPostsNotNamed(store);
    expect(postsNotSent(record.dir, readSettings(store), "web", "github.com/o/r", "issues")).not.toBeNull();
    writeSetting(store, HUMAN, "repos", names);
    expect(store.pendingPosts.live()).toEqual(before);
    expect(before.map(({ state }) => state)).toEqual(["waiting", "waiting"]);
    expect(postsNotSent(record.dir, readSettings(store), "web", "github.com/o/r", "issues")).toBeNull();
  });
});

describe("an exempt repo", () => {
  test("posts nothing, whatever the workspace's setting says, and the reason names it", async () => {
    clone(`${record.dir}/api`, "https://github.com/o/r.git");
    push(...ALL);
    writeSetting(store, HUMAN, "repos", { api: { exempt: true } });
    const repoId = store.registerRepo(HUMAN, "api");
    const id = store.createIssue(HUMAN, { title: "Mine", body: "", repoId });
    for (const issueId of [id, mirrored({}, "api")]) for (const kind of ["note", "decision"] as const) expect((await write(issueId, kind, HUMAN)).posting).toBeUndefined();
    expect((await update(id, { title: "New" }, HUMAN)).posting).toBeUndefined();
    expect(queued()).toBe(0);
    for (const kind of ALL) expect(postsNotSent(record.dir, readSettings(store), "api", "github.com/o/r", kind)).toMatchObject({ why: "while the repo api is exempt", ways: "set exempt = false and a base_branch for the repo api" });
  });
});

test("a call that queues a post tells its caller once, and one that queues nothing does not", async () => {
  let told = 0;
  const call = async (name: "issue_create" | "issue_update" | "issue_note", input: Record<string, unknown>) =>
    (await OPERATIONS[name].run(store, PLANNER, input, { projectDir: record.dir, onPostQueued: () => void (told += 1) })) as Answer & { issue?: { id: string } };
  const older = await call("issue_create", { title: "Older" });
  push(...ALL);
  await call("issue_update", { id: older.id, title: "New" });
  await call("issue_note", { issue_id: older.id, kind: "note", body: "A note" });
  expect(told).toBe(0);
  const { id } = await call("issue_create", { title: "Mine" });
  expect(told).toBe(1);
  await call("issue_note", { issue_id: id, kind: "note", body: "A note" });
  expect(told).toBe(2);
  await call("issue_update", { id, status: "todo" });
  await call("issue_update", { id, state: "closed" });
  expect(told).toBe(2);
});

describe("a project that reads none of the remote's issues", () => {
  test("queues nothing, promises nothing, and the reason names what to set", async () => {
    writeSetting(store, HUMAN, "sync", { issues: { enabled: false, direction: "bidirectional", push: ALL } });
    expect((await create()).posting).toBeUndefined();
    expect(queued()).toBe(0);
    expect(postsNotSent(record.dir, readSettings(store), null, "github.com/o/r", "issues")).toEqual({ why: "while sync.issues.enabled is false", ways: "set sync.issues.enabled = true" });
  });

  test("by its own table, though the workspace reads them, is named", () => {
    clone(`${record.dir}/api`, "https://github.com/o/r.git");
    push("issues");
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", sync: { issues: { enabled: false } } } });
    expect(postsNotSent(record.dir, readSettings(store), "api", "github.com/o/r", "issues")).toMatchObject({ why: "while the repo api's sync.issues.enabled is false", ways: expect.stringContaining("sync.issues.enabled = true") });
  });
});

test("the three tools say where a post goes, under whose account and when", () => {
  for (const name of ["issue_create", "issue_update", "issue_note"] as const) {
    for (const said of ["the next sync posts", "GitHub", "under the account gh is signed in as", "public at once in a public repo", "posting", "@name", "notif", "issue_get"]) expect(OPERATIONS[name].description).toContain(said);
  }
});
