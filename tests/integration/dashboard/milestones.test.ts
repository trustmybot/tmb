// The Milestones card of the Manage drawer and a milestone's own page, over a workspace of two repos: each milestone in the
// record with its open and closed issues and its percent complete, narrowed by the header's repo filter,
// and one milestone's issues, open ones first; and the Manage drawer that shows Milestones, Labels and Types over the Issues page. Issue sync is
// off before the server starts.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Milestone, MilestoneDetail } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { SYNC_OFF } from "../../lib/values.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const NOTE = "To put an issue in one, edit the issue.";
const CARD = "[data-milestone]";
const TONED = (tone: string) => `main li[data-hover-highlight-tone="${tone}"]`;
const MANAGE = "Manage";
const DRAWER = '[role="dialog"][aria-modal="true"]';
const IN_MILESTONES = '[data-manage-card="milestones"]';
const DOCK = 'nav[aria-label="Trajectory pages"]';

let scratch: string;
let dashboard: RunningDashboard;
const milestoneIds: Record<string, string> = {};

/** `open` and `closed` issues of `repo` in the milestone `title`, the closed ones made last. */
function seedIssues(store: Store, repo: string, title: string, open: number, closed: number): void {
  const repoId = store.registerRepo(HUMAN, repo);
  for (let n = 1; n <= open + closed; n += 1) {
    const state = n <= open ? "open" : "closed";
    const id = store.createIssue(HUMAN, { title: `${title} ${state} ${n}`, milestone: title, repoId });
    if (state === "closed") store.updateIssue(HUMAN, id, { state });
  }
}

/** A milestone read from the remote, which can hold a description, a closed state and no issue. */
function seedMirrored(store: Store, repo: string, title: string, more: Record<string, unknown> = {}): void {
  milestoneIds[title] = store.mirror.createMirrored(SYNCER, "milestone", {
    title,
    description: "",
    state: "open",
    repo_id: store.registerRepo(HUMAN, repo),
    remote: `github.com/o/${repo}`,
    remote_id: `M-${title}`,
    remote_updated_at: "2026-01-01T00:00:00Z",
    ...more,
  });
}

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-milestones-")));
  for (const repo of ["api", "shop"]) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, shop: { base_branch: "main" } });
    seedIssues(store, "shop", "beta", 1, 2);
    seedIssues(store, "api", "Alpha", 1, 0);
    seedMirrored(store, "shop", "Empty", { description: "Ship **nothing** yet." });
    seedMirrored(store, "shop", "Done", { state: "closed" });
    seedIssues(store, "shop", "Done", 0, 1);
    seedMirrored(store, "shop", "Gone", { remote_gone_at: "2026-02-01T00:00:00Z" });
    store.createIssue(HUMAN, { title: "In no milestone", repoId: store.registerRepo(HUMAN, "shop") });
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
  for (const m of await list()) milestoneIds[m.title] = m.id;
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const request = (route: string, init?: RequestInit) => fetch(new URL(`api/${route}`, dashboard.url), init);
const list = async (query = "") => (await (await request(`milestones${query}`)).json()) as Milestone[];
const counts = (m: Milestone) => [m.title, m.state, m.repo, m.open_issues, m.closed_issues];

async function render(steps: RenderStep[]): Promise<RenderedStep[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "render-page.ts"), dashboard.url, JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as RenderedStep[];
}

describe("the reads", () => {
  test("list each milestone by title with its repo and issue counts, leaving out one gone from its remote", async () => {
    expect((await list()).map(counts)).toEqual([
      ["Alpha", "open", "api", 1, 0],
      ["beta", "open", "shop", 1, 2],
      ["Done", "closed", "shop", 0, 1],
      ["Empty", "open", "shop", 0, 0],
    ]);
  });

  test("narrow the list to a repo, and refuse one the workspace does not have", async () => {
    expect((await list("?repo=api")).map((m) => m.title)).toEqual(["Alpha"]);
    expect((await request("milestones?repo=nope")).status).toBe(404);
  });

  test("answer one milestone with only its issues, open first", async () => {
    const detail = (await (await request(`milestones/${milestoneIds.beta}`)).json()) as MilestoneDetail;
    expect(counts(detail.milestone)).toEqual(["beta", "open", "shop", 1, 2]);
    expect(detail.issues.map((i) => i.title)).toEqual(["beta open 1", "beta closed 3", "beta closed 2"]);
    expect(detail.issues[0]).toMatchObject({ milestone: "beta", labels: [], assignees: [], task_count: 0 });
  });

  test("answer 404 for a milestone the record does not hold, or one gone from its remote", async () => {
    expect((await request("milestones/missing")).status).toBe(404);
    expect((await request(`milestones/${milestoneIds.Gone}`)).status).toBe(404);
  });

  test("take no change", async () => {
    for (const route of ["milestones", `milestones/${milestoneIds.beta}`]) {
      const { token } = (await (await request("token")).json()) as { token: string };
      await request(route, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify({ title: "Renamed", state: "closed" }) });
    }
    expect((await list()).map(counts)).toContainEqual(["beta", "open", "shop", 1, 2]);
  });
});

