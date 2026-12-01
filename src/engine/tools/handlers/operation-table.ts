// The operation table: the record's operations by name, each with the input schema it enforces
// and a description telling an agent when to use it. The tool server publishes these as its tools.
// DEFINITIONS, the one constant that holds every operation, is what makes this file long.
import { runningName } from "../../platform/index.ts";
import { type Action, requirePermission } from "../../gates/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import * as feature from "./features.ts";
import * as featureInputs from "./feature-inputs.ts";
import * as feedback from "./feedback.ts";
import * as graph from "./graph.ts";
import * as graphAreas from "./graph-areas.ts";
import * as graphConcepts from "./graph-concepts.ts";
import type { InputSchema } from "../input.ts";
import * as op from "./operations.ts";
import * as review from "./reviews.ts";
import * as reviewInputs from "./review-inputs.ts";
import * as roles from "./roles.ts";
import * as onboard from "./onboard.ts";
import * as settings from "./settings.ts";
import * as skillEval from "./skill-eval.ts";
import * as task from "./tasks.ts";
import * as taskInputs from "./task-inputs.ts";
import * as trail from "./trail.ts";
import * as dryRun from "./dry-run.ts";
import * as truest from "./truest.ts";
import * as truestSchemas from "./truest-schemas.ts";

/**
 * MCP's hints about a tool (modelcontextprotocol.io, Tools), sent in tools/list: readOnlyHint, the
 * call only reads; openWorldHint, the call may reach GitHub or another remote. Both are always
 * stated, since a client takes a missing openWorldHint as true. Hints for the client, never the guard.
 */
export type ToolAnnotations = { readonly readOnlyHint: boolean; readonly openWorldHint: boolean };

type OperationBody = {
  description: string;
  inputSchema: InputSchema;
  annotations: ToolAnnotations;
  /** Returns the result, or a promise of it for an operation that waits, such as running checks. */
  run(store: Store, actor: Actor, input: unknown, context: task.OperationContext): unknown;
};

/**
 * The action in the permission table a call takes, or the actions read from its input; the
 * operation runs only for a role that may take each. An operation whose actions come from its
 * input lists every action it can need in `possibleActions`, so a tool list can tell which roles
 * may call it at all.
 */
export type Operation = OperationBody &
  ({ action: Action } | { action: (input: unknown) => readonly Action[]; possibleActions: readonly Action[] });

