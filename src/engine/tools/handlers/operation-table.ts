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
      "Record a new issue in the project's tmb record when the Human asks to note, file or track work, or when you find work that should not be lost. Returns the issue with its id.",
    inputSchema: op.issueCreateSchema,
    run: op.issueCreate,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  issue_list: {
    action: "record.read",
    description:
      "List the open issues in the project's tmb record, newest first, or the closed ones or all when you ask for them. Use it when the Human asks what work is recorded or open, or before planning new work. One call returns at most one page, so a long list stays readable; when more remain, the answer says how many and which offset reads the next page.",
    inputSchema: op.issueListSchema,
    run: op.issueList,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_get: {
    action: "record.read",
    description:
      "Read one issue from the project's tmb record with all its notes and decisions, and the newest decision, which is the one in force. Use it before working on or discussing an issue.",
    inputSchema: op.issueGetSchema,
    run: op.issueGet,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_update: {
    action: "issue.update",
    description:
      "Change an issue in the project's tmb record: close it when its work is done or dropped, reopen it, or change its title, body or milestone. Only the fields you pass change.",
    inputSchema: op.issueUpdateSchema,
    run: op.issueUpdate,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  issue_note: {
    action: "issue.note",
    description:
      "Add a note or a decision to an issue in the project's tmb record. Record a decision whenever the Human and you settle how something will be done; the newest decision replaces the one in force. Use a note for anything else worth keeping.",
    inputSchema: op.discussionAppendSchema,
    run: op.discussionAppend,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  issue_search: {
    action: "record.read",
    description:
      "Search the issues, notes, decisions, tasks and design docs in the project's tmb record by words, and get ranked snippets; a doc hit names no issue. Use it to find earlier work, a past decision or a design before asking the Human again.",
    inputSchema: op.searchSchema,
    run: op.search,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  issue_history: {
    action: "record.read",
    description:
      "Show every recorded change to one issue or discussion entry in the project's tmb record, oldest first, with who made each. Use it to see how an issue reached its current state.",
    inputSchema: op.historySchema,
    run: op.history,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  feature_start: {
    action: "feature.start",
    description:
      "Start a feature branch for one topic's work, before its first task: tmb cuts it from the base branch's latest commit, fetched from origin first unless the local base branch is ahead of it, checking it out nowhere, and records it. Every task is cut from a feature branch and folds back into it when it closes. One branch per topic, and one pull request when the topic is done, earlier only when another branch needs its code. For the planner.",
    inputSchema: featureInputs.featureStartSchema,
    run: feature.featureStart,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_update: {
    action: "feature.update",
    description:
      "Bring the base branch into a feature branch: tmb fetches the base from origin (the local one when it is ahead or there is no origin), merges it into the branch with a merge commit, never a rebase, and pushes the branch as a backup. Call it before you start the reviewer on the branch, and earlier whenever the base moved. A conflict changes nothing and names the files: settle it in a task on the branch, or raise it to the Human. For the planner.",
    inputSchema: featureInputs.featureUpdateSchema,
    run: feature.featureUpdate,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_drop: {
    action: "feature.drop",
    description:
      "End a feature branch without a merge tmb saw, with the reason: one nobody will merge, or one whose work reached the base branch in a way tmb cannot tell (say where it went). An open, closed or ready branch is dropped; one whose pull request is open is refused, since GitHub could still merge it: the Human closes the pull request first. Refused while a task on it is open or in review. The branch is kept, and the answer says how to delete it. A dropped branch takes no task and opens no pull request. For the planner.",
    inputSchema: featureInputs.featureDropSchema,
    run: feature.featureDrop,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_list: {
    action: "record.read",
    description:
      "List the feature branches in the project's tmb record, each with the base branch and commit it was cut from, its state and the ids of its tasks. A feature branch in pr_open whose pull request merged or closed moves to merged or closed first, read through the Human's GitHub command line; a ready one (a repo with no remote) moves to merged once the local base branch holds its tip. Use it before starting a task to see which feature branch it belongs on.",
    inputSchema: featureInputs.featureListSchema,
    run: feature.featureList,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  feature_brief: {
    action: "record.read",
    description:
      "Read a feature branch's review brief: where it leaves the base branch, its tip, each task's commits on it as the groups to review in, every review and Human waiver, and whether a pass or a waiver covers the tip. The reviewer reads it first; the planner reads it before feature_pr.",
    inputSchema: reviewInputs.featureBriefSchema,
    run: review.featureBrief,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  review_feature: {
    action: "review.record",
    description:
      "Record your verdict on a feature branch at the commit you reviewed, its tip: pass when no finding blocks, fail with each blocking finding. A review counts only for that commit, so a branch that moves needs a new one. For the reviewer.",
    inputSchema: reviewInputs.reviewRecordSchema,
    run: review.reviewRecord,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_waive: {
    action: "feature.waive",
    get description() {
      return `Waive the review of a feature branch at its tip, with the reason, so its pull request may open unreviewed. Only the Human waives, from the command line (\`${runningName()} feature waive <name> --reason <text>\`); an agent is refused.`;
    },
    inputSchema: reviewInputs.featureWaiveSchema,
    run: review.featureWaive,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feature_pr: {
    action: "feature.pr",
    description:
      "Open the one pull request of a feature branch into the base branch, once the reviewer passed the branch at its tip or the Human waived the review: tmb pushes the branch to origin and opens the pull request with the GitHub command line. In a repo with no remote nothing is pushed and no pull request opens: the branch is recorded ready, and the answer gives the Human the command to merge it locally. Refused while neither covers the tip. For the planner.",
    inputSchema: reviewInputs.featurePrSchema,
    run: review.featurePr,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_start: {
    action: "task.start",
    description:
      "Start a task on an open issue once its spec is written: its kind (code for a worker, docs for you), the intent, the files it may touch, its success criteria and any checks of its own. tmb cuts the task's branch from the tip of its feature branch, the one named or else the only one open (in truest mode, from the base branch), adds its worktree and returns the brief, with the task_id=<id> line to put in the worker's start prompt, and the open tasks that share one of its files, as information: git merges changes to different lines, and a clash on the same lines reopens the later task. For the planner.",
    inputSchema: taskInputs.taskStartSchema,
    run: task.taskStart,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_brief: {
    action: "record.read",
    description:
      "Read one task's brief: its spec, its worktree and branch, and every check that must pass before it closes. A worker reads it first and works only in that worktree, in its project folder, which is the worktree unless the project is below its repo's top.",
    inputSchema: taskInputs.taskBriefSchema,
    run: task.taskBrief,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  task_close: {
    action: "task.close",
    description:
      "Close a task once its work is committed in its worktree. tmb runs the project's checks and the task's own on the worktree's commit and closes the task only when all pass; otherwise it refuses, naming the failing check and the end of its output. On a pass it folds the commit into the feature branch, first rebasing it and running the checks again when the feature branch moved, removes the task's branch and worktree, and pushes the feature branch to origin as a backup. In truest mode a pass instead leaves the task in review at its commit, worktree kept, for the reviewer and then task_pr. For the worker, which closes its own task. The planner closes its own docs tasks, and may close a worker's task, such as one whose worker ended without closing; then it must pass reason: tmb keeps it as a note on the task's issue, and the record names who closed.",
    inputSchema: taskInputs.taskCloseSchema,
    run: task.taskClose,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  review_task: {
    action: "review.record",
    description:
      "Record your verdict on a truest task at the commit you reviewed, the one its brief shows: pass when no finding blocks, fail with each blocking finding. A fail reopens the task for its worker. A review counts only for that commit. For the reviewer.",
    inputSchema: truestSchemas.taskReviewSchema,
    run: truest.taskReview,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_waive: {
    action: "task.waive",
    get description() {
      return `Waive the review of a truest task at its commit, with the reason, so its pull request may open unreviewed. Only the Human waives, from the command line (\`${runningName()} task waive <id> --reason <text>\`); an agent is refused.`;
    },
    inputSchema: truestSchemas.taskWaiveSchema,
    run: truest.taskWaive,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_pr: {
    action: "task.pr",
    description:
      "Open a truest task's own pull request into the base branch, once the reviewer passed it at its commit or the Human waived the review. When the base branch moved, tmb first rebases the task onto it and runs the checks again: an unchanged patch keeps its review, a changed one needs a new review, a conflict reopens the task. Then tmb pushes the task's branch and opens the pull request with the GitHub command line. In a repo with no remote nothing is pushed and no pull request opens: the task is recorded ready, its worktree goes and its branch stays, and the answer gives the Human the command to merge it locally. For the planner.",
    inputSchema: truestSchemas.taskPrSchema,
    run: truest.taskPr,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  task_drop: {
    action: "task.drop",
    description:
      "Drop a task whose approach is wrong or that nobody will finish, with the reason: it ends without its work, as an open task or a truest task in review. tmb removes its worktree as at a close, unless it holds work nobody committed, and keeps its branch while that holds commits. A new task can name it in task_start's replaces. For the planner.",
    inputSchema: taskInputs.taskDropSchema,
    run: task.taskDrop,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  task_list: {
    action: "record.read",
    description:
      "List the open tasks in the project's tmb record, or those in review, the ready ones (waiting for the Human's local merge in a repo with no remote; one the base branch holds moves to closed first), the closed ones, the dropped ones or all, with each one's state, branch, worktree, files and, once closed, its commit. Use it before starting a task to see which open tasks hold the same files.",
    inputSchema: taskInputs.taskListSchema,
    run: task.taskList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  trajectory_runs: {
    action: "record.read",
    description:
      "List the agent runs tmb recorded, newest first: each run's role, task, models, start and end, and how it ended, finished or stopped. Filter by state, by task or by role. Use it to see what is running, or what never ended after a session start or tmb doctor named unfinished work, before you leave, resume or drop it. One call returns one page; when more remain, the answer says which offset reads the next.",
    inputSchema: trail.runListSchema,
    run: trail.runList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  task_history: {
    action: "record.read",
    description:
      "Show one task's whole trail, oldest first: its start, each close attempt with its check results (command, exit code, duration and the end of its output), closes, pushes, agent runs, review verdicts and waivers of its commit, the gate's denials that name it, its drop, and any task started to replace it. Use it when a task failed or stalled, to find the cause before you start it again, and to tell when it failed twice for one cause. A refusal that ran no checks, such as uncommitted changes, is not recorded, so it is not in the trail.",
    inputSchema: trail.taskHistorySchema,
    run: trail.taskHistory,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  check_dry_run: {
    action: "checks.dry-run",
    description:
      "Run the project's checks, and any commands you add, on a feature branch's tip or on the base branch, in a throwaway worktree that is removed afterwards. No task is started or closed and nothing is recorded. Use it before task_start, to see that each check passes on the tip a task will be cut from, and that each check you plan to give the task runs. Every command runs, and each one's result comes back with its exit code and the end of its output. For the planner.",
    inputSchema: dryRun.checkDryRunSchema,
    run: dryRun.checkDryRun,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  settings_get: {
    action: "record.read",
    description:
      "Read the project's settings (base branch, review mode, checks, each host's role), which of the project settings are still empty, and what tmb detects in the project as a start for a recommendation. Use it before settings_set.",
    inputSchema: settings.settingsGetSchema,
    run: settings.settingsGet,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  settings_set: {
    action: settings.settingsSetActions,
    possibleActions: ["settings.set", "settings.review-mode"],
    description:
      "Set one or more of the project's settings: the base branch, the review mode, the checks. Use it when a session starts with the settings empty, to apply the ones you recommend for this project, and when the Human asks to change one. Only the settings you pass change. For the planner.",
    inputSchema: settings.settingsSetSchema,
    run: settings.settingsSet,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  settings_questions: {
    action: "record.read",
    description:
      "Read every question onboarding has for the Human as one document, laid out for your host's question UI: the review mode and issue sync, each with its options, the recommended one first, and the stored answer first once there is one. " +
      "It also gives tmb's values for the empty settings that have no question. Use it when a session starts with the review mode not set, and when the Human asks to change one of these answers; then settings_answer.",
    inputSchema: onboard.onboardQuestionsSchema,
    run: onboard.onboardQuestions,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  settings_workflow_scan: {
    action: "record.read",
    description:
      "Scan one repo for how it branches and recommend a workflow preset: local and remote branches, remotes and tags from git, and with a GitHub origin and gh signed in, the last merged pull requests and whether the repo is a fork. " +
      "Use it at onboarding, for the workflow card's recommendation, or when the Human asks which workflow fits the repo; settings_questions serves the card, settings_answer stores the choice. " +
      "Returns the facts, each source it could not read and why, the preset with the scan table's rows that matched and the facts each cites, the built preset it maps to and the review mode that one stores. It only reads; the same repo gives the same answer.",
    inputSchema: workflowScan.workflowScanSchema,
    run: workflowScan.workflowScan,
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  settings_answer: {
    action: () => onboard.ONBOARD_ANSWER_ACTIONS,
    possibleActions: onboard.ONBOARD_ANSWER_ACTIONS,
    description:
      "Store the Human's answers to settings_questions' questions, all in one call: every answer is checked first, and when one is not an answer its question takes, nothing is stored. Only answers the Human gave; never your own. For the planner.",
    inputSchema: onboard.onboardAnswerSchema,
    run: onboard.onboardAnswer,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_roles: {
    action: "record.read",
    description:
      "List each role's actions in this project: tmb's defaults for the Human, planner, worker and reviewer, with what the project granted or revoked, and every role the project created with what it is for. Use it when the Human asks who may do what, and before team_role_create or team_role_change.",
    inputSchema: roles.roleListSchema,
    run: roles.roleList,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  team_role_change: {
    action: "permissions.manage",
    description:
      "Grant or revoke one action for one role, as worker or a role the project created; the record names you. Use it when the Human asks for the change, or to give a role you created an action it turns out to need. Refused for the Human's own actions, for removing tmb, for your own role, and for an action your role does not hold: the Human grants those from the command line.",
    inputSchema: roles.roleChangeSchema,
    run: roles.roleChange,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_role_create: {
    action: "team.role_create",
    description:
      "Create a role for an agent the project needs, such as a designer for a logo: its name, what it is for, its prompt, and the actions it may take beyond reading the record and the code graph. tmb records it and writes its agent file into the host, so you can start that agent by its name; its tool calls pass its name as their role. Refused for a name tmb keeps, a role that exists, and an action you may not grant (see team_role_change). The record names you.",
    inputSchema: roles.roleCreateSchema,
    run: roles.roleCreate,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  team_role_delete: {
    action: "team.role_delete",
    description:
      "Delete a role the project created when its work is over or it was a mistake: tmb revokes its actions, marks it deleted in the record and removes its agent file from the host. The roles tmb ships are never deleted.",
    inputSchema: roles.roleDeleteSchema,
    run: roles.roleDelete,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  code_graph_map: {
    action: "code_graph.read",
    description:
      "Show what the project looks like from tmb's code graph: its directories and files, each with a short summary from its README or header, and how many symbols each file defines. Use it at the start of planning instead of listing and opening files.",
    inputSchema: graph.graphMapSchema,
    run: graph.graphMap,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_find: {
    action: "code_graph.read",
    description:
      "Find where something lives in the code: a symbol by name, a file by path, or words matched against symbol names, docs, file and directory summaries. Returns ranked hits with paths and lines. Cheaper than reading files to search them.",
    inputSchema: graph.graphFindSchema,
    run: graph.graphFind,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_symbol: {
    action: "code_graph.read",
    description:
      "Look up a symbol, or a file by its path, in the code graph: where it is defined, what calls or imports it, what it calls, and which tests cover it. References are resolved only on proof; the rest are listed as unresolved. Its calls are counted by state: resolved to the repo's code, external (built-ins and packages), and unresolved. Use it before changing something, to see what the change may break.",
    inputSchema: graph.graphSymbolSchema,
    run: graph.graphSymbol,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_scope: {
    action: "code_graph.read",
    description:
      "Draft a task's scope from the code graph: from an objective and any anchors (symbols or files), the files in scope with why each is there (search, anchor, caller, import), the tests that cover them, the concepts anchored there, and a draft list of files for task_start. With no task_id or feature, it reads the repo's feature branch when exactly one is open, since the task is cut from there; the answer's freshness says which. For the planner, before task_start, instead of reading files.",
    inputSchema: graph.graphScopeSchema,
    run: graph.graphScope,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_concept_set: {
    action: "code_graph.write",
    description:
      "Record a concept in the code graph: a flow or a rule, anchored to the files and symbols that carry it out, so later sessions find the design behind the code. Anchors must exist in the base branch. A rebuild re-checks each concept and marks one whose code is gone as broken.",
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
      "Write an area of the project: a logical part such as login, billing or the dashboard, as path patterns of the files it holds and leaves out, with a one-line purpose. Every file and symbol card then names its areas, and code_graph_find and code_graph_scope can keep to an area or leave one out. A pattern that matches no file is refused. \"tests\" is built in. For the planner, at onboarding and when the project's parts change.",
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
      "List the project's areas, each with its patterns, how many files it holds and whether it still matches (a rebuild marks one whose files are gone as broken, and one whose size moved by more than a quarter for review), and the files in no area with their count.",
    inputSchema: graphAreas.graphAreasSchema,
    run: graphAreas.graphAreas,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  code_graph_miss: {
    action: "code_graph.read",
    description:
      "Report a code graph lookup that answered wrong or missed something you then found another way, so the graph's value can be measured. Lookups that find nothing are recorded on their own.",
    inputSchema: graph.graphMissSchema,
    run: graph.graphMiss,
    annotations: { readOnlyHint: false, openWorldHint: false },
  },
  skill_eval: {
    action: "skill.eval",
    description:
      "Start an evaluation of a skill folder in the project: the host runs each case under the folder's evals/ with the skill and without it, and judges both. tmb first checks the folder: SKILL.md with strict YAML frontmatter between --- lines, a name equal to the folder's (1-64 characters of a-z, 0-9 and single hyphens), a description of at most 1024 characters, no < or > in the frontmatter, at most 500 lines, and at least one evals/ case folder with prompt.md and case.yaml; each problem is refused with the file and the fix. Use it after writing or changing a skill, to see whether it helps. A run takes minutes, so it returns at once with a run_id for skill_eval_report. Refused on a host with no skill evaluation. For the planner.",
    inputSchema: skillEval.skillEvalSchema,
    run: skillEval.skillEval,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  skill_eval_report: {
    action: "skill.eval",
    description:
      "Read a skill evaluation skill_eval started, by its run_id: while it runs, when it started and for how many seconds; once done, each case's score with the skill and without it and their delta, the overall scores and delta, and the path of the full report; or why it failed. Call it again later while the run is still going. Refused on a host with no skill evaluation. For the planner.",
    inputSchema: skillEval.skillEvalReportSchema,
    run: skillEval.skillEvalReport,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  feedback_draft: {
    action: "feedback.send",
    description:
      "Draft a bug report about tmb itself when tmb breaks: a tmb tool or command failed in a way that looks like tmb's fault, not the project's. tmb fills in its version, the OS, the host, the error and the kinds of recent record events, cleans paths and secrets, and returns the whole report without sending it. Refused when the feedback program is off. For the planner.",
    inputSchema: feedback.feedbackDraftSchema,
    run: feedback.feedbackDraft,
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  feedback_send: {
    action: "feedback.send",
    description:
      "Send a report feedback_draft drafted, only after the Human read the whole draft and said yes to it: it becomes a public issue on tmb's repo from their GitHub account, or opens the filled-in bug form for them to submit. Refused without the Human's yes and in a run where no one can answer. For the planner.",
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
