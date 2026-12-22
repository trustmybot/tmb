// The Human's pins, run as `tmb dashboard` over a workspace of two repos: pin and unpin a row of
// each of the three lists, the pinned rows read in their list's own shape and narrowed by the repo
// filter, the cap refused in words, and the pins kept in the record across a restart.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore, PINS_PER_LIST, type Store, writeSetting } from "../../../src/engine/index.ts";
import { pinRow } from "../../../src/engine/record/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const REPOS = ["shop", "lint"] as const;

type Row = Record<string, unknown>;
type ListPins = { cap: number; pins: Array<{ kind: string; id: string; repo: string | null; at: string; row: Row }> };
type Made = { issues: [string, string, string, string]; task: string; run: string; check: string };

let scratch: string;
let dashboard: RunningDashboard;
const made = {} as Record<(typeof REPOS)[number], Made>;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-pins-")));
  for (const repo of REPOS) gitRepo(path.join(scratch, repo), { "README.md": `${repo}\n` });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    writeSetting(store, HUMAN, "repos", { shop: { base_branch: "main" }, lint: { base_branch: "main" } });
    for (const repo of REPOS) {
      const repoId = store.registerRepo(HUMAN, repo);
      const issues = [1, 2, 3, 4].map((n) => store.createIssue(PLANNER, { title: `Issue ${n} of ${repo}`, repoId })) as Made["issues"];
      const task = store.appendTask(PLANNER, { issueId: issues[0], title: `Task of ${repo}`, state: "in_progress", kind: "code", repo });
      const run = store.appendRun(WORKER, { taskId: task, role: "worker", startedAt: "2026-01-01T10:00:00.000Z" });
      const check = store.appendCheckRun(WORKER, { taskId: task, commitSha: COMMIT, startedAt: "2026-01-01T10:04:00.000Z" });
      made[repo] = { issues, task, run, check };
    }
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read<T>(route: string, repo?: string): Promise<T> {
  const url = new URL(`api/${route}`, dashboard.url);
  if (repo !== undefined) url.searchParams.set("repo", repo);
  const res = await fetch(url);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

async function change(list: string, action: "pin" | "unpin", body: Row): Promise<Response> {
  const { token } = await read<{ token: string }>("token");
  return fetch(new URL(`api/pins/${list}/${action}`, dashboard.url), {
    method: "POST",
    headers: { "content-type": "application/json", "x-tmb-token": token },
    body: JSON.stringify(body),
  });
}

/** Reads or changes the record itself, beside the running dashboard. */
function inRecord<T>(use: (store: Store) => T): T {
  const opened = openProjectStore(scratch, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

const pinned = async (list: string, repo?: string) => (await read<ListPins>(`pins/${list}`, repo)).pins.map((pin) => pin.id);
const rowOf = (rows: Row[], id: string) => rows.find((r) => r["id"] === id);

describe("pinning rows on the dashboard's lists", () => {
  test("a row of each list is pinned, and read back in the same shape as its list's own row", async () => {
    const shop = made.shop;
    for (const [list, kind, id] of [
      ["issues", "issue", shop.issues[0]],
      ["tasks", "task", shop.task],
      ["runs", "run", shop.run],
      ["runs", "check", shop.check],
    ] as const) {
      const res = await change(list, "pin", { kind, id });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ list, changed: true });
    }
    const issues = await read<ListPins>("pins/issues");
    expect(issues.cap).toBe(PINS_PER_LIST);
    expect(issues.pins).toMatchObject([{ kind: "issue", id: shop.issues[0], repo: "shop" }]);
    expect(issues.pins[0]!.row).toEqual(rowOf(await read<Row[]>("issues"), shop.issues[0]!)!);
    expect((await read<ListPins>("pins/tasks")).pins[0]!.row).toEqual(rowOf(await read<Row[]>("tasks"), shop.task)!);
    const runs = await read<ListPins>("pins/runs");
    expect(runs.pins.map((pin) => [pin.kind, pin.id])).toEqual([
      ["check", shop.check],
      ["run", shop.run],
    ]);
    expect(runs.pins[0]!.row).toEqual(rowOf(await read<Row[]>("checks?limit=50"), shop.check)!);
    expect(runs.pins[1]!.row).toEqual(rowOf(await read<Row[]>("runs?limit=50"), shop.run)!);
  });

  test("each pin is a setting change the Human made", () => {
    const pins = inRecord((store) => store.listSettingChanges()).filter((change) => change.key.startsWith("pins."));
    expect(pins.map((change) => `${change.key} (${change.repo})`).sort()).toEqual(["pins.issues (shop)", "pins.runs (shop)", "pins.runs (shop)", "pins.tasks (shop)"]);
    expect(pins.every((change) => change.createdBy.kind === "human")).toBe(true);
  });

  test("pinning a pinned row and unpinning a row not pinned change nothing", async () => {
    const again = await change("issues", "pin", { kind: "issue", id: made.shop.issues[0] });
    expect(await again.json()).toMatchObject({ changed: false });
    const notPinned = await change("issues", "unpin", { kind: "issue", id: made.shop.issues[1] });
    expect(await notPinned.json()).toMatchObject({ changed: false });
  });

  test(`a pin past ${PINS_PER_LIST} in one repo is refused in words, while another repo keeps its own`, async () => {
    for (const id of made.shop.issues.slice(1, 3)) expect((await change("issues", "pin", { kind: "issue", id })).status).toBe(200);
    const refused = await change("issues", "pin", { kind: "issue", id: made.shop.issues[3] });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "refused", message: `issues keeps at most ${PINS_PER_LIST} pinned rows per repo; unpin one before pinning another` });
    expect((await change("issues", "pin", { kind: "issue", id: made.lint.issues[0] })).status).toBe(200);
  });

  test("the repo filter narrows the pins; every repo's show newest first without it", async () => {
    expect(await pinned("issues", "lint")).toEqual([made.lint.issues[0]]);
    expect(await pinned("issues", "shop")).toEqual([made.shop.issues[2], made.shop.issues[1], made.shop.issues[0]]);
    expect(await pinned("issues")).toEqual([made.lint.issues[0], made.shop.issues[2], made.shop.issues[1], made.shop.issues[0]]);
  });

  test("unpinning takes the row off its list's pins", async () => {
    expect((await change("issues", "unpin", { kind: "issue", id: made.shop.issues[1] })).status).toBe(200);
    expect(await pinned("issues", "shop")).toEqual([made.shop.issues[2], made.shop.issues[0]]);
  });

  test("a row the record does not hold, a kind its list does not hold and a list with no pins are refused", async () => {
    expect((await change("issues", "pin", { kind: "issue", id: "missing" })).status).toBe(404);
    expect((await change("issues", "pin", { kind: "task", id: made.shop.task })).status).toBe(400);
    expect((await change("features", "pin", { kind: "feature", id: "x" })).status).toBe(404);
    expect((await fetch(new URL("api/pins/features", dashboard.url))).status).toBe(404);
    const { token } = await read<{ token: string }>("token");
    const noToken = await fetch(new URL("api/pins/issues/pin", dashboard.url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "issue", id: made.shop.issues[3] }) });
    expect(noToken.status).toBe(403);
    expect(token).not.toBe("");
  });

  test("a pin stored for a row of the Audit page that is gone stays in the record, and no read or change of pins errs on it", async () => {
    const stored = inRecord((store) => {
      const id = store.recordSettingChange(HUMAN, { key: "checks", oldValue: null, newValue: '["bun test"]', repo: "shop" });
      pinRow(store, HUMAN, { list: "audit", kind: "audit", id, repo: "shop" });
      return store.newestSettingChange("pins.audit", "shop");
    });
    expect(stored!.newValue).toContain('"kind":"audit"');
    for (const list of ["issues", "tasks", "runs"]) expect((await read<ListPins>(`pins/${list}`)).pins.every((pin) => pin.kind !== "audit")).toBe(true);
    expect((await change("tasks", "pin", { kind: "task", id: made.lint.task })).status).toBe(200);
    for (const route of ["summary", "issues", "tasks", "runs"]) await read(route);
    expect((await fetch(new URL("api/pins/audit", dashboard.url))).status).toBe(404);
    for (const action of ["pin", "unpin"] as const) expect((await change("audit", action, { kind: "audit", id: stored!.id })).status).toBe(404);
    expect(inRecord((store) => store.newestSettingChange("pins.audit", "shop"))).toEqual(stored);
  });

  test("the pins are still there after the dashboard restarts", async () => {
    const before = await Promise.all(["issues", "tasks", "runs"].map((list) => pinned(list)));
    dashboard.process.kill("SIGTERM");
    await new Promise((resolve) => dashboard.process.once("exit", resolve));
    dashboard = await spawnDashboard(scratch);
    expect(await Promise.all(["issues", "tasks", "runs"].map((list) => pinned(list)))).toEqual(before);
  });
});
