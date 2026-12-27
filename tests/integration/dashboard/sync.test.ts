// The Sync card of the Manage drawer: what the project sends to GitHub, saved through the engine's setting write,
// and the posts that wait. The project has no remote, so nothing here reaches GitHub.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveSyncChoice, syncChoice } from "../../../src/dashboard/routes/sync.ts";
import type { ProjectSync } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore, readSettings, type Settings, type Store, SYNCER, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { usingStore } from "../../lib/record.ts";
import type { LabelsAction, LabelsView } from "./labels-render.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const KINDS = ["fields", "issues", "notes", "decisions"];

const folders: string[] = [];
let dir: string;
let dashboard: RunningDashboard;

const inStore = <T>(use: (store: Store) => T): T => usingStore(openProjectStore(dir, { create: true }), use);
const setSync = (sync: Settings["sync"]) => inStore((store) => writeSetting(store, HUMAN, "sync", sync));
const syncInFile = () => inStore((store) => readSettings(store).sync);
const configFile = () => readFileSync(path.join(dir, ".tmb", "config.toml"), "utf8");

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-sync-")));
  folders.push(dir);
  gitRepo(dir, { "README.md": "one\n" });
  inStore((store) => writeSetting(store, HUMAN, "base_branch", "main"));
  dashboard = await spawnDashboard(dir);
});

afterEach(() => void dashboard?.process.kill("SIGTERM"));
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const request = (route: string, init?: RequestInit) => fetch(new URL(`api/${route}`, dashboard.url), init);
const read = async () => (await (await request("sync")).json()) as ProjectSync;

