// A task's and a feature branch's layer that a newer reader wrote are left as they are too, or
// rebuilt when this program's own code-graph was chosen by name.
import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import * as graph from "../../../../src/engine/graph/index.ts";
import { indexProject } from "../../../../src/engine/index.ts";
import { downstreamCallers } from "../../../../src/engine/tools/handlers/close-reports.ts";
import { openView, type ViewTarget } from "../../../../src/engine/workspace/fresh.ts";
import { chooseCodeGraph } from "../../../lib/code-graph-release.ts";
import { git } from "../../../lib/git.ts";
import { FEATURE, PLANNER, context, project, spec, store, useTaskProject } from "../tools/handlers/tasks-fixtures.ts";
import { taskStart } from "../../../../src/engine/tools/handlers/tasks.ts";

setDefaultTimeout(30_000);
useTaskProject();

async function read(target: ViewTarget) {
  const view = await openView(project, store, target);
  view.db.close();
  return view.freshness;
}

function commitIn(dir: string, file: string, text: string): string {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
  git(dir, "add", "-f", file);
  git(dir, "commit", "-q", "-m", file);
  return git(dir, "rev-parse", "HEAD").trim();
}

function markNewer(): void {
  const db = graph.openGraphDb(project);
  try {
    db.query("UPDATE layers SET extractor = ?").run(graph.EXTRACTOR_VERSION + 1);
  } finally {
    db.close();
  }
}

describe("task and feature layers a newer reader wrote", () => {
  test("are answered from unchanged, each naming its own commit, and the close says why it lists no callers", async () => {
    commitIn(project, "src/lib/price.ts", "export function price() {}\n");
    git(project, "branch", "-f", FEATURE, "main");
    await indexProject(project, store, { rebuild: false });
    const started = taskStart(store, PLANNER, spec({ files: ["src/lib"] }), context());
    const first = commitIn(started.worktree, "src/lib/one.ts", "export function one() {}\n");
    await read({ taskId: started.id });
    const tip = (await read({ feature: FEATURE })).feature!.commit;
    markNewer();
    const head = commitIn(started.worktree, "src/lib/two.ts", "export function two() {}\n");
    git(project, "branch", "-f", FEATURE, head);

    const spy = spyOn(graph, "buildLayer");
    try {
      const task = await read({ taskId: started.id });
      expect(task.task).toEqual({ id: started.id, commit: first });
      expect(task.newerReader).toContain("wrote this graph");
      const feature = await read({ feature: FEATURE });
      expect(feature.feature!.commit).toBe(tip);
      expect(feature.newerReader).toContain("wrote this graph");
      const row = store.getTask(started.id)!;
      const report = await downstreamCallers(store, row, row.baseCommit!, head, project);
      expect(report.callers).toBeNull();
      expect(report.why).toContain("wrote this graph");
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test("are rebuilt at their newest commit once an older code-graph was chosen by name, and the close lists callers again", async () => {
    commitIn(project, "src/lib/price.ts", "export function price() {}\n");
    git(project, "branch", "-f", FEATURE, "main");
    await indexProject(project, store, { rebuild: false });
    const started = taskStart(store, PLANNER, spec({ files: ["src/lib"] }), context());
    await read({ taskId: started.id });
    await read({ feature: FEATURE });
    markNewer();
    const head = commitIn(started.worktree, "src/lib/two.ts", "export function two() {}\n");
    git(project, "branch", "-f", FEATURE, head);

    const undo = chooseCodeGraph("0.1.0-dev.30.gh101");
    try {
      expect(await read({ taskId: started.id })).toMatchObject({ task: { id: started.id, commit: head }, newerReader: null });
      expect(await read({ feature: FEATURE })).toMatchObject({ feature: { commit: head }, newerReader: null });
      const db = graph.openGraphDb(project);
      try {
        expect(db.query("SELECT DISTINCT extractor FROM layers").all()).toEqual([{ extractor: graph.EXTRACTOR_VERSION }]);
      } finally {
        db.close();
      }
      const row = store.getTask(started.id)!;
      expect((await downstreamCallers(store, row, row.baseCommit!, head, project)).callers).not.toBeNull();
    } finally {
      undo();
    }
  });
});
