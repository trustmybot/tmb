// The close's callers report and settings keys (CODE_GRAPH.md, "Settings keys"): a file the commit did
// not change that reads a changed or removed key through a proven `reads_config` edge is named, and the
// callers of one changed file's symbols are read at once, so a settings file with many keys costs no
// query per key.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { downstreamCallers } from "../../../../../src/engine/tools/handlers/close-reports.ts";
import { taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { indexProject } from "../../../../../src/engine/index.ts";
import { openView } from "../../../../../src/engine/workspace/index.ts";
import type { Task } from "../../../../../src/engine/record/index.ts";
import { FEATURE, PLANNER, context, project, spec, store, useTaskProject } from "../../../../lib/tasks-fixtures.ts";
import { git } from "../../../../lib/git.ts";

setDefaultTimeout(30_000);

useTaskProject();

const KEYS = 30;
const key = (i: number) => `k${String(i).padStart(2, "0")}`;
/** A settings file of KEYS keys, each with `value(i)`, and only the keys `kept` holds. */
const settings = (value: (i: number) => number, kept: (i: number) => boolean = () => true) =>
  `{\n${Array.from({ length: KEYS }, (_, i) => i)
    .filter(kept)
    .map((i) => `  "${key(i)}": ${value(i)}`)
    .join(",\n")}\n}\n`;

const SEED = {
  "config/app.json": settings((i) => i),
  "src/use.ts": 'import app from "../config/app.json";\n\nexport function first(): number {\n  return app.k00 + app.k01;\n}\n',
};

/** Seeds the files on main and the feature branch, indexes the graph, and starts a task on the config folder. */
async function startedTask(): Promise<Task> {
  for (const [file, text] of Object.entries(SEED)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-f", ".");
  git(project, "commit", "-q", "-m", "seed");
  git(project, "branch", "-f", FEATURE, "main");
  await indexProject(project, store, { rebuild: false });
  return store.getTask(taskStart(store, PLANNER, spec({ files: ["config"] }), context()).id)!;
}

/** Commits `text` as the settings file in the task's worktree; its new head. */
function commitSettings(task: Task, text: string): string {
  writeFileSync(path.join(task.worktree!, "config/app.json"), text);
  git(task.worktree!, "add", "-A");
  git(task.worktree!, "commit", "-q", "-m", "change");
  return git(task.worktree!, "rev-parse", "HEAD").trim();
}

/** An opener that counts the statements each view's db prepares once it is opened. */
function countingOpener() {
  const counted = { statements: 0 };
  const open: typeof openView = async (...args) => {
    const view = await openView(...args);
    const query = view.db.query.bind(view.db);
    const prepare = view.db.prepare.bind(view.db);
    view.db.query = ((sql: string) => {
      counted.statements++;
      return query(sql);
    }) as typeof view.db.query;
    view.db.prepare = ((sql: string, ...rest: unknown[]) => {
      counted.statements++;
      return (prepare as (sql: string, ...rest: unknown[]) => ReturnType<typeof prepare>)(sql, ...rest);
    }) as typeof view.db.prepare;
    return view;
  };
  return { open, counted };
}

test("a file that reads a changed key is named, and changing every key of the file costs no more queries than changing one", async () => {
  const task = await startedTask();
  const one = commitSettings(task, settings((i) => (i === 0 ? 100 : i)));
  const oneCount = countingOpener();
  const changedOne = await downstreamCallers(store, task, task.baseCommit!, one, project, { open: oneCount.open });
  expect(changedOne.callers).toEqual([{ symbol: "k00", kind: expect.any(String), path: "config/app.json", removed: false, callers: [{ path: "src/use.ts", tests: [] }], moreCallers: 0 }]);

  const all = commitSettings(task, settings((i) => i + 200));
  const allCount = countingOpener();
  const changedAll = await downstreamCallers(store, task, one, all, project, { open: allCount.open });
  expect(changedAll.callers?.map((entry) => [entry.symbol, entry.callers.map((caller) => caller.path)])).toEqual([
    ["k00", ["src/use.ts"]],
    ["k01", ["src/use.ts"]],
  ]);
  expect(allCount.counted.statements).toBe(oneCount.counted.statements);
});

test("a file that reads a removed key is named, with the key marked removed", async () => {
  const task = await startedTask();
  const head = commitSettings(
    task,
    settings(
      (i) => i,
      (i) => i !== 1,
    ),
  );
  const report = await downstreamCallers(store, task, task.baseCommit!, head, project);
  expect(report.callers).toContainEqual({ symbol: "k01", kind: expect.any(String), path: "config/app.json", removed: true, callers: [{ path: "src/use.ts", tests: [] }], moreCallers: 0 });
});
