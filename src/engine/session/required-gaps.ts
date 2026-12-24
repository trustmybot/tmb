// What the record's issues and pull requests lack of what their repos require, as tool answers and the
// planner's session start name it. Nothing is refused here.
import path from "node:path";
import { clip, issueRefOf, type MirroredRow, type Store } from "../record/index.ts";
import { keptListsOf, labelsInForce, type LoginsByRepo, loginsByRepo, readSettings, requiredOf, type RequiredInForce, type Settings, settingsOf, syncerRuns } from "../workspace/index.ts";
import { type CountedLabels, hasArea, inAreas, labelReader } from "./areas.ts";
import { lacking, type RequiredFacts, requiredHere } from "./lacks.ts";
import { strangerOf, titleOf, withheldTitle } from "./post-author.ts";
import { oneLineText } from "./project-map.ts";

export const MISSING_REQUIRED_HEADING = "Missing what the project requires:";
/** The most items the session start names one by one. */
export const MISSING_REQUIRED_MAX = 10;

const list = (column: string | number | null | undefined): string[] | null => (typeof column === "string" ? (JSON.parse(column) as string[]) : null);
/** The issue fields a row's `fields` holds, without the values of its Projects, which are an object under `projects`. */
const issueFieldsIn = (column: string): Record<string, string> => Object.fromEntries(Object.entries(JSON.parse(column) as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
const ISSUE_NUMBER = /\/issues\/(\d+)$/;

/** The row's labels as its repo's list counts them; null while they are not read. */
function labelsOf(row: MirroredRow, counted: CountedLabels): string[] | null {
  const labels = list(row.labels);
  return labels === null ? null : counted(String(row.repo_id), labels);
}

function issueFacts(store: Store, row: MirroredRow, counted: CountedLabels): RequiredFacts {
  const mirrored = row.remote_id !== null;
  const linked = (store.getIssue(row.id)?.links ?? []).some((link) => link.kind === "parent" || link.kind === "blocked_by");
  const done = row.status === "done" || (row.state === "closed" && row.state_reason === "completed");
  const number = ISSUE_NUMBER.exec(String(row.remote_url ?? ""))?.[1];
  return {
    assignees: list(row.assignees),
    labels: labelsOf(row, counted),
    type: typeof row.type === "string" && row.type.trim() !== "",
    fields: mirrored && typeof row.fields === "string" ? issueFieldsIn(row.fields) : null,
    milestone: row.milestone_id !== null,
    relationships: linked ? true : mirrored && store.detailsPending(String(row.remote_id)) ? null : false,
    development: done ? store.hasDevelopment(row.id, String(row.repo_id), number === undefined ? null : Number(number)) : null,
  };
}

/** A pull request's labels are null until the sync reads it, and its assignees and milestone with them. */
function pullRequestFacts(store: Store, row: MirroredRow, counted: CountedLabels): RequiredFacts {
  const read = typeof row.labels === "string";
  // A list read before the pull request changed is stale while the batched ask still owes it.
  const closesRead = row.closes_read === 1 && !store.detailsPending(String(row.remote_id));
  return {
    assignees: list(row.assignees),
    labels: labelsOf(row, counted),
    type: null,
    fields: null,
    milestone: read ? row.milestone_id !== null : null,
    relationships: null,
    development: closesRead ? (list(row.closes)?.length ?? 0) > 0 : null,
  };
}

/** What `required` asks in a repo, by its name, the one reader of it: the setting, narrowed to what the repo has. */
function requiredReader(store: Store, settings: Settings): (repo: string | null) => RequiredInForce {
  const read = new Map<string | null, RequiredInForce>();
  return (repo) => {
    let here = read.get(repo);
    if (here === undefined) {
      const required = requiredOf(settings, repo);
      // Finding the repo's remote asks git, so only a repo that requires something is looked up.
      const asks = Object.values(required).some((value) => value !== false);
      // With the repo's sync off no poll refreshes the lists, so kept ones are not relied on.
      const lists = asks && syncerRuns(settingsOf(settings, repo)) ? (keptListsOf(store, path.dirname(store.folder), settings, repo)?.lists ?? null) : null;
      read.set(repo, (here = requiredHere(required, lists, labelsInForce(store, settings, repo).list)));
    }
    return here;
  };
}

const requiredFor = (store: Store, required: ReturnType<typeof requiredReader>, row: MirroredRow): RequiredInForce => required(store.repoNameById(String(row.repo_id)));

/** What an issue lacks; empty when it lacks nothing or the record does not hold it. */
export function issueLacks(store: Store, id: string): string[] {
  const row = store.mirror.rowOf("issue", id);
  if (row === null) return [];
  const settings = readSettings(store);
  return lacking(requiredFor(store, requiredReader(store, settings), row), issueFacts(store, row, labelReader(store, settings)));
}

type Gap = { opened: string; name: string; lacks: string[] };

/** The remote numbers, per repo, of the issues the session's areas hold, as a pull request's `closes` names them. */
function ownedNumbers(store: Store, areas: readonly string[], counted: CountedLabels): Set<string> {
  const numbers = new Set<string>();
  for (const issue of store.listIssues()) {
    const row = store.mirror.rowOf("issue", issue.id)!;
    if (!inAreas(counted(String(row.repo_id), issue.labels), counted(String(row.repo_id), areas))) continue;
    const number = ISSUE_NUMBER.exec(String(row.remote_url ?? ""))?.[1];
    if (number !== undefined) numbers.add(`${row.repo_id}#${number}`);
  }
  return numbers;
}

/**
 * Every open issue and open pull request that lacks something, newest first. For a session that owns
 * `areas`: the issues in them or in no area, and the pull requests that carry one or close such an issue.
 */
function gaps(store: Store, settings: Settings, areas: readonly string[]): Gap[] {
  const found: Gap[] = [];
  const counted = labelReader(store, settings);
  const required = requiredReader(store, settings);
  const logins = loginsByRepo(store, settings);
  const opened = (row: MirroredRow) => String(row.remote_created_at ?? row.created_at);
  const add = (row: MirroredRow, name: () => string, lacks: string[]) => {
    if (lacks.length > 0) found.push({ opened: opened(row), name: name(), lacks });
  };
  for (const issue of store.listIssues({ state: "open" })) {
    const row = store.mirror.rowOf("issue", issue.id)!;
    if (row.remote_gone_at !== null) continue;
    const labels = counted(String(row.repo_id), issue.labels);
    if (areas.length > 0 && hasArea(labels) && !inAreas(labels, counted(String(row.repo_id), areas))) continue;
    const link = issueRefOf(row.remote_url as string | null) === null ? issue.id : String(row.remote_url);
    add(row, () => `${link} ${titleOf(store, issue, logins, quoted)}`, lacking(requiredFor(store, required, row), issueFacts(store, row, counted)));
  }
  const owned = areas.length === 0 ? null : ownedNumbers(store, areas, counted);
  for (const pullRequest of store.openPullRequests()) {
    const row = store.mirror.rowOf("pull_request", pullRequest.id)!;
    if (owned !== null && !inAreas(labelsOf(row, counted) ?? [], counted(String(row.repo_id), areas)) && !(list(row.closes) ?? []).some((number) => owned.has(`${row.repo_id}#${number}`))) continue;
    add(row, () => `${String(row.url)} ${pullRequestTitle(store, row, pullRequest.title, logins)}`, lacking(requiredFor(store, required, row), pullRequestFacts(store, row, counted)));
  }
  return found.sort((a, b) => b.opened.localeCompare(a.opened));
}

/** Text written by others, on one line, cut short and quoted, so it cannot forge a heading or a line of a list. */
const quoted = (text: string): string => JSON.stringify(clip(oneLineText(text)));

/** A pull request by its feature branch, else its title, else its task's title; one by a stranger by its feature branch and what stands in place of its title. */
function pullRequestTitle(store: Store, row: MirroredRow, title: string | null, logins: LoginsByRepo): string {
  const task = typeof row.task_id === "string" ? store.getTask(row.task_id) : null;
  const featureId = typeof row.feature_id === "string" ? row.feature_id : (task?.featureId ?? null);
  const feature = featureId === null ? null : store.getFeature(featureId);
  const stranger = strangerOf(store, "pull_request", row.id, logins);
  if (stranger !== null) return `${feature === null ? "" : `${quoted(feature.name)} `}${withheldTitle(stranger)}`;
  return quoted(feature?.name ?? title ?? task?.title ?? "");
}

/**
 * The session start's section, at a given list size: at most MISSING_REQUIRED_MAX lines. The record is
 * read once. Empty when no repo requires anything or nothing is missing.
 */
export function missingRequiredSection(store: Store, areas: readonly string[] = []): (size: number) => string {
  const settings = readSettings(store);
  const required = [null, ...Object.keys(settings.repos ?? {})].map((repo) => requiredOf(settings, repo));
  if (!required.some((repo) => Object.values(repo).some((value) => value !== false))) return () => "";
  const found = gaps(store, settings, areas);
  if (found.length === 0) return () => "";
  const unchecked = required.some((repo) => repo.projects) ? "\nprojects is required too, and tmb does not check it." : "";
  return (size) => {
    const max = Math.min(MISSING_REQUIRED_MAX, size);
    const lines = found.slice(0, max).map((gap) => `- ${gap.name}: ${gap.lacks.join(", ")}`);
    if (found.length > max) lines.push(`- …and ${found.length - max} more`);
    return `${MISSING_REQUIRED_HEADING}\n\n${lines.join("\n")}${unchecked}`;
  };
}
