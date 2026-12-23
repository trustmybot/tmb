// Runs & Gates' Per Day table under the page's filters, run as `tmb dashboard` over a workspace of two repos:
// the days read by role, model, host and repo, and the page that asks for it.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { Database } from "bun:sqlite";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, projectDbPath, writeSetting } from "../../../src/engine/index.ts";
import type { Row } from "../../../src/dashboard/web/api/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { gitRepo } from "../../lib/project.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const RUNS = [
  { day: "2026-01-01", repo: "shop", role: "worker", host: "claude-code", model: "opus", effort: "high" },
  { day: "2026-01-01", repo: "shop", role: "reviewer", host: "claude-code", model: "sonnet", effort: "high" },
  { day: "2026-01-02", repo: "shop", role: "worker", host: "codex", model: "gpt-6", effort: "low" },
  { day: "2026-01-02", repo: "lint", role: "worker", host: "claude-code", model: "opus", effort: "low" },
] as const;

let scratch: string;
let dashboard: RunningDashboard;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-run-days-")));
  for (const repo of ["shop", "lint"]) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const ids: string[] = [];
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    const taskIn = (repo: string) => {
      const issueId = store.createIssue(PLANNER, { title: `Work in ${repo}`, repoId: store.registerRepo(HUMAN, repo) });
      return store.appendTask(PLANNER, { issueId, title: `Task in ${repo}`, state: "in_progress", kind: "code", repo, baseCommit: COMMIT });
    };
    const tasks = { shop: taskIn("shop"), lint: taskIn("lint") };
    for (const { day, repo, role, host, model, effort } of RUNS) {
      const actor: Actor = { kind: "agent", role, host };
      const id = store.appendRun(actor, { role, taskId: tasks[repo], startedAt: `${day}T12:00:00.000Z`, effort });
      store.endRun(actor, id, { endedAt: `${day}T12:01:00.000Z`, outcome: "finished", model, cost: [{ model, inputTokens: 1, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
      ids.push(id);
    }
  } finally {
    store.close();
  }
  // An older run that names its host only through who created it, as Runs & Gates lists it.
  const db = new Database(projectDbPath(scratch));
  try {
    db.query("UPDATE runs SET host = NULL WHERE id = ?").run(ids[2]!);
  } finally {
    db.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function days(query: string): Promise<Array<[string, number]>> {
  const res = await fetch(new URL(`api/run-measures/days?${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return ((await res.json()) as Row[]).map((d) => [String(d["day"]), Number(d["runs"])]);
}

function render(steps: RenderStep[]): RenderedStep[] {
  const script = path.join(import.meta.dir, "render-page.ts");
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, dashboard.url, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, TZ: "UTC" } });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}

describe("the days read", () => {
  test("with no filter counts every run", async () => {
    expect(await days("")).toEqual([["2026-01-02", 2], ["2026-01-01", 2]]);
  });

  test.each<[string, Array<[string, number]>]>([
    ["role=worker", [["2026-01-02", 2], ["2026-01-01", 1]]],
    ["vendor=OpenAI", [["2026-01-02", 1]]],
    ["family=Claude%20Sonnet", [["2026-01-01", 1]]],
    ["model=opus&model=sonnet", [["2026-01-02", 1], ["2026-01-01", 2]]],
    ["effort=high", [["2026-01-01", 2]]],
    ["host=codex", [["2026-01-02", 1]]],
    ["host=codex&host=claude-code", [["2026-01-02", 2], ["2026-01-01", 2]]],
    ["host=~none", []],
    ["repo=lint", [["2026-01-02", 1]]],
    ["repo=shop&role=worker&model=opus&host=claude-code", [["2026-01-01", 1]]],
    ["role=reviewer&host=codex", []],
  ])("%s keeps only the runs it names", async (query, kept) => {
    expect(await days(query)).toEqual(kept);
  });

  test("a day keeps only the tokens and duration of the runs kept", async () => {
    const res = await fetch(new URL("api/run-measures/days?model=sonnet", dashboard.url));
    expect(await res.json()).toEqual([{ day: "2026-01-01", runs: 1, unmeasured: 0, tokens: [{ model: "sonnet", input: 1, output: 10, cacheRead: 0, cacheWrite: 0 }], duration_ms: 60_000 }]);
  });
});

test("the totals count the days at the same time zone the days read uses, before any limit", async () => {
  const total = async (query: string) => ((await (await fetch(new URL(`api/run-totals?${query}`, dashboard.url))).json()) as Row)["days"];
  expect(await days("limit=1")).toHaveLength(1);
  expect(await total("limit=1")).toBe(2);
  expect(await total("effort=high")).toBe(1);
  for (const offset of [-840, 0, 840]) expect(await total(`tz_offset=${offset}`)).toBe((await days(`tz_offset=${offset}`)).length);
  expect((await fetch(new URL("api/run-totals?tz_offset=841", dashboard.url))).status).toBe(400);
});

describe("the page", () => {
  const NONE = "No agent runs match these filters";

  test("Per Day asks for the role, model and host chosen, and keeps its runs while a chosen kind has some", () => {
    const [filtered, mixed] = render([
      { hash: "#/runs?role=worker&model=opus&host=claude-code", texts: ["Per Day", "2026-01-01"] },
      { hash: "#/runs?kind=run&kind=check", texts: ["Per Day", "2026-01-01"] },
    ]);
    const read = filtered!.reads.filter((url) => url.includes("run-measures/days")).at(-1)!;
    expect(["role", "model", "host"].map((key) => new URL(read, dashboard.url).searchParams.getAll(key))).toEqual([["worker"], ["opus"], ["claude-code"]]);
    const totals = filtered!.reads.filter((url) => url.includes("run-totals")).at(-1)!;
    expect(new URL(totals, dashboard.url).searchParams.get("tz_offset")).toBe(new URL(read, dashboard.url).searchParams.get("tz_offset"));
    expect(filtered!.text).not.toContain(NONE);
    expect(mixed!.text).not.toContain(NONE);
  });

  test("Per Day says that no agent runs match, naming the filters, when they or the kinds chosen leave none", () => {
    const [noKind, noHost] = render([
      { hash: "#/runs?kind=check&kind=remote_check", texts: [NONE, "Filters in force: Kind: Check, Kind: Remote check."] },
      { hash: "#/runs?role=reviewer&host=codex", texts: [NONE, "Filters in force: Role: reviewer, Host: codex."] },
    ]);
    expect(noKind!.text).not.toContain("2026-01-01");
    expect(noHost!.text).toContain(NONE);
  });
});