describe("the Milestones card and a milestone's page", () => {
  test("list open milestones by default and closed ones by the address, with counts and progress in words", async () => {
    const AFTER_TITLE = `${CARD} h3 > a + span > a[title="Change Empty on GitHub"]`;
    const selectors = [CARD, AFTER_TITLE, `${IN_MILESTONES} [role="radio"]`, `${IN_MILESTONES} [aria-checked="true"]`, '[role="progressbar"]', `${CARD} h3 a`, 'nav [aria-current="page"]', `${CARD} button`, `${CARD} a[href^="https:"]`, `${IN_MILESTONES} a[href="#/milestones/${milestoneIds.beta}"]`];
    const [open, closed, narrowed] = await render([
      { hash: "#/milestones", texts: [NOTE, "Alpha"], selectors },
      { hash: "#/milestones?state=closed", texts: [NOTE, "Done"], selectors },
      { hash: "#/milestones?repo=api", texts: [NOTE, "Alpha"], selectors },
    ]);
    expect(open!.found[`${IN_MILESTONES} [role="radio"]`]).toEqual(["Open 3", "Closed 1"]);
    // An address from before the card had its own parameter moves to it, and leaves the Issues list its Open tab.
    expect(closed!.hash).toBe("#/milestones?milestone_state=closed");
    expect(open!.found[`${IN_MILESTONES} [aria-checked="true"]`]).toEqual(["Open 3"]);
    expect(open!.found[CARD]).toEqual(["AlphaapiNo due date0% complete1 open0 closedEditClose", "betashopNo due date66% complete1 open2 closedEditClose", "EmptyshopNo due dateShip **nothing** yet.No issues"]);
    expect(open!.labels).toEqual(expect.arrayContaining(["0 of 1 issues closed", "2 of 3 issues closed", "No issues"]));
    // The side navigation marks Issues and the bottom navigation Trajectory, the pages these belong to.
    expect(open!.found['nav [aria-current="page"]']).toEqual(["Issues", "Trajectory"]);
    // The mirrored one has no button, only its link to the remote.
    expect(open!.found[`${CARD} button`]).toEqual(["Edit", "Close", "Edit", "Close"]);
    expect(open!.found[`${CARD} a[href^="https:"]`]).toEqual([""]);
    expect(open!.found[AFTER_TITLE]).toEqual([""]);
    expect(open!.links).toContainEqual({ name: "Change Empty on GitHub", href: "https://github.com/o/shop/milestones" });
    // A milestone's row links its own page, which stays a page.
    expect(open!.found[`${IN_MILESTONES} a[href="#/milestones/${milestoneIds.beta}"]`]).toEqual(["beta"]);

    expect(closed!.found[`${IN_MILESTONES} [aria-checked="true"]`]).toEqual(["Closed 1"]);
    expect(closed!.found[CARD]).toEqual(["DoneshopNo due date100% complete0 open1 closed"]);
    expect(closed!.links).toContainEqual({ name: "Change Done on GitHub", href: "https://github.com/o/shop/milestones?state=closed" });

    expect(narrowed!.found[`${IN_MILESTONES} [role="radio"]`]).toEqual(["Open 1", "Closed 0"]);
    expect(narrowed!.found[CARD]).toEqual(["AlphaNo due date0% complete1 open0 closedEditClose"]);
  });

  test("a milestone's page shows its state, progress and issues, a way back, and not found for an unknown id", async () => {
    const ROW = "main li[data-hover-highlight-row]";
    const FACTS = `${ROW} [data-row-facts]`;
    const betaIssue = ((await (await request("issues")).json()) as { id: string; title: string }[]).find((issue) => issue.title === "beta open 1")!;
    const OPENS = `${ROW} [data-row-title] > a[href="#/issues/${betaIssue.id}"]`;
    const [beta, empty, missing] = await render([
      { hash: `#/milestones/${milestoneIds.beta}`, texts: ["66% complete", "beta open 1"], selectors: ["main h2", ROW, FACTS, OPENS, "main table", 'main a[href="#/milestones"]', "main button:not(.tmb-dock-handle)", TONED("neutral"), TONED("ok"), DRAWER] },
      { hash: `#/milestones/${milestoneIds.Empty}`, texts: ["No Issues in This Milestone"], selectors: ["main h2"] },
      { hash: "#/milestones/missing", texts: ["no such record"], selectors: ['main a[href="#/milestones"]'] },
    ]);
    expect(beta!.found["main h2"]).toEqual(["beta"]);
    expect(beta!.found[DRAWER]).toEqual([]);
    expect(beta!.links).toContainEqual({ name: "Back to Milestones", href: "#/milestones" });
    const rows = beta!.found[ROW]!;
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("beta open 1");
    expect(rows[1]).toContain("beta closed 3");
    expect(rows[2]).toContain("beta closed 2");
    expect(beta!.found[TONED("neutral")]).toEqual([rows[0]!]);
    expect(beta!.found[TONED("ok")]).toEqual(rows.slice(1));
    expect(beta!.labels).toEqual(expect.arrayContaining(["Backlog, no priority", "Done, no priority", "Local"]));
    for (const facts of beta!.found[FACTS]!) expect(facts).toMatch(/opened .*updated /);
    expect(beta!.found[FACTS]!.join()).not.toContain("beta");
    expect(beta!.found[OPENS]).toEqual(["beta open 1"]);
    expect(beta!.found["main table"]).toEqual([]);
    expect(beta!.found['main a[href="#/milestones"]']).toEqual(["Milestones"]);
    expect(beta!.found["main button:not(.tmb-dock-handle)"]).toEqual([]);
    expect(empty!.text).toContain("Ship **nothing** yet.No issues");
    expect(missing!.found['main a[href="#/milestones"]']).toEqual(["Milestones"]);
  });

  test("the Issues list, Milestones, a milestone, Labels and Types show the side navigation of the four Trajectory pages only, Issues marked", async () => {
    const current = `${DOCK} [aria-current="page"]`;
    const pages: [string, string][] = [
      ["#/issues", "In no milestone"],
      ["#/issues?sort=updated_at&order=desc", "In no milestone"],
      ["#/milestones", NOTE],
      [`#/milestones/${milestoneIds.beta}`, "beta open 1"],
      ["#/labels", "Labels"],
      ["#/types", "Types"],
    ];
    const shown = await render(pages.map(([hash, text]) => ({ hash, texts: [text], selectors: [`${DOCK} a`, current] })));
    for (const step of shown) {
      expect(step.found[`${DOCK} a`]).toEqual(["Issues", "Pull Requests", "Tasks", "Runs & Gates"]);
      expect(step.found[current]).toEqual(["Issues"]);
    }
  });

  test("Pull Requests, Tasks and Runs & Gates show the same side navigation, and the Trajectory entry opens Issues first and then the page last used", async () => {
    const current = `${DOCK} [aria-current="page"]`;
    const entry = 'nav[aria-label="Pages"] [aria-current="page"]';
    const opening = (hash: string) => `nav[aria-label="Pages"] a[href="${hash}"]`;
    const pages: [string, string][] = [["#/pulls", "Pull Requests"], ["#/tasks", "Tasks"], ["#/runs", "Runs & Gates"]];
    const selectors = [`${DOCK} a`, current, entry, 'nav[aria-label="Pages"] a', opening("#/issues"), ...pages.map(([hash]) => opening(hash))];
    const [first, ...rest] = await render([{ hash: "#/overview", texts: [], selectors }, ...pages.map(([hash]) => ({ hash, texts: [], selectors })), { hash: "#/code", texts: [], selectors }]);
    const shown = rest.slice(0, pages.length);
    expect(first!.found['nav[aria-label="Pages"] a']).toEqual(["Overview", "Live", "Messages", "Insights", "Trajectory", "Code Graph"]);
    expect(first!.found[opening("#/issues")]).toEqual(["Trajectory"]);
    expect(first!.found[`${DOCK} a`]).toEqual([]);
    for (const step of shown) expect(step.found[`${DOCK} a`]).toEqual(["Issues", "Pull Requests", "Tasks", "Runs & Gates"]);
    expect(shown.map((step) => step.found[current])).toEqual(pages.map(([, name]) => [name]));
    expect(shown.map((step) => step.found[entry])).toEqual(pages.map(() => ["Trajectory"]));
    expect(shown.map((step, i) => step.found[opening(pages[i]![0])])).toEqual(pages.map(() => ["Trajectory"]));
    expect(rest.at(-1)!.found[opening("#/runs")]).toEqual(["Trajectory"]);
  });

  test("the Issues list has an icon-only Manage button directly after New issue that opens the Manage drawer, with no menu and no link to Milestones, Labels or Types, and an issue's own page has no such button", async () => {
    const managed = 'main a[href="#/milestones"], main a[href="#/labels"], main a[href="#/types"], [data-filter-menu] a, [role="search"] a';
    const menu = `[role="menu"][aria-label="${MANAGE}"]`;
    const button = `main button[data-tour="manage-issues"][aria-haspopup="dialog"]`;
    const named = `${button}[aria-label="${MANAGE}"][title="${MANAGE}"]`;
    const lastAfterNewIssue = `main button[aria-label="New issue"][title="New issue"] + button:last-child[data-tour="manage-issues"]`;
    const [list, opened, issue] = await render([
      { hash: "#/issues", texts: ["In no milestone"], selectors: [managed, menu, button, named, lastAfterNewIssue, `${button}[aria-expanded="false"]`, DRAWER] },
      { hash: "#/issues?q=milestone&state=closed", texts: ["closed issues"], press: [button], selectors: [`${button}[aria-expanded="true"]`, DRAWER, menu] },
      { hash: "#/issues/missing", texts: ["no such record"], selectors: [DOCK, button, DRAWER] },
    ]);
    expect(list!.found[button]).toEqual([""]);
    expect(list!.found[named]).toHaveLength(1);
    expect(list!.found[lastAfterNewIssue]).toHaveLength(1);
    expect(list!.found[`${button}[aria-expanded="false"]`]).toHaveLength(1);
    expect(list!.found[managed]).toEqual([]);
    expect(list!.found[menu]).toEqual([]);
    expect(list!.found[DRAWER]).toEqual([]);
    expect(opened!.hash).toBe("#/milestones?q=milestone&state=closed&milestone_state=open");
    expect(opened!.found[`${button}[aria-expanded="true"]`]).toHaveLength(1);
    expect(opened!.found[DRAWER]).toHaveLength(1);
    expect(opened!.found[menu]).toEqual([]);
    expect(issue!.found[DOCK]).toEqual([]);
    expect(issue!.found[button]).toEqual([]);
    expect(issue!.found[DRAWER]).toEqual([]);
  });

  test("the addresses of Milestones, Labels, Types and Sync each open the Issues page with the Manage drawer over it, four cards side by side, the address's card scrolled into view", async () => {
    const cards = `${DRAWER} section[data-manage-card]`;
    const headings = `${cards} > h3`;
    const iconed = `${cards} > h3 > svg[aria-hidden="true"]`;
    const name = `${DRAWER} > div > h2`;
    const behind = "main li[data-hover-highlight-row]";
    const pageTitles = "main h2";
    const backLinks = 'a[aria-label^="Back to"]';
    const selectors = [DRAWER, name, headings, iconed, behind, pageTitles, backLinks, "[data-drawer-backdrop]", `${DRAWER} button[aria-label="Close ${MANAGE}"]`, `${IN_MILESTONES} button`];
    const shown = await render(["#/milestones", "#/labels", "#/types", "#/sync"].map((hash) => ({ hash, texts: [NOTE, "In no milestone", "Alpha"], selectors })));
    for (const [at, step] of shown.entries()) {
      const card = ["Milestones", "Labels", "Types", "Sync"][at]!;
      expect(step.found[DRAWER]).toHaveLength(1);
      expect(step.found[name]).toEqual([MANAGE]);
      expect(step.found[headings]).toEqual(["Milestones", "Labels", "Types", "Sync"]);
      expect(step.found[iconed]).toHaveLength(4);
      expect(step.found["[data-drawer-backdrop]"]).toHaveLength(1);
      expect(step.found[`${DRAWER} button[aria-label="Close ${MANAGE}"]`]).toHaveLength(1);
      // The Issues list stays behind the drawer, and no page title or Back button of the old pages is left.
      expect(step.found[behind]!.some((row) => row.includes("In no milestone"))).toBe(true);
      expect(step.found[pageTitles]).toEqual([]);
      expect(step.found[backLinks]).toEqual([]);
      expect(step.found[`${IN_MILESTONES} button`]).toContain("New milestone");
      expect(step.scrolledTo.filter((text) => text.startsWith(card))).toHaveLength(1);
      expect(step.hash).toBe(["#/milestones", "#/labels", "#/types", "#/sync"][at]!);
    }
  });

  test("opening and closing the drawer leaves the Issues list its tab and search, also after the Milestones card changed its own tab", async () => {
    const gear = 'main button[data-tour="manage-issues"]';
    const close = `${DRAWER} button[aria-label="Close ${MANAGE}"]`;
    const issuesTab = 'main [role="radio"][aria-checked="true"]';
    const cardTab = `${IN_MILESTONES} [role="radio"][aria-checked="true"]`;
    const closedCardTab = `${IN_MILESTONES} [role="radio"][aria-checked="false"]`;
    const [before, opened, switched, after] = await render([
      { hash: "#/issues?q=beta&state=closed", texts: ["2 closed issues"], selectors: [issuesTab] },
      { hash: "#/issues?q=beta&state=closed", texts: ["2 closed issues", NOTE], press: [gear], selectors: [issuesTab, cardTab] },
      { hash: "#/milestones?q=beta&state=closed&milestone_state=open", texts: ["2 closed issues", "Done"], press: [closedCardTab], selectors: [issuesTab, cardTab] },
      { hash: "#/milestones?q=beta&state=closed&milestone_state=closed", texts: ["2 closed issues"], press: [close], selectors: [issuesTab, DRAWER] },
    ]);
    expect(before!.found[issuesTab]).toHaveLength(1);
    expect(before!.found[issuesTab]![0]).toMatch(/^Closed /);
    expect(opened!.found[issuesTab]).toEqual(before!.found[issuesTab]!);
    expect(opened!.found[cardTab]).toEqual(["Open 3"]);
    expect(switched!.hash).toBe("#/milestones?q=beta&state=closed&milestone_state=closed");
    expect(switched!.found[cardTab]).toEqual(["Closed 1"]);
    expect(switched!.found[issuesTab]).toEqual(before!.found[issuesTab]!);
    expect(after).toMatchObject({ hash: "#/issues?q=beta&state=closed", found: { [issuesTab]: before!.found[issuesTab]!, [DRAWER]: [] } });
  });

  test("the close button and a press on the backdrop close the drawer to the Issues list, keeping the list's search", async () => {
    const [byButton, byBackdrop] = await render([
      { hash: "#/labels", texts: ["open issues"], press: [`${DRAWER} button[aria-label="Close ${MANAGE}"]`], selectors: [DRAWER, "[data-drawer-backdrop]"] },
      { hash: "#/milestones?state=closed&q=beta", texts: ["open issue"], press: ["[data-drawer-backdrop]"], selectors: [DRAWER, "[data-drawer-backdrop]"] },
    ]);
    expect(byButton).toMatchObject({ hash: "#/issues", found: { [DRAWER]: [], "[data-drawer-backdrop]": [] } });
    expect(byBackdrop).toMatchObject({ hash: "#/issues?q=beta", found: { [DRAWER]: [], "[data-drawer-backdrop]": [] } });
  });

  test("an address of the old Pinned view opens the whole list, where a pinned issue is marked Pinned", async () => {
    const issues = (await (await request("issues")).json()) as { id: string; title: string }[];
    const { token } = (await (await request("token")).json()) as { token: string };
    const pinned = issues.find((issue) => issue.title === "beta closed 2")!;
    const pin = (to: string) => request(`pins/issues/${to}`, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify({ kind: "issue", id: pinned.id }) });
    expect((await pin("pin")).status).toBe(200);
    const marked = "main li[data-pinned-row]";
    const pinButton = "main li button[data-pin]";
    const [list] = await render([{ hash: "#/issues?view=pinned", texts: ["In no milestone"], selectors: [marked, pinButton] }]);
    expect(list!.found[marked]).toHaveLength(1);
    expect(list!.found[marked]![0]).toContain("Pinned");
    expect(list!.found[marked]![0]).toContain("beta closed 2");
    expect(list!.found[pinButton]).toHaveLength(0);
    expect((await pin("unpin")).status).toBe(200);
  });
});
