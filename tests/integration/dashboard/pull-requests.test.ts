// The dashboard shows each feature's pull request as the record has it, never asking GitHub
// (trustmybot/tmb#458): with issue sync off, a page read moves a pr_open feature to merged, as the
// Human, once origin's fetched base branch holds its tip.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Dashboard, startDashboard } from "../../../src/dashboard/index.ts";
import { TOKEN_HEADER } from "../../../src/dashboard/http/constants.ts";
import { openProjectStore } from "../../../src/engine/index.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import { writeSetting } from "../../../src/engine/workspace/index.ts";
import { git } from "../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { mirrorPull } from "../../lib/record.ts";
import { SYNC_OFF } from "../../lib/values.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const PR = "https://github.com/o/r/pull/7";
let project: string;
let origin: string;
let dashboard: Dashboard | undefined;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-pr-")));
  origin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-origin-")));
});

afterEach(async () => {
  await dashboard?.stop();
  dashboard = undefined;
  rmSync(project, { recursive: true, force: true });
  rmSync(origin, { recursive: true, force: true });
});

test("with issue sync off, a page read records the merge as the Human once origin's base branch holds the tip", async () => {
  git(origin, "init", "-q", "--bare", "-b", "main");
  const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
  git(project, "remote", "add", "origin", origin);
  git(project, "push", "-q", "origin", "main");
  git(project, "checkout", "-q", "-b", "feat/x");
  const tip = commitFiles(project, { "b.txt": "b\n" }, "the feature's change");
  git(project, "checkout", "-q", "main");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, HUMAN, "sync", SYNC_OFF);
  const id = opened.store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: base });
  opened.store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: PR });
  opened.store.close();

  dashboard = startDashboard({ projectDir: project, port: 0 });
  const get = async (route: string) => (await (await fetch(new URL(`api/${route}`, dashboard!.url))).json()) as any;

  expect((await get("features"))[0].state).toBe("pr_open");
  const [listed] = await get("pull-requests");
  expect(listed).toMatchObject({ url: PR, state: "open", linked_to: "feature", feature_name: "feat/x" });
  expect(await get(`pull-requests/${listed.id}`)).toMatchObject({ pull_request: { id: listed.id }, failed_checks: [], issues: [], tasks: [] });
  expect((await fetch(new URL("api/pull-requests/none", dashboard.url))).status).toBe(404);
  expect(await get(`pull-requests/${listed.id}/commits`)).toMatchObject({ commits: [], missing: "not_stored" });
  expect((await fetch(new URL("api/pull-requests/none/commits", dashboard.url))).status).toBe(404);
  // The Human merges the pull request on GitHub; the local copy of origin's main is not fetched yet.
  git(project, "push", "-q", "origin", `${tip}:refs/heads/main`);
  git(project, "update-ref", "refs/remotes/origin/main", base);
  expect((await get("features"))[0].state).toBe("merged");

  const reopened = openProjectStore(project, { create: false });
  if (!reopened.ok) throw reopened.error;
  expect(reopened.store.history(id).at(-1)!.actor).toEqual(HUMAN);
  reopened.store.close();
});

test("with issue sync on, a pr_open feature stays as the record has it", async () => {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const id = opened.store.createFeature(PLANNER, { name: "feat/y", baseBranch: "main", baseCommit: "0".repeat(40) });
  opened.store.updateFeature(PLANNER, id, { state: "pr_open", prUrl: PR });
  opened.store.close();
  dashboard = startDashboard({ projectDir: project, port: 0 });
  const features = (await (await fetch(new URL("api/features", dashboard.url))).json()) as any;
  expect(features[0].state).toBe("pr_open");
});

test("a pull request's commits are served from the project's own clone, on a route of their own", async () => {
  gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
  git(project, "checkout", "-q", "-b", "feat/z");
  const head = commitFiles(project, { "b.txt": "b\n" }, "the feature's change");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const id = mirrorPull(opened.store, { kind: "tmb", source: "syncer" }, "github.com/o/r", 8, { state: "open", head, base: "main" });
  opened.store.close();
  dashboard = startDashboard({ projectDir: project, port: 0 });
  const answer = (await (await fetch(new URL(`api/pull-requests/${id}/commits`, dashboard.url))).json()) as any;
  expect(answer).toMatchObject({ total: 1, missing: null, commits: [{ sha: head, subject: "the feature's change", task_id: null }] });
});

test("no route changes a pull request: a change's route does not exist, and any other method on its three reads answers the read and writes nothing", async () => {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const feature = opened.store.createFeature(PLANNER, { name: "feat/z", baseBranch: "main", baseCommit: "0".repeat(40) });
  opened.store.updateFeature(PLANNER, feature, { state: "pr_open", prUrl: PR });
  opened.store.close();
  dashboard = startDashboard({ projectDir: project, port: 0 });
  const get = async (route: string) => (await (await fetch(new URL(`api/${route}`, dashboard!.url))).json()) as any;
  const { token } = await get("token");
  const [{ id }] = await get("pull-requests");
  const send = (method: string, route: string) =>
    fetch(new URL(`api/${route}`, dashboard!.url), { method, headers: { "content-type": "application/json", [TOKEN_HEADER]: token }, body: JSON.stringify({ state: "closed", title: "Changed from the page" }) });
  for (const change of ["close", "reopen", "merge", "edit", "comment", "review", "approve"]) expect((await send("POST", `pull-requests/${id}/${change}`)).status).toBe(404);
  for (const route of ["pull-requests", `pull-requests/${id}`, `pull-requests/${id}/commits`]) {
    const read = await get(route);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(await (await send(method, route)).json()).toEqual(read);
    expect(await get(route)).toEqual(read);
  }
  expect((await get(`pull-requests/${id}`)).pull_request).toMatchObject({ url: PR, state: "open" });
  expect((await get("features"))[0].state).toBe("pr_open");
});
