// The user creates an issue on the dashboard: through the engine's issue_create as the user, on
// the repo's issue form or with a title and body, in a milestone it has or a new one, and in the repo
// chosen in a workspace of several. Issue sync is off before each server starts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IssueDetail, IssueOptions, Row } from "../../../src/dashboard/web/api/index.ts";
import { openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import type { NewIssueAction, NewIssueView } from "./new-issue-render.ts";
import { SEED, seedRecord } from "./record.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { SYNC_OFF } from "../../lib/values.ts";

setDefaultTimeout(30_000);

const FORM = `name: Bug report
description: Something is wrong.
title: "[Bug] "
type: Bug
body:
  - type: markdown
    attributes: { value: Thanks }
  - type: input
    id: summary
    attributes: { label: What went wrong }
    validations: { required: true }
  - type: dropdown
    id: impact
    attributes: { label: Impact, options: [Blocks work, Cosmetic] }
  - type: dropdown
    id: hosts
    attributes: { label: Hosts, multiple: true, options: [Mac, Linux] }
  - type: checkboxes
    id: checks
    attributes:
      label: Checks
      options:
        - label: No secrets
          required: true
`;

const HUMAN = { kind: "human" } as const;
const scratch: string[] = [];
const running: RunningDashboard[] = [];

function folder(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-new-issue-")));
  scratch.push(dir);
  return dir;
}

async function serve(dir: string, prepare: (store: Store) => void): Promise<string> {
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    writeSetting(opened.store, HUMAN, "sync", SYNC_OFF);
    prepare(opened.store);
  } finally {
    opened.store.close();
  }
  const server = await spawnDashboard(dir);
  running.push(server);
  return server.url;
}

let one: string;
let several: string;

beforeAll(async () => {
  const single = folder();
  gitRepo(single, { ".github/ISSUE_TEMPLATE/bug.yml": FORM, ".github/ISSUE_TEMPLATE/broken.yml": "name: Broken\n", "src/a.ts": "export const a = 1;\n" });
  seedRecord(single);
  one = await serve(single, (store) => writeSetting(store, HUMAN, "base_branch", "main"));

  const workspace = folder();
  gitRepo(path.join(workspace, "api"), { "a.ts": "export const a = 1;\n" });
  gitRepo(path.join(workspace, "shop"), { ".github/ISSUE_TEMPLATE/bug.yml": FORM });
  several = await serve(workspace, (store) => {
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, shop: { base_branch: "main", labels: { groups: { team: { labels: { "team/till": "The till." } } }, other: { "needs design": "Waits." } } } });
    store.createIssue(HUMAN, { title: "In api", milestone: "api-1", type: "chore", repoId: store.registerRepo(HUMAN, "api") });
    store.createIssue(HUMAN, { title: "In shop", milestone: "shop-1", type: "bug", repoId: store.registerRepo(HUMAN, "shop") });
  });
}, 60_000);

