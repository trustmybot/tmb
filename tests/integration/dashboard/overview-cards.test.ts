// The Overview's Needs attention and Live activity cards, run as `tmb dashboard` over the prepared
// record: their routes read what the engine derives and the runs in order, and the page renders them.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { SEED } from "./record.ts";
import { ALL_ACCOUNTS } from "../../../src/account-choice.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { api, base, ids, projectDir, realFetch, startServer, stopServer, WEB } from "./server.ts";
import { DEFAULT_LABEL_LIST, featureTipReader, memoisedTipOf, pendingExceptions, type Store, unsetSetting, writeSetting } from "../../../src/engine/index.ts";
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import { DECISION_WAITS, LIVE_ACTIVITY_ROWS, NEEDS_HUMAN_LABEL } from "../../../src/dashboard/record/index.ts";
import type { ActivityRun, AttentionEntry } from "../../../src/dashboard/web/api/index.ts";
import { renderSteps } from "./api-fixtures.ts";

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
  return renderSteps(base, steps);
}

describe("Needs attention", () => {
  test("an empty record shows the empty-state text, as the engine derives no entry", async () => {
    expect(engineEntries()).toEqual([]);
    expect(await api<AttentionEntry[]>("needs-attention")).toEqual([]);
    const [shown] = render([{ hash: "#/overview", texts: ["Needs Attention", EMPTY_TEXT, "Live Activity"] }]);
    expect(shown!.text).toContain("No failed task or review, stale review, unmet or missing outcome, missed close, unanswered edit or tick by somebody else, or decision that waits for you.");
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

describe("Needs attention's decisions that wait for the user", () => {
  const HUMAN = { kind: "human" } as const;
  const waiting = async (query = "") => (await api<AttentionEntry[]>(`needs-attention${query}`)).filter((e) => e.cause === DECISION_WAITS);
  let older: string;
  let newer: string;

  test("the label is one the engine's default list names", () => {
    expect(Object.keys(DEFAULT_LABEL_LIST.groups["decision"]!.labels)).toContain(NEEDS_HUMAN_LABEL);
  });

  test("returns each open issue with the label, newest first, after the engine's entries, and none closed or without it", async () => {
    const failedTask = withStore((store) => {
      older = store.createIssue(PLANNER, { title: "Pick the cache's lifetime", labels: [NEEDS_HUMAN_LABEL], assignees: ["mona"] });
      newer = store.createIssue(PLANNER, { title: "Choose the export's format", labels: ["ui", NEEDS_HUMAN_LABEL] });
      const closed = store.createIssue(PLANNER, { title: "Decided and closed", labels: [NEEDS_HUMAN_LABEL] });
      store.updateIssue(PLANNER, closed, { state: "closed" });
      store.createIssue(PLANNER, { title: "Reviewed already", labels: ["decision/reviewed"] });
      const id = store.appendTask(PLANNER, { issueId: ids.issueId, title: "Fails beside the decisions", state: "in_progress" });
      store.updateTask(PLANNER, id, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
      return id;
    });
    const entries = await api<AttentionEntry[]>("needs-attention");
    expect(entries.map((e) => [e.work_id, e.cause])).toEqual([
      [failedTask, "task_failed"],
      [newer, DECISION_WAITS],
      [older, DECISION_WAITS],
    ]);
    expect(entries[1]).toEqual(expect.objectContaining({ work_name: "Choose the export's format", work_kind: "issue", resolved_by: "the user's decision" }));
    expect(Date.parse(entries[1]!.at!)).not.toBeNaN();
    withStore((store) => store.updateTask(PLANNER, failedTask, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } }));
  });

  test("the page shows each as a row that links to its issue and says it waits, and counts them", () => {
    const row = `[data-attention="${DECISION_WAITS}"]`;
    const [shown] = render([{ hash: "#/overview", texts: ["Choose the export's format", "decision waits for you"], selectors: [row, `${row} a[href="#/issues/${newer}"]`, '[data-tour="needs-attention"]'] }]);
    expect(shown!.found[row]).toHaveLength(2);
    expect(shown!.found[`${row} a[href="#/issues/${newer}"]`]).toHaveLength(1);
    expect(shown!.found['[data-tour="needs-attention"]']).toHaveLength(1);
    expect(shown!.text).toMatch(/Needs Attention\s*2/);
    expect(shown!.text).not.toContain(EMPTY_TEXT);
  });

  test("whichever account is selected, lists them all: the unassigned one and the one assigned to another account included", async () => {
    withStore((store) => writeSetting(store, HUMAN, "account", ["Mona", "hubot"]));
    for (const query of ["", "?account=hubot", `?account=${encodeURIComponent(ALL_ACCOUNTS)}`]) {
      expect((await waiting(query)).map((e) => e.work_id)).toEqual([newer, older]);
    }
    withStore((store) => unsetSetting(store, HUMAN, "account"));
    expect((await waiting()).map((e) => e.work_id)).toEqual([newer, older]);
  });

  test("an issue that is closed leaves the list", async () => {
    withStore((store) => store.updateIssue(PLANNER, newer, { state: "closed" }));
    expect((await waiting()).map((e) => e.work_id)).toEqual([older]);
    withStore((store) => store.updateIssue(PLANNER, older, { state: "closed" }));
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

  test("the page shows each row's role, task, badge and time, a stalled run by its silence, and counts the working run alone", async () => {
    const plannersRun = (await api<ActivityRun[]>("live-activity")).find((r) => r.running && r["role"] === "planner")!;
    withStore((store) => {
      store.endRun(PLANNER, String(plannersRun["id"]), { endedAt: "2026-02-01T12:30:00.000Z", outcome: "finished" });
      store.appendRun(WORKER, { taskId: ids.taskId, role: "worker", startedAt: new Date().toISOString(), requestedModel: SEED.workerModel });
    });
    // A tile's drawn count is still counting up; the one for screen readers is its value from the start.
    const [working, idle, tiles, counts] = ['[data-running="true"]', '[data-running="false"]', '[aria-label="Totals"] a', '[aria-label="Totals"] a .sr-only'] as const;
    const [shown] = render([{ hash: "#/overview", texts: ["Live Activity", "running for", "ended"], selectors: [working, idle, tiles, counts] }]);
    expect(shown!.found[working]).toHaveLength(1);
    expect(shown!.found[idle]).toHaveLength(LIVE_ACTIVITY_ROWS - 1);
    const [workingRow, [stalledRow, ...endedRows]] = [shown!.found[working]![0]!, shown!.found[idle]!];
    for (const row of [workingRow, stalledRow!]) {
      expect(row).toMatch(/^worker/i);
      expect(row).toContain(SEED.taskTitle);
      expect(row).toContain("running for");
    }
    expect(workingRow).toMatch(/running(?! for)/);
    expect(workingRow).not.toContain("No event");
    expect(stalledRow).toMatch(/No event for \d+ min/);
    expect(stalledRow).not.toMatch(/running(?! for)/);
    for (const row of endedRows) expect(row).toMatch(/finished.*ended/);
    expect(shown!.found[counts]![shown!.found[tiles]!.findIndex((tile) => tile.endsWith("Agents Running"))]).toBe("1");
  });
});

test("an issue's page and an old filtered link name the user User, never by the stored kind", async () => {
  const { SLOGAN } = (await import(path.join(WEB, "ui", "AppHeader.tsx"))) as { SLOGAN: string };
  const [issue, list] = render([
    { hash: `#/issues/${ids.issueId}`, texts: ["Newest decision", "Participants"], selectors: ["[data-comment]"] },
    { hash: "#/issues?state=closed&author=human", texts: ["Fix the login typo", "User"] },
  ]);
  expect(issue!.found["[data-comment]"]!.some((text) => text.includes("decisionUser"))).toBe(true);
  for (const { text } of [issue!, list!]) expect(text.replace(SLOGAN, "").replaceAll("needs-human", "")).not.toMatch(/human/i);
});

test("once git has a name for the user, every page a reload opens says it in place of User", async () => {
  expect(spawnSync("git", ["config", "user.name", "Zed Shaw"], { cwd: projectDir() }).status).toBe(0);
  expect((await realFetch(base)).status).toBe(200);
  const [issue, list] = render([
    { hash: `#/issues/${ids.issueId}`, texts: ["Newest decision", "Participants"], selectors: ["[data-comment]"] },
    { hash: "#/issues?state=closed&author=human", texts: ["Fix the login typo", "Zed Shaw"] },
  ]);
  expect(issue!.found["[data-comment]"]!.some((text) => text.includes("decisionZed Shaw"))).toBe(true);
  for (const { text } of [issue!, list!]) expect(text).not.toContain("User");
});
