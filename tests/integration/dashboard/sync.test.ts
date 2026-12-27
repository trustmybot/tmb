// The Sync card of the Manage drawer: what the project sends to GitHub, saved through the engine's setting write,
// and the posts that wait. The project has no remote, so nothing here reaches GitHub.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { syncChoice } from "../../../src/dashboard/routes/sync.ts";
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

  test("names each repo with its own choice and what it sends, whether or not its posts follow the project", async () => {
    for (const name of ["api", "web", "docs"]) gitRepo(path.join(dir, name), { "README.md": "one\n" });
    inStore((store) => {
      writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["notes", "issues"] } });
      writeSetting(store, HUMAN, "repos", {
        api: { base_branch: "main", sync: { issues: { push: ["issues"] } } },
        web: { base_branch: "main", sync: { issues: { direction: "pull" } } },
        docs: { base_branch: "main", sync: { mentions_from: "members" } },
      });
      for (const name of ["api", "docs"]) store.pendingPosts.ask(HUMAN, { issueId: store.createIssue(HUMAN, { title: name, repoId: store.registerRepo(HUMAN, name) }) });
    });
    const { own_repos, posts } = await read();
    expect(own_repos).toEqual([
      { repo: "api", push: ["issues"], sync_off: false, issues_off: false },
      { repo: "web", push: [], sync_off: false, issues_off: false },
    ]);
    expect(posts.map(({ issue_title, follows_project }) => [issue_title, follows_project])).toEqual([["api", false], ["docs", true]]);
  });

  test("says what holds a post back in its own repo, and nothing of a kind that repo no longer sends", () => {
    const own: Record<string, Settings["sync"]> = { on: {}, off: { enabled: false }, unread: { issues: { enabled: false } }, left: { enabled: false, issues: { push: [] } } };
    for (const name of Object.keys(own)) gitRepo(path.join(dir, name), { "README.md": "one\n" });
    inStore((store) => {
      writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["issues"] } });
      writeSetting(store, HUMAN, "repos", Object.fromEntries(Object.entries(own).map(([name, sync]) => [name, { base_branch: "main", sync: sync! }])));
      for (const name of Object.keys(own)) store.pendingPosts.ask(HUMAN, { issueId: store.createIssue(HUMAN, { title: name, repoId: store.registerRepo(HUMAN, name) }) });
    });
    expect(inStore(syncChoice).posts.map(({ issue_title, held_by }) => [issue_title, held_by])).toEqual([["on", null], ["off", "sync"], ["unread", "issues"], ["left", null]]);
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
    expect(views[2]!.text).toContain("1 issue waiting or refused will be dropped at the next sync");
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
