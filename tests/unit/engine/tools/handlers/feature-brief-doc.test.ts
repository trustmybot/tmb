// feature_brief's review groups each carry their task's design doc (trustmybot/tmb#301): the same
// id, title and location task_brief shows, and no doc field for a task that names none.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { OPERATIONS, taskBrief, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import type { Doc } from "../../../../../src/engine/record/index.ts";
import { FEATURE, PLANNER, REVIEWER, WORKER, commitWork, context, spec, store, useTaskProject } from "./tasks-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTaskProject();

const DESIGN = { location: "docs/design/login.md", title: "Login", purpose: "How sign-in works; read before touching auth." };

function addDoc(): Doc {
  return OPERATIONS.doc.run(store, PLANNER, { action: "add", ...DESIGN, body: "Long text the brief leaves out." }, context()) as Doc;
}

/** Starts a task, commits `file` in its worktree and closes it, folding it into the feature branch. */
async function landTask(file: string, fields: Record<string, unknown> = {}): Promise<string> {
  const started = taskStart(store, PLANNER, spec(fields), context());
  commitWork(started.worktree, file);
  await taskClose(store, WORKER, { id: started.id }, context());
  return started.id;
}

async function featureBriefTool(actor = PLANNER): Promise<FeatureBrief> {
  return (await OPERATIONS.feature_brief.run(store, actor, { feature: FEATURE }, context())) as FeatureBrief;
}

describe("feature_brief's groups show each task's doc", () => {
  test("a task naming a doc shows its id, title and location; a task naming none has no doc field", async () => {
    const doc = addDoc();
    const withDoc = await landTask("src/a/one.ts", { doc: doc.id });
    const withoutDoc = await landTask("src/a/two.ts");
    for (const actor of [PLANNER, REVIEWER]) {
      const groups = (await featureBriefTool(actor)).groups;
      expect(groups.map((group) => group.task)).toEqual([withDoc, withoutDoc]);
      expect(groups[0]!.doc).toEqual({ id: doc.id, title: DESIGN.title, location: DESIGN.location });
      expect("doc" in groups[1]!).toBe(false);
    }
  });

  test("the group's doc is the one task_brief shows, and a retired doc is still shown", async () => {
    const doc = addDoc();
    const id = await landTask("src/a/one.ts", { doc: doc.id });
    OPERATIONS.doc.run(store, PLANNER, { action: "retire", id: doc.id }, context());
    const shown = { id: doc.id, title: DESIGN.title, location: DESIGN.location };
    expect(taskBrief(store, WORKER, { id }, context()).doc).toEqual(shown);
    expect((await featureBriefTool()).groups[0]!.doc).toEqual(shown);
  });
});
