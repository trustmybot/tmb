// A task's close short of its fold: the committed head, the checks run on it, what the close
// finds beyond the checks, and the result it returns.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { type CheckCommandResult, CHECK_TIMEOUT_MS, overallResult, runChecks } from "../../gates/index.ts";
import { type Git, gitFailure, readLock, runGit, SYSTEM_GIT, takeLock } from "../../platform/index.ts";
import { DOCS_EXTENSIONS, DOCS_FILENAMES, isDocsFile, repoDirOf, repoOfRow } from "../../workspace/index.ts";
import type { Actor, Store, Task } from "../../record/index.ts";
import { type Finding, reviewChange } from "../../rules/index.ts";
import { IN_PROGRESS, type OperationContext } from "./common.ts";
import { workElsewhere } from "./adopt.ts";
import { changesAtClose } from "./changed-files.ts";
import { HandlerError } from "../errors.ts";
import { rulesRecordOf, toolCatalogOf } from "./rules-record.ts";
import { type PushOutcome, undoRebase } from "./fold.ts";
import { dropMainFolderSnapshot, type MainFolderReport, mainFolderNotes, mainFolderReport } from "./main-folder.ts";
import {
  CALLER_SYMBOLS_SHOWN,
  CALLERS_READ_TOO_LONG,
  type CallersReport,
  callersNotes,
  changelogUntouched,
  closeReportNotes,
  downstreamCallers,
  STALE_DOCS_SHOWN,
  type StaleDoc,
  staleDocs,
  type SymbolCallers,
  type TestGraph,
} from "./close-reports.ts";
import { briefOf, pathsOverlap, projectInWorktree, projectPrefix, requireTask, specOf, taskStatusLine, type TaskBrief } from "./task-brief.ts";

import { storedSpec } from "./task-checklist.ts";

const DIRTY_LINES_SHOWN = 10;
/** The lock file held in the worktree's own git folder while a close of the task is running. */
const CLOSE_LOCK_FILE = "tmb-close.lock";

/** Refuses a close of a task that is not in progress, in the words `task_close` uses. */
export function requireInProgressToClose(store: Store, id: string): Task {
  const task = requireTask(store, id);
  if (task.state !== IN_PROGRESS) throw new HandlerError("refused", `task ${id} is ${task.state}; only a task in progress closes`);
  return task;
}

/**
 * Claims the task's worktree exclusively for one close, writing this process's id and the start
 * time into the worktree's own git folder. Refuses at once when a live process — including this
 * one — already holds the claim; takes over a claim left by an ended process. When the worktree
 * or lock disappears at the end of another close, re-reads the task so a finished close is
 * refused as no longer in progress and a vanished lock on an open task is retried once.
 */
export function claimClose(
  store: Store,
  id: string,
  worktree: string,
  git: Git = SYSTEM_GIT,
  acquire: typeof takeLock = takeLock,
): () => void {
  for (let attempt = 0; attempt < 2; attempt++) {
    const dir = git.run(worktree, ["rev-parse", "--absolute-git-dir"]);
    if (!dir.ok) {
      requireInProgressToClose(store, id);
      if (!existsSync(worktree)) throw new HandlerError("refused", `task ${id}'s worktree ${worktree} is missing, so there is nothing to check`);
      throw new HandlerError("refused", `git could not read the worktree ${worktree}: ${gitFailure(dir)}`);
    }
    const lockFile = path.join(dir.stdout, CLOSE_LOCK_FILE);
    const release = acquire(lockFile, new Date().toISOString());
    if (release !== null) return release;
    const holder = readLock(lockFile);
    const stat = statSync(lockFile, { throwIfNoEntry: false });
    if (holder === null && stat === undefined) {
      requireInProgressToClose(store, id);
      continue;
    }
    const startedAt = holder?.detail ?? stat?.mtime.toISOString() ?? null;
    const who = [
      holder === null ? null : `pid ${holder.pid}`,
      startedAt === null ? null : `since ${startedAt}`,
    ].filter((part): part is string => part !== null);
    const detail = who.length === 0 ? "" : ` (${who.join(", ")})`;
    throw new HandlerError(
      "refused",
      `a close of task ${id} is already running${detail}; wait for it to finish and read task_brief for how it ended. If no close is running, delete ${lockFile}`,
    );
  }
  requireInProgressToClose(store, id);
  throw new HandlerError("refused", `a close of task ${id} just ended; read task_brief and close again if it is still in progress`);
}

