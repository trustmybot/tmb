// The user makes, edits, closes and reopens a milestone on the Milestones card of the Manage drawer, over a workspace of two
// repos, and is told when it changed elsewhere or the record refuses the change. Issue sync is off
// before the server starts.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Milestone, MilestoneDetail } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import type { NewIssueAction, NewIssueView } from "./new-issue-render.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
let scratch: string;
let dashboard: RunningDashboard;
const ids: Record<string, string> = {};

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-milestone-changes-")));
  for (const repo of ["api", "shop"]) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  try {
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, shop: { base_branch: "main" } });
    const repoId = store.registerRepo(HUMAN, "shop");
    for (const title of ["edited", "closing", "stale edit", "stale close", "late"]) ids[title] = store.milestones.createMilestone(HUMAN, { title, repoId, dueOn: title === "late" ? "2020-01-31" : null });
    store.createIssue(HUMAN, { title: "Open one", milestone: "closing", repoId });
    store.updateIssue(HUMAN, store.createIssue(HUMAN, { title: "Closed one", milestone: "closing", repoId }), { state: "closed" });
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const read = async <T>(route: string) => (await (await fetch(new URL(`api/${route}`, dashboard.url))).json()) as T;
const held = async (id: string) => (await read<MilestoneDetail>(`milestones/${id}`)).milestone;

async function page(actions: NewIssueAction[], hash = "#/milestones"): Promise<NewIssueView[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "new-issue-render.ts"), dashboard.url, hash, JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as NewIssueView[];
}

test("a new milestone asks for the repo, then shows in the Open tab with its due date", async () => {
  const views = await page(
    [
      { click: "New milestone" },
      { wait: "Choose the repo to save this milestone in." },
      { type: "Title (required)", text: " v1 " },
      { type: "Due date (optional)", text: "2099-01-18" },
      { type: "Description (optional)", text: "The first" },
      { menu: "Repo", pick: "api" },
      { click: "Create milestone" },
      { wait: "Due 18 Jan 2099" },
    ],
    "#/milestones?state=closed",
  );
  expect(views[1]!.text).toContain("Choose the repo to save this milestone in.");
  expect(views[5]!.text).not.toContain("Choose the repo");
  expect(views.at(-1)!.hash).toBe("#/milestones");
  expect(views.at(-1)!.statuses).toContain("The milestone v1 was created.");
  const [made] = await read<Milestone[]>("milestones?repo=api");
  expect(made).toMatchObject({ title: "v1", description: "The first", due_on: "2099-01-18", state: "open", repo: "api" });
  expect(views.at(-1)!.milestones[made!.id]).toBe("v1apiDue 18 Jan 2099The firstNo issuesEditClose");
});

test("with a repo chosen in the header the form asks for none, and a refusal stands beside the kept fields", async () => {
  const views = await page([{ click: "New milestone" }, { wait: "Create milestone" }, { type: "Title (required)", text: "late" }, { click: "Create milestone" }, { wait: "already" }], "#/milestones?repo=shop");
  expect(Object.keys(views[1]!.menus)).not.toContain("Repo");
  const { alerts, values } = views.at(-1)!;
  expect(alerts).toHaveLength(1);
  expect(values["Title (required)"]).toBe("late");
  expect((await read<Milestone[]>("milestones?repo=shop")).filter((m) => m.title === "late")).toHaveLength(1);
});

test("a new milestone cannot be saved before the list of repos is read, and then lands in the repo chosen in the header", async () => {
  const views = await page(
    [{ holdReads: "graph/repos" }, { click: "New milestone" }, { releaseReads: true }, { type: "Title (required)", text: "waited" }, { click: "Create milestone" }, { wait: "The milestone waited was created." }],
    "#/milestones?repo=shop",
  );
  expect(views[1]!.text).toContain("Loading…");
  expect(views[1]!.buttons).not.toContain("Create milestone");
  expect((await read<Milestone[]>("milestones?repo=shop")).find((m) => m.title === "waited")).toMatchObject({ repo: "shop" });
});

