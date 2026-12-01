// The operation table: the record's operations by name, each with the input schema it enforces
// and a description telling an agent when to use it. The tool server publishes these as its tools.
// DEFINITIONS, the one constant that holds every operation, is what makes this file long.
import { runningName } from "../../platform/index.ts";
import { type Action, requirePermission } from "../../gates/index.ts";
import { type Actor, isConsultant, type Store } from "../../record/index.ts";
import * as docs from "./docs.ts";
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
import * as workflowScan from "./workflow-scan.ts";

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
      "Record an issue when the Human asks to note, file or track work, or you find work not to lose.",
    inputSchema: op.issueCreateSchema,
    run: op.issueCreate,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  issue_list: {
    action: "record.read",
    description:
      "List issues, newest first or by priority. Use it when the Human asks what is open, and before planning.",
    inputSchema: op.issueListSchema,
    run: op.issueList,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_get: {
    action: "record.read",
    description:
      "Read an issue with its notes and decisions; the newest decision is in force. Use it before working on it.",
    inputSchema: op.issueGetSchema,
    run: op.issueGet,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_update: {
    action: "issue.update",
    description:
      "Close, reopen, edit, label or link an issue; only the fields you pass change.",
    inputSchema: op.issueUpdateSchema,
    run: op.issueUpdate,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  issue_note: {
    action: "issue.note",
    description:
      "Add a note or decision to an issue: a decision whenever you and the Human settle how to do something; the newest is in force.",
    inputSchema: op.discussionAppendSchema,
    run: op.discussionAppend,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  issue_search: {
    action: "record.read",
    description:
      "Search issues, notes, decisions, tasks and design docs by words, for ranked snippets. Use it to find earlier work or a decision before asking the Human.",
    inputSchema: op.searchSchema,
    run: op.search,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_history: {
    action: "record.read",
    description:
      "Show every recorded change to an issue or discussion entry, oldest first, and who made it.",
    inputSchema: op.historySchema,
    run: op.history,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  doc: {
    action: docs.docActions,
    possibleActions: docs.DOC_POSSIBLE_ACTIONS,
    description:
      "Record design docs: add, update, retire or list them, each saying where a design lives and its purpose. Use it when a design is written, moves or ends; task_start's doc names the one a task implements.",
    inputSchema: docs.docSchema,
    run: docs.doc,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  feature_start: {
    action: "feature.start",
    description:
      "Start a feature branch for one topic before its first task, cut from the base branch's latest commit. Its tasks fold into it; one pull request when the topic is done.",
    inputSchema: featureInputs.featureStartSchema,
    run: feature.featureStart,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_update: {
    action: "feature.update",
    description:
      "Merge the base branch (origin's, or the local one when ahead) into a feature branch by a merge commit and push it, before the reviewer starts and when the base moved. A conflict changes nothing and names the files: settle it in a task or ask the Human.",
    inputSchema: featureInputs.featureUpdateSchema,
    run: feature.featureUpdate,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_drop: {
    action: "feature.drop",
    description:
      "End a feature branch tmb saw no merge of, with the reason; the git branch is kept. Refused while its pull request is open or a task on it is open or in review.",
    inputSchema: featureInputs.featureDropSchema,
    run: feature.featureDrop,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_list: {
    action: "record.read",
    description:
      "List the feature branches with each one's base branch, state and task ids; one whose pull request ended, or that the base holds, turns merged or closed first. Use it before task_start.",
    inputSchema: featureInputs.featureListSchema,
    run: feature.featureList,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  feature_brief: {
    action: "record.read",
    description:
      "Read a feature branch's review brief: its base and tip, each task's commits as review groups, every review and waiver, and whether one covers the tip. The reviewer reads it first.",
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
      return `Waive a feature branch's review at its tip, with the reason, so its pull request may open unreviewed. Only the Human waives (\`${runningName()} feature waive\`); agents are refused.`;
    },
    inputSchema: reviewInputs.featureWaiveSchema,
    run: review.featureWaive,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_pr: {
    action: "feature.pr",
    description:
      "Open a feature branch's one pull request into the base branch: tmb pushes it and opens it with gh; with no remote, gives the local merge command. Refused unless the reviewer passed the tip or the Human waived it.",
    inputSchema: reviewInputs.featurePrSchema,
    run: review.featurePr,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_start: {
    action: "task.start",
    description:
      "Start a task on an open issue once its spec is written: tmb cuts its branch from the feature branch's tip (truest: the base) and adds its worktree. Returns the brief with the task_id=<id> line for the worker's prompt, and open tasks sharing its files.",
    inputSchema: taskInputs.taskStartSchema,
    run: task.taskStart,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_brief: {
    action: "record.read",
    description:
      "Read a task's brief: spec, worktree, branch, project folder and every check its close runs. A worker reads it first and works only in that folder.",
    inputSchema: taskInputs.taskBriefSchema,
    run: task.taskBrief,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  task_close: {
    action: "task.close",
    description:
      "Close a task once its work is committed: tmb runs the project's and task's checks on the commit, refusing on a failure. A pass folds it into the feature branch (rebased and rechecked if it moved), removes the worktree and pushes; truest mode leaves it in review. The worker closes its task; the planner its docs tasks, or a worker's with a reason.",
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
      return `Waive a truest task's review at its commit, with the reason, so its pull request may open unreviewed. Only the Human waives (\`${runningName()} task waive\`); agents are refused.`;
    },
    inputSchema: truestSchemas.taskWaiveSchema,
    run: truest.taskWaive,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_pr: {
    action: "task.pr",
    description:
      "Open a truest task's pull request once the reviewer passed its commit or the Human waived it. A moved base is rebased and rechecked first; a changed patch needs a new review, a conflict reopens the task. With no remote, gives the local merge command.",
    inputSchema: truestSchemas.taskPrSchema,
    run: truest.taskPr,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_drop: {
    action: "task.drop",
    description:
      "Drop an open or in-review task whose approach is wrong or that nobody will finish, with the reason. tmb removes its worktree unless it holds uncommitted work; a branch with commits stays.",
    inputSchema: taskInputs.taskDropSchema,
    run: task.taskDrop,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  task_list: {
    action: "record.read",
    description:
      "List tasks with state, branch, worktree, files and, once closed, commit. Use it before task_start to see which tasks hold the same files.",
    inputSchema: taskInputs.taskListSchema,
    run: task.taskList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  trajectory_runs: {
    action: "record.read",
    description:
      "List the agent runs tmb recorded, newest first, with role, task, times and how each ended. Use it to see what runs or never ended.",
    inputSchema: trail.runListSchema,
    run: trail.runList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  task_history: {
    action: "record.read",
    description:
      "Show one task's whole trail, oldest first: close attempts with check results, pushes, runs, reviews, waivers, gate denials and drop. Use it when a task failed or stalled.",
    inputSchema: trail.taskHistorySchema,
    run: trail.taskHistory,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  check_dry_run: {
    action: "checks.dry-run",
    description:
      "Run the project's checks, plus commands you add, on a feature branch's tip or the base branch in a throwaway worktree, recording nothing. Use it before task_start, to see the checks pass there.",
    inputSchema: dryRun.checkDryRunSchema,
    run: dryRun.checkDryRun,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  settings_get: {
    action: "record.read",
    description:
      "Read the project's settings and what tmb detects, as a start for a recommendation. Use it before settings_set.",
    inputSchema: settings.settingsGetSchema,
    run: settings.settingsGet,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  settings_set: {
    action: settings.settingsSetActions,
    possibleActions: ["settings.set", "settings.review-mode"],
    description:
      "Set the project's settings; only those you pass change. Use it to apply your recommendations to empty ones, and when the Human asks to change one.",
    inputSchema: settings.settingsSetSchema,
    run: settings.settingsSet,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  settings_questions: {
    action: "record.read",
    description:
      "Read onboarding's questions for the Human, laid out for your host's question UI, recommended option first: the workflow card from a repo scan, issue sync, role models, a workspace's repos card, " +
      "and tmb's values for empty settings without a question. Use it when the review mode is unset or an answer changes; then settings_answer.",
    inputSchema: onboard.onboardQuestionsSchema,
    run: onboard.onboardQuestions,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  settings_workflow_scan: {
    action: "record.read",
    description:
      "Scan one repo's branches, remotes, tags and, with gh signed in, merged pull requests. " +
      "Use it to judge the workflow card's recommendation. Returns the facts, the sources it could not read, the recommended preset and its review mode.",
    inputSchema: workflowScan.workflowScanSchema,
    run: workflowScan.workflowScan,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  settings_answer: {
    action: () => onboard.ONBOARD_ANSWER_ACTIONS,
    possibleActions: onboard.ONBOARD_ANSWER_ACTIONS,
    description:
      "Store the Human's answers to settings_questions in one call, a card's preset as its review mode; if one is not an answer its question takes, none is stored. Only the Human's answers, never yours.",
    inputSchema: onboard.onboardAnswerSchema,
    run: onboard.onboardAnswer,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_roles: {
    action: "record.read",
    description:
      "List each role's actions: tmb's defaults with the project's changes, and the roles it created. Use it when the Human asks who may do what, and before changing a role.",
    inputSchema: roles.roleListSchema,
    run: roles.roleList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  team_role_change: {
    action: "permissions.manage",
    description:
      "Grant or revoke one action for worker or a role the project created, when the Human asks or such a role needs it. Refused for the Human's actions, removing tmb, your own role, and an action you do not hold.",
    inputSchema: roles.roleChangeSchema,
    run: roles.roleChange,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_role_create: {
    action: "team.role_create",
    description:
      "Create a role for an agent the project needs, such as a designer: tmb records it and writes its agent file, to start that agent by name. Refused for a name tmb keeps, an existing role, and an action you may not grant.",
    inputSchema: roles.roleCreateSchema,
    run: roles.roleCreate,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_role_delete: {
    action: "team.role_delete",
    description:
      "Delete a role the project created when its work is over or it was a mistake: tmb revokes its actions and removes its agent file.",
    inputSchema: roles.roleDeleteSchema,
    run: roles.roleDelete,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_map: {
    action: "code_graph.read",
    description:
      "Show the project's directories and files from the code graph, each with a summary and symbol count. Use it to start planning.",
    inputSchema: graph.graphMapSchema,
    run: graph.graphMap,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_find: {
    action: "code_graph.read",
    description:
      "Find where something lives: a symbol by name, a file by path, or words matched against names, docs and summaries; ranked hits with paths, lines.",
    inputSchema: graph.graphFindSchema,
    run: graph.graphFind,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_symbol: {
    action: "code_graph.read",
    description:
      "Look up a symbol, or a file by path, in the code graph: its definition, callers or importers, calls, tests and the issues whose tasks changed its file; references link only on proof. Use it before a change, to see what may break.",
    inputSchema: graph.graphSymbolSchema,
    run: graph.graphSymbol,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_scope: {
    action: "code_graph.read",
    description:
      "Draft a task's scope from an objective and anchors: the files and why, their tests, concepts anchored there and a file list for task_start. Without task_id or feature it reads the one open feature branch. For the planner, instead of reading files.",
    inputSchema: graph.graphScopeSchema,
    run: graph.graphScope,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_concept_set: {
    action: "code_graph.write",
    description:
      "Record a flow or rule in the code graph, anchored to the files and symbols carrying it out and optionally its design page, so later sessions find it. Anchors and page must be on the base.",
    inputSchema: graphConcepts.graphConceptUpsertSchema,
    run: graphConcepts.graphConceptUpsert,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_concepts: {
    action: "code_graph.read",
    description: "List the code graph's concepts or read one by name, with anchors, design page and whether they still exist.",
    inputSchema: graphConcepts.graphConceptsSchema,
    run: graphConcepts.graphConcepts,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_area_set: {
    action: "code_graph.write",
    description:
      "Write an area, a part of the project such as billing: its path patterns in and out and a purpose; find and scope filter by it. A pattern matching no file is refused. For the planner, at onboarding and when the parts change.",
    inputSchema: graphAreas.graphAreaUpsertSchema,
    run: graphAreas.graphAreaUpsert,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_area_remove: {
    action: "code_graph.write",
    description: "Remove an area that no longer fits, by name. \"tests\" is built in and stays.",
    inputSchema: graphAreas.graphAreaRemoveSchema,
    run: graphAreas.graphAreaRemove,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_areas: {
    action: "code_graph.read",
    description:
      "List the areas with patterns, file counts and whether each still matches, and the files in no area.",
    inputSchema: graphAreas.graphAreasSchema,
    run: graphAreas.graphAreas,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_miss: {
    action: "code_graph.read",
    description:
      "Report a code graph lookup that answered wrong or missed what you found another way, to measure the graph's value. Empty lookups are recorded already.",
    inputSchema: graph.graphMissSchema,
    run: graph.graphMiss,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  skill_eval: {
    action: "skill.eval",
    description:
      "Evaluate a skill folder after changing it: the host runs each evals/ case with and without the skill and judges both, once SKILL.md and the cases pass the skill format. Returns a run_id for skill_eval_report. Refused on a host with no skill evaluation.",
    inputSchema: skillEval.skillEvalSchema,
    run: skillEval.skillEval,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  skill_eval_report: {
    action: "skill.eval",
    description:
      "Read a skill evaluation by its run_id: while running, its time so far; once done, each case's scores with and without the skill, the deltas and the report's path, or why it failed.",
    inputSchema: skillEval.skillEvalReportSchema,
    run: skillEval.skillEvalReport,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  feedback_draft: {
    action: "feedback.send",
    description:
      "Draft a bug report when a tmb tool or command failed by tmb's apparent fault: tmb adds its version, OS, host and error, cleans paths and secrets, and returns it unsent. Refused when the feedback program is off.",
    inputSchema: feedback.feedbackDraftSchema,
    run: feedback.feedbackDraft,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feedback_send: {
    action: "feedback.send",
    description:
      "Send a report feedback_draft drafted, only after the Human read it whole and said yes: a public issue on tmb's repo from their GitHub account, or the filled-in bug form. Refused without that yes.",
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
        const consultant = actor.kind === "agent" && isConsultant(store, actor.role);
        for (const action of actions) requirePermission(actor, action, changes, consultant);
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
