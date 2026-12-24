setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
// The bound on the code graph read behind a close's callers report (trustmybot/tmb#439).
// Runs against a real git repository and an indexed code graph; a slow read is simulated by an injected opener.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CALLERS_READ_BOUND_MS,
  CALLERS_READ_TOO_LONG,
  type CallersReport,
  callersNotes,
  downstreamCallers,
  withBound,
} from "../../../../../src/engine/tools/handlers/close-reports.ts";
import { taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { indexProject } from "../../../../../src/engine/index.ts";
import { openView } from "../../../../../src/engine/workspace/index.ts";
import type { Task } from "../../../../../src/engine/record/index.ts";
import { FEATURE, PLANNER, context, project, spec, store, useTaskProject } from "./tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";

useTaskProject();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Unhandled rejections seen while a test runs. */
let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
beforeEach(() => {
  unhandled = [];
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
});

/** A library function, and a caller of it in another file. */
const LIBRARY = {
  "src/lib/price.ts": "export function price(n: number): number {\n  return n * 2;\n}\n",
  "src/app/use.ts": 'import { price } from "../lib/price.ts";\n\nexport function total(): number {\n  return price(3);\n}\n',
};

/** Seeds the library on main and the feature branch, indexes the graph, and commits a change to price in a started task. */
async function changedTask(extra: Record<string, string> = {}): Promise<{ task: Task; head: string }> {
  for (const [file, text] of Object.entries(LIBRARY)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-f", ".");
  git(project, "commit", "-q", "-m", "seed");
  git(project, "branch", "-f", FEATURE, "main");
  await indexProject(project, store, { rebuild: false });
  const started = taskStart(store, PLANNER, spec({ files: ["src/lib"] }), context());
  writeFileSync(path.join(started.worktree, "src/lib/price.ts"), "export function price(n: number): number {\n  return n * 3;\n}\n");
  for (const [file, text] of Object.entries(extra)) {
    mkdirSync(path.dirname(path.join(started.worktree, file)), { recursive: true });
    writeFileSync(path.join(started.worktree, file), text);
  }
  git(started.worktree, "add", "-A");
  git(started.worktree, "commit", "-q", "-m", "change");
  return { task: store.getTask(started.id)!, head: git(started.worktree, "rev-parse", "HEAD").trim() };
}

/** `view`, with its db's close recorded in `opened`. */
function recorded(view: Awaited<ReturnType<typeof openView>>, opened: { closed: boolean }[]) {
  const entry = { closed: false };
  const close = view.db.close.bind(view.db);
  view.db.close = (...closeArgs: Parameters<typeof close>) => {
    entry.closed = true;
    close(...closeArgs);
  };
  opened.push(entry);
  return view;
}

/** An opener that waits `delayMs`, then opens the real view and records it, or fails when `fail` is set. */
function slowOpener(delayMs: number, fail = false) {
  const opened: { closed: boolean }[] = [];
  let calls = 0;
  const open: typeof openView = async (...args) => {
    calls++;
    await sleep(delayMs);
    if (fail) throw new Error("a late failure");
    return recorded(await openView(...args), opened);
  };
  return { open, opened, calls: () => calls };
}

/**
 * An opener that opens the real view and records it, then runs `afterOpen` with no pause before it
 * resolves: the read's continuation runs before any timer's callback, as after a parse that never yields.
 * `afterOpen` gets the view, which call this is, and how long the open took so far.
 */
function openerThen(afterOpen: (view: Awaited<ReturnType<typeof openView>>, call: number, tookMs: number) => void) {
  const opened: { closed: boolean }[] = [];
  let calls = 0;
  const open: typeof openView = async (...args) => {
    const call = ++calls;
    const called = performance.now();
    const view = recorded(await openView(...args), opened);
    afterOpen(view, call, performance.now() - called);
    return view;
  };
  return { open, opened, calls: () => calls };
}

/** Holds the thread for `ms`, with no pause in which a timer could run. */
function block(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}

const TOO_LONG: CallersReport = { callers: null, why: CALLERS_READ_TOO_LONG, unread: [] };
/** A clock that never moves, so only the timer can end a read. */
const stopped = () => 0;

describe("withBound", () => {
  test("returns the work's result and clears its timer when the work settles first", async () => {
    let timedOut = 0;
    expect(await withBound(Promise.resolve("read"), 20, () => (timedOut++, "late"))).toBe("read");
    await sleep(60);
    expect(timedOut).toBe(0);
  });

  test("returns onTimeout's value once the bound passes first, and drops the work's late error", async () => {
    const work = sleep(60).then(() => {
      throw new Error("a late failure");
    });
    expect(await withBound(work, 10, () => "too long")).toBe("too long");
    await sleep(100);
    expect(unhandled).toEqual([]);
  });
});

describe("downstreamCallers reads a large diff (trustmybot/tmb#684)", () => {
  test("a commit whose diff passes 1 MB still gets its callers report", async () => {
    // About 2 MB of added lines: past spawnSync's default buffer of about 1 MB.
    const big = Array.from({ length: 40_000 }, (_, line) => `line ${line} ${"x".repeat(40)}`).join("\n");
    const { task, head } = await changedTask({ "data/big.txt": `${big}\n` });
    expect(statSync(path.join(task.worktree!, "data/big.txt")).size).toBeGreaterThan(1024 * 1024);
    const report = await downstreamCallers(store, task, task.baseCommit!, head, project);
    expect(report.why).toBeNull();
    expect(report.callers).toEqual([{ symbol: "price", kind: expect.any(String), path: "src/lib/price.ts", removed: false, callers: [{ path: "src/app/use.ts", tests: [] }], moreCallers: 0 }]);
  });
});

describe("downstreamCallers bounds its graph read", () => {
  test("the bound is 30 seconds", () => {
    expect(CALLERS_READ_BOUND_MS).toBe(30_000);
  });

  test("a read inside the bound returns the same report as an unbounded one", async () => {
    const { task, head } = await changedTask();
    const usual = await downstreamCallers(store, task, task.baseCommit!, head, project);
    expect(usual.callers).toEqual([{ symbol: "price", kind: expect.any(String), path: "src/lib/price.ts", removed: false, callers: [{ path: "src/app/use.ts", tests: [] }], moreCallers: 0 }]);
    const slowButInside = slowOpener(5);
    expect(await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs: 10_000, open: slowButInside.open })).toEqual(usual);
    expect(slowButInside.opened.map((entry) => entry.closed)).toEqual([true, true]);
  });

  test("a read past its bound reports that the graph took too long, and the notes say the close could not tell", async () => {
    const { task, head } = await changedTask();
    const slow = slowOpener(200);
    const report = await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs: 20, open: slow.open, now: stopped });
    expect(report).toEqual({ callers: null, why: CALLERS_READ_TOO_LONG, unread: [] });
    expect(callersNotes(report)).toEqual(["The close could not tell which files outside the commit call the symbols it changed or removed: the graph took too long."]);
  });

  test("a read that finishes after its bound still closes the graph db it opened and raises nothing", async () => {
    const { task, head } = await changedTask();
    const slow = slowOpener(100);
    const report: CallersReport = await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs: 10, open: slow.open, now: stopped });
    expect(report.why).toBe(CALLERS_READ_TOO_LONG);
    // The task's view opens late; the abandoned read closes it and opens no feature view after it.
    await sleep(1_000);
    expect(slow.calls()).toBe(1);
    expect(slow.opened).toEqual([{ closed: true }]);
    expect(unhandled).toEqual([]);
  });

  test("a read that fails after its bound raises no unhandled rejection", async () => {
    const { task, head } = await changedTask();
    const failing = slowOpener(100, true);
    const report = await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs: 10, open: failing.open, now: stopped });
    expect(report.why).toBe(CALLERS_READ_TOO_LONG);
    await sleep(300);
    expect(failing.calls()).toBe(1);
    expect(unhandled).toEqual([]);
  });
});