afterAll(() => {
  for (const { process: server } of running) server.kill("SIGTERM");
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

const get = async <T>(base: string, route: string): Promise<T> => {
  const res = await fetch(new URL(`api/${route}`, base));
  expect(res.status).toBe(200);
  return (await res.json()) as T;
};

async function create(base: string, body: unknown): Promise<{ status: number; body: Row }> {
  const { token } = await get<{ token: string }>(base, "token");
  const res = await fetch(new URL("api/issues/new", base), { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Row };
}

async function page(base: string, hash: string, actions: NewIssueAction[]): Promise<NewIssueView[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "new-issue-render.ts"), base, hash, JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as NewIssueView[];
}

const createdId = (view: NewIssueView) => /^#\/issues\/(\w{26})/.exec(view.hash)?.[1] ?? `no issue in ${view.hash}`;

describe("the route", () => {
  test("offers the repo's forms, milestones, types and labels", async () => {
    const options = await get<IssueOptions>(one, "issues/new");
    expect(options.forms.map((form) => [form.file, form.error === undefined])).toEqual([["broken.yml", false], ["bug.yml", true]]);
    expect(options.milestones).toEqual([{ title: SEED.milestone, state: "open", on_remote: false }]);
    expect(options.types).toEqual(["feature"]);
    const labels = options.label_groups.flatMap((group) => group.labels.map((label) => label.name));
    expect(labels).toContain("area/tests");
    expect(labels).not.toContain("status/triage");
    expect(options.triage_group).toBe("status");
  });

  test("offers a repo's own label list in place of the project's", async () => {
    const offered = async (repo: string) => (await get<IssueOptions>(several, `issues/new?repo=${repo}`)).label_groups.map((group) => group.name);
    expect(await offered("shop")).toContain("team");
    expect(await offered("shop")).not.toContain("theme");
    expect(await offered("api")).toContain("theme");
    expect(await offered("api")).not.toContain("team");
    const shop = await get<IssueOptions>(several, "issues/new?repo=shop");
    expect(shop.label_groups.flatMap((group) => group.labels.map((label) => label.name))).toContain("needs design");
  });

  test("records the issue as the user's through the engine, with its new milestone", async () => {
    const { status, body } = await create(one, { title: "From the route", body: "Text", milestone: "v-route", created_by: { kind: "tmb" } });
    expect(status).toBe(200);
    const { issue } = await get<IssueDetail>(one, `issues/${String(body.id)}`);
    expect(issue).toMatchObject({ title: "From the route", body: "Text", milestone: "v-route", author: "human", created_by: { kind: "human" }, labels: ["status/triage"] });
    expect((await get<IssueOptions>(one, "issues/new")).milestones.map((m) => m.title)).toContain("v-route");
  });

  test("refuses with the engine's own words, and without the token", async () => {
    const before = (await get<Row[]>(one, "issues")).length;
    const refused = await create(one, { title: "Two decisions", labels: ["decision/needs-human", "decision/reviewed"] });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(String(refused.body.message)).toContain("allows at most 1");
    expect((await create(one, {})).status).toBe(400);
    const untrusted = await fetch(new URL("api/issues/new", one), { method: "POST", headers: { "content-type": "application/json" }, body: '{"title":"x"}' });
    expect(untrusted.status).toBe(403);
    expect(await get<Row[]>(one, "issues")).toHaveLength(before);
  });

  test("in a workspace of several repos, it offers each repo's own values and refuses to guess the repo", async () => {
    expect(await get<IssueOptions>(several, "issues/new?repo=api")).toMatchObject({ forms: [], milestones: [{ title: "api-1", state: "open" }], types: ["chore"] });
    expect((await get<IssueOptions>(several, "issues/new?repo=shop")).forms).toHaveLength(1);
    expect((await fetch(new URL("api/issues/new", several))).status).toBeGreaterThanOrEqual(400);
    expect((await create(several, { title: "Which repo?" })).status).toBeGreaterThanOrEqual(400);
  });
});

describe("the form", () => {
  test("the user fills in the project's form with a new milestone, and lands on the new issue", async () => {
    const views = await page(one, "#/issues", [
      { click: "New issue" },
      { wait: "What went wrong" },
      { type: "Title (required)", text: "[Bug] It broke" },
      { type: "What went wrong (required)", text: "The page is blank" },
      { menu: "Impact", pick: "Cosmetic" },
      { menu: "Hosts", pick: "Mac" },
      { menu: "Hosts", pick: "Linux" },
      { tick: "No secrets" },
      { click: "High" },
      { menu: "Labels", pick: "area/tests" },
      { menu: "Milestone", pick: "New milestone" },
      { type: "New milestone", text: "v9" },
      { click: "Create issue" },
      { wait: "Participants" },
    ]);
    const opened = views[1]!;
    expect(opened).toMatchObject({ selects: 0, values: { "Title (required)": "[Bug] " } });
    expect(opened.text).toContain("Required fields are empty: What went wrong and Checks.");
    expect(opened.text).toContain("it will be marked for triage");
    expect(opened.text).toContain("The issue form broken.yml cannot be used");
    expect(opened.menus["Milestone"]).toContain(SEED.milestone);
    const ready = views[11]!;
    expect(ready.text).toContain("Saving creates the milestone v9");
    expect(ready.text).not.toContain("marked for triage");
    const { issue } = await get<IssueDetail>(one, `issues/${createdId(views.at(-1)!)}`);
    expect(issue).toMatchObject({ title: "[Bug] It broke", type: "Bug", priority: "high", milestone: "v9", author: "human", labels: ["area/tests"] });
    expect(issue.body).toBe("### What went wrong\n\nThe page is blank\n\n### Impact\n\nCosmetic\n\n### Hosts\n\nMac, Linux\n\n### Checks\n\n- [x] No secrets");
  });

  test("Enter keeps a wheel's choice and Escape drops it, without saving the issue or leaving the form", async () => {
    const views = await page(one, "#/issues", [
      { click: "New issue" },
      { wait: "What went wrong" },
      { type: "Title (required)", text: "Not saved by Enter" },
      { menu: "Impact", pick: "Cosmetic", end: "Enter" },
      { menu: "Impact", pick: "Nothing chosen", end: "Escape" },
    ]);
    for (const view of views.slice(-2)) expect(view).toMatchObject({ writes: [], hash: "#/issues?new=1", saveDisabled: false, focused: "Impact: Cosmetic", values: { "Title (required)": "Not saved by Enter" } });
  });

  test("a refusal is shown beside the form, which keeps everything typed", async () => {
    const views = await page(one, "#/issues", [
      { click: "New issue" },
      { menu: "Issue form", pick: "No form" },
      { type: "Title (required)", text: "Kept title" },
      { type: "Body", text: "Kept body" },
      { menu: "Labels", pick: "decision/needs-human" },
      { menu: "Labels", pick: "decision/reviewed" },
      { click: "Create issue" },
      { wait: "allows at most 1" },
    ]);
    const refused = views.at(-1)!;
    expect(refused.alerts.join()).toContain("allows at most 1");
    expect(refused).toMatchObject({ hash: "#/issues?new=1", saveDisabled: false, values: { "Title (required)": "Kept title", Body: "Kept body" } });
    expect(refused.text).toContain("decision/needs-human, decision/reviewed");
  });

  test("a required field left empty does not stop the save, and the engine marks the issue for triage", async () => {
    const views = await page(one, "#/issues", [{ click: "New issue" }, { wait: "What went wrong" }, { type: "Title (required)", text: "Half filled" }, { click: "High" }, { menu: "Labels", pick: "area/tests" }, { click: "Create issue" }, { wait: "Participants" }]);
    const { issue } = await get<IssueDetail>(one, `issues/${createdId(views.at(-1)!)}`);
    expect(issue.labels).toEqual(["area/tests", "status/triage"]);
  });

  test("in a workspace the repo must be chosen, and the form then has that repo's own values", async () => {
    const views = await page(several, "#/issues", [
      { click: "New issue" },
      { type: "Title (required)", text: "For api" },
      { menu: "Repo", pick: "api" },
      { wait: "Milestone" },
      { menu: "Milestone", pick: "api-1" },
      { click: "Create issue" },
      { wait: "Participants" },
    ]);
    expect(views[1]).toMatchObject({ saveDisabled: true });
    expect(views[1]!.text).toContain("Choose the repo");
    expect(views[1]!.text).toContain("Repo (required)");
    expect(views[3]!.menus["Milestone"]).not.toContain("shop-1");
    const id = createdId(views.at(-1)!);
    expect((await get<Row[]>(several, "issues?repo=api")).find((issue) => issue.id === id)).toMatchObject({ title: "For api", milestone: "api-1" });
  });

  test("the repo filter's repo is chosen to start with", async () => {
    const [, opened] = await page(several, "#/issues?repo=shop", [{ click: "New issue" }, { wait: "What went wrong" }]);
    expect(opened!.menus["Milestone"]).toContain("shop-1");
    expect(opened!.text).not.toContain("Choose the repo");
  });
});

test("a task's page says to ask the planner, and has no control that creates or edits a task", async () => {
  const [task] = await get<Row[]>(one, "tasks");
  const [view] = await page(one, `#/tasks/${String(task!.id)}`, [{ wait: "Tasks are written by the planner. To change this one, ask the planner." }]);
  expect(view!.values).toEqual({});
  const [list] = await page(one, "#/tasks", [{ wait: SEED.taskTitle }]);
  expect(list!.text).not.toMatch(/new task|edit task/i);
});
