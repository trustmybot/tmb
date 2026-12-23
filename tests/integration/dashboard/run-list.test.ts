// Runs & Gates over a record with more agent runs and more check runs than one page holds, run as
// `tmb dashboard`: every one is reached with Show more, a filter reads the whole record, and the page says
// how many rows it shows, how many match and how many there are.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RUN_PAGE_SIZE } from "../../../src/dashboard/record/run-filters.ts";
import type { Row, RunListPage } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const EACH = RUN_PAGE_SIZE + 3;
const FAILED = 2;
const minute = (at: number) => new Date(Date.UTC(2026, 0, 1, 0, at)).toISOString();

let scratch: string;
let dashboard: RunningDashboard;
let runs: string[];
let checks: string[];

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-run-list-")));
  gitRepo(scratch, { "README.md": "shop\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(WORKER, { title: "Shop" });
    const task = (title: string) => store.appendTask(WORKER, { issueId, title, state: "in_progress", kind: "code", baseCommit: COMMIT });
    const [oldest, later] = [task("The oldest"), task("A later one")];
    const nth = Array.from({ length: EACH }, (_, at) => at);
    runs = nth.map((at) => {
      const id = store.appendRun(WORKER, { role: "worker", taskId: at === 0 ? oldest : later, startedAt: minute(at) });
      store.endRun(WORKER, id, { endedAt: minute(at + 1), outcome: "finished", cost: [{ model: "opus", inputTokens: EACH - at, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
      return id;
    });
    checks = nth.map((at) => {
      const id = store.appendCheckRun(WORKER, { taskId: at === 0 ? oldest : later, commitSha: COMMIT, startedAt: minute(at) });
      store.endCheckRun(WORKER, id, { result: at < FAILED ? "failed" : "passed", commands: [] });
      return id;
    });
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const get = (query: string) => fetch(new URL(`api/run-list?${query}`, dashboard.url));
const read = async (query: string) => (await (await get(query)).json()) as RunListPage;
const idsOf = (page: RunListPage) => page.rows.map(({ row }) => (row as Row)["id"]);

function render(steps: RenderStep[]): RenderedStep[] {
  const script = path.join(import.meta.dir, "render-page.ts");
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}

describe("the read", () => {
  test.each([["run", () => runs], ["check", () => checks]] as const)("of kind %p reaches the oldest one on its last page, newest first", async (kind, all) => {
    const [first, last] = await Promise.all([read(`kind=${kind}`), read(`kind=${kind}&offset=${RUN_PAGE_SIZE}`)]);
    expect(first.rows).toHaveLength(RUN_PAGE_SIZE);
    expect([...idsOf(first), ...idsOf(last)]).toEqual([...all()].reverse());
    for (const page of [first, last]) expect(page).toMatchObject({ matching: EACH, total: 2 * EACH });
  });

  test("filters, searches and sorts over the whole record", async () => {
    expect(idsOf(await read("kind=check&outcome=failed"))).toEqual(checks.slice(0, FAILED).reverse());
    expect(new Set(idsOf(await read("q=the%20oldest")))).toEqual(new Set([runs[0], checks[0]]));
    expect(idsOf(await read("sort=tokens&order=desc"))[0]).toBe(runs[0]);
  });

  test("refuses an offset that is no whole number", async () => {
    for (const offset of ["-1", "1.5", "next"]) expect((await get(`offset=${offset}`)).status).toBe(400);
  });
});

describe("the page", () => {
  const LIST = "section:nth-of-type(1) tbody tr[data-hover-highlight-row]";
  const [COUNT, MORE] = ["[data-list-count]", "[data-show-more]"];

  test("Show more reaches the oldest check run, and the line counts what shows", () => {
    const [first, whole] = render([
      { hash: "#/runs?kind=check", texts: ["matching"], selectors: [LIST, COUNT, MORE] },
      { hash: "#/runs?kind=check", texts: ["The oldest"], press: [MORE], selectors: [LIST, COUNT, MORE] },
    ]);
    expect(first!.found[COUNT]).toEqual([`Showing ${RUN_PAGE_SIZE} of ${EACH} matching, ${2 * EACH} in all`]);
    expect(first!.found[LIST]!.some((text) => text.includes("The oldest"))).toBe(false);
    expect(first!.found[MORE]).toEqual(["Show more"]);
    expect(whole!.found[LIST]).toHaveLength(EACH);
    expect(whole!.found[LIST]!.at(-1)).toContain("The oldest");
    expect(whole!.found[COUNT]).toEqual([`Showing ${EACH} of ${EACH} matching, ${2 * EACH} in all`]);
    expect(whole!.found[MORE]).toEqual([]);
  });

  test("the failed check runs listed are every one the record holds, and the Outcome menu counts them", () => {
    const OUTCOMES = '[data-filter-menu="outcome"] [role=menu] button';
    const [failed] = render([{ hash: "#/runs?kind=check&outcome=failed", texts: ["matching"], selectors: [LIST, COUNT, OUTCOMES] }]);
    expect(failed!.found[LIST]).toHaveLength(FAILED);
    expect(failed!.found[COUNT]).toEqual([`Showing ${FAILED} of ${FAILED} matching, ${2 * EACH} in all`]);
    expect(failed!.found[OUTCOMES]!.map((text) => text.trim())).toContain(`Failed${FAILED}`);
  });
});
