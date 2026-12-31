// The Types card of the Manage drawer: the project's issue types in force and the user's edit of them, saved whole
// through the engine's setting write, and the Type menus that offer them. Issue sync is off before
// the server starts.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IssueOptions, ProjectTypes } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, keepRemoteLists, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import type { LabelsAction, LabelsView } from "./labels-render.ts";
import type { NewIssueAction, NewIssueView } from "./new-issue-render.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { usingStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const OWN = { Bug: "It is broken.", "New feature": "It is not there yet." };
const REMOTE_TYPES = { labels: [], types: [{ name: "Epic", description: "A large piece of work." }], fields: null, openMilestone: null };

const folders: string[] = [];
let dir: string;
let dashboard: RunningDashboard;
let issueId: string;

function inStore<T>(use: (store: Store) => T): T {
  return usingStore(openProjectStore(dir, { create: true }), use);
}

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-types-")));
  folders.push(dir);
  gitRepo(dir, { "README.md": "one\n" });
  inStore((store) => {
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    writeSetting(store, HUMAN, "base_branch", "main");
    const repoId = store.registerRepo(HUMAN, null);
    issueId = store.createIssue(HUMAN, { title: "one", type: "Bug", repoId });
    store.createIssue(HUMAN, { title: "two", type: "Bug", repoId });
    store.createIssue(HUMAN, { title: "three", repoId });
    store.updateIssue(HUMAN, store.createIssue(HUMAN, { title: "four", type: "Bug", repoId }), { state: "closed" });
  });
  dashboard = await spawnDashboard(dir);
});

afterEach(() => void dashboard?.process.kill("SIGTERM"));
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const request = (route: string, init?: RequestInit) => fetch(new URL(`api/${route}`, dashboard.url), init);
const read = async (query = "") => (await (await request(`types${query}`)).json()) as ProjectTypes;
const setTypes = (types: Record<string, string> | "remote") => inStore((store) => writeSetting(store, HUMAN, "types", types));
const configFile = () => readFileSync(path.join(dir, ".tmb", "config.toml"), "utf8");

async function post(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { token } = (await (await request("token")).json()) as { token: string };
  const res = await request("types", { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function render<View>(script: string, hash: string, actions: unknown[]): Promise<View[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, script), dashboard.url, hash, JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as View[];
}
const page = (actions: LabelsAction[], hash = "#/types") => render<LabelsView>("labels-render.ts", hash, actions);
const editButtons = (view: LabelsView) => view.buttons.filter((name) => /^(Edit|Add|Remove|Save)/.test(name));

describe("the route", () => {
  test("answers that the project has no list, with the open issues of each type in use", async () => {
    expect(await read()).toEqual({ list: {}, unset: true, own_repos: [], open_issues: { Bug: 2 }, issues: { Bug: { open: 2, closed: 1 } }, in_use: ["Bug"] });
  });

  test("counts a type held in two cases once, as most issues spell it or as the project's list does, and gives each issue that spelling beside its own", async () => {
    inStore((store) => {
      store.createIssue(HUMAN, { title: "five", type: "bug", repoId: store.registerRepo(HUMAN, null) });
    });
    const counts = { open: 3, closed: 1 };
    expect(await read()).toMatchObject({ open_issues: { Bug: 3 }, issues: { Bug: counts }, in_use: ["Bug"] });
    const issues = (await (await request("issues")).json()) as Array<{ title: string; type: string | null; type_spelled: string | null }>;
    expect(issues.filter(({ type }) => type !== null).map(({ title, type, type_spelled }) => [title, type, type_spelled]).sort()).toEqual([["five", "bug", "Bug"], ["four", "Bug", "Bug"], ["one", "Bug", "Bug"], ["two", "Bug", "Bug"]]);
    setTypes({ bug: "It is broken." });
    expect(await read()).toMatchObject({ open_issues: { bug: 3 }, issues: { bug: counts } });
  });

  test("saves the whole list through the engine's setting write, as the user", async () => {
    expect(await post({ list: OWN, read: {} })).toEqual({ status: 200, body: { changed: true } });
    expect(await read()).toMatchObject({ list: OWN, unset: false });
    expect(inStore((store) => store.newestSettingChange("types", null))).toMatchObject({ key: "types", createdBy: HUMAN, oldValue: null });
  });

  test("refuses a list the engine refuses in its words, one changed since it was read, and a change without the token; none writes", async () => {
    const before = configFile();
    const bad = await post({ list: { Bug: " " }, read: {} });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toStartWith("the meaning of the type Bug must be a non-empty text");
    expect((await post({ list: OWN, read: OWN })).status).toBe(409);
    expect((await post({ list: OWN })).status).toBe(400);
    expect((await post({ list: OWN, read: {} }, { "x-tmb-token": "wrong" })).status).toBe(403);
    expect(configFile()).toBe(before);
  });

  test("the engine's refusal of a draft names the type the card marks: no name, and no meaning", async () => {
    const { refusedEntry, startDraft, withEntry, listOf } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "labels", "draft.ts"));
    const start = startDraft({ groups: { "": { labels: OWN } } });
    for (const draft of [withEntry(start, "New feature", { value: " " }), withEntry(start, "New feature", { description: "" })]) {
      const { status, body } = await post({ list: listOf(draft).groups[""].labels, read: {} });
      expect(status).toBe(400);
      expect(refusedEntry(draft, body.message as string)?.id).toBe("New feature");
    }
  });
});