/** How the closed task reached its feature branch: fast-forwarded, or rebased onto a tip that moved before its one check run. */
export type FoldResult = { feature: string; from: string; to: string; rebased: boolean };

export type TaskCloseResult = {
  brief: TaskBrief;
  /** The check run on the commit that closed, and its commands' results. */
  checkRunId: string;
  checks: CheckCommandResult[];
  /** Every check run this close recorded, oldest first; a close runs its checks once, on the commit it folds. */
  checkRunIds: string[];
  /** Null for a task started before feature branches, which closes where it is. */
  fold: FoldResult | null;
  push: PushOutcome | null;
  /** What could not be cleaned up after the close; the task stays closed. */
  cleanupProblems: string[];
  /** What the cleanup dropped with the task's worktree: files git ignores, one line. */
  cleanedUp: string[];
  /** What comes next, when the close moved an old task onto a feature branch of its own. */
  next?: string;
  /** Files the task's commit touched outside its declared files, from git; the spec's own files stay as the planner wrote them. */
  outsideSpec: string[];
  /** True when a code task's commit changed code but not the CHANGELOG.md at its repo's root, in a repo that has one. */
  changelogUntouched: boolean;
  /**
   * Markdown files the commit did not change that still name a path it deleted or renamed, both
   * relative to the repo's top; the first few, and the notes count the rest.
   */
  staleDocs: StaleDoc[];
  /**
   * The symbols the commit changed or removed that files it did not change call or import, from the
   * code graph at the task's commit, each with its first few caller files and their covering tests;
   * the first few, and the notes count the rest. Empty when nothing outside calls them; null when the
   * graph could not tell, and the notes say why. For the reviewer to judge: the graph proves no break.
   */
  callers: SymbolCallers[] | null;
  /** The main folder's uncommitted changes that differ from the task's start, each with how to put it back. */
  mainFolder: MainFolderReport;
  /** What the close says about the findings above, one line each; empty when there is nothing to say. */
  notes: string[];
};

/** What a close found beyond its checks; it reports both and refuses neither. */
type ImpactEvidence = {
  from: string;
  to: string;
  status: "available" | "incomplete" | "unavailable";
  callers?: SymbolCallers[];
  gaps?: string[];
};

export type CloseFindings = Pick<TaskCloseResult, "outsideSpec" | "changelogUntouched" | "staleDocs" | "callers" | "mainFolder" | "notes"> & {
  impactEvidence?: ImpactEvidence;
};

function gitIn(worktree: string, args: readonly string[]): string {
  const result = runGit(worktree, args);
  if (!result.ok) throw new HandlerError("refused", `git could not read the worktree ${worktree}: ${gitFailure(result)}`);
  return result.stdout;
}

/** The worktree's HEAD, once the tree is clean and HEAD is at least one commit past the base it was cut from. */
export function committedHead(task: Task, store: Store, context: OperationContext): string {
  const worktree = task.worktree!;
  const changes = gitIn(worktree, ["status", "--porcelain"]);
  if (changes !== "") {
    const lines = changes.split("\n");
    const shown = lines.slice(0, DIRTY_LINES_SHOWN).join("\n");
    const more = lines.length > DIRTY_LINES_SHOWN ? `\n…and ${lines.length - DIRTY_LINES_SHOWN} more` : "";
    throw new HandlerError("refused", `the worktree has changes that are not committed; commit or remove them, then close again:\n${shown}${more}`);
  }
  const head = gitIn(worktree, ["rev-parse", "HEAD"]);
  const base = task.baseCommit;
  if (base === null) throw new HandlerError("refused", `task ${task.id} records no base commit, so tmb cannot tell its new work; start it again with task_start`);
  if (head === base) {
    // A worker that committed in its host's folder before naming its task left its work there, unadopted.
    const elsewhere = workElsewhere(store, task);
    const where =
      elsewhere.length === 0
        ? "commit the work, then close again"
        : `commits that build on it sit in ${elsewhere.join(", ")}, which tmb did not adopt as the task's worktree; bring them into ${worktree} (for example git cherry-pick ${base}..<that folder's HEAD>), then close again`;
    throw new HandlerError("refused", `the task's worktree ${worktree} has no commit past the base commit ${base}; ${where}`);
  }
  if (!runGit(worktree, ["merge-base", "--is-ancestor", base, head]).ok) {
    throw new HandlerError("refused", `HEAD ${head} does not build on the task's base commit ${base}; the work must be committed on top of it`);
  }
  if (task.kind === "docs") refuseNonDocsFiles(task, base, head);
  refuseDocFindings(task, store, base, head, context);
  return head;
}

