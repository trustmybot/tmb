// The Overview's Needs attention and Live activity cards, run as `tmb dashboard` over the prepared
// record: their routes read what the engine derives and the runs in order, and the page renders them.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { SEED } from "./record.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { api, base, ids, projectDir, startServer, stopServer } from "./server.ts";
import { featureTipReader, memoisedTipOf, pendingExceptions, type Store } from "../../../src/engine/index.ts";
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import { LIVE_ACTIVITY_ROWS } from "../../../src/dashboard/record/index.ts";
import type { ActivityRun, AttentionEntry } from "../../../src/dashboard/web/api/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

beforeAll(startServer, 60_000);
afterAll(stopServer);

const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const WORKER = { kind: "agent", role: "worker", host: "claude-code" } as const;
const EMPTY_TEXT = "Nothing Needs Attention";
const FAILED_TITLE = "Wire the toggle's keyboard shortcut";

function withStore<T>(change: (store: Store) => T): T {
  const opened = openProjectStore(projectDir(), { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return change(opened.store);
  } finally {
    opened.store.close();
  }
}

/** What the engine's derivation returns for the record now, read as the session start reads it. */
const engineEntries = () =>
  withStore((store) => pendingExceptions(store, memoisedTipOf(store, featureTipReader(store, projectDir()))).map((e) => [e.workId, e.cause, e.revision]));

/** The page rendered against the server, in a process of its own (render-page.ts says why). */
function render(steps: RenderStep[]): RenderedStep[] {
  const script = path.join(import.meta.dir, "render-page.ts");
  const result = spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, script, base, JSON.stringify(steps)], { cwd: REPO_ROOT, encoding: "utf8", timeout: 60_000 });
  if (result.status !== 0) throw new Error(`the page did not render: ${result.stderr}`);
  return JSON.parse(result.stdout) as RenderedStep[];
}

describe("Needs attention", () => {
  test("an empty record shows the empty-state text, as the engine derives no entry", async () => {
    expect(engineEntries()).toEqual([]);
    expect(await api<AttentionEntry[]>("needs-attention")).toEqual([]);
    const [shown] = render([{ hash: "#/overview", texts: ["Needs Attention", EMPTY_TEXT, "Live Activity"] }]);
    expect(shown!.text).toContain("No failed task or review, stale review, unmet or missing outcome, or missed close.");
  });

  test("a failed task appears as the engine's entry, with its cause and the task it links to", async () => {
    const taskId = withStore((store) => {
      const id = store.appendTask(PLANNER, { issueId: ids.issueId, title: FAILED_TITLE, state: "in_progress" });
      store.updateTask(PLANNER, id, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
      return id;
    });
    const entries = await api<AttentionEntry[]>("needs-attention");
    expect(entries.map((e) => [e.work_id, e.cause, e.revision])).toEqual(engineEntries());
    expect(entries).toEqual([
      expect.objectContaining({ work_id: taskId, work_name: FAILED_TITLE, work_kind: "task", cause: "task_failed", resolved_by: "task_start with reopen, or task_abandon" }),
    ]);
    expect(Date.parse(entries[0]!.at!)).not.toBeNaN();
    const [shown] = render([{ hash: "#/overview", texts: [FAILED_TITLE, "task failed"], selectors: ['[data-attention="task_failed"]'] }]);
    expect(shown!.text).not.toContain(EMPTY_TEXT);
    expect(shown!.found['[data-attention="task_failed"]']).toHaveLength(1);
  });

  test("an entry is gone once its condition stops holding", async () => {
    withStore((store) => {
      const failed = store.listTasks("failed")[0]!;
      store.updateTask(PLANNER, failed.id, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
    });
    expect(engineEntries()).toEqual([]);
    expect(await api<AttentionEntry[]>("needs-attention")).toEqual([]);
  });
});

describe("Live activity", () => {
  test("lists running runs first, newest start first, then the newest ended, at most the limit", async () => {
    const seeded = await api<ActivityRun[]>("live-activity");
    // The seed: the planner's run still running, then the reviewer's and the worker's runs by their end.
    expect(seeded.map((r) => [r.role, r.running])).toEqual([["planner", true], ["reviewer", false], ["worker", false]]);

    const { running, ended } = withStore((store) => {
      const running = [1, 2].map((hour) => store.appendRun(WORKER, { taskId: ids.taskId, role: "worker", startedAt: `2026-02-01T1${hour}:00:00.000Z`, requestedModel: SEED.workerModel }));
      const ended = Array.from({ length: LIVE_ACTIVITY_ROWS }, (_, i) => {
        const id = store.appendRun(WORKER, { taskId: ids.taskId, role: "worker", startedAt: `2026-03-0${i + 1}T09:00:00.000Z` });
        store.endRun(WORKER, id, { endedAt: `2026-03-0${i + 1}T09:30:00.000Z`, outcome: "finished" });
        return id;
      });
      return { running, ended };
    });
    const rows = await api<ActivityRun[]>("live-activity");
    expect(rows).toHaveLength(LIVE_ACTIVITY_ROWS);
    expect(rows.slice(0, 3).map((r) => r.running)).toEqual([true, true, true]);
    expect(rows.slice(0, 2).map((r) => r["id"])).toEqual([running[1], running[0]]);
    expect(rows[2]!["role"]).toBe("planner");
    expect(rows.slice(3).map((r) => r["id"])).toEqual([...ended].reverse().slice(0, LIVE_ACTIVITY_ROWS - 3));
    expect(rows.slice(3).every((r) => !r.running && r["ended_at"] !== null)).toBe(true);
    expect(rows[0]).toMatchObject({ task_id: ids.taskId, task_title: SEED.taskTitle, model: null, requested_model: SEED.workerModel, host: "claude-code" });
  });

  test("a run that ends moves from running to ended", async () => {
    const [newest] = await api<ActivityRun[]>("live-activity");
    withStore((store) => store.endRun(WORKER, String(newest!["id"]), { endedAt: "2026-03-31T00:00:00.000Z", outcome: "finished" }));
    const rows = await api<ActivityRun[]>("live-activity");
    expect(rows.filter((r) => r.running)).toHaveLength(2);
    expect(rows.find((r) => r["id"] === newest!["id"])).toMatchObject({ running: false, outcome: "finished" });
  });

  test("the page shows each row's role, task, badge and time", () => {
    const [shown] = render([{ hash: "#/overview", texts: ["Live Activity", "running for", "ended"], selectors: ['[data-running="true"]', '[data-running="false"]'] }]);
    expect(shown!.found['[data-running="true"]']).toHaveLength(2);
    expect(shown!.found['[data-running="false"]']).toHaveLength(LIVE_ACTIVITY_ROWS - 2);
    expect(shown!.found['[data-running="true"]']![0]).toContain(SEED.taskTitle);
    expect(shown!.found['[data-running="true"]']![0]).toContain("running");
  });
});