describe("the Types card", () => {
  test("with no saved list shows the types in use, each with its counts linking to the Issues list filtered by it", async () => {
    inStore((store) => store.updateIssue(HUMAN, store.createIssue(HUMAN, { title: "five", type: "Docs", repoId: store.registerRepo(HUMAN, null) }), { state: "closed" }));
    const [view] = await page([{ wait: "In use" }]);
    expect(view!.text).toContain("These come from the issues in the record, most of them mirrored from GitHub. The project has not saved its own list, so an issue takes any type.");
    expect(Object.keys(view!.rows)).toEqual(["Bug", "Docs"]);
    expect(view!.rows["Bug"]).toStartWith("Bug2 open issues · 1 closed");
    expect(view!.rows["Docs"]).toStartWith("Docs0 open issues · 1 closed");
    expect(view!.links).toMatchObject({ "2 open issues": "#/issues?type=Bug", "1 closed": "#/issues?type=Docs&state=closed" });
    expect(view!.text).not.toContain("No types in this list");
    expect(view!.text).toContain("The project has no list of its own.");
    expect(view!.text).not.toContain("already uses tmb's defaults");
    expect(view!.buttons).not.toContain("Save");
  });

  test("with no saved list and no typed issue says so", async () => {
    inStore((store) => {
      for (const { id } of store.listIssues({})) store.updateIssue(HUMAN, id, { type: null });
    });
    const [view] = await page([{ wait: "No issue has a type." }]);
    expect(view!.rows).toEqual({});
    expect(view!.text).not.toContain("In use");
  });

  test("counts the chosen repo's issues, and starts the project's list from the types of every repo", async () => {
    for (const name of ["api", "web"]) gitRepo(path.join(dir, name), { "README.md": "one\n" });
    inStore((store) => {
      writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" } });
      store.createIssue(HUMAN, { title: "in api", type: "Docs", repoId: store.registerRepo(HUMAN, "api") });
      store.createIssue(HUMAN, { title: "in web", type: "Docs", repoId: store.registerRepo(HUMAN, "web") });
    });
    const views = await page(
      [
        { wait: "In use" },
        { click: "Add a type" },
        { type: "Name of the new type", text: "Chore" },
        { type: "Description of the new type", text: "Upkeep." },
        { click: "Save" },
        { wait: "Saved to the project's types setting." },
      ],
      "#/types?repo=api",
    );
    expect(Object.keys(views[0]!.rows)).toEqual(["Docs"]);
    expect(views[0]!.rows["Docs"]).toStartWith("Docs1 open issue");
    expect(views[0]!.links["1 open issue"]).toBe("#/issues?type=Docs&repo=api");
    expect((await read()).list).toEqual({ Bug: "Bug", Docs: "Docs", Chore: "Upkeep." });
  });

  test("adds the project's first types", async () => {
    const views = await page([
      { wait: "The project has not saved its own list" },
      { click: "Add a type" },
      { type: "Name of the new type", text: "New feature" },
      { type: "Description of the new type", text: "It is not there yet." },
      { click: "Done" },
      { click: "Save" },
      { wait: "Saved to the project's types setting." },
    ]);
    expect(views[0]).toMatchObject({ title: "Types · Trust My Bot", dock: ["Issues", "Trajectory"] });
    expect(views[0]!.links["Issues"]).toBeUndefined();
    expect(views.at(-1)!.text).toContain("This is the project's own list.");
    expect((await read()).list).toEqual({ Bug: "Bug", "New feature": "It is not there yet." });
  });

  test("renames one and removes one, says how many open issues have it, and saves after a yes", async () => {
    setTypes({ ...OWN, Chore: "Upkeep." });
    const views = await page([
      { wait: "It is broken." },
      { click: "Edit Chore" },
      { type: "Name of Chore", text: "Upkeep" },
      { click: "Remove Bug" },
      { click: "Save" },
      { click: "Save anyway" },
      { wait: "Saved to the project's types setting." },
    ]);
    expect(views[0]!.rows["Bug"]).toContain("It is broken.2 open issues");
    expect(views[4]!.text).toContain("2 open issues carry Bug, which this change takes out of the list.");
    expect(views[4]!.text).toContain("No issue is rewritten: each keeps the type it has.");
    expect((await read())).toMatchObject({ list: { "New feature": OWN["New feature"], Upkeep: "Upkeep." }, open_issues: { Bug: 2 } });
  });

  test("shows a refusal at the type it names and keeps the draft, and keeps two types from taking one name", async () => {
    setTypes(OWN);
    const views = await page([{ click: "Edit Bug" }, { type: "Description of Bug", text: " " }, { click: "Save" }, { wait: "must be a non-empty text" }]);
    expect(views.at(-1)!.alerts).toMatchObject([{ row: "Bug" }]);
    const twice = await page([{ click: "Edit Bug" }, { type: "Name of Bug", text: "New feature" }, { click: "Save" }]);
    expect(twice.at(-1)!.alerts).toEqual([{ row: "Bug", text: "Two types are named New feature: give this one another name." }]);
    expect((await read()).list).toEqual(OWN);
  });

  test("removes the project's list after a yes that names the types, never naming defaults tmb lacks, and is off while there is no list", async () => {
    const reset = "Remove the project's list";
    setTypes(OWN);
    const views = await page([{ wait: "It is broken." }, { click: reset }, { click: "Remove the project's own list" }, { wait: "The project's own list of types was removed." }]);
    expect(views[1]!.text).toContain("This removes the project's own list of 2 types from its settings: Bug, New feature.");
    expect(views[1]!.text).not.toContain("next session start");
    for (const view of views) expect(`${view.text} ${view.buttons.join(" ")}`).not.toContain("tmb's defaults");
    expect(views.at(-1)!.text).toContain("The project has no list of its own.");
    expect(views.at(-1)!.disabled).toContain(reset);
    expect(await read()).toMatchObject({ list: {}, unset: true });
    expect(configFile()).not.toMatch(/^types/m);
  });

  test("is read only with the reason where the list follows the remote, and a save leaves the word in the file", async () => {
    Bun.spawnSync(["git", "-C", dir, "remote", "add", "origin", "https://github.com/o/r.git"]);
    setTypes("remote");
    expect(await read()).toMatchObject({ list: {}, unset: true, remote: "unread" });
    const [unread] = await page([{ wait: "follows the remote" }]);
    expect(unread!.text).toContain("This list follows the remote, so it is read only here. No types were read from the remote");
    expect(unread!.rows["Bug"]).toContain("2 open issues");
    inStore((store) => keepRemoteLists(store, "github.com/o/r", REMOTE_TYPES));
    expect(await read()).toMatchObject({ list: { Epic: "A large piece of work." }, remote: "read" });
    const [followed] = await page([{ wait: "A large piece of work." }]);
    expect(followed!.text).toContain("This list follows the remote, so it is read only here.");
    expect([...editButtons(unread!), ...editButtons(followed!)]).toEqual([]);
    expect((await post({ list: OWN, read: {} })).status).toBe(409);
    expect(configFile()).toContain('types = "remote"');
  });

  test("in a workspace shows a chosen repo's own list read only, and names the repos that have one", async () => {
    for (const name of ["api", "web"]) gitRepo(path.join(dir, name), { "README.md": "one\n" });
    inStore((store) => writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", types: OWN }, web: { base_branch: "main" } }));
    const [all] = await page([{ wait: "api has its own list: choose a repo to see one." }]);
    expect(all!.buttons).toContain("Add a type");
    const [api] = await page([{ wait: "It is broken." }], "#/types?repo=api");
    expect(api!.text).toContain("This is api's own list, written in config.toml for that repo, so it is read only here.");
    expect(editButtons(api!)).toEqual([]);

    Bun.spawnSync(["git", "-C", path.join(dir, "web"), "remote", "add", "origin", "https://github.com/o/web.git"]);
    setTypes("remote");
    inStore((store) => keepRemoteLists(store, "github.com/o/web", REMOTE_TYPES));
    expect(await read()).toMatchObject({ remote: "each" });
    expect(await read("?repo=web")).toMatchObject({ of_repo: "web", remote: "read", list: { Epic: "A large piece of work." } });
    const [each] = await page([{ wait: "Each repo follows its own remote" }]);
    expect(editButtons(each!)).toEqual([]);
  });
});

describe("the Type menus", () => {
  const offered = async () => ((await (await request("issues/new")).json()) as IssueOptions).types;

  test("offer the project's types, used or not, and the types in use while the project has no list", async () => {
    expect(await offered()).toEqual(["Bug"]);
    setTypes({ "New feature": "It is not there yet.", Chore: "Upkeep." });
    expect(await offered()).toEqual(["New feature", "Chore"]);
  });

  test("on the issue page set a type no issue has yet, and still show the one the issue holds", async () => {
    setTypes({ "New feature": "It is not there yet." });
    const actions: NewIssueAction[] = [{ menu: "Type", pick: "New feature" }, { wait: "Type saved" }];
    const views = await render<NewIssueView>("new-issue-render.ts", `#/issues/${issueId}`, actions);
    expect(views[1]!.menus["Type"]).toEqual(["None", "New feature", "Bug"]);
    expect(inStore((store) => store.getIssue(issueId)!.type)).toBe("New feature");
  });
});
