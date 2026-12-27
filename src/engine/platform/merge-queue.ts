// What stops a pull request in a base branch's GitHub merge queue. The queue tests a commit of its
// own, so each required check must report on it, and a GitHub Actions job does so only when its
// workflow runs on the `merge_group` event (trustmybot/tmb#1241).
import { type GithubGuardReader, readRules } from "./github-guards.ts";
import type { GithubRepo } from "./github.ts";
import { messageOf } from "./errors.ts";
import { isObject } from "./values.ts";

const QUEUE_EVENT = "merge_group";
/** A workflow that others call reports under its caller's name, so on this event it passes no check of its own. */
const CALLED_EVENT = "workflow_call";
const WORKFLOWS = ".github/workflows";

export type MergeQueueGap =
  /** A required check whose job runs in none of its `files` on the queue's event. */
  | { kind: "check_not_run"; check: string; files: string[] }
  /** No job reports tmb's mark on the queue's commit. */
  | { kind: "mark_not_run" }
  /** A job named as tmb's mark runs on `events` too, where it passes what nobody reviewed. */
  | { kind: "mark_runs_elsewhere"; file: string; events: string[] }
  /** The mark is taken from one app only, though tmb sets it on the pull request and GitHub Actions in the queue. */
  | { kind: "mark_pinned" }
  /** The repo does not allow auto-merge, through which `gh pr merge` queues a pull request. */
  | { kind: "auto_merge_off" };

/** A job by the name its check reports. When not `isExact`, `name` is only how the check's name starts. */
type Job = { name: string; isExact: boolean };
type Workflow = { file: string; events: string[]; jobs: Job[] };

/** A job's check name: exact but for an expression in it, a matrix or a reusable workflow, which make names tmb cannot tell. */
function jobOf(id: string, job: unknown): Job {
  const { name, strategy, uses } = isObject(job) ? job : {};
  const named = name === undefined || name === null || name === "" ? id : String(name);
  const isMatrix = isObject(strategy) && strategy.matrix !== undefined;
  return { name: named.split("${{")[0]!, isExact: !named.includes("${{") && !isMatrix && uses === undefined };
}

function workflowOf(file: string, text: string): Workflow {
  const parsed: unknown = Bun.YAML.parse(text);
  const { on, jobs } = isObject(parsed) ? parsed : {};
  const events = typeof on === "string" ? [on] : Array.isArray(on) ? on.map(String) : isObject(on) ? Object.keys(on) : [];
  return { file, events, jobs: Object.entries(isObject(jobs) ? jobs : {}).map(([id, job]) => jobOf(id, job)) };
}

const holds = (workflow: Workflow, check: string): boolean => workflow.jobs.some((job) => job.isExact && job.name === check);
const mayReport = (workflow: Workflow, check: string): boolean => holds(workflow, check) || workflow.jobs.some((job) => !job.isExact && check.startsWith(job.name));
const runsInQueue = (workflow: Workflow): boolean => workflow.events.includes(QUEUE_EVENT);

/** Adds the checks one answer requires to `required`: each name, and whether one app alone may set it. */
function addRequired(required: Map<string, boolean>, checks: unknown, sourceKey: "integration_id" | "app_id"): void {
  if (!Array.isArray(checks)) throw new Error("malformed required status checks");
  for (const check of checks) {
    if (!isObject(check) || typeof check.context !== "string") throw new Error("malformed required status checks");
    const source = check[sourceKey];
    // GitHub writes any source as null, as -1, or not at all.
    const isPinned = typeof source === "number" && source > 0;
    required.set(check.context, isPinned || required.get(check.context) === true);
  }
}

function checkGaps(workflows: readonly Workflow[], check: string): MergeQueueGap[] {
  const holders = workflows.filter((workflow) => holds(workflow, check) && workflow.events.some((event) => event !== CALLED_EVENT));
  const isRun = workflows.some((workflow) => runsInQueue(workflow) && mayReport(workflow, check));
  return holders.length === 0 || isRun ? [] : [{ kind: "check_not_run", check, files: holders.map(({ file }) => file) }];
}