describe("downstreamCallers checks a deadline beside its timer (trustmybot/tmb#439)", () => {
  test("an opener that outlasts the bound without a pause is followed by no second open", async () => {
    const { task, head } = await changedTask();
    const boundMs = 1_000;
    // The first open returns inside the bound, so the timer has not run, then holds the thread past it.
    let openedInsideBound = false;
    const blocking = openerThen((_view, call, tookMs) => {
      if (call !== 1) return;
      openedInsideBound = tookMs < boundMs;
      block(boundMs - tookMs + 50);
    });
    const report = await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs, open: blocking.open });
    expect(openedInsideBound).toBe(true);
    expect(report).toEqual(TOO_LONG);
    await sleep(200);
    expect(blocking.calls()).toBe(1);
    expect(blocking.opened).toEqual([{ closed: true }]);
    expect(unhandled).toEqual([]);
  });

  test("no view is opened when preparing the diff has used the whole budget", async () => {
    const { task, head } = await changedTask();
    // The first reading sets the deadline; every later one is past it.
    let readings = 0;
    const now = () => (readings++ === 0 ? 0 : 60_000);
    const never = slowOpener(0);
    expect(await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs: 30_000, open: never.open, now })).toEqual(TOO_LONG);
    expect(never.calls()).toBe(0);
  });

  test("a deadline that passes while the second layer opens ends the read, with both views closed", async () => {
    const { task, head } = await changedTask();
    let time = 0;
    const second = openerThen((_view, call) => {
      if (call === 2) time = 60_000;
    });
    expect(await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs: 30_000, open: second.open, now: () => time })).toEqual(TOO_LONG);
    expect(second.opened).toEqual([{ closed: true }, { closed: true }]);
  });

  test("a deadline that passes while the layers are read gives no result, with both views closed", async () => {
    const { task, head } = await changedTask();
    let time = 0;
    // The clock jumps when the read's transaction on the task's view starts, after both layers opened in time.
    const reading = openerThen((view, call) => {
      if (call !== 1) return;
      const transaction = view.db.transaction.bind(view.db);
      view.db.transaction = ((...args: Parameters<typeof transaction>) => {
        time = 60_000;
        return transaction(...args);
      }) as typeof view.db.transaction;
    });
    expect(await downstreamCallers(store, task, task.baseCommit!, head, project, { boundMs: 30_000, open: reading.open, now: () => time })).toEqual(TOO_LONG);
    expect(reading.opened).toEqual([{ closed: true }, { closed: true }]);
  });

  test("a clock just inside the deadline gives the usual report", async () => {
    const { task, head } = await changedTask();
    const usual = await downstreamCallers(store, task, task.baseCommit!, head, project);
    let readings = 0;
    const now = () => (readings++ === 0 ? 0 : 29_999);
    expect(await downstreamCallers(store, task, task.baseCommit!, head, project, { now })).toEqual(usual);
    expect(usual.callers).not.toBeNull();
  });
});
