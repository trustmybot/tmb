// What `tmb role start` runs: the role's own host, the prompt it opens with and the folder of its work, read from
// the record when it starts and not taken from whoever typed it (ADAPTERS.md, "A worker or reviewer on another host").
import { existsSync } from "node:fs";
import { type HostCommand, roleCommandOf, subagentRolesOf } from "../../team/index.ts";
import { IN_PROGRESS, REVIEWER, type Store, WORKER } from "../../record/index.ts";
import { readSettings } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import type { ReviewStrategy } from "./common.ts";
import { reviewLine, reviewWorktreePath, featureNameInPrompt, takesReview } from "./review-brief.ts";
import { agentNameInPrompt, agentStartLine, roleHostOf } from "./start-on.ts";
import { taskIdInPrompt, taskStartLine } from "./task-brief.ts";

/** A role to start: its name, what it is told, opening with its start line, and for the reviewer the review picked. */
export type RoleStartRequest = { role: string; prompt: string; review?: ReviewStrategy };
/** The host that runs the role, its own run of one prompt, and the folder it runs in. */
export type HostStartPlan = HostCommand & { host: string; folder: string };

const refused = (why: string): HandlerError => new HandlerError("refused", why);

/** The refusal of a prompt whose first line is not the role's start line: what it is, and the forms one takes. */
function notStartLine(role: string, prompt: string): HandlerError {
  const forms = `${taskStartLine("<id>")} for a worker, ${reviewLine("<name>")} for the reviewer, ${agentStartLine("<role>")} for a role the project created`;
  const own = role === WORKER ? `a worker starts with the line ${taskStartLine("<id>")}` : role === REVIEWER ? `the reviewer starts with the line ${reviewLine("<name>")}` : `the ${role} starts with the line ${agentStartLine(role)}`;
  return refused(`${own}, got ${JSON.stringify(prompt.split("\n", 1)[0])}. A start line is ${forms}; what a created role is to do follows it as further arguments`);
}

/** The folder of the work the prompt's start line names. Refuses a line that is not the role's, and work that takes no start now, which the started session could not claim. */
function folderOf(store: Store, projectDir: string, role: string, prompt: string): string {
  if (role === WORKER) {
    const id = taskIdInPrompt(prompt);
    if (id === null || !prompt.startsWith(taskStartLine(""))) throw notStartLine(role, prompt);
    const task = store.getTask(id);
    if (task === null) throw refused(`no task ${id} is in this project's record`);
    if (task.state !== IN_PROGRESS || task.worktree === null) throw refused(`task ${id} is ${task.state}, so no worker starts on it; reopen it with task_start first`);
    if (!existsSync(task.worktree)) throw refused(`the worktree of task ${id}, ${task.worktree}, is gone; reopen the task with task_start, which makes it again`);
    return task.worktree;
  }
  if (role === REVIEWER) {
    const name = featureNameInPrompt(prompt);
    if (name === null || !prompt.startsWith(reviewLine(""))) throw notStartLine(role, prompt);
    const feature = store.findFeature(name);
    if (feature === null) throw refused(`no feature branch ${name} is in this project's record`);
    const worktree = reviewWorktreePath(projectDir, feature);
    if (!takesReview(feature)) throw refused(`feature branch ${name} is ${feature.state}, so it takes no review`);
    if (!existsSync(worktree)) throw refused(`feature branch ${name} has no review worktree yet; call feature_brief first, which makes it`);
    return worktree;
  }
  if (agentNameInPrompt(prompt) !== role) throw notStartLine(role, prompt);
  return projectDir;
}

/** How the role starts on the host role_hosts names. Throws a refusal naming what is missing. */
export function hostStartPlan(store: Store, projectDir: string, { role, prompt, review }: RoleStartRequest): HostStartPlan {
  if (review !== undefined && role !== REVIEWER) throw refused(`only the reviewer takes a review, not the ${role}`);
  const host = readSettings(store).role_hosts?.[role];
  if (host === undefined) throw refused(`role_hosts names no host for the ${role}, so it starts as the planner's own subagent`);
  roleHostOf(store, role, host);
  const run = subagentRolesOf(store, host).find(({ name }) => name === role);
  if (run === undefined) throw refused(`this project has no role ${role}`);
  const folder = folderOf(store, projectDir, role, prompt);
  return { host, ...roleCommandOf(host)!(run, review === undefined ? prompt : `${prompt}\n\nReview: ${review}.`, folder, projectDir), folder };
}