test("where the list of repos cannot be read, neither the milestone form nor the issue form is drawn, and the page says why", async () => {
  const why = "the repos could not be read";
  const refused: NewIssueAction = { refuseReads: "graph/repos", why };
  const milestone = (await page([refused, { click: "New milestone" }, { wait: why }], "#/milestones?repo=shop")).at(-1)!;
  const issue = (await page([refused, { wait: why }], "#/issues?new=1&repo=shop")).at(-1)!;
  for (const { values, buttons } of [milestone, issue]) {
    expect(values).toEqual({});
    expect(buttons.filter((name) => name.startsWith("Create"))).toEqual([]);
  }
});

test("a milestone whose day has gone by says Past due", async () => {
  const [view] = await page([{ wait: "Past due" }]);
  expect(view!.milestones[ids["late"]!]).toContain("Due 31 Jan 2020Past due");
  expect(Object.values(view!.milestones).filter((row) => row.includes("Past due"))).toHaveLength(1);
});

test("an edit changes the title, the description and the due date, and a second one clears the date", async () => {
  const id = ids["edited"]!;
  await page([{ click: "Edit edited" }, { type: "Title (required)", text: "renamed" }, { type: "Due date (optional)", text: "2099-02-03" }, { type: "Description (optional)", text: "New words" }, { click: "Save changes" }, { wait: "Due 3 Feb 2099" }]);
  expect(await held(id)).toMatchObject({ title: "renamed", due_on: "2099-02-03", description: "New words", state: "open" });
  await page([{ click: "Edit renamed" }, { type: "Due date (optional)", text: "" }, { click: "Save changes" }, { wait: "renamedshopNo due date" }]);
  expect(await held(id)).toMatchObject({ title: "renamed", due_on: null, description: "New words" });
});

test("closing asks first and says the issues stay, moves it to Closed, and Reopen brings it back", async () => {
  const id = ids["closing"]!;
  const issues = async () => (await read<MilestoneDetail>(`milestones/${id}`)).issues.map(({ title, state }) => [title, state]);
  const before = await issues();
  const closing = await page([{ click: "Close closing" }, { click: "Close milestone" }, { wait: "Closed 1" }, { click: "Closed 1" }]);
  expect(closing[0]!.text).toContain("Close closing? Its issues stay as they are: the 1 open issue stays open.");
  expect(closing[2]!.milestones[id]).toBeUndefined();
  expect(closing[3]!.milestones[id]).toContain("50% complete1 open1 closedEditReopen");
  expect((await held(id)).state).toBe("closed");
  expect(await issues()).toEqual(before);
  const reopened = await page([{ click: "Reopen closing" }, { wait: "Closed 0" }], "#/milestones?state=closed");
  expect(reopened.at(-1)!.milestones[id]).toBeUndefined();
  expect((await held(id)).state).toBe("open");
  expect(await issues()).toEqual(before);
});

test("an edit of a milestone changed elsewhere is not saved, shows the newer version and keeps what was typed", async () => {
  const id = ids["stale edit"]!;
  const views = await page([
    { click: "Edit stale edit" },
    { type: "Description (optional)", text: "Mine" },
    { milestoneEditedElsewhere: id, fields: { title: "theirs", description: "Theirs" } },
    { click: "Save changes" },
    { wait: "changed elsewhere (title, description), so your edit was not saved" },
    { click: "Save changes" },
    { wait: "theirsshop" },
  ]);
  expect(views[4]!.values).toMatchObject({ "Title (required)": "theirs", "Description (optional)": "Mine" });
  expect(await held(id)).toMatchObject({ title: "theirs", description: "Mine" });
});

test("a milestone changed elsewhere is not closed, and the card says so and shows it anew", async () => {
  const id = ids["stale close"]!;
  const views = await page([{ click: "Close stale close" }, { milestoneEditedElsewhere: id, fields: { title: "moved on" } }, { click: "Close milestone" }, { wait: "moved on changed elsewhere, so it was not closed." }]);
  expect(views.at(-1)!.milestones[id]).toContain("moved on");
  expect((await held(id)).state).toBe("open");
});
