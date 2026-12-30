// `tmb task`: list and brief tasks. The planner and the worker start, close and abandon them,
// with their tools.
import { type Store, runningName, type TaskBrief, type TaskSummary } from "../../engine/index.ts";
import { listed, only, parseWithJson, UsageError } from "../program/index.ts";
import { displayTitle, issueReference, JSON_NOTE, RecordCommand, type RecordRequest, taskTitle } from "./record.ts";

export class TaskCommand extends RecordCommand {
  readonly name = "task";
  readonly summary = "List and show tasks";
  readonly listing = listed("Work");
  override readonly actions = ["list", "brief"] as const;

  usage(): string {
    return `  tmb task list [--state in_progress|in_review|approved|failed|done|abandoned|all] [--repo <name>]
                            List the tasks in progress, or those in review, approved,
                            failed, done, abandoned or all; --repo keeps those cut in one repo
  tmb task brief <id>       Show a task's spec, worktree, branch and checks
                            Find its ID with ${runningName()} task list --json
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): RecordRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "list": {
        const { values, positionals } = parseWithJson(rest, { state: { type: "string" }, repo: { type: "string" } });
        if (positionals.length > 0) throw new UsageError(`task list takes no arguments, got ${positionals.join(" ")}`);
        return { operation: "task_list", input: { state: values.state, repo: values.repo }, json: values.json === true, format: formatTasks(values.state) };
      }
      case "brief": {
        const { values, positionals } = parseWithJson(rest, {});
        const format = (brief: TaskBrief, store: Store) => briefLines(brief, store).join("\n");
        return { operation: "task_brief", input: { id: only(positionals, "task id") }, json: values.json === true, format };
      }
      default:
        throw this.actionError(action);
    }
  }
}

function briefLines(brief: TaskBrief, store: Store): string[] {
  const list = (items: string[]) => (items.length === 0 ? ["  (none)"] : items.map((item) => `  - ${item}`));
  return [
    `${displayTitle(brief.title, "Untitled task")}  ${brief.state}`,
    `Issue: ${issueReference(store, brief.issueId)}`,
    `Kind: ${brief.kind ?? "(not recorded)"}`,
    ...(brief.repo ? [`Repo: ${brief.repo}`] : []),
    `Feature branch: ${brief.feature ?? "(none)"}`,
    `Branch: ${brief.branch ?? "(none)"}`,
    `Worktree: ${brief.worktree ?? "(none)"}`,
    ...(brief.commitSha ? [`Done at commit: ${brief.commitSha}`] : []),
    ...(brief.push ? [`Push: ${brief.push.result}, ${brief.push.detail}`] : []),
    ...(brief.abandonReason === null ? [] : [`Abandoned: ${brief.abandonReason}`]),
    ...(brief.replaces === null ? [] : [`Replaces task: ${taskTitle(store, brief.replaces)}`]),
    ...(brief.replacedBy.length === 0 ? [] : [`Replaced by: ${brief.replacedBy.map((id) => taskTitle(store, id)).join(", ")}`]),
    "",
    brief.spec.intent.trimEnd(),
    "",
    "Files it may touch:",
    ...list(brief.spec.files),
    "Success criteria:",
    ...criteriaLines(brief.spec),
    "Checks that run at close:",
    ...list(brief.checks),
  ];
}

/** Each criterion under its number, which task_close's checklist names it by, with the mark and note a close gave it. */
export function criteriaLines({ criteria, checklist = [] }: Pick<TaskBrief["spec"], "criteria" | "checklist">): string[] {
  if (criteria.length === 0) return ["  (none)"];
  return criteria.flatMap((criterion, index) => {
    const mark = checklist.find(({ item }) => item === index + 1);
    return [`  ${index + 1}. ${criterion}`, ...(mark === undefined ? [] : [`     ${mark.done ? "done" : "not finished"}: ${mark.note}`])];
  });
}

function taskLine(task: TaskSummary, withState: boolean, store: Store): string {
  const state = withState ? `  ${task.state}` : "";
  const commit = task.commitSha ? `\n  done at: ${task.commitSha}` : "";
  const abandoned = task.abandonReason === null ? "" : `\n  abandoned: ${task.abandonReason}`;
  const replaces = task.replaces === null ? "" : `\n  replaces: ${taskTitle(store, task.replaces)}`;
  const where = [task.repo, task.branch, task.prUrl].filter(Boolean).map((part) => `  ${part}`).join("");
  return `${displayTitle(task.title, "Untitled task")}${state}${where}\n  files: ${task.files.join(", ")}${commit}${abandoned}${replaces}`;
}

/** The list of tasks in progress keeps its plain form; a list that may mix states shows each task's state. */
function formatTasks(state: string | undefined) {
  const inProgress = state === undefined || state === "in_progress";
  const which = inProgress ? "in-progress " : state === "done" || state === "abandoned" ? `${state} ` : "";
  return (tasks: TaskSummary[], store: Store) => (tasks.length === 0 ? `No ${which}tasks.` : tasks.map((task) => taskLine(task, !inProgress, store)).join("\n"));
}

