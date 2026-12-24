// The Labels page (trustmybot/tmb#872): the label list in force, whether it is tmb's default or the
// project's own, and the Human's edit of it, saved whole through the engine's setting write. Issue
// sync is off before the server starts.
import { afterAll, beforeEach, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IssueOptions, LabelList, ProjectLabels } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, DEFAULT_LABEL_LIST, openProjectStore, keepRemoteLists, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import type { LabelsAction, LabelsView } from "./labels-render.ts";
import type { NewIssueAction, NewIssueView } from "./new-issue-render.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import { usingStore } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const OWN: LabelList = { groups: { kind: { at_most: 1, labels: { "kind/chore": "Upkeep.", "kind/spike": "A trial." } } }, mapping: { Chore: "kind/chore" } };

const folders: string[] = [];
let dir: string;
let dashboard: RunningDashboard;

function inStore<T>(use: (store: Store) => T): T {
  return usingStore(openProjectStore(dir, { create: true }), use);
}

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-labels-")));
  folders.push(dir);
  gitRepo(dir, { "README.md": "one\n" });
  inStore((store) => {
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    writeSetting(store, HUMAN, "base_branch", "main");
    const repoId = store.registerRepo(HUMAN, null);
    const issue = (title: string, labels: string[]) => store.createIssue(HUMAN, { title, labels, repoId });
    issue("one", ["theme/tech-debt", "area/tests"]);
    issue("two", ["theme/tech-debt"]);
    issue("three", ["theme/regression"]);
    store.updateIssue(HUMAN, issue("four", ["theme/tech-debt", "theme/docs-drift"]), { state: "closed" });
  });
  dashboard = await spawnDashboard(dir);
});

afterEach(() => void dashboard?.process.kill("SIGTERM"));
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const request = (route: string, init?: RequestInit) => fetch(new URL(`api/${route}`, dashboard.url), init);
const read = async () => (await (await request("labels")).json()) as ProjectLabels;
const configFile = () => path.join(dir, ".tmb", "config.toml");

async function post(body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { token } = (await (await request("token")).json()) as { token: string };
  const res = await request("labels", { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token, ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function page(actions: LabelsAction[], hash = "#/labels"): Promise<LabelsView[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "labels-render.ts"), dashboard.url, hash, JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as LabelsView[];
}

describe("the route", () => {
  test("answers tmb's default list with the open issues that carry each label, and the built-in tests area", async () => {
    const labels = await read();
    expect(labels).toMatchObject({ list: DEFAULT_LABEL_LIST, default: true, problem: null });
    expect(labels.open_issues).toEqual({ "theme/tech-debt": 2, "theme/regression": 1, "area/tests": 1 });
    expect(labels.graph_areas.map((area) => area.name)).toEqual(["area/tests"]);
  });

  test("saves the whole list through the engine's setting write, as the Human", async () => {
    expect(await post({ list: OWN, read: DEFAULT_LABEL_LIST })).toEqual({ status: 200, body: { changed: true } });
    expect(await read()).toMatchObject({ list: OWN, default: false, problem: null });
    const change = inStore((store) => store.newestSettingChange("labels", null));
    expect(change).toMatchObject({ key: "labels", createdBy: HUMAN, oldValue: null });
    expect(JSON.parse(change!.newValue!)).toEqual(OWN);
  });

  test("keeps the labels with no group through a save, and the page shows them", async () => {
    const list: LabelList = { ...OWN, other: { "needs design": "Waits for a design." } };
    inStore((store) => writeSetting(store, HUMAN, "labels", list));
    const [view] = await page([{ wait: "needs design" }]);
    expect(view!.rows["needs design"]).toContain("Waits for a design.0 open issues");
    expect(view!.buttons).toContain("Edit needs design");
    const edited = { ...list, groups: { kind: { at_most: 1, labels: { "kind/chore": "Changed." } } } };
    expect((await post({ list: edited, read: list })).status).toBe(200);
    expect((await read()).list).toEqual(edited);
  });

  test("refuses a list the engine refuses in its words, one changed since it was read, and a change without the token; none writes", async () => {
    const before = readFileSync(configFile(), "utf8");
    const bad = await post({ list: { groups: { theme: { labels: { "theme/Two Words": "x" } } } }, read: DEFAULT_LABEL_LIST });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toStartWith('the label "theme/Two Words" in the group theme breaks the naming rule');
    expect((await post({ list: OWN, read: OWN })).status).toBe(409);
    expect((await post({ list: OWN })).status).toBe(400);
    expect((await post({ list: OWN, read: DEFAULT_LABEL_LIST }, { "x-tmb-token": "wrong" })).status).toBe(403);
    expect(readFileSync(configFile(), "utf8")).toBe(before);
  });

  test("the engine's refusal of a draft names the entry the page marks: a bad name, a missing description and a mapped label removed", async () => {
    const { refusedEntry, startDraft, withEntry, withoutEntry, listOf } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "labels", "draft.ts"));
    const start = startDraft({ groups: { theme: { labels: { "theme/a": "First.", "theme/b": "Second." } } }, mapping: { "Old A": "theme/a" } });
    const cases = [
      [withEntry(start, "theme/b", { value: "Two Words" }), "theme/b"],
      [withEntry(start, "theme/b", { value: "" }), "theme/b"],
      [withEntry(start, "theme/b", { description: " " }), "theme/b"],
      [withoutEntry(start, "theme/a"), "theme/a"],
    ];
    for (const [draft, id] of cases) {
      const { status, body } = await post({ list: listOf(draft), read: DEFAULT_LABEL_LIST });
      expect(status).toBe(400);
      expect(refusedEntry(draft, body.message as string)?.id).toBe(id);
    }
  });
});