const siteLine = (finding: Finding) => finding.sites.map((site) => `${site.page}:${site.line}`).join(", ");

/**
 * Refuses the close, naming each finding, when the scan's mechanical findings at the head sit on a
 * doc line the task added or changed; a task of any kind. Scans nothing when no doc page changed.
 */
function refuseDocFindings(task: Task, store: Store, base: string, head: string, context: OperationContext): void {
  const findings = reviewChange({ dir: task.worktree!, base, head, tools: () => toolCatalogOf(context, "task_close's doc review"), record: rulesRecordOf(store) });
  if (findings === null || findings.length === 0) return;
  const lines = findings.map((finding) => `${finding.type}: ${finding.subject} at ${siteLine(finding)}${finding.detail === "" ? "" : ` (${finding.detail})`}`);
  const shown = lines.slice(0, DIRTY_LINES_SHOWN).join("\n");
  const more = lines.length > DIRTY_LINES_SHOWN ? `\n…and ${lines.length - DIRTY_LINES_SHOWN} more` : "";
  throw new HandlerError(
    "refused",
    `task ${task.id}'s change adds doc lines the doc review finds defects on, so it stays in progress:\n${shown}${more}\nFix each line, or, when a line is right as written, add <!-- doc-review-ignore: <type> --> to it with the finding's type; then commit and close again.`,
  );
}

/**
 * A docs task changes no code: refuses its close, naming each file, when its change from the base
 * commit touches a file whose type is not on the docs list (trustmybot/tmb#185), or a symlink or a
 * submodule, on either side of the change, whatever its name. A type the list does not name counts
 * as code. A code task is never checked this way.
 */
function refuseNonDocsFiles(task: Task, base: string, head: string): void {
  const refused = changesAtClose(task.worktree!, base, head)
    .filter(({ file, isOrdinary }) => !isOrdinary || !isDocsFile(file))
    .map(({ file, isOrdinary }) => (isOrdinary ? file : `${file} (a symlink or a submodule, which no docs task may change)`));
  if (refused.length === 0) return;
  const shown = refused.slice(0, DIRTY_LINES_SHOWN).join("\n");
  const more = refused.length > DIRTY_LINES_SHOWN ? `\n…and ${refused.length - DIRTY_LINES_SHOWN} more` : "";
  throw new HandlerError(
    "refused",
    `task ${task.id} is a docs task, but its change touches files that are not prose, data or images, so it stays in progress. A docs task may change ${DOCS_EXTENSIONS.join(" ")} files and files named ${DOCS_FILENAMES.join(", ")}; move the rest to a code task:\n${shown}${more}`,
  );
}


/** The files the task's work changed from its base commit that none of its declared files covers, relative to the project as the spec's are. */
function filesOutsideSpec(task: Task, base: string, head: string, repoDir: string): string[] {
  const declared = specOf(task).files;
  const prefix = projectPrefix(repoDir);
  const touched = changesAtClose(task.worktree!, base, head).map(({ file }) => file);
  // git names files from the repo's top; a file outside the project folder keeps its way out, with .., and no spec path covers it.
  const ofProject = touched.map((file) => (prefix === "" ? file : path.posix.relative(prefix, file)));
  return ofProject.filter((file) => file.startsWith("../") || !declared.some((mine) => pathsOverlap(file, mine)));
}

/**
 * What a close checks beyond the checks, on the range it integrates: the files it
 * touched outside its declared ones, a changelog it left untouched, the docs that still name a path it removed, the outside callers of the symbols it changed,
 * and the main folder against the task's start. None refuses: a task often has good reason to touch
 * one more file, and a clash with another task is found by git when the work is merged
 * (trustmybot/tmb#98). `repoDir` is the task's repo, `projectDir` the project whose record and graphs tmb keeps.
 */