async function post(body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const { token } = (await (await request("token")).json()) as { token: string };
  const res = await request("sync", { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function page(actions: LabelsAction[]): Promise<LabelsView[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "labels-render.ts"), dashboard.url, "#/sync", JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as LabelsView[];
}

/** Queues a new issue, refused with `why` when given, and answers its id. */
const queueIssue = (title: string, why?: string): string =>
  inStore((store) => {
    const issueId = store.createIssue(HUMAN, { title, repoId: store.registerRepo(HUMAN, null) });
    const { id } = store.pendingPosts.ask(HUMAN, { issueId });
    if (why !== undefined) store.pendingPosts.update(SYNCER, id, { state: "refused", why });
    return issueId;
  });

const askNote = (issueId: string): string =>
  inStore((store) => store.pendingPosts.ask(HUMAN, { commentId: store.appendComment(HUMAN, { issueId, kind: "note", body: "A thought" }) }).id);

/** Every post still queued. Read from the record: a page's read may start a sync, which drops posts itself. */
const queued = () => inStore(syncChoice).posts.map(({ kind, issue_title, state }) => [kind, issue_title, state]);
const save = (push: string[], readList: string[]) => inStore((store) => saveSyncChoice(store, HUMAN, { push, read: readList }));

/** Edits config.toml as a person does, with no word to tmb. */
function editConfig(from: string, to: string): void {
  const before = configFile();
  expect(before).toContain(from);
  writeFileSync(path.join(dir, ".tmb", "config.toml"), before.replace(from, to));
}

describe("a save drops at once what is no longer sent", () => {
  const sends = (...push: ("fields" | "issues" | "notes" | "decisions")[]): Settings["sync"] => ({ issues: { direction: "bidirectional", push } });

  test("so kinds turned off and on again publish nothing that waited, a refused post too", () => {
    setSync(sends("issues", "notes"));
    const id = queueIssue("Waits");
    askNote(id);
    queueIssue("Refused", "too long");
    expect(queued()).toHaveLength(3);
    save(["notes"], ["issues", "notes"]);
    expect(queued()).toEqual([]);
    save(["issues", "notes"], ["notes"]);
    expect(queued()).toEqual([]);
  });

  test("a kind taken out by hand and then turned on publishes nothing that waited", () => {
    setSync(sends("fields", "issues"));
    queueIssue("Waits");
    editConfig('"issues"', '"notes"');
    expect(inStore(syncChoice).posts).toMatchObject([{ issue_title: "Waits", left: true }]);
    save(["fields", "issues"], ["fields", "notes"]);
    expect(queued()).toEqual([]);
  });

  test("a stale save and a refused one drop nothing", () => {
    setSync(sends("fields", "issues"));
    queueIssue("Waits");
    editConfig('"issues"', '"notes"');
    expect(() => save([], ["fields", "issues"])).toThrow("changed since this page read it");
    expect(() => save(["everything"], ["fields", "notes"])).toThrow("sync.issues.push takes");
    expect(queued()).toEqual([["issues", "Waits", "waiting"]]);
  });

  test("a post being sent is left", () => {
    setSync(sends("issues"));
    const issueId = queueIssue("On its way");
    inStore((store) => store.pendingPosts.update(SYNCER, store.pendingPosts.liveOf({ issueId })!.id, { state: "sending" }));
    save([], ["issues"]);
    expect(queued()).toEqual([["issues", "On its way", "sending"]]);
  });
});

describe("the route", () => {
  test("with nothing set answers every kind and an empty list", async () => {
    expect(await read()).toEqual({ kinds: KINDS, push: [], sync_off: false, issues_off: false, own_repos: [], posts: [] } as unknown as ProjectSync);
  });

  test("a save turns a kind on with the direction it needs, and the last one off leaves the direction", async () => {
    expect(await post({ push: ["notes"], read: [] })).toEqual({ status: 200, body: { changed: true } });
    expect(syncInFile()).toEqual({ issues: { direction: "bidirectional", push: ["notes"] } });
    expect((await read()).push).toEqual(["notes"]);
    expect(inStore((store) => store.newestSettingChange("sync", null))).toMatchObject({ key: "sync", createdBy: HUMAN });
    expect((await post({ push: [], read: ["notes"] })).status).toBe(200);
    expect(syncInFile()).toEqual({ issues: { direction: "bidirectional", push: [] } });
  });

  test("a save keeps a preset's name, and every other key of a narrowed setting", async () => {
    setSync({ preset: "ignore", mentions_from: "members" });
    expect((await post({ push: ["fields"], read: [] })).status).toBe(200);
    expect(syncInFile()).toEqual({ preset: "ignore", mentions_from: "members", issues: { direction: "bidirectional", push: ["fields"] } });

    const narrowed: Settings["sync"] = { enabled: false, preset: "custom", issues: { state: "all", filter: [] }, pull_requests: { filter: ["authored"] }, releases: { enabled: true } };
    setSync(narrowed);
    expect((await post({ push: ["fields"], read: [] })).status).toBe(200);
    expect(syncInFile()).toEqual({ ...narrowed, issues: { ...narrowed!.issues, direction: "bidirectional", push: ["fields"] } });
  });

  test("a list changed since it was read is refused as stale, one the engine refuses in its own words, and neither writes", async () => {
    setSync({ issues: { direction: "bidirectional", push: ["fields"] } });
    const before = configFile();
    expect(await post({ push: ["notes"], read: [] })).toMatchObject({ status: 409, body: { error: "stale" } });
    const refused = await post({ push: ["fields", "everything"], read: ["fields"] });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toStartWith("sync.issues.push takes");
    expect((await post({ push: "notes", read: ["fields"] })).body.message).toStartWith("sync.issues.push takes");
    expect((await post({ push: [] })).status).toBe(400);
    expect(configFile()).toBe(before);
  });

  test("says when sync or its issues are off, with the choice as it is", async () => {
    setSync({ enabled: false, issues: { direction: "bidirectional", push: ["notes"] } });
    expect(await read()).toMatchObject({ push: ["notes"], sync_off: true, issues_off: false });
    setSync({ issues: { enabled: false } });
    expect(await read()).toMatchObject({ push: [], sync_off: false, issues_off: true });
  });

  /** A workspace of repos, each with its own `sync` and one queued issue named after it. */
  const workspace = (sync: Settings["sync"], own: Record<string, Settings["sync"]>) => {
    for (const name of Object.keys(own)) gitRepo(path.join(dir, name), { "README.md": "one\n" });
    inStore((store) => {
      writeSetting(store, HUMAN, "sync", sync);
      writeSetting(store, HUMAN, "repos", Object.fromEntries(Object.entries(own).map(([name, each]) => [name, { base_branch: "main", sync: each! }])));
      for (const name of Object.keys(own)) store.pendingPosts.ask(HUMAN, { issueId: store.createIssue(HUMAN, { title: name, repoId: store.registerRepo(HUMAN, name) }) });
    });
  };

  test("lists a repo with its own list or pull, and one that follows the project with something else on or off, but none that changes nothing", async () => {
    workspace(
      { issues: { direction: "bidirectional", push: ["notes", "issues"] } },
      { api: { issues: { push: ["issues"] } }, web: { issues: { direction: "pull" } }, docs: { mentions_from: "members" }, same: { enabled: true }, off: { enabled: false }, unread: { issues: { enabled: false } } },
    );
    expect((await read()).own_repos).toEqual([
      { repo: "api", follows_project: false, push: ["issues"], sync_off: false, issues_off: false },
      { repo: "off", follows_project: true, push: ["notes", "issues"], sync_off: true, issues_off: false },
      { repo: "unread", follows_project: true, push: ["notes", "issues"], sync_off: false, issues_off: true },
      { repo: "web", follows_project: false, push: [], sync_off: false, issues_off: false },
    ]);
  });

  test("lists a repo that only turns sync on while the project's is off, and holds back none of its posts", async () => {
    workspace({ enabled: false, issues: { direction: "bidirectional", push: ["issues"] } }, { on: { enabled: true }, plain: { mentions_from: "members" } });
    const { sync_off, own_repos, posts } = await read();
    expect(sync_off).toBe(true);
    expect(own_repos).toEqual([{ repo: "on", follows_project: true, push: ["issues"], sync_off: false, issues_off: false }]);
    expect(posts.map(({ issue_title, held_by }) => [issue_title, held_by])).toEqual([["on", null], ["plain", "sync"]]);
  });

  test("judges each post by the settings in force for its own repo: what holds it back, or that its kind has left", () => {
    workspace(
      { issues: { direction: "bidirectional", push: ["issues"] } },
      { on: {}, off: { enabled: false }, unread: { issues: { enabled: false } }, left: { enabled: false, issues: { push: [] } }, pull: { issues: { direction: "pull" } } },
    );
    expect(inStore(syncChoice).posts.map((each) => [each.issue_title, each.follows_project, each.held_by, each.left])).toEqual([
      ["on", true, null, false],
      ["off", true, "sync", false],
      ["unread", true, "issues", false],
      ["left", false, null, true],
      ["pull", false, null, true],
    ]);
  });

  test("lists the queued posts, the refused first, each with its reason and its issue", async () => {
    setSync({ enabled: false, issues: { direction: "bidirectional", push: ["issues", "notes"] } });
    const waits = queueIssue("Waits");
    const refused = queueIssue("Refused", "too long");
    inStore((store) => store.pendingPosts.ask(HUMAN, { commentId: store.appendComment(HUMAN, { issueId: waits, kind: "note", body: "A thought" }) }));
    expect((await read()).posts).toMatchObject([
      { kind: "issues", state: "refused", why: "too long", issue_id: refused, issue_title: "Refused" },
      { kind: "issues", state: "waiting", issue_id: waits, issue_title: "Waits" },
      { kind: "notes", state: "waiting", issue_id: waits, issue_title: "Waits" },
    ]);
  });
});

describe("the Sync card", () => {
  test("saves fields at once, and notes only after a yes", async () => {
    const views = await page([{ wait: "Nothing is waiting." }, { check: "Field changes" }, { click: "Save" }, { wait: "Saved to the project's sync setting." }, { check: "Notes" }, { click: "Save" }]);
    expect(views[2]!.buttons).not.toContain("Save anyway");
    expect(views.at(-1)!.text).toContain("is posted on GitHub under the account gh is signed in as.");
    expect((await read()).push).toEqual(["fields"]);
    await page([{ check: "Notes" }, { click: "Save" }, { click: "Save anyway" }, { wait: "Saved to the project's sync setting." }]);
    expect((await read()).push).toEqual(["fields", "notes"]);
  });

  test("with sync off says so, still takes an edit, and asks before it drops what waits", async () => {
    setSync({ enabled: false, issues: { direction: "bidirectional", push: ["issues"] } });
    const id = queueIssue("Waits");
    const views = await page([{ wait: "Sync is off, so nothing chosen here is sent to GitHub" }, { check: "New issues" }, { click: "Save" }, { click: "Keep editing" }, { click: "Discard" }]);
    expect(views[0]!.links["Waits"]).toBe(`#/issues/${id}`);
    expect(views[0]!.text).toContain("even while sync is off");
    expect(views[2]!.text).toContain("1 issue waiting or refused is dropped: it stays in tmb and is not posted.");
    expect(views[2]!.text).toContain("It waits until sync is on.");
    expect(views.at(-1)!.buttons).not.toContain("Save");
    expect((await read()).push).toEqual(["issues"]);
  });

  test("shows a refusal of a list saved elsewhere meanwhile, and keeps the draft", async () => {
    const views = await page([{ check: "Field changes" }, { syncElsewhere: { push: ["decisions"], read: [] } }, { click: "Save" }, { wait: "changed since this page read it" }]);
    expect(views.at(-1)!.buttons).toContain("Discard");
    expect((await read()).push).toEqual(["decisions"]);
  });
});