describe("the page", () => {
  test("shows tmb's default list by group with counts, marks the code graph's areas, and offers them no edit", async () => {
    const [view] = await page([{ wait: "theme/tech-debt" }]);
    expect(view!.title).toBe("Labels · TMB Dashboard");
    expect(view!.dock).toEqual(["Issues", "Trajectory"]);
    expect(view!.text).toContain("This is tmb's default list.");
    expect(view!.rows["theme/tech-debt"]).toContain("Code that works but costs more to change than it should.2 open issues");
    expect(view!.rows["theme/regression"]).toContain("1 open issue");
    expect(view!.rows["theme/docs-drift"]).toContain("0 open issues");
    expect(view!.areas).toEqual(["area/testsFrom the code graphTest code.1 open issue"]);
    expect(view!.buttons).toContain("Edit theme/tech-debt");
    expect(view!.buttons).not.toContain("Edit area/tests");
    expect(view!.buttons).not.toContain("Save");
    // The card is in the Manage drawer over the Issues page, so it holds no link back to it.
    expect(view!.links["Issues"]).toBeUndefined();
    expect(view!.selects).toBe(0);
  });

  test("while the project has no list of its own, shows the labels in use that tmb's default list lacks", async () => {
    inStore((store) => store.createIssue(HUMAN, { title: "five", labels: ["good first issue", "theme/tech-debt"], repoId: store.registerRepo(HUMAN, null) }));
    const [view] = await page([{ wait: "good first issue" }]);
    expect(view!.text).toContain("In useThese come from the issues in the record, most of them mirrored from GitHub. They are not in tmb's default list, so they are not edited here.");
    expect(view!.rows["good first issue"]).toBe("good first issue1 open issue");
    expect(view!.links["1 open issue"]).toBe("#/issues?label=good+first+issue");
    expect(view!.rows["theme/tech-debt"]).toContain("3 open issues · 1 closed");
    expect(view!.buttons).not.toContain("Edit good first issue");
    inStore((store) => writeSetting(store, HUMAN, "labels", OWN));
    const [own] = await page([{ wait: "kind/chore" }]);
    expect(own!.rows["good first issue"]).toBeUndefined();
  });

  test("counts only the chosen repo's issues", async () => {
    for (const name of ["api", "web"]) gitRepo(path.join(dir, name), { "README.md": "one\n" });
    inStore((store) => {
      writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" } });
      store.createIssue(HUMAN, { title: "in api", labels: ["theme/tech-debt"], repoId: store.registerRepo(HUMAN, "api") });
    });
    const labels = (await (await request("labels?repo=api")).json()) as ProjectLabels;
    expect(labels.issues).toEqual({ "theme/tech-debt": { open: 1, closed: 0 } });
    expect(labels.open_issues["theme/tech-debt"]).toBe(3);
  });

  test("shows a hand-edited list's problem at the top, with the default in force", async () => {
    writeFileSync(configFile(), `${readFileSync(configFile(), "utf8")}\n[repo_defaults]\nlabels.groups.theme.labels."theme/x" = ""\n`);
    const { problem } = await read();
    expect(problem).toContain("the label theme/x has no description");
    const [view] = await page([{ wait: problem! }]);
    expect(view!.text.indexOf(problem!)).toBeLessThan(view!.text.indexOf("theme/tech-debt"));
    expect(view!.text).toContain("This is tmb's default list.");
  });

  test("adds, describes, renames and removes labels in one draft, says how many open issues carry them, and saves after a yes", async () => {
    const views = await page([
      { click: "Add a label to theme" },
      { type: "Name of the new theme label, after theme/", text: "speed" },
      { type: "Description of the new theme label", text: "It is slow." },
      { click: "Done" },
      { click: "Edit theme/regression" },
      { type: "Name of theme/regression, after theme/", text: "broke-again" },
      { type: "Description of theme/regression", text: "It worked before." },
      { click: "Remove theme/tech-debt" },
      { click: "Remove theme/docs-drift" },
      { click: "Save" },
      { click: "Keep editing" },
      { click: "Save" },
      { click: "Save anyway" },
      { wait: "Saved to the project's labels setting." },
    ]);
    expect(views[8]!.rows["theme/tech-debt"]).toContain("Removed");
    const asked = views[9]!;
    expect(asked.text).toContain("1 open issue carries theme/regression, which this change renames to theme/broke-again.");
    expect(asked.text).toContain("2 open issues carry theme/tech-debt, which this change takes out of the list.");
    expect(asked.text).not.toContain("carry theme/docs-drift");
    expect(views[10]!.text).not.toContain("Save anyway");
    expect(views[10]!.rows["theme/tech-debt"]).toContain("Removed");
    const saved = views.at(-1)!;
    expect(saved.text).toContain("This is the project's own list, not tmb's default.");
    expect(saved.buttons).not.toContain("Save");

    const { list, open_issues } = await read();
    expect(list.groups.theme!.labels).toEqual({
      "theme/design-gap": DEFAULT_LABEL_LIST.groups.theme!.labels["theme/design-gap"]!,
      "theme/broke-again": "It worked before.",
      "theme/speed": "It is slow.",
    });
    expect(list.groups.status).toEqual(DEFAULT_LABEL_LIST.groups.status!);
    // No issue was rewritten.
    expect(open_issues).toEqual({ "theme/tech-debt": 2, "theme/regression": 1, "area/tests": 1 });
  });

  test("adds a label with no group and one in a new group from the New label control, and saves both", async () => {
    const views = await page([
      { click: "New label" },
      { click: "Add" },
      { type: "Name of the new label", text: "needs design" },
      { type: "Description of the new label", text: "Waits for a design." },
      { click: "Add" },
      { click: "New label" },
      { type: "Name of the new label", text: "size/small" },
      { type: "Description of the new label", text: "A day or less." },
      { click: "Add" },
      { click: "Save" },
      { wait: "Saved to the project's labels setting." },
    ]);
    expect(views[1]!.alerts).toEqual([{ row: null, text: "Give the label a name." }]);
    const added = (view: LabelsView, name: string) => Object.values(view.rows).some((row) => row.startsWith(name) && row.includes("Added"));
    expect(added(views[4]!, "needs design")).toBe(true);
    expect(added(views[8]!, "size/small")).toBe(true);
    const { list } = await read();
    expect(list.other).toEqual({ "needs design": "Waits for a design." });
    expect(list.groups.size).toEqual({ labels: { "size/small": "A day or less." } });
    expect(list.groups.theme).toEqual(DEFAULT_LABEL_LIST.groups.theme!);
    expect(views.at(-1)!.buttons).toContain("Edit needs design");
  });

  test("renames, describes and removes labels with no group in the same draft, and saves after a yes", async () => {
    const list: LabelList = { ...OWN, other: { "needs design": "Waits for a design.", blocked: "Waits." }, mapping: { Chore: "kind/chore", design: "needs design" } };
    inStore((store) => {
      writeSetting(store, HUMAN, "labels", list);
      store.createIssue(HUMAN, { title: "five", labels: ["blocked"], repoId: store.registerRepo(HUMAN, null) });
    });
    const views = await page([
      { click: "Edit needs design" },
      { type: "Name of needs design", text: "design needed" },
      { type: "Description of needs design", text: "No design yet." },
      { click: "Done" },
      { click: "Remove blocked" },
      { click: "Save" },
      { click: "Save anyway" },
      { wait: "Saved to the project's labels setting." },
    ]);
    expect(views[4]!.rows["blocked"]).toContain("Removed");
    expect(views[5]!.text).toContain("1 open issue carries blocked, which this change takes out of the list.");
    expect((await read()).list).toEqual({ ...OWN, other: { "design needed": "No design yet." }, mapping: { Chore: "kind/chore", design: "design needed" } });
  });

  test("shows a refusal in the engine's words at the entry it names and keeps the draft; Discard drops it", async () => {
    const views = await page([
      { click: "Edit theme/docs-drift" },
      { type: "Name of theme/docs-drift, after theme/", text: "Docs Drift" },
      { click: "Done" },
      { click: "Save" },
      { wait: "breaks the naming rule" },
      { click: "Discard" },
    ]);
    const refused = views[4]!;
    expect(refused.alerts).toHaveLength(1);
    expect(refused.alerts[0]!.row).toBe("theme/docs-drift");
    expect(refused.alerts[0]!.text).toStartWith('the label "theme/Docs Drift" in the group theme breaks the naming rule');
    expect(refused.fields["Name of theme/docs-drift, after theme/"]).toBe("Docs Drift");
    expect(refused.buttons).toContain("Save");
    expect(views[5]!.alerts).toEqual([]);
    expect(views[5]!.rows["theme/docs-drift"]).not.toContain("Docs Drift");
    expect((await read()).default).toBe(true);
  });

  test("shows a refusal that names no entry above Save and keeps the draft", async () => {
    const views = await page([
      { click: "Edit theme/docs-drift" },
      { type: "Description of theme/docs-drift", text: "Mine." },
      { savedElsewhere: { list: OWN, read: DEFAULT_LABEL_LIST } },
      { click: "Save" },
      { wait: "the label list changed since this page read it" },
    ]);
    const refused = views.at(-1)!;
    expect(refused.alerts).toEqual([{ row: null, text: "the label list changed since this page read it; discard the draft to see the change" }]);
    expect(refused.fields["Description of theme/docs-drift"]).toBe("Mine.");
    expect((await read()).list).toEqual(OWN);
  });

  test("keeps two labels from taking one name, which a list would hold as one", async () => {
    const views = await page([{ click: "Edit theme/regression" }, { type: "Name of theme/regression, after theme/", text: "tech-debt" }, { click: "Save" }]);
    expect(views[2]!.alerts).toEqual([{ row: "theme/regression", text: "Two labels are named theme/tech-debt: give this one another name." }]);
    expect((await read()).default).toBe(true);
  });
});