export async function closeFindings(
  store: Store,
  task: Task,
  head: string,
  repoDir: string,
  projectDir: string,
  integration?: { from: string } | null,
): Promise<CloseFindings> {
  const base = integration?.from ?? task.baseCommit;
  const outsideSpec = base === null ? [] : filesOutsideSpec(task, base, head, repoDir);
  const graph: TestGraph = { projectDir, repo: repoOfRow(store, projectDir, task).name };
  const changelog = base === null ? false : changelogUntouched(task, base, head, repoDir, graph);
  const stale = base === null ? [] : staleDocs(task, base, head);
  const why = integration === null
    ? "the task's earlier fold does not record its integration base"
    : base === null ? "the task records no base commit to compare its commit with" : null;
  const callers: CallersReport = why !== null || base === null
    ? { callers: null, why, unread: [] }
    : await downstreamCallers(store, task, base, head, projectDir, { requireBaseCommit: integration !== undefined });
  const impactEvidence = task.kind === "code" && integration ? impactOfCallers(integration.from, head, callers) : undefined;
  const mainFolder = mainFolderReport(repoDir, task.mainSnapshot);
  const notes = [
    ...(outsideSpec.length === 0 ? [] : [`The commit changed files outside the task's declared files, for the planner or the reviewer to check: ${outsideSpec.join(", ")}.`]),
    ...closeReportNotes(changelog, stale),
    ...callersNotes(callers),
    ...mainFolderNotes(mainFolder),
  ];
  return {
    outsideSpec,
    changelogUntouched: changelog,
    staleDocs: stale.slice(0, STALE_DOCS_SHOWN),
    callers: callers.callers?.slice(0, CALLER_SYMBOLS_SHOWN) ?? null,
    mainFolder,
    notes,
    ...(impactEvidence === undefined ? {} : { impactEvidence }),
  };
}

function impactOfCallers(from: string, to: string, report: CallersReport): ImpactEvidence {
  if (report.callers === null) {
    const reason = report.why === CALLERS_READ_TOO_LONG ? "The code graph took too long to read." : "The code graph could not be read.";
    return { from, to, status: "unavailable", gaps: report.impactGaps ?? [`${reason} Read the affected files directly.`] };
  }
  const callers = report.callers.slice(0, CALLER_SYMBOLS_SHOWN);
  const gaps = [
    ...(report.impactGaps ?? []),
    ...(report.unread.length > 0 ? [`The graph does not read ${report.unread.length} changed files`] : []),
    ...(report.callers.length > callers.length ? [`The report omits ${report.callers.length - callers.length} changed or removed symbols with callers`] : []),
    ...(callers.some(({ moreCallers }) => moreCallers > 0) ? ["The report omits additional callers for some symbols"] : []),
  ];
  return { from, to, status: gaps.length > 0 ? "incomplete" : "available", callers, ...(gaps.length === 0 ? {} : { gaps }) };
}

/** Once the close is recorded: lets go of the main folder's copy. */
export function recordFindings(task: Task, projectDir: string): void {
  dropMainFolderSnapshot(projectDir, task.id);
}

/** `onWhat` names the commit the checks ran on when it is not the worktree's own. */
function failureMessage(task: Task, results: readonly CheckCommandResult[], onWhat: string): string {
  const failed = results.find((result) => result.status !== "passed");
  if (!failed) return `the checks did not pass${onWhat}, so task ${task.id} stays in progress`;
  const how = failed.exitCode !== null ? `exited ${failed.exitCode}` : (failed.reason ?? "did not pass");
  const tail = failed.outputTail.trimEnd();
  return `\`${failed.command}\` ${how}${onWhat}, so task ${task.id} stays in progress.${tail === "" ? " It printed nothing." : `\nThe end of its output:\n${tail}`}`;
}

export type CheckRunOutcome = { id: string; results: CheckCommandResult[] };

/** Runs the checks on `commit`, checked out in the task's worktree, and records the run; refuses naming the failing command. */
export async function checkCommit(
  store: Store,
  actor: Actor,
  task: Task,
  commit: string,
  commands: string[],
  context: OperationContext,
  onWhat = "",
): Promise<CheckRunOutcome> {
  const checkRunId = store.appendCheckRun(actor, { taskId: task.id, commitSha: commit });
  let results: CheckCommandResult[];
  try {
    // The checks run in the project folder, which may be below the top of the worktree's repo.
    results = await runChecks(commands, projectInWorktree(task, repoDirOf(context.projectDir, task.repo)), context.checkTimeoutMs ?? CHECK_TIMEOUT_MS, context.hostCheckVariables);
  } catch (error) {
    const reason = `the checks could not run: ${error instanceof Error ? error.message : String(error)}`;
    store.endCheckRun(actor, checkRunId, { result: "not_run", commands: commands.map((command) => ({ command, status: "not_run", reason })) });
    throw error;
  }
  const result = overallResult(results);
  store.endCheckRun(actor, checkRunId, { result, commands: results });
  if (result !== "passed") throw new HandlerError("refused", failureMessage(task, results, onWhat));
  return { id: checkRunId, results };
}

