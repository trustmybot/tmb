// The planner's areas, feature branches and tasks in a test's record, for a test of a module above the
// engine that needs them, so the test imports no engine source.
import { type Actor, type Store } from "../../src/engine/index.ts";
import { featureStart, graphAreaUpsert, issueCreate, taskStart } from "../../src/engine/tools/handlers/index.ts";

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };

type Project = { dir: string; store: Store };

/** Declares a code graph area as the planner does. */
export async function declareArea(project: Project, area: { name: string; purpose: string; include: string[] }): Promise<void> {
  await graphAreaUpsert(project.store, PLANNER, area, { projectDir: project.dir });
}

/** Starts the feature branch `feature` in `area` and one code task on it; returns the task's id and worktree. */
export function startFeatureTask(project: Project, feature: string, area: string): { id: string; worktree: string } {
  const context = { projectDir: project.dir };
  const issueId = issueCreate(project.store, HUMAN, { title: "Planned work" }).id;
  featureStart(project.store, HUMAN, { name: feature, area }, context);
  const task = taskStart(project.store, PLANNER, { issue_id: issueId, kind: "code", intent: "Add a step\n\nAdd a step.", files: ["src"], criteria: ["SC1: the step is added"], feature }, context);
  return { id: task.id, worktree: task.worktree! };
}