describe("back to tmb's defaults", () => {
  const RESET = "Back to tmb's defaults";
  const REMOVE = "Remove the project's own list";

  test("takes the project's own list out of its settings after a yes that names its labels", async () => {
    inStore((store) => writeSetting(store, HUMAN, "labels", { ...OWN, other: { "needs design": "Waits for a design." } }));
    const views = await page([{ wait: "kind/chore" }, { click: RESET }, { click: "Keep the list" }, { click: RESET }, { click: REMOVE }, { wait: "The project's own list of labels was removed." }]);
    expect(views[1]!.text).toContain("This removes the project's own list of 3 labels from its settings: kind/chore, kind/spike, needs design.");
    expect(views[1]!.text).toContain("Then tmb's default labels are in force again. If the remote has issue lists of its own, the next session start asks again which to use, the remote's or tmb's.");
    expect(views[2]!.buttons).not.toContain(REMOVE);
    expect(views.at(-1)!.text).toContain("This is tmb's default list.");
    expect(await read()).toMatchObject({ list: DEFAULT_LABEL_LIST, default: true, problem: null });
    expect(readFileSync(configFile(), "utf8")).not.toMatch(/^labels/m);
    expect(inStore((store) => store.newestSettingChange("labels", null))).toMatchObject({ createdBy: HUMAN, newValue: null });
  });

  test("is off with the reason while the defaults are in force, and while there are unsaved changes", async () => {
    const [defaults] = await page([{ wait: "The project already uses tmb's defaults for its labels." }]);
    expect(defaults!.disabled).toContain(RESET);
    inStore((store) => writeSetting(store, HUMAN, "labels", OWN));
    const edited = await page([{ wait: "kind/chore" }, { click: "Remove kind/chore" }]);
    expect(edited[0]!.disabled).not.toContain(RESET);
    expect(edited[1]!.disabled).toContain(RESET);
    expect(edited[1]!.text).toContain("Save or discard your changes first.");
  });

  test("removes a list that breaks a rule, though the defaults are in force meanwhile", async () => {
    writeFileSync(configFile(), `${readFileSync(configFile(), "utf8")}\n[repo_defaults]\nlabels.groups.theme.labels."theme/x" = ""\n`);
    const views = await page([{ click: RESET }, { click: REMOVE }, { wait: "The project's own list of labels was removed." }]);
    expect(views[0]!.text).toContain("the one that breaks a rule");
    expect((await read()).problem).toBeNull();
    expect(readFileSync(configFile(), "utf8")).not.toContain("theme/x");
  });

  test("the route refuses it for a list changed since it was read, and for one that follows the remote", async () => {
    inStore((store) => writeSetting(store, HUMAN, "labels", OWN));
    expect((await post({ list: null, read: DEFAULT_LABEL_LIST })).status).toBe(409);
    expect((await read()).list).toEqual(OWN);
    expect(await post({ list: null, read: OWN })).toEqual({ status: 200, body: { changed: true } });
    expect(await post({ list: null, read: DEFAULT_LABEL_LIST })).toEqual({ status: 200, body: { changed: false } });
    inStore((store) => writeSetting(store, HUMAN, "labels", "remote"));
    expect((await post({ list: null, read: DEFAULT_LABEL_LIST })).status).toBe(409);
    expect(readFileSync(configFile(), "utf8")).toContain('labels = "remote"');
  });
});

