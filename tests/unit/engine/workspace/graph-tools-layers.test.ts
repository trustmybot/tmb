// Once a base layer has its language tools, the task and feature layers follow at their next read.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bringGraphTools, indexProject } from "../../../../src/engine/index.ts";
import * as graph from "../../../../src/engine/graph/index.ts";
import { taskStart } from "../../../../src/engine/tools/handlers/tasks.ts";
import { openView, type ViewTarget } from "../../../../src/engine/workspace/fresh.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles } from "../../../lib/project.ts";
import { FEATURE, PLANNER, context, project, spec, store, useTaskProject } from "../tools/handlers/tasks-fixtures.ts";

setDefaultTimeout(30_000);
useTaskProject();

async function note(target: ViewTarget): Promise<string | null> {
  const view = await openView(project, store, target);
  const found = graph.layerRow(view.db, view.layer)!.strategy_note;
  view.db.close();
  return found;
}

test("a task's and a feature branch's layer follow the rebuilt base layer", async () => {
  const state = mkdtempSync(path.join(tmpdir(), "tmb-graph-tools-state-"));
  try {
    writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
    setEnv("TMB_STATE_DIR", state);
    setEnv("TMB_NO_UPDATE", "0");
    commitFiles(project, { "src/lib/price.ts": "export function price() {}\n" });
    git(project, "branch", "-f", FEATURE, "main");
    await indexProject(project, store, { rebuild: false });
    const started = taskStart(store, PLANNER, spec({ files: ["src/lib"] }), context());
    expect(await note({ taskId: started.id })).toContain("is missing");
    expect(await note({ feature: FEATURE })).toContain("is missing");

    writeFileSync(path.join(state, "tools.json"), "{}");
    await bringGraphTools(project, {
      version: "1",
      startDelayMs: 0,
      index: async (dir, record, options) => {
        const tools = path.join(state, "tools", "typescript");
        mkdirSync(path.dirname(tools), { recursive: true });
        cpSync(path.resolve(import.meta.dir, "../../../../node_modules/typescript5"), tools, { recursive: true });
        return indexProject(dir, record, options);
      },
    });

    expect(await note({})).toBeNull();
    expect(await note({ taskId: started.id })).toBeNull();
    expect(await note({ feature: FEATURE })).toBeNull();
  } finally {
    restoreEnv();
    rmSync(state, { recursive: true, force: true });
  }
});