function markGaps(workflows: readonly Workflow[], mark: string): MergeQueueGap[] {
  const holders = workflows.filter((workflow) => holds(workflow, mark));
  const isRun = workflows.some((workflow) => runsInQueue(workflow) && mayReport(workflow, mark));
  return [
    ...(isRun ? [] : [{ kind: "mark_not_run" } as const]),
    ...holders.flatMap(({ file, events }): MergeQueueGap[] => {
      const others = events.filter((event) => event !== QUEUE_EVENT && event !== CALLED_EVENT);
      return others.length === 0 ? [] : [{ kind: "mark_runs_elsewhere", file, events: others }];
    }),
  ];
}

/**
 * What would stop a pull request in the merge queue of `base`, and what could not be read; both empty
 * when its rulesets set no queue. `mark` is the status tmb sets on a pull request itself. A required
 * check no workflow file holds comes from another app, so it is no gap.
 */
export function mergeQueueGapsOf(read: GithubGuardReader, dir: string, repo: GithubRepo, base: string, mark: string): { gaps: MergeQueueGap[]; unknown: string[] } {
  const root = `repos/${repo.owner}/${repo.name}`;
  const branch = encodeURIComponent(base);
  const unknown: string[] = [];
  /** What `use` makes of GitHub's answer, `none.value` when it fails with a reason `none.when` matches, or null, with why kept in `unknown`. */
  const ask = <T>(what: string, endpoint: string, use: (body: unknown) => T, none?: { value: T; when: RegExp }): T | null => {
    try {
      const answer = read(dir, repo, endpoint);
      if (answer.ok) return use(JSON.parse(answer.stdout));
      if (none?.when.test(answer.why)) return none.value;
      unknown.push(`${what}: ${answer.why}`);
    } catch (error) {
      unknown.push(`${what}: ${messageOf(error)}`);
    }
    return null;
  };

  const required = new Map<string, boolean>();
  try {
    const answer = readRules(read, dir, repo, base);
    if ("unknown" in answer) return { gaps: [], unknown: [`the merge queue's ${answer.unknown}`] };
    const ofType = (type: string) => answer.rules.filter((rule) => rule.type === type);
    if (ofType("merge_queue").length === 0) return { gaps: [], unknown: [] };
    for (const { parameters } of ofType("required_status_checks")) addRequired(required, parameters?.required_status_checks, "integration_id");
  } catch (error) {
    return { gaps: [], unknown: [`the merge queue's rulesets: ${messageOf(error)}`] };
  }
  ask("the merge queue's branch protection", `${root}/branches/${branch}/protection`, (body) => {
    const checks = isObject(body) ? body.required_status_checks : null;
    if (!isObject(checks)) return;
    addRequired(required, (Array.isArray(checks.contexts) ? checks.contexts : []).map((context) => ({ context })), "app_id");
    addRequired(required, checks.checks ?? [], "app_id");
  }, { value: undefined, when: /Branch not protected/i });
  // GitHub leaves the setting out for an account without enough access, so only a plain false is a gap.
  const isAutoMergeOff = ask("the repo's auto-merge setting", root, (body) => isObject(body) && body.allow_auto_merge === false) === true;
  const repoGaps: MergeQueueGap[] = isAutoMergeOff ? [{ kind: "auto_merge_off" }] : [];
  if (required.size === 0) return { gaps: repoGaps, unknown };

  const settingGaps: MergeQueueGap[] = required.get(mark) === true ? [...repoGaps, { kind: "mark_pinned" }] : repoGaps;
  const listed = ask(WORKFLOWS, `${root}/contents/${WORKFLOWS}?ref=${branch}`, (entries) => {
    if (!Array.isArray(entries)) throw new Error("GitHub's answer was not a list of files");
    return entries.filter((entry) => isObject(entry) && /\.ya?ml$/.test(String(entry.name)));
  }, { value: [], when: /\b404\b|Not Found/ });
  // Each file by its blob, so all are of the one commit the list was read at.
  const workflows = (listed ?? []).map(({ path, sha }) => ask(String(path), `${root}/git/blobs/${sha}`, (blob) => {
    if (!isObject(blob) || typeof blob.content !== "string") throw new Error("GitHub's answer held no file");
    return workflowOf(String(path), Buffer.from(blob.content, "base64").toString("utf8"));
  }));
  // A file that could not be read may hold the very job, so nothing is said of any.
  const known = workflows.filter((workflow) => workflow !== null);
  if (listed === null || known.length < workflows.length) return { gaps: settingGaps, unknown };
  return { gaps: [...settingGaps, ...[...required.keys()].flatMap((check) => (check === mark ? markGaps(known, mark) : checkGaps(known, check)))], unknown };
}