test("the Issues page links none of Labels, Types and Milestones, which its Manage button opens in a drawer, and the Milestones card links no way back", async () => {
  const [issues] = await page([{ wait: "Open 3" }], "#/issues");
  expect(Object.values(issues!.links).filter((href) => /^#\/(?:labels|types|milestones)\b/.test(href))).toEqual([]);
  expect(issues!.buttons).toContain("Manage");
  const [milestones] = await page([{ wait: "New milestone" }], "#/milestones");
  expect(milestones!.links["Issues"]).toBeUndefined();
  expect(milestones!.buttons).toContain("New milestone");
});

test("a list that follows the remote is answered as such, and a save leaves the word in the file", async () => {
  inStore((store) => writeSetting(store, HUMAN, "labels", "remote"));
  expect(await read()).toMatchObject({ list: DEFAULT_LABEL_LIST, default: true, remote: "unread" });
  expect(await post({ list: OWN, read: DEFAULT_LABEL_LIST })).toMatchObject({ status: 409 });
  expect(readFileSync(configFile(), "utf8")).toContain('labels = "remote"');
  const [view] = await page([{ wait: "follows the remote" }]);
  expect(view!.text).toContain("follows the remote");
  expect(view!.buttons).not.toContain("Save");
  expect(view!.buttons.filter((name) => /^(Edit|Add|Remove|New label)/.test(name))).toEqual([]);
});

test("a workspace default that follows the remote says each repo has its own, and shows the chosen repo's", async () => {
  for (const name of ["api", "web"]) {
    gitRepo(path.join(dir, name), { "README.md": "one\n" });
    Bun.spawnSync(["git", "-C", path.join(dir, name), "remote", "add", "origin", `https://github.com/o/${name}.git`]);
  }
  inStore((store) => {
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" } });
    writeSetting(store, HUMAN, "labels", "remote");
    keepRemoteLists(store, "github.com/o/api", { labels: [{ name: "needs design", description: null }], types: null, fields: null, openMilestone: null });
  });
  expect(await read()).toMatchObject({ remote: "each" });
  expect(await (await request("labels?repo=api")).json()).toMatchObject({ remote: "read", list: { other: { "needs design": "needs design" } } });
  const [none] = await page([{ wait: "Each repo follows its own remote" }]);
  expect(none!.buttons).not.toContain("Save");
  const [chosen] = await page([{ wait: "needs design" }], "#/labels?repo=api");
  expect(chosen!.text).toContain("needs design");
});

describe("a workspace whose repos name their own lists, as onboarding leaves it", () => {
  const WEB: LabelList = { groups: { team: { labels: { "team/till": "The till." } } } };

  /** api follows its remote, web has a written list, docs has none; returns an issue in api. */
  function workspace(): string {
    for (const name of ["api", "web", "docs"]) gitRepo(path.join(dir, name), { "README.md": "one\n" });
    Bun.spawnSync(["git", "-C", path.join(dir, "api"), "remote", "add", "origin", "https://github.com/o/api.git"]);
    return inStore((store) => {
      writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", labels: "remote" }, web: { base_branch: "main", labels: WEB }, docs: { base_branch: "main" } });
      keepRemoteLists(store, "github.com/o/api", { labels: [{ name: "needs design", description: null }], types: null, fields: null, openMilestone: null });
      return store.createIssue(HUMAN, { title: "In api", repoId: store.registerRepo(HUMAN, "api") });
    });
  }
  const readOf = async (repo: string) => (await (await request(`labels?repo=${repo}`)).json()) as ProjectLabels;

  test("shows a chosen repo's own list, read only, and the project's for a repo with none", async () => {
    workspace();
    expect(await readOf("api")).toMatchObject({ of_repo: "api", remote: "read", list: { other: { "needs design": "needs design" } } });
    expect(await readOf("web")).toMatchObject({ of_repo: "web", list: WEB });
    expect((await readOf("docs")).of_repo).toBeUndefined();
    const [api] = await page([{ wait: "needs design" }], "#/labels?repo=api");
    expect(api!.text).toContain("api's list follows the remote, so it is read only here.");
    const [web] = await page([{ wait: "team/till" }], "#/labels?repo=web");
    expect(web!.text).toContain("This is web's own list, written in config.toml for that repo, so it is read only here.");
    for (const view of [api!, web!]) expect(view.buttons.filter((name) => /^(Edit|Add|Remove|Save)/.test(name))).toEqual([]);
    const [docs] = await page([{ wait: "theme/tech-debt" }], "#/labels?repo=docs");
    expect(docs!.buttons.some((name) => name.startsWith("Add a label"))).toBe(true);
  });

  test("with no repo chosen names the repos with their own, and only then drops \"one list for every repo\"", async () => {
    workspace();
    const [all] = await page([{ wait: "theme/tech-debt" }]);
    expect(all!.text).toContain("api, web have their own lists: choose a repo to see one.");
    expect(all!.text).not.toContain("one list for every repo");
    inStore((store) => writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" }, docs: { base_branch: "main" } }));
    const [none] = await page([{ wait: "theme/tech-debt" }]);
    expect(none!.text).toContain("It is one list for every repo");
  });

  test("offers a followed repo's list in the New issue form and the issue sidebar", async () => {
    const id = workspace();
    const options = (await (await request("issues/new?repo=api")).json()) as IssueOptions;
    expect(options.label_groups.flatMap((group) => group.labels.map((label) => label.name))).toContain("needs design");
    const actions: NewIssueAction[] = [{ wait: "Choose labels" }, { click: "Labels: Choose labels" }];
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "new-issue-render.ts"), dashboard.url, `#/issues/${id}`, JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
    const views = JSON.parse(await new Response(child.stdout).text()) as NewIssueView[];
    expect(views.at(-1)!.menus["Labels"]!.join(" ")).toContain("needs design");
  });
});