const DEFINITIONS = {
  issue_create: {
    action: "issue.create",
    description:
      "Record a new issue when the Human asks to note, file or track work, or when you find work that should not be lost. Returns its id.",
    inputSchema: op.issueCreateSchema,
    run: op.issueCreate,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  issue_list: {
    action: "record.read",
    description:
      "List the record's issues, newest first: the open ones, or the closed ones or all. Use it when the Human asks what work is open, and before planning. One page per call; the answer says how to read the next.",
    inputSchema: op.issueListSchema,
    run: op.issueList,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_get: {
    action: "record.read",
    description:
      "Read one issue with all its notes and decisions; the newest decision is in force. Use it before working on or discussing an issue.",
    inputSchema: op.issueGetSchema,
    run: op.issueGet,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_update: {
    action: "issue.update",
    description:
      "Change an issue: close it when its work is done or dropped, reopen it, or change its title, body or milestone. Only the fields you pass change.",
    inputSchema: op.issueUpdateSchema,
    run: op.issueUpdate,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  issue_note: {
    action: "issue.note",
    description:
      "Add a note or a decision to an issue. Record a decision whenever the Human and you settle how something will be done; the newest one is in force.",
    inputSchema: op.discussionAppendSchema,
    run: op.discussionAppend,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  issue_search: {
    action: "record.read",
    description:
      "Search the record's issues, notes, decisions, tasks and design docs by words, for ranked snippets. Use it to find earlier work or a decision before asking the Human again.",
    inputSchema: op.searchSchema,
    run: op.search,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_history: {
    action: "record.read",
    description:
      "Show every recorded change to one issue or discussion entry, oldest first, with who made each.",
    inputSchema: op.historySchema,
    run: op.history,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  feature_start: {
    action: "feature.start",
    description:
      "Start a feature branch for one topic, before its first task: tmb cuts it from the base branch's latest commit and records it. Its tasks fold back into it; one pull request when the topic is done, earlier only if another branch needs its code. For the planner.",
    inputSchema: featureInputs.featureStartSchema,
    run: feature.featureStart,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_update: {
    action: "feature.update",
    description:
      "Merge the base branch (from origin, or the local one when ahead) into a feature branch with a merge commit, never a rebase, and push it. Call it before starting the reviewer and whenever the base moved. A conflict changes nothing and names the files: settle it in a task, or raise it to the Human. For the planner.",
    inputSchema: featureInputs.featureUpdateSchema,
    run: feature.featureUpdate,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_drop: {
    action: "feature.drop",
    description:
      "End a feature branch tmb saw no merge of, with the reason. Refused while its pull request is open (the Human closes it first) or a task on it is open or in review. The git branch is kept. For the planner.",
    inputSchema: featureInputs.featureDropSchema,
    run: feature.featureDrop,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_list: {
    action: "record.read",
    description:
      "List the feature branches, each with its base branch and commit, its state and its tasks' ids; one whose pull request ended, or that the local base holds, moves to merged or closed first. Use it before task_start to pick the branch.",
    inputSchema: featureInputs.featureListSchema,
    run: feature.featureList,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  feature_brief: {
    action: "record.read",
    description:
      "Read a feature branch's review brief: where it leaves the base branch, its tip, each task's commits as review groups, every review and waiver, and whether one covers the tip. The reviewer reads it first; the planner before feature_pr.",
    inputSchema: reviewInputs.featureBriefSchema,
    run: review.featureBrief,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  review_feature: {
    action: "review.record",
    description:
      "Record your verdict on a feature branch at the tip you reviewed: pass when no finding blocks, fail with each blocking finding. It counts only for that commit. For the reviewer.",
    inputSchema: reviewInputs.reviewRecordSchema,
    run: review.reviewRecord,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_waive: {
    action: "feature.waive",
    get description() {
      return `Waive a feature branch's review at its tip, with the reason, so its pull request may open unreviewed. Only the Human waives, with \`${runningName()} feature waive <name> --reason <text>\`; an agent is refused.`;
    },
    inputSchema: reviewInputs.featureWaiveSchema,
    run: review.featureWaive,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_pr: {
    action: "feature.pr",
    description:
      "Open a feature branch's one pull request into the base branch: tmb pushes the branch and opens it with the GitHub command line; with no remote, the branch is recorded ready and the answer gives the local merge command. Refused unless the reviewer passed the tip or the Human waived its review. For the planner.",
    inputSchema: reviewInputs.featurePrSchema,
    run: review.featurePr,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_start: {
    action: "task.start",
    description:
      "Start a task on an open issue once its spec is written. tmb cuts its branch from its feature branch's tip (the base branch in truest mode), adds its worktree and returns the brief, with the task_id=<id> line for the worker's prompt and the open tasks sharing its files: a clash on the same lines reopens the later task. For the planner.",
    inputSchema: taskInputs.taskStartSchema,
    run: task.taskStart,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_brief: {
    action: "record.read",
    description:
      "Read one task's brief: its spec, its worktree, branch and project folder, and every check that must pass before it closes. A worker reads it first and works only in that folder.",
    inputSchema: taskInputs.taskBriefSchema,
    run: task.taskBrief,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  task_close: {
    action: "task.close",
    description:
      "Close a task once its work is committed: tmb runs the project's and the task's checks on the commit and refuses on a failure, naming the check and its output's end. On a pass it folds the commit into the feature branch, rebasing and checking again if it moved, removes the task's worktree and pushes; in truest mode it leaves the task in review. The worker closes its own task; the planner its docs tasks, or a worker's with a reason.",
    inputSchema: taskInputs.taskCloseSchema,
    run: task.taskClose,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  review_task: {
    action: "review.record",
    description:
      "Record your verdict on a truest task at the commit its brief shows: pass when no finding blocks, fail with each blocking finding, which reopens the task. It counts only for that commit. For the reviewer.",
    inputSchema: truestSchemas.taskReviewSchema,
    run: truest.taskReview,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_waive: {
    action: "task.waive",
    get description() {
      return `Waive a truest task's review at its commit, with the reason, so its pull request may open unreviewed. Only the Human waives, with \`${runningName()} task waive <id> --reason <text>\`; an agent is refused.`;
    },
    inputSchema: truestSchemas.taskWaiveSchema,
    run: truest.taskWaive,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_pr: {
    action: "task.pr",
    description:
      "Open a truest task's own pull request, once the reviewer passed its commit or the Human waived its review. If the base moved, tmb rebases and checks again first: a changed patch needs a new review, a conflict reopens the task. With no remote, the task is recorded ready and the answer gives the Human the local merge command. For the planner.",
    inputSchema: truestSchemas.taskPrSchema,
    run: truest.taskPr,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_drop: {
    action: "task.drop",
    description:
      "Drop an open or in-review task whose approach is wrong or that nobody will finish, with the reason. tmb removes its worktree unless it holds uncommitted work, and keeps its branch while it has commits. For the planner.",
    inputSchema: taskInputs.taskDropSchema,
    run: task.taskDrop,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  task_list: {
    action: "record.read",
    description:
      "List the tasks, open ones unless you ask for another state, each with its state, branch, worktree, files and, once closed, its commit. Use it before task_start to see which tasks hold the same files.",
    inputSchema: taskInputs.taskListSchema,
    run: task.taskList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  trajectory_runs: {
    action: "record.read",
    description:
      "List the agent runs tmb recorded, newest first, with role, task, models, start, end and how each ended. Use it to see what is running or never ended, before you leave, resume or drop it. One page per call; the answer says how to read the next.",
    inputSchema: trail.runListSchema,
    run: trail.runList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  task_history: {
    action: "record.read",
    description:
      "Show one task's whole trail, oldest first: start, close attempts with their checks' results, pushes, runs, reviews, waivers, gate denials, drop and replacement. Use it when a task failed or stalled, to find the cause and tell a second failure for one cause.",
    inputSchema: trail.taskHistorySchema,
    run: trail.taskHistory,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  check_dry_run: {
    action: "checks.dry-run",
    description:
      "Run the project's checks, and any commands you add, on a feature branch's tip or the base branch, in a throwaway worktree; nothing is recorded. Use it before task_start, to see each check pass where the task will be cut. For the planner.",
    inputSchema: dryRun.checkDryRunSchema,
    run: dryRun.checkDryRun,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  settings_get: {
    action: "record.read",
    description:
      "Read the project's settings, which are still empty, and what tmb detects in the project as a start for a recommendation. Use it before settings_set.",
    inputSchema: settings.settingsGetSchema,
    run: settings.settingsGet,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  settings_set: {
    action: settings.settingsSetActions,
    possibleActions: ["settings.set", "settings.review-mode"],
    description:
      "Set the project's settings; only those you pass change. Use it when a session starts with them empty, to apply the ones you recommend, and when the Human asks to change one. For the planner.",
    inputSchema: settings.settingsSetSchema,
    run: settings.settingsSet,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  settings_questions: {
    action: "record.read",
    description:
      "Read onboarding's questions for the Human, laid out for your host's question UI with the stored or recommended option first, and tmb's values for empty settings with no question. Use it when the review mode is not set or an answer changes; then settings_answer.",
    inputSchema: onboard.onboardQuestionsSchema,
    run: onboard.onboardQuestions,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  settings_answer: {
    action: () => onboard.ONBOARD_ANSWER_ACTIONS,
    possibleActions: onboard.ONBOARD_ANSWER_ACTIONS,
    description:
      "Store the Human's answers to settings_questions in one call; when one is not an answer its question takes, nothing is stored. Only answers the Human gave, never your own. For the planner.",
    inputSchema: onboard.onboardAnswerSchema,
    run: onboard.onboardAnswer,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_roles: {
    action: "record.read",
    description:
      "List each role's actions in this project: tmb's defaults with the project's changes, and each role the project created. Use it when the Human asks who may do what, and before changing a role.",
    inputSchema: roles.roleListSchema,
    run: roles.roleList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  team_role_change: {
    action: "permissions.manage",
    description:
      "Grant or revoke one action for worker or a role the project created, when the Human asks or a role you created needs it. Refused for the Human's actions, removing tmb, your own role, and an action you do not hold.",
    inputSchema: roles.roleChangeSchema,
    run: roles.roleChange,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_role_create: {
    action: "team.role_create",
    description:
      "Create a role for an agent the project needs, such as a designer. tmb records it and writes its agent file, so you can start that agent by its name. Refused for a name tmb keeps, a role that exists, and an action you may not grant.",
    inputSchema: roles.roleCreateSchema,
    run: roles.roleCreate,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_role_delete: {
    action: "team.role_delete",
    description:
      "Delete a role the project created when its work is over or it was a mistake: tmb revokes its actions and removes its agent file. tmb's own roles are never deleted.",
    inputSchema: roles.roleDeleteSchema,
    run: roles.roleDelete,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_map: {
    action: "code_graph.read",
    description:
      "Show the project from tmb's code graph: its directories and files, each with a short summary and its symbol count. Use it at the start of planning instead of listing files.",
    inputSchema: graph.graphMapSchema,
    run: graph.graphMap,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_find: {
    action: "code_graph.read",
    description:
      "Find where something lives: a symbol by name, a file by path, or words matched against names, docs and summaries. Returns ranked hits with paths and lines.",
    inputSchema: graph.graphFindSchema,
    run: graph.graphFind,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_symbol: {
    action: "code_graph.read",
    description:
      "Look up a symbol, or a file by path, in the code graph: where it is defined, its callers or importers, its calls and its tests. References link only on proof; the rest are listed as unresolved. Use it before changing something, to see what may break.",
    inputSchema: graph.graphSymbolSchema,
    run: graph.graphSymbol,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_scope: {
    action: "code_graph.read",
    description:
      "Draft a task's scope from an objective and anchors: the files in scope and why, the tests covering them, the concepts anchored there and a draft file list for task_start. With neither task_id nor feature it reads the one open feature branch; freshness says which. For the planner, instead of reading files.",
    inputSchema: graph.graphScopeSchema,
    run: graph.graphScope,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_concept_set: {
    action: "code_graph.write",
    description:
      "Record a flow or a rule in the code graph, anchored to the files and symbols that carry it out, so later sessions find the design. Anchors must exist on the base branch; a rebuild marks one whose code is gone as broken.",
    inputSchema: graphConcepts.graphConceptUpsertSchema,
    run: graphConcepts.graphConceptUpsert,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_concepts: {
    action: "code_graph.read",
    description: "List the concepts recorded in the code graph, or read one by name, with each one's anchors and whether its code still exists.",
    inputSchema: graphConcepts.graphConceptsSchema,
    run: graphConcepts.graphConcepts,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_area_set: {
    action: "code_graph.write",
    description:
      "Write an area, a part of the project such as billing: the path patterns it holds and leaves out, and a purpose. Cards then name it, and find and scope can filter by it. A pattern matching no file is refused; \"tests\" is built in. For the planner, at onboarding and when the parts change.",
    inputSchema: graphAreas.graphAreaUpsertSchema,
    run: graphAreas.graphAreaUpsert,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_area_remove: {
    action: "code_graph.write",
    description: "Remove an area of the project that no longer fits, by name. \"tests\" is built in and stays. For the planner.",
    inputSchema: graphAreas.graphAreaRemoveSchema,
    run: graphAreas.graphAreaRemove,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_areas: {
    action: "code_graph.read",
    description:
      "List the project's areas with their patterns, file counts and whether each still matches (broken, or for review when its size moved by over a quarter), and the files in no area.",
    inputSchema: graphAreas.graphAreasSchema,
    run: graphAreas.graphAreas,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_miss: {
    action: "code_graph.read",
    description:
      "Report a code graph lookup that answered wrong or missed what you then found another way, so the graph's value can be measured. Lookups that find nothing are recorded on their own.",
    inputSchema: graph.graphMissSchema,
    run: graph.graphMiss,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  skill_eval: {
    action: "skill.eval",
    description:
      "Start an evaluation of a skill folder after writing or changing a skill: the host runs each evals/ case with and without the skill and judges both. tmb first checks SKILL.md and the evals/ cases against the skill format, refusing each problem with its fix. Returns a run_id for skill_eval_report. Refused on a host with no skill evaluation. For the planner.",
    inputSchema: skillEval.skillEvalSchema,
    run: skillEval.skillEval,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  skill_eval_report: {
    action: "skill.eval",
    description:
      "Read a skill evaluation by its run_id: while it runs, how long so far; once done, each case's scores with and without the skill, the deltas and the report's path, or why it failed. Refused on a host with no skill evaluation. For the planner.",
    inputSchema: skillEval.skillEvalReportSchema,
    run: skillEval.skillEvalReport,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  feedback_draft: {
    action: "feedback.send",
    description:
      "Draft a bug report about tmb when a tmb tool or command failed in a way that looks like tmb's fault, not the project's. tmb adds its version, OS, host and error, cleans paths and secrets, and returns it unsent. Refused when the feedback program is off. For the planner.",
    inputSchema: feedback.feedbackDraftSchema,
    run: feedback.feedbackDraft,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feedback_send: {
    action: "feedback.send",
    description:
      "Send a report feedback_draft drafted, only after the Human read it whole and said yes: a public issue on tmb's repo from their GitHub account, or the filled-in bug form. Refused without that yes and in a run where no one can answer. For the planner.",
    inputSchema: feedback.feedbackSendSchema,
    run: feedback.feedbackSend,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
} as const satisfies Record<string, Operation>;

export type OperationName = keyof typeof DEFINITIONS;

/** Each operation runs only for a role that may take its action. */
function guarded(operation: Operation): Operation {
  return {
    ...operation,
    run(store, actor, input, context) {
      const actions = typeof operation.action === "function" ? operation.action(input) : [operation.action];
      if (actions.length > 0) {
        const changes = roles.changesInForce(store);
        for (const action of actions) requirePermission(actor, action, changes);
      }
      return operation.run(store, actor, input, context);
    },
  };
}

export const OPERATIONS = Object.fromEntries(
  Object.entries(DEFINITIONS).map(([name, operation]) => [name, guarded(operation)]),
) as typeof DEFINITIONS;

export function isOperationName(name: unknown): name is OperationName {
  return typeof name === "string" && Object.hasOwn(OPERATIONS, name);
}

/** Every action a call of `operation` can need: its one action, or each its input can name. */
export function possibleActionsOf(operation: Operation): readonly Action[] {
  return "possibleActions" in operation ? operation.possibleActions : [operation.action];
}

/**
 * The tools a role holding `actions` may never call: those whose every possible action it lacks.
 * A tool whose action depends on its input stays when the role holds any action it can need; the
 * call-time gate then decides on the input.
 */
export function toolsOutOfReach(actions: ReadonlySet<Action>): OperationName[] {
  return (Object.keys(DEFINITIONS) as OperationName[]).filter((name) => !possibleActionsOf(DEFINITIONS[name]).some((action) => actions.has(action)));
}