export function requireHeadAt(worktree: string, commit: string): void {
  const now = runGit(worktree, ["rev-parse", "HEAD"]);
  if (!now.ok || now.stdout !== commit) {
    throw new HandlerError("refused", `the worktree's HEAD moved from ${commit} while the checks ran; close again to check the new commit`);
  }
}

/** After a refused close that had rebased the worktree, puts it back at its own commit and says so in the refusal. */
export function undoRebaseAndRethrow(error: unknown, worktree: string, rebased: string, original: string): never {
  const problem = undoRebase(worktree, rebased, original);
  if (error instanceof HandlerError) {
    throw new HandlerError(error.code, `${error.message}\n${problem ?? `The worktree is back at ${original}, as it was.`}`);
  }
  throw error;
}

export function closeResult(
  store: Store,
  projectDir: string,
  id: string,
  runs: CheckRunOutcome[],
  rest: Pick<TaskCloseResult, "fold" | "push" | "cleanupProblems"> & Partial<Pick<TaskCloseResult, "cleanedUp">> & CloseFindings,
): TaskCloseResult {
  const last = runs[runs.length - 1]!;
  const { impactEvidence: _impactEvidence, ...outcome } = rest;
  return { brief: briefOf(store, requireTask(store, id), projectDir), checkRunId: last.id, checks: last.results, checkRunIds: runs.map((run) => run.id), cleanedUp: [], ...outcome };
}

export function specWithCloseWarnings(task: Task, spec: string | undefined, warnings: readonly string[]): string | undefined {
  if (warnings.length === 0) return spec;
  const maxWarnings = 10;
  const closeWarnings = warnings.slice(0, maxWarnings).map(taskStatusLine);
  if (warnings.length > maxWarnings) closeWarnings.push(`${warnings.length - maxWarnings} more warnings in the close receipt.`);
  const fields = storedSpec({ spec: spec ?? task.spec });
  return JSON.stringify({ ...fields, intent: typeof fields.intent === "string" ? fields.intent : specOf(task).intent, closeWarnings });
}

export function compactTaskClose(result: TaskCloseResult) {
  const { brief, checks, checkRunIds, ...outcome } = result;
  const { id, issueId, title, state, commitSha, worktree, projectFolder, question, openEdits, spec: { checklist } } = brief;
  return {
    ...outcome,
    brief: {
      id, issueId, title, state, commitSha,
      ...(worktree === null ? {} : { worktree, projectFolder }),
      ...(question === undefined ? {} : { question }),
      ...(openEdits === undefined ? {} : { openEdits }),
      ...(checklist === undefined ? {} : { spec: { checklist } }),
    },
    checks: checks.map((check) => {
      if (check.status !== "passed") return check;
      const { command, status, outputTail, reason } = check;
      return {
        command,
        status,
        ...(outputTail === "" ? {} : { outputTail }),
        ...(reason === undefined ? {} : { reason }),
      };
    }),
    ...(checkRunIds.length === 1 && checkRunIds[0] === outcome.checkRunId ? {} : { checkRunIds }),
  };
}

/** Every check a task's close runs; refuses when there is none, since a task never closes unchecked. */
export function closeChecks(store: Store, task: Task): string[] {
  const commands = briefOf(store, task, null).checks;
  if (commands.length === 0) {
    throw new HandlerError(
      "refused",
      task.repo === null
        ? `no checks are set, neither the project's nor the task's, and a task never closes unchecked; the planner sets the project's with settings_set, or the user sets checks in .tmb/config.toml`
        : `no checks are set, neither the repo ${task.repo}'s nor the task's, and a task never closes unchecked; the planner sets the repo's in repos with settings_set, or the user sets repos.${JSON.stringify(task.repo)}.checks in .tmb/config.toml`,
    );
  }
  return commands;
}
