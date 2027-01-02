// What a new session is told: the planner role, then the open work from the record, so the
// session resumes from the record rather than from any earlier conversation, then the project's
// layout from the code graph as it was last indexed.
import { lstatSync, rmSync } from "node:fs";
import path from "node:path";
import { BOTOB_COMMAND, namingProgram, PROJECT_DIR_NAME, RepoRefs, runningName } from "../platform/index.ts";
import { explanationSection } from "../explain/index.ts";
import { firstRunSection, markFirstRunTold } from "../feedback/index.ts";
import type { FeedbackEnv } from "../feedback/index.ts";
import { closedUnmergedTasks, detectedSettings, emptySettings, oldTasksInReview, openFeatureReaders, ownsBranch, recordedPullRequestEnds, refreshPullRequestStates, retryKeptCheckouts, reviewLine, sweepMarkerOnlyFolders, tasksToCleanUp } from "../tools/handlers/index.ts";
import { launchFolderOf, type MainPrompt, type MainSession, ownSessionRole, ownSessionStart } from "./main-session.ts";
import { DOCTOR_NOT_RUN_LINE, DOCTOR_SHORT_LINE, graphShortLine, notComparedShortLine, onboardingShortLine, type OpenPoints } from "./short-lines.ts";
import { briefToReview } from "./spawn-candidates.ts";
import { hostNoteSection, plannerRole, type PlannerGuidanceOptions, recordStartupGuidance } from "./planner-guidance.ts";
import { ensureHostReviewerRun, plannerReviewRoutes, reviewerFallback, REVIEWER_FILE, startBilling, withRules } from "../team/index.ts";
import { type ActivityProbe, askedReads, backfillsSection, botobNameOf, continueCleared, cutNote, fitted, frozenLine, goOnInHostConversation, groupPastSessions, hasWithheldTitle, isOpenMainPlanner, joined, keepHostName, type ListSizes, listSizes, listsReads, markClaimNewsTold, markOutsideChangesTold, mayStartBesideAnother, memoisedTipOf, type ClaimNewsPlan, type FreeClaims, missingRequiredSection, oneLineText, OPEN_WORK_MAX, openWorkAt, type OutsideChangesPlan, type PendingNewsPlan, type ProjectConnections, projectMapAt, readClaimNews, readFreeClaims, readOutsideChanges, readPendingNews, reviewsHere, routeOutsideChanges, type SessionSigns, signsOf, skippedGatesEnded, syncUnset, sliceToSize, STALLED_RUNS_MAX, stalledRunsPart, newRemoteNames, textSize, type TextUnit, unreadTeamsNote, taskDriftSection, titleOf, TITLES_WITHHELD_LINE, watchArrival } from "../session/index.ts";
import { openProjectStore, projectGapLines, SETTING_LABELS } from "../workspace/index.ts";
import { repoDirOf } from "../workspace/index.ts";
import { attributionOn, DEFAULT_SYNC_PRESET, hostNameOf, hostRole, loginsByRepo, NAMED_PRESETS, readSettings, reposByValue, type Settings } from "../workspace/index.ts";
import { type Actor, attributionLines, CLOSED, MERGED, type Store, type StoreOpenError, type Task, PLANNER_ROLE } from "../record/index.ts";

export const AWAITING_REVIEW_HEADING = "## Feature branches waiting for your review";
export const PULL_REQUESTS_ENDED_HEADING = "## Pull requests and local merges that ended since the last session";
export const OLD_TASKS_IN_REVIEW_HEADING = "## Old tasks in review with no pull request";
export const CLOSED_UNMERGED_TASKS_HEADING = "## Old tasks whose pull request closed without a merge";
export const MERGED_DURING_REWORK_HEADING = "## Old tasks whose pull request merged during rework";
export const CLOSED_ISSUE_TASKS_HEADING = "## Closed issues with tasks not finished";
export const MERGED_FEATURE_TASKS_HEADING = "## Merged feature branches with tasks not finished";
export const EMPTY_SETTINGS_HEADING = "## The project's settings are not set";
export const HOST_FILES_HEADING = "## tmb's files in this project";
/**
 * How the line of a host-file refresh opens (refreshProject, src/cli/updates/refresh.ts), a refresh that stopped part way
 * included, as it may have replaced files. It is the first line of `refreshed`; every other line there tells of no refresh.
 */
const HOST_FILES_REFRESHED = /^tmb (?:refreshed|could not finish refreshing|could not refresh) this project's host files /;
export const ATTRIBUTION_HEADING = "## Attribution lines";
export const BOTOB_HEADING = "## Writing to another planner";
// Written with `tmb doctor` in backticks, so namingProgram names the running program in it (trustmybot/tmb#268).
export const INCOMPLETE_GRAPH_HEADING = "## The code graph is incomplete";
export const DOCTOR_HEADING = "## What `tmb doctor` finds";

/** A setting on the remote that is not set yet: its short name and its line. */
type UnsetRemoteSetting = { name: string; line: string };

/** Each setting on the remote that setup sets a default for and is not set yet: issue sync and the issue lists. */
function unsetRemoteSettings(store: Store, projectDir: string): UnsetRemoteSetting[] {
  const settings = readSettings(store);
  const sync = syncUnset(settings.sync) ? [{ name: "issue sync", line: ISSUE_SYNC_UNSET_LINE }] : [];
  const lists = askedReads(listsReads(store, projectDir, settings)).length > 0 ? [{ name: "issue lists", line: LISTS_UNSET_LINE }] : [];
  return [...sync, ...lists];
}

/**
 * When the project's settings are not set, as `tmb init` leaves them: which are not set and what tmb
 * found in the project. Facts only; what the planner does with them is the onboarding skill's. When
 * all are set, only the lines of the unset settings on the remote, `unsetRemote`, else empty.
 */
function emptySettingsSection(store: Store, projectDir: string, unsetRemote: readonly string[]): string {
  const settings = readSettings(store);
  const empty = emptySettings(settings);
  if (empty.length === 0) return unsetRemote.map((line) => `\n\n${line}`).join("");
  const detected = detectedSettings(projectDir);
  const checks = detected.checks.length === 0 ? "none found" : detected.checks.map((check) => `\`${oneLineText(check)}\``).join(", ");
  const branch = (name: string | null) => (name === null ? "none found" : `\`${oneLineText(name)}\``);
  const found = [
    ...(detected.repos === undefined
      ? [`base branch: ${detected.base_branch === null ? "none found, as this is not a git work tree" : branch(detected.base_branch)}`, `checks: ${checks}`]
      : Object.entries(detected.repos).map(([name, repo]) => `repo ${oneLineText(name)}: base branch ${branch(repo.base_branch)}`)),
    ...(syncUnset(settings.sync) ? [ISSUE_SYNC_FACT] : []),
  ];
  const facts = [`Not set yet: ${empty.map((name) => SETTING_LABELS[name]).join(", ")}.`, ...unsetRemote];
  facts.push("The planner changes the settings when the user asks, or the user edits .tmb/config.toml.");
  return `\n\n${EMPTY_SETTINGS_HEADING}\n\n${facts.join(" ")}\n\nWhat tmb found in the project:\n\n${found.map((line) => `- ${line}`).join("\n")}`;
}

/** Named at each session start until it is set, even once the other settings are (finding 26). A fact only, as the rest of the section: acting on it is the onboarding skill's. */
const ISSUE_SYNC_UNSET_LINE = `Issue sync is not set yet (${NAMED_PRESETS.slice(0, -1).join(", ")} or ${NAMED_PRESETS.at(-1)}); until it is, ${DEFAULT_SYNC_PRESET} is in force.`;

/** The presets issue sync takes, beside what tmb found in the project. */
const ISSUE_SYNC_FACT = "issue sync: all-activity (everyone's work), participating (what involves the user's account) or ignore (the least: the user's own pull requests and the issues tmb is asked to work on)";

/** Lists were read from a remote, and no label list is set for that repo. */
const LISTS_UNSET_LINE = "Which issue lists to use, the remote's or tmb's, is not set yet; until it is, tmb's default labels are in force.";

/** Where a repo's graph lacks a language's tool, from the stored notes alone: no tool's process starts here. */
function incompleteGraphSection(projectDir: string, store: Store): string {
  const lines = projectGapLines(projectDir, store);
  if (lines.length === 0) return "";
  return `${INCOMPLETE_GRAPH_HEADING}\n\nTell the user this in your first answer.\n\n${lines.map((line) => `- ${oneLineText(line)}`).join("\n")}`;
}

function oneLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
}

// It comes first in the answer: a host may show only the head of a long context and keep the rest
// in a file the agent reads only if it chooses to, so a line at the end was seen only some of the
// time (trustmybot/tmb#281). What the planner does in such a run is in its role.
export const UNATTENDED_SECTION = "## Unattended run\n\nNo one can answer in this run.";

/** The environment variable whoever starts a run sets to `1` when no one can answer in it. */
export const UNATTENDED_VARIABLE = "TMB_UNATTENDED";

/**
 * Open feature branches, and those whose pull request is open, that wait for a review (briefToReview),
 * oldest first within each.
 * A branch whose newest review at the tip failed waits for rework, not for a review.
 */
function awaitingReview(store: Store, projectDir: string): string {
  const lines: string[] = [];
  // A branch whose pull request is open takes fix tasks, and its new tip waits for a review too (trustmybot/tmb#168).
  for (const feature of [...store.listFeatures("open"), ...store.listFeatures("pr_open"), ...store.listFeatures("approved")]) {
    const brief = briefToReview(store, projectDir, feature);
    if (brief === null) continue;
    lines.push(`- ${reviewLine(feature.name)} at ${brief.tip.slice(0, 12)}: ${brief.groups.length} task${brief.groups.length === 1 ? "" : "s"} onto ${brief.baseBranch}`);
  }
  const list = lines.length === 0 ? "No feature branch waits for a review now." : lines.join("\n");
  return `${AWAITING_REVIEW_HEADING}\n\nThis host is set up as the project's reviewer; another agent plans and writes.\n\n${list}`;
}

/**
 * Opens the host session the start came from (trustmybot/tmb#63), or makes an ended one active
 * again, and returns its id; null when the host gave no id or the row could not be written, as a
 * session start must not fail.
 */
function startedSession(store: Store, host: string | undefined, hostSessionId: string | undefined, launchFolder: string | null): string | null {
  if (host === undefined || hostSessionId === undefined || hostSessionId.trim() === "") return null;
  try {
    return store.openSession({ host, hostSessionId, role: hostRole(store, host), launchFolder, billing: startBilling(store, host), starting: mayStartBesideAnother(host, hostSessionId) });
  } catch {
    return null;
  }
}

/** The session start's line for a record that did not open; one tmb may not write is not called unread. */
function unopenedLine(error: StoreOpenError): string {
  return `tmb could not ${error.failure === "unwritable" ? "open" : "read"} the record: ${oneLine(error)}`;
}

/** The reviewer host's state: the branches waiting for review. Opens its session and its run, so the verdict it records has one. Never throws. */
function reviewerState(projectDir: string, host: string, hostSessionId: string | undefined, launchFolder: string | null): string {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return unopenedLine(opened.error);
  try {
    const session = startedSession(opened.store, host, hostSessionId, launchFolder);
    if (session !== null) goOnInHostConversation(opened.store, session);
    const state = awaitingReview(opened.store, projectDir);
    // A host may raise a session start again on resume, clear or compact: one run per session.
    ensureHostReviewerRun(opened.store, host, session ?? undefined);
    return state;
  } catch (error) {
    return `tmb could not read the record: ${oneLine(error)}`;
  } finally {
    opened.store.close();
  }
}

/**
 * How the host takes the session start. `withRole` puts the role in the same text as the state;
 * without it the host takes the role apart, from `sessionRole`. `splitRoleBudget` is the cap of that
 * separate hook, when wired. `budget` is the most `budgetUnit`
 * (characters by default, or UTF-8 bytes) the text may have, below the host's cap on one text:
 * tmb shortens its own lists to fit, so the host never cuts it. `opening` is the adapter's own
 * text that opens the whole session start, before the unattended section, the role and the state,
 * so a host that cuts the middle of a long text never cuts it. `hostNote` is the adapter's own
 * line for the planner, which the state's text opens with. `hostFamily` is the model family the
 * planner's attribution line names when `model`, the one the host names at this start, is absent
 * or unknown; with no `hostFamily` the lines are not given. `leftovers` gives what init and the host left for the
 * planner to settle, in versions from the fullest to the shortest, asked only for the planner's state; empty for none. The adapter names them; with no budget
 * nothing is cut. `platform` is the system tmb runs on when left out.
 */
export type SessionStartTexts = PlannerGuidanceOptions & { withRole: boolean; splitRoleBudget?: number; budget?: number; budgetUnit?: TextUnit; writeMarkers?: readonly string[]; hostFamily?: string; model?: string; local?: boolean; platform?: NodeJS.Platform; leftovers?: () => readonly string[] };

/** The heading of what init and the host left for the planner to settle. */
export const LEFTOVERS_HEADING = "## Left from setting tmb up";

/** The versions of what init and the host left for the planner, each under its heading; none with nothing left. Never throws, as a session start must not fail. */
function leftoversSections(leftovers: SessionStartTexts["leftovers"]): string[] {
  try {
    return (leftovers?.() ?? []).map((text) => `${LEFTOVERS_HEADING}\n\n${text}`);
  } catch {
    return [];
  }
}

/**
 * The two lines an entry recorded in tmb and a post on the remote end with, each under what it is for; empty when the adapter
 * names no family. Posts take none where the `attribution` setting is off; where repos differ, it names those.
 */
function attributionSection(store: Store, projectDir: string, { hostFamily, model, local }: SessionStartTexts): string {
  const by = reposByValue(readSettings(store), attributionOn);
  if (hostFamily === undefined) return "";
  const without = by.has(false) ? `; one posted to ${by.get(false)!.join(" or ")} ends with none` : "";
  const posts = by.has(true) ? `so does a body posted to the remote${without}` : "a body posted to the remote ends with none";
  const { human, planner } = attributionLines(model, hostFamily, local);
  return `${ATTRIBUTION_HEADING}\n\nAn issue's body, a note and a decision recorded in tmb end with one of these as the last line, and ${posts}.\n\nThe user agreed the text or asked for it:\n${human}\n\nOtherwise, the planner's own:\n${planner}`;
}

/**
 * What the program found of BoToB on this device before the start: that no tmb runs it on this system yet, or the line
 * on what is wrong with it. With an `unusable` program nobody can write through it. `markTold` is called once the line
 * is in the text the session gets.
 */
export type BotobAtStart = { state: "unavailable" } | { state: "usable" | "unusable"; problem: string; markTold?: () => void };

const BOTOB_UNAVAILABLE_LINE = "Messaging another planner through BoToB is not available on this system yet.";

/**
 * How an open main planner writes to another one with BoToB, and its own name there as the record holds it, after what is wrong with BoToB
 * on this device; empty for any other session. Joining by hand waits for the user's word: a chat that tmb registers by itself needs none, and has its name in the record soon after.
 */
function botobSection(store: Store, projectDir: string, sessionId: string | null, found: BotobAtStart | null, platform: NodeJS.Platform = process.platform): string {
  const session = sessionId === null ? null : store.sessions.getFacts(sessionId);
  if (session === null || !isOpenMainPlanner(store, session)) return "";
  if (found?.state === "unavailable") return `${BOTOB_HEADING}\n\n${BOTOB_UNAVAILABLE_LINE}`;
  if (platform !== "darwin") return "";
  if (found?.state === "unusable") return `${BOTOB_HEADING}\n\n${found.problem}`;
  const problem = found === null ? "" : `${found.problem}\n\n`;
  const name = botobNameOf(store, projectDir, session);
  const own = name === null
    ? `tmb knows no BoToB name of this chat. If it has not joined, run \`${BOTOB_COMMAND} join <name>\` only once the user asks for it. A chat that joined by hand gets messages, but tmb does not wake it for comments.`
    : `This chat's BoToB name is ${name}.`;
  return `${BOTOB_HEADING}\n\n${problem}${namingProgram(`Use BoToB: \`${BOTOB_COMMAND} send <name>\` with the text on standard input; \`tmb session list\` shows the names tmb knows, and \`${BOTOB_COMMAND} --help\` the rest.`)} ${own}`;
}

function sessionPrompt(projectDir: string, host: string | undefined, reviewer: boolean): string {
  if (host === undefined) return namingProgram(plannerRole);
  if (!reviewer) return namingProgram(plannerReviewRoutes(projectDir, host, plannerRole));
  const fallback = reviewerFallback(projectDir, host, { name: REVIEWER_FILE.name, skills: REVIEWER_FILE.header!.skills, prompt: reviewerRole });
  return namingProgram(fallback?.prompt ?? reviewerRole);
}

/** The role a session in the project takes: the reviewer's on a host set up as the reviewer, else the planner's; none for a session its own start tells what it is. Reads only; never throws. */
export function sessionRole(projectDir: string, host?: string, session: Pick<MainSession, "hostSessionId" | "folder" | "start"> = {}): string {
  const own = ownSessionRole({ projectDir, host, hostSessionId: session.hostSessionId, folder: session.folder, start: session.start });
  if (own !== null) return own;
  return sessionPrompt(projectDir, host, reviewsHere(projectDir, host));
}

/**
 * The state of the project, and the role too when `texts.withRole` says so: for the planner the
 * open work, settings, map and findings; for a host set up as the reviewer the branches waiting
 * for review. When `unattended` says no one can answer in this run, a section saying so comes
 * first, so it is in the head a host shows of a long answer (trustmybot/tmb#281). Nothing about the
 * mode is stored in the project. A session tmb started for a role, one that started in a task's worktree, or one that claimed a run, gets its
 * own text instead, and none of the planner's effects (trustmybot/tmb#802); `main` gives its folder and prompt.
 */
export function sessionStartContext(
  projectDir: string,
  unattended: boolean,
  host?: string,
  feedback?: FeedbackEnv,
  refreshed: string | null = null,
  doctor?: (projectDir: string, startingSession: string | null) => string | null,
  texts: SessionStartTexts = { withRole: true },
  hostSessionId?: string,
  activity?: ActivityProbe,
  main: Pick<MainSession, "folder" | "folderIsFallback" | "start" | "localSession"> & MainPrompt & { cleared?: boolean; botob?: () => BotobAtStart | null } = {},
): string {
  removeWakeFolder(projectDir);
  const own = ownSessionStart({ projectDir, host, hostSessionId, folder: main.folder, folderIsFallback: main.folderIsFallback, start: main.start, localSession: main.localSession }, { prompt: main.prompt, requestedModel: main.requestedModel });
  if (own !== null) return own;
  const effectiveTexts = main.localSession === undefined ? texts : { ...texts, model: main.localSession.model, local: true };
  return new SessionStart({ projectDir, unattended, host, feedback, refreshed, doctor, botob: main.botob, hostSessionId, launchFolder: launchFolderOf({ projectDir, ...main }), activity, connections: main.connections, sessionTitle: main.sessionTitle, cleared: main.cleared === true }).context(effectiveTexts);
}

/** Removes the folder .tmb/wake an older tmb left in the project, and only there: a link in its place, or in place of .tmb, stays. Never throws: a later session start tries again. */
function removeWakeFolder(projectDir: string): void {
  try {
    const tmbFolder = path.join(projectDir, PROJECT_DIR_NAME);
    const folder = path.join(tmbFolder, "wake");
    const isFolder = (at: string): boolean => lstatSync(at, { throwIfNoEntry: false })?.isDirectory() === true;
    if (isFolder(tmbFolder) && isFolder(folder)) rmSync(folder, { recursive: true, force: true });
  } catch {
    // What could not be removed harms nothing.
  }
}

/** The feedback program's first-run section; never throws, as a session start must not fail. */
function feedbackSection(feedback: FeedbackEnv): string {
  try {
    return firstRunSection(feedback);
  } catch {
    return "";
  }
}

/** The states of an old task a merge of its pull request does not make done: reopened for rework, back in review, or failed. */
const REWORK_STATES = ["in_progress", "in_review", "failed"] as const;

/**
 * Each old task in progress, in review or failed whose current pull request the record holds as merged
 * (trustmybot/tmb#438): the merge did not make it done, as one that came during rework does not. A read
 * of the record only. One line each, with the way out; empty when there is none.
 */
function mergedDuringReworkTasks(store: Store): string[] {
  const lines: string[] = [];
  for (const task of REWORK_STATES.flatMap((state) => store.listTasks(state)).sort((a, b) => a.id.localeCompare(b.id))) {
    if (!ownsBranch(task) || task.prUrl === null) continue;
    if (store.mirror.pullRequestAt(task.prUrl)?.state !== "merged") continue;
    lines.push(
      `task ${task.id} ${quoted(task.title)} (${task.state}): its pull request ${task.prUrl} merged, but the merge did not make the task done. ` +
        "Carry its work into a new task, or abandon it with task_abandon.",
    );
  }
  return lines;
}

/**
 * With no task in progress, and none in review without a pull request yet, tries again to remove the
 * worktrees and branches done and abandoned tasks kept (trustmybot/tmb#132, trustmybot/tmb#170), so
 * one goes once its files are gone or ignored.
 * Only those tmb made, in a repo it works in. Then removes each folder under .tmb/worktrees that
 * holds nothing but the host's write markers (trustmybot/tmb#575). Never throws.
 */
function tidyClosedTasks(store: Store, projectDir: string, writeMarkers: readonly string[]): void {
  try {
    // An old task in review that waits on its open pull request can wait for weeks; only one with no pull request yet still moves files.
    if (store.listTasks("in_progress").length > 0 || store.listTasks("in_review").some((task) => task.prUrl === null)) return;
    // Each repo's git holds its own tasks' worktrees and branches. A migrated task's, and those in an exempt repo, are left alone.
    const byRepo = new Map<string | null, Task[]>();
    for (const task of tasksToCleanUp(store, [...store.listTasks("done"), ...store.listTasks("abandoned")])) byRepo.set(task.repo, [...(byRepo.get(task.repo) ?? []), task]);
    for (const [repo, tasks] of byRepo) retryKeptCheckouts(store, repoDirOf(projectDir, repo), tasks);
    // git is asked which folders it still lists only in repos tmb works in.
    const repoDirs = new Set([projectDir, ...tasksToCleanUp(store, store.listTasks()).map((task) => repoDirOf(projectDir, task.repo))]);
    sweepMarkerOnlyFolders(store, projectDir, [...repoDirs], writeMarkers);
  } catch {
    // A session start never fails over a cleanup; the next one tries again.
  }
}

/** The role whose sessions bound "since the last session". */

/**
 * What ended since the previous planner session, from the record and never from GitHub
 * (trustmybot/tmb#458): each feature that moved to merged or closed, and each old task that
 * closed with cause `merged`, then the local merges this start makes, then each pull request merged
 * into a base branch with no passing review or waiver on its head, a skipped review gate
 * (trustmybot/tmb#70). Then each old task in
 * review whose pull request closed without a merge, and each old task whose pull request merged
 * during rework, at every start while it stays so. Empty when
 * there is nothing to say. Never throws.
 */
function endedPullRequests(store: Store, projectDir: string, host: string | undefined, session: string | null, refs: RepoRefs): string {
  const actor: Actor = host === undefined ? { kind: "human" } : session === null ? { kind: "agent", role: "planner", host } : { kind: "agent", role: "planner", host, session };
  try {
    // The previous planner session's start is read from the record's `sessions` table, which keeps
    // each host session's started_at; the events log keeps the same time only inside its created
    // event's data. With no earlier session every end so far counts, the first run's case. The ends
    // that session itself wrote, as the local merges its own start listed, are not told again.
    const previous = store.previousSession(PLANNER_ROLE, session);
    // Ends written by this start come back from refreshPullRequestStates as lines, so the record is read up to the newest event before it.
    const through = store.newestEventId();
    // No start waits for a remote: the process that follows it fetches, and the next refresh records what that brought.
    const moved = refreshPullRequestStates(store, actor, projectDir, { refs, fetch: false });
    const window = { since: previous?.startedAt ?? null, through, exceptSession: previous?.id ?? null };
    const ended = [...recordedPullRequestEnds(store, window), ...moved, ...skippedGatesEnded(store, projectDir, readSettings(store), window)];
    const closed = closedUnmergedTasks(store);
    const mergedInRework = mergedDuringReworkTasks(store);
    const section = (heading: string, lines: string[]) => (lines.length === 0 ? "" : `\n\n${heading}\n\n${lines.map((line) => `- ${line}`).join("\n")}`);
    return section(PULL_REQUESTS_ENDED_HEADING, ended) + section(OLD_TASKS_IN_REVIEW_HEADING, oldTasksInReview(store)) + section(CLOSED_UNMERGED_TASKS_HEADING, closed) + section(MERGED_DURING_REWORK_HEADING, mergedInRework);
  } catch {
    return "";
  }
}

/** The task states that still hold work: a task done or abandoned is never named as left behind. */
const UNFINISHED_TASK_STATES = ["in_progress", "in_review", "approved", "failed"] as const;

/** Record text on one line and quoted, so a title cannot forge a heading or a line of a list. */
function quoted(text: string): string {
  return JSON.stringify(oneLineText(text));
}

/** Each task still holding work, grouped by `key`, in id order. */
function unfinishedTasksBy(store: Store, key: (task: Task) => string | null): Map<string, Task[]> {
  const tasks = UNFINISHED_TASK_STATES.flatMap((state) => store.listTasks(state)).sort((a, b) => a.id.localeCompare(b.id));
  const grouped = new Map<string, Task[]>();
  for (const task of tasks) {
    const at = key(task);
    if (at !== null) grouped.set(at, [...(grouped.get(at) ?? []), task]);
  }
  return grouped;
}

const taskList = (tasks: readonly Task[]): string => tasks.map((task) => `task ${task.id} ${quoted(task.title)} (${task.state})`).join(", ");

/**
 * The tasks a close or a merge outside the flow left behind, from the record alone, at every start
 * while they stay so (trustmybot/tmb#438): each closed issue with a task in progress, in review, approved or
 * failed, and each merged feature branch with such a task, with the way out. Empty when there is
 * none. Never throws.
 */
function leftBehindTasks(store: Store): string {
  try {
    const byIssue = unfinishedTasksBy(store, (task) => task.issueId);
    const issues: string[] = [];
    const logins = loginsByRepo(store);
    for (const [issueId, tasks] of [...byIssue].sort(([a], [b]) => a.localeCompare(b))) {
      const issue = store.getIssue(issueId);
      if (issue === null || issue.state !== CLOSED) continue;
      // A mirrored issue is linked where it lives; a local one by its id, as the open work names it.
      const link = issue.remoteUrl;
      issues.push(`issue ${issue.id} ${titleOf(store, issue, logins, quoted)}${link === null ? "" : ` (${link})`} is closed, and its tasks are not finished: ${taskList(tasks)}. Finish each one, or abandon it with task_abandon.`);
    }
    const byFeature = unfinishedTasksBy(store, (task) => task.featureId);
    const features: string[] = [];
    for (const feature of store.listFeatures(MERGED)) {
      const tasks = byFeature.get(feature.id);
      if (tasks === undefined) continue;
      const where = feature.repo === null ? "" : ` in ${feature.repo}`;
      features.push(`feature branch ${quoted(feature.name)}${where} is merged, and its tasks are not finished: ${taskList(tasks)}. Carry each one's work into a task on a new feature branch, or abandon it with task_abandon.`);
    }
    const section = (heading: string, lines: string[]) => (lines.length === 0 ? "" : `\n\n${heading}\n\n${lines.map((line) => `- ${line}`).join("\n")}`);
    return section(CLOSED_ISSUE_TASKS_HEADING, issues) + section(MERGED_FEATURE_TASKS_HEADING, features);
  } catch {
    return "";
  }
}

/** What a session start is told: the project, whether anyone can answer, the host, and what the adapter found before it. */
type SessionStartOptions = {
  readonly projectDir: string;
  readonly unattended: boolean;
  readonly host: string | undefined;
  readonly feedback: FeedbackEnv | undefined;
  /** What the hook found before the start: the host files an update refreshed first, then other lines, the age of the brief among them; null for none. */
  readonly refreshed: string | null;
  /** The one line on what doctor finds; `startingSession` is the record's id of the session this start opened, null when it opened none. */
  readonly doctor: ((projectDir: string, startingSession: string | null) => string | null) | undefined;
  /** What the program found of BoToB on this device; undefined when the entry point looks for nothing. */
  readonly botob: (() => BotobAtStart | null) | undefined;
  /** The host's own id for the session that starts, when the host gives one (trustmybot/tmb#63). */
  readonly hostSessionId: string | undefined;
  /** The folder the session was launched in, as its row stores it; null when not known or outside the project. */
  readonly launchFolder: string | null;
  /** When a host's agent last did something, from the adapters; undefined when the entry point gave none. */
  readonly activity: ActivityProbe | undefined;
  /** The project's running tool servers, from the entry point; undefined when it gave none. */
  readonly connections: ProjectConnections | undefined;
  /** The name the host shows for the session, when its input carries one. */
  readonly sessionTitle: string | undefined;
  /** Whether a clear started the session. */
  readonly cleared: boolean;
};

/**
 * Fits the state candidates to the remaining budget. When the fixed text before the state
 * (opening, head and role) leaves less room than the cut line needs and the state is non-empty,
 * nothing before the role is dropped and the state still gives its line saying it was cut; the
 * room between the host's budget and its cap holds it.
 */
function fitState(candidates: readonly string[], budget: number | undefined, wholeBudget: number | undefined, unit: TextUnit): string {
  const sent = fitted(candidates, budget, unit);
  if (sent === "" && wholeBudget !== undefined && candidates.some((text) => text !== "")) {
    return cutNote(wholeBudget, unit);
  }
  return sent;
}

/** Which of the sections among the shortest version's lists are given whole, not by their short line. */
type WholeSections = { gaps: boolean; settings: boolean; map: boolean };
/** The choices tried, the most whole sections first. */
const WHOLE_SECTIONS: readonly WholeSections[] = [{ gaps: true, settings: true }, { gaps: true, settings: false }, { gaps: false, settings: true }, { gaps: false, settings: false }].flatMap((sections) => [
  { ...sections, map: true },
  { ...sections, map: false },
]);
const NONE_WHOLE: WholeSections = { gaps: false, settings: false, map: false };

/** The record's normal-order state candidates and, when the record opened, the pieces for the prioritized fallback and one-time news marking. */
type RecordStates = {
  states: string[];
  news?: {
    claims: ClaimNewsPlan;
    claimsFull: { text: string; told: readonly string[] };
    pending: PendingNewsPlan;
    outside: OutsideChangesPlan;
    pendingFull: { text: string; told: readonly string[] };
    outsideFull: { text: string; told: readonly string[] };
    /** The claims another session may take over. */
    freeClaims: FreeClaims;
    frozen: string;
    attribution: string;
    /** How to write to another planner with BoToB; empty where it does not apply. */
    botob: string;
    unsetRemote: string;
    /** The settings not set, the remote's apart, for the short line that stands for their sections. */
    open: OpenPoints;
    /** The section on the incomplete code graph; empty with none. */
    gaps: string;
    /** The section on the settings that are not set, without the remote's; empty with none. */
    unsetSettings: string;
    /** The shortest version's project map, and the short line for what it says is left to compare; that line is empty with none left. */
    map: { section: string; short: string };
    /** Whether doctor's quick checks have run in the project yet. */
    doctorHasRun: boolean;
    /** The attention section sized independently of the ordinary lists. */
    attention: (max: number) => string;
    /** The part on the runs that may have stalled, with at most `max` listed. */
    stalled: (max: number) => string;
    /** The shortest version's lists, without the stalled runs, and without a section a short line stands for. */
    shortestRest: (whole: WholeSections, withTitleNote: boolean) => string;
  };
};

/** The state's text by priority, and the one-time news it holds whole. */
type FallbackText = { text: string; claimsTold: readonly string[]; pendingTold: readonly string[]; outsideTold: readonly string[] };

/** Extra room for open work, directory and missing-field entries beyond their zero-entry summaries. */
const OPTIONAL_STARTUP_LIST_BUDGET = 1_200;

/** One session start: the texts its host is given, built from the options it was started with. */
class SessionStart {
  /** The record's id of the session this start opened, once the record is read; null when it opened none. */
  private openedSession: string | null = null;
  /** Marks what the sent text holds of the remote's new names and of the teams the sync could not read as told; null when there is none. */
  private markRemoteNotes: ((store: Store, sent: string) => void) | null = null;
  /** What the program found of BoToB on this device, once asked. */
  private botobFound: BotobAtStart | null = null;
  /** The wired host's write markers, from its adapter; none when the start names no host. */
  private writeMarkers: readonly string[] = [];

  constructor(private readonly options: SessionStartOptions) {}

  context(texts: SessionStartTexts): string {
    const { projectDir, unattended, host } = this.options;
    this.writeMarkers = texts.writeMarkers ?? [];
    const reviewer = reviewsHere(projectDir, host);
    const opening = texts.opening === undefined || texts.opening.trim() === "" ? "" : texts.opening.trim();
    const head = unattended ? UNATTENDED_SECTION : "";
    const role = texts.withRole ? sessionPrompt(projectDir, host, reviewer) : "";
    const unit = texts.budgetUnit ?? "characters";
    // The opening, the head and the role go out in the same text as the state, so the state's budget is what they leave (trustmybot/tmb#558).
    const taken = [opening, head, role].reduce((sum, text) => sum + (text === "" ? 0 : textSize(text, unit) + 2), 0);
    const budget = texts.budget === undefined ? undefined : Math.max(0, texts.budget - taken);
    if (reviewer) {
      const state = fitState([joined([reviewerState(projectDir, host!, this.options.hostSessionId, this.options.launchFolder), this.hostFilesSection()])], budget, texts.budget, unit);
      return joined([opening, head, role, state]);
    }
    const state = this.plannerState(budget, texts, unit);
    const context = joined([opening, head, role, state.text]);
    const hostNote = hostNoteSection(texts.hostNote);
    const noteFits = hostNote === "" || state.text.startsWith(hostNote);
    const contextFits = texts.budget === undefined || textSize(context, unit) <= texts.budget;
    const planner = texts.withRole ? role : texts.splitRoleBudget === undefined ? "" : sessionPrompt(projectDir, host, false);
    const roleFits = texts.withRole || (texts.splitRoleBudget !== undefined && textSize(planner, unit) <= texts.splitRoleBudget);
    this.markRecordTold(state.text, [...state.pendingTold, ...state.outsideTold], state.claimsTold, noteFits && contextFits && roleFits ? { texts, role: planner } : undefined);
    return context;
  }

  /**
   * The planner's state, fitted to the budget: when a version of the lists fits whole, the text is
   * the normal order; when not even the shortest fits, what is left from the setup comes before what can wait: the
   * host's note, what init and the host left, the freeze line, the attribution lines, how to write with BoToB where it fits whole, the refreshed files, doctor, the
   * unset settings on the remote, the attention notices and stalled runs that fit whole, then the claims, pending news and outside changes that fit
   * whole, then the claims free to take, whole or by their short line, and the shortest version's other lists take what is left (without repeating those lines in the settings
   * section). Doctor's findings, the settings not set, the incomplete code graph and the base commits
   * not compared each keep a short line where their full text does not fit. Of what init and the host left, it names as much as leaves the freeze line, the
   * attribution lines and those short lines whole, and its first item always. Each step with an effect runs once, and
   * one-time news is marked told only after fitting, in a second transaction, so two starts at the
   * same moment may tell an item twice and never lose one. Never throws: a missing record gives no
   * state, a bad one a line naming the problem.
   */
  private plannerState(budget: number | undefined, texts: SessionStartTexts, unit: TextUnit): FallbackText {
    const { hostNote } = texts;
    const { unattended, feedback } = this.options;
    const record = this.recordStates(budget === undefined ? [listSizes()[0]!] : listSizes(), texts);
    const doctorPending = budget !== undefined && record.news?.doctorHasRun === false;
    const doctor = this.doctorTexts(doctorPending);
    const findings = [this.hostFilesSection(), doctor.full];
    // A folder with no record has nothing set up, so nothing is left from it.
    const leftovers = record.states.some((state) => state !== "") ? leftoversSections(texts.leftovers) : [];
    // Only the planner's attended session tells the Human about the feedback program, once per program on this machine.
    const told = unattended || feedback === undefined ? "" : feedbackSection(feedback);
    // The style is kept in the program's state folder, which the feedback environment names.
    const explanation = feedback === undefined ? "" : explanationSection(feedback.stateDir);
    const candidates = record.states.map((state) => joined([state === "" ? "" : hostNoteSection(hostNote), state, state === "" ? "" : explanation, leftovers[0] ?? "", ...findings, told]));

    let pendingTold: readonly string[] = [];
    let claimsTold: readonly string[] = [];
    let outsideTold: readonly string[] = [];
    let sent: string;

    const wholeFit = budget === undefined ? candidates[0] : candidates.find((text) => textSize(text, unit) <= budget);
    if (wholeFit !== undefined || budget === undefined) {
      sent = wholeFit ?? "";
      if (record.news !== undefined) {
        pendingTold = record.news.pendingFull.told;
        outsideTold = record.news.outsideFull.told;
        claimsTold = record.news.claimsFull.told;
      }
    } else {
      const note = cutNote(budget, unit);
      const noteSize = textSize(note, unit);
      if (noteSize > budget) {
        sent = texts.budget !== undefined && candidates.some((text) => text !== "") ? cutNote(texts.budget, unit) : "";
      } else if (record.news === undefined) {
        sent = fitState(candidates, budget, texts.budget, unit);
      } else {
        const fallback = this.prioritized(record.news, { limit: budget - noteSize, unit, hostNote: hostNoteSection(hostNote), leftovers, doctor, ending: [explanation, told] });
        ({ claimsTold, pendingTold, outsideTold } = fallback);
        sent = `${fallback.text}${note}`;
      }
    }

    this.markToldNotice(told, sent);
    this.markBotobProblemTold(sent);
    return { text: sent, pendingTold, outsideTold, claimsTold };
  }

  /**
   * The state's text when not even the shortest version fits whole, within `limit` and without its cut line. The short
   * lines of the sections the planner has to act on are set aside first; a section whose full text fits beside them is
   * given whole in place of its line. Only the host's note, the first item left from the setup, the freeze line and the
   * attribution lines come before them.
   */
  private prioritized(news: NonNullable<RecordStates["news"]>, { limit, unit, hostNote, leftovers, doctor, ending }: { limit: number; unit: TextUnit; hostNote: string; leftovers: readonly string[]; doctor: { full: string; short: string }; ending: readonly string[] }): FallbackText {
    const size = (text: string) => textSize(text, unit);
    /** What a text takes with the blank line that parts it from the next; nothing when empty. */
    const cost = (text: string) => (text === "" ? 0 : size(text) + 2);
    const { freeClaims, frozen, attribution, botob, unsetRemote, open, gaps, unsetSettings, map } = news;
    const shortLines = ({ remote: whole, ...rest }: WholeSections & { remote: boolean }) =>
      [onboardingShortLine({ unset: rest.settings ? [] : open.unset, remote: whole ? [] : open.remote }), rest.gaps || gaps === "" ? "" : graphShortLine(), rest.map ? "" : map.short].filter((line) => line !== "").join("\n");

    const parts: string[] = [];
    let used = 0;
    const add = (text: string) => {
      if (text === "") return;
      used += cost(text);
      parts.push(text);
    };
    const room = () => limit - used;

    const firstAttention = cost(news.attention(1));
    const reservedShort = cost(shortLines({ ...NONE_WHOLE, remote: false }));
    // The first item left from the setup stays whole, and so do the freeze line and the attribution lines where they fit: they
    // come before the short lines. Attribution lines that cannot be whole give way to them.
    const first = [hostNote, leftovers.at(-1) ?? ""];
    const kept = [first, [...first, frozen], [...first, frozen, attribution]].map((texts) => size(joined(texts).trimEnd())).filter((most, at) => at === 0 || most <= limit).at(-1)!;
    const openingCost = kept === 0 ? 0 : kept + 2;
    const reservedAttention = firstAttention + openingCost + cost(doctor.short) + reservedShort <= limit ? firstAttention : 0;
    let reserved = cost(doctor.short) + reservedShort + reservedAttention;
    // How to write with BoToB is whole or left out, and gives way to all of these.
    const keptBotob = cost(joined([...first, frozen, attribution, botob]).trimEnd()) <= limit - reserved ? botob : "";
    const openings = (leftovers.length === 0 ? [""] : leftovers).map((left) => joined([hostNote, left, frozen, attribution, keptBotob]).trimEnd());
    const shortest = openings.at(-1)!;
    add(openings.find((text) => size(text) + 2 <= limit - reserved) ?? sliceToSize(shortest, Math.max(limit - reserved - 2, kept), unit).trimEnd());

    add(sliceToSize(this.hostFilesSection(), room() - reserved - 2, unit).trimEnd());
    reserved -= cost(doctor.short);
    add(cost(doctor.full) <= room() - reserved ? doctor.full : doctor.short);
    const remoteWhole = cost(unsetRemote) <= room() - reservedAttention - cost(shortLines({ ...NONE_WHOLE, remote: true }));
    if (remoteWhole) add(unsetRemote);
    // The short lines keep their room while the lists below are fitted, and give it back where the full text came after all.
    const before = parts.length;
    used += cost(shortLines({ ...NONE_WHOLE, remote: remoteWhole }));

    // Keep action lines whole before adding news and ordinary lists.
    const fittingList = (render: (max: number) => string, max: number): string => {
      for (let count = max; count >= 0; count--) {
        const text = render(count).trim();
        if (size(text) <= room()) return text;
      }
      return "";
    };
    const attention = fittingList(news.attention, OPEN_WORK_MAX);
    add(attention);
    add(fittingList(news.stalled, STALLED_RUNS_MAX));
    const told = [news.claims, news.pending, news.outside].map((plan) => {
      if (room() <= 0) return [];
      const fittedNews = plan.fit(room(), unit, false);
      add(fittedNews.text);
      return fittedNews.told;
    });
    // Whole only where the sections that a short line stands for still fit whole beside it.
    if (cost(freeClaims.full) <= room() - cost(gaps) - cost(unsetSettings)) add(freeClaims.full);
    else if (cost(freeClaims.short) <= room()) add(freeClaims.short);

    const texts = WHOLE_SECTIONS.map((whole) => {
      const short = shortLines({ ...whole, remote: remoteWhole });
      const rest = joined([news.shortestRest(whole, !hasWithheldTitle(attention)), ...ending]).trimEnd();
      const text = sliceToSize([...parts.slice(0, before), short, ...parts.slice(before), rest].filter((part) => part !== "").join("\n\n"), limit, unit).trimEnd();
      const isWhole = (!whole.gaps || text.includes(gaps.trim())) && (!whole.settings || text.includes(unsetSettings.trim())) && (!whole.map || map.short === "" || text.includes(map.section.trim()));
      return { text, isWhole };
    });
    const { text } = texts.find(({ isWhole }) => isWhole)!;
    return { text, claimsTold: told[0]!, pendingTold: told[1]!, outsideTold: told[2]! };
  }

  /** What doctor finds, whole and by its short line; while its checks have not run, both say so. Empty when there is nothing to say. */
  private doctorTexts(pending: boolean): { full: string; short: string } {
    const under = (line: string) => `${namingProgram(DOCTOR_HEADING)}\n\n${line}`;
    const full = this.doctorSection();
    if (full !== "") return { full, short: under(DOCTOR_SHORT_LINE) };
    const text = pending && this.options.doctor !== undefined ? under(DOCTOR_NOT_RUN_LINE) : "";
    return { full: text, short: text };
  }

  /** Records the guidance, and marks what is said of the remote, claims, pending news and outside changes as told, where the startup text holds them whole. Never throws. */
  private markRecordTold(sent: string, newsTold: readonly string[], claimsTold: readonly string[], guidance?: { texts: SessionStartTexts; role: string }): void {
    const session = this.openedSession;
    if (this.markRemoteNotes === null && newsTold.length === 0 && claimsTold.length === 0 && (session === null || guidance === undefined)) return;
    const opened = openProjectStore(this.options.projectDir, { create: false });
    if (!opened.ok) return;
    try {
      opened.store.transaction(() => {
        this.markRemoteNotes?.(opened.store, sent);
        markOutsideChangesTold(opened.store, session, newsTold);
        markClaimNewsTold(opened.store, session, claimsTold);
      });
      if (session !== null && guidance !== undefined) recordStartupGuidance(opened.store.sessions, session, guidance.texts, guidance.role, !guidance.texts.withRole);
    } catch {
      // A session start must not fail; the lines are then told again next time.
    } finally {
      opened.store.close();
    }
  }

  /**
   * Marks the feedback program's notice as said only when the budget left it whole in the text sent,
   * and not in a session that refreshed the host files, whose host may still list the skill those
   * files replaced; else the next session start shows it again (trustmybot/tmb#561). Never throws.
   */
  private markToldNotice(told: string, sent: string): void {
    const { feedback, refreshed } = this.options;
    if (feedback === undefined || told === "" || (refreshed !== null && HOST_FILES_REFRESHED.test(refreshed)) || !sent.includes(told)) return;
    try {
      markFirstRunTold(feedback);
    } catch {
      // A session start must not fail; the notice is then shown again next time.
    }
  }

  /** Counts the line on what is wrong with BoToB as told only when the budget left it whole in the text sent. Never throws. */
  private markBotobProblemTold(sent: string): void {
    const found = this.botobFound;
    if (found === null || found.state === "unavailable" || !sent.includes(found.problem)) return;
    try {
      found.markTold?.();
    } catch {
      // A session start must not fail; the line is then told again next time.
    }
  }

  private botobSection(store: Store, session: string | null, platform: NodeJS.Platform | undefined): string {
    try {
      this.botobFound = this.options.botob?.() ?? null;
    } catch {
      this.botobFound = null;
    }
    return botobSection(store, this.options.projectDir, session, this.botobFound, platform);
  }

  /** The record's part of the planner's state at each list size; one line naming the problem when it cannot be read, none when there is no record. */
  private recordStates(sizes: readonly ListSizes[], texts: SessionStartTexts): RecordStates {
    const { projectDir, host, hostSessionId, launchFolder, activity, connections, sessionTitle, cleared } = this.options;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return { states: [opened.error.failure === "missing" ? "" : unopenedLine(opened.error)] };
    try {
      const arrived = watchArrival(opened.store, projectDir, host, hostSessionId);
      const session = startedSession(opened.store, host, hostSessionId, launchFolder);
      this.openedSession = session;
      if (session !== null) {
        groupPastSessions(opened.store);
        goOnInHostConversation(opened.store, session);
        arrived();
        if (cleared) continueCleared(opened.store, session);
        keepHostName(opened.store, opened.store.sessions.getFacts(session), sessionTitle ?? "");
      }
      tidyClosedTasks(opened.store, projectDir, this.writeMarkers);
      // The one reading of the branches this start judges, made after the clean-up, which deletes some.
      const refs = new RepoRefs();
      const ended = endedPullRequests(opened.store, projectDir, host, session, refs);
      // After the ends, so a merge this start recorded names the tasks it left behind.
      const behind = leftBehindTasks(opened.store);
      const stalled = stalledRunsPart(opened.store, new Date(), activity === undefined ? undefined : { projectDir, probe: activity });
      // Judged from the record as it is: the poll of the remote runs after this start (trustmybot/tmb#69).
      const drift = taskDriftSection(opened.store, projectDir, runningName(), refs);
      const changed = drift === "" ? "" : `\n\n${drift}`;
      const unsetOnRemote = unsetRemoteSettings(opened.store, projectDir);
      const remoteLines = unsetOnRemote.map(({ line }) => line);
      const open = { unset: emptySettings(readSettings(opened.store)).map((name) => SETTING_LABELS[name]), remote: unsetOnRemote.map(({ name }) => name) };
      const doctorHasRun = opened.store.startChecks.state().found !== null;
      const settings = emptySettingsSection(opened.store, projectDir, remoteLines);
      const unsetRemote = remoteLines.join("\n\n");
      const unsetSettings = emptySettingsSection(opened.store, projectDir, []);
      const notes = [newRemoteNames(opened.store, projectDir), unreadTeamsNote(opened.store, projectDir)].filter(({ text }) => text !== "");
      this.markRemoteNotes = notes.length === 0 ? null : (open, sent) => notes.forEach((note) => note.mark(open, sent));
      const fromRemote = notes.map(({ text }) => `\n\n${text}`).join("");
      const missingData = backfillsSection(opened.store, projectDir);
      const backfills = missingData === "" ? "" : `\n\n${namingProgram(missingData)}`;
      // Read without marking told yet: only what fits whole in the sent text is marked told.
      const signs = signsOf(projectDir, { activity, connections });
      this.route(opened.store, signs);
      const freeClaims = this.freeClaims(opened.store, signs);
      const claims = readClaimNews(opened.store, session);
      const claimsFull = claims.fit();
      const outside = readOutsideChanges(opened.store, session);
      const outsideFull = outside.fit();
      const told = [claimsFull.text, outsideFull.text].map((text) => (text === "" ? "" : `\n\n${text}`)).join("");
      // First, as it refuses the work the rest of the state lists (trustmybot/tmb#64).
      const frozen = frozenLine(opened.store);
      // Near the top too: the planner is to tell the Human before it works from the graph.
      const gaps = incompleteGraphSection(projectDir, opened.store);
      // Near the top, so a cut at the budget never reaches the lines the planner's role refers to.
      const attribution = attributionSection(opened.store, projectDir, texts);
      // Read without marking told yet: what does not fit whole spills to the next turn.
      const pending = readPendingNews(opened.store, session, true);
      const pendingFull = pending.fit();
      const botob = this.options.unattended ? "" : this.botobSection(opened.store, session, texts.platform);
      const head = [frozen, attribution, botob, gaps, pendingFull.text].map((text) => (text === "" ? "" : `${text}\n\n`)).join("");
      // They answer as the git readers of feature_list's order do, so the start and `tmb feature order` agree on each tip.
      const { tipOf: readTip, baseHeldBy } = openFeatureReaders(opened.store, projectDir, refs);
      const tipOf = memoisedTipOf(opened.store, readTip, baseHeldBy);
      // Its conversation's, so a compaction, a resume, a restart and a clear keep them.
      const areas = session === null ? [] : (opened.store.sessions.getFacts(session)?.areas ?? []);
      const missingAt = missingRequiredSection(opened.store, areas);
      const { lists: workAt, attention: attentionAt } = openWorkAt(opened.store, tipOf, areas);
      const attention = attentionAt(OPEN_WORK_MAX).trim();
      const attentionSection = attention === "" ? "" : `${attention}\n\n`;
      const attentionWithholdsTitle = hasWithheldTitle(attention);
      const map = projectMapAt(projectDir, opened.store);
      const unit = texts.budgetUnit ?? "characters";
      const listSize = (issues: string, missing: string, directories: string) =>
        textSize(issues, unit) + textSize(missing, unit) + textSize(directories, unit);
      const maxLists = texts.budget === undefined
        ? Infinity
        : listSize(workAt(0), missingAt(0), map.section(0)) + OPTIONAL_STARTUP_LIST_BUDGET;
      const rendered: { stalledMax: number; work: string; workWithoutStalled: string; withheld: boolean; map: string }[] = [];
      // Only formats: what a size needs of the record, git and the graph is read above, once for them all.
      for (const size of sizes) {
        const issues = workAt(size.work);
        const missing = missingAt(size.work);
        const directories = map.section(size.dirs);
        if (listSize(issues, missing, directories) > maxLists) continue;
        const afterStalled = `${missing === "" ? "" : `\n\n${missing}`}${changed}${ended}${behind}`;
        const work = `${issues}${stalled(size.stalled)}${afterStalled}`;
        // Before the titles it speaks of, where a cut at the budget never reaches it.
        const withheld = hasWithheldTitle(work);
        rendered.push({ stalledMax: size.stalled, work, workWithoutStalled: `${issues}${afterStalled}`, withheld, map: directories });
      }
      const stateWith = (free: string) => ({ work, withheld, map }: (typeof rendered)[number]): string => {
        const titleNote = attentionWithholdsTitle || withheld ? `${TITLES_WITHHELD_LINE}\n\n` : "";
        return `${head}${titleNote}${attentionSection}${work}${settings}${fromRemote}${backfills}${map}${told}${free === "" ? "" : `\n\n${free}`}`;
      };
      // The claims free to take are given whole only beside every stalled run, as those hold work back; after that, by their short line.
      const states = [
        ...(freeClaims.full === "" ? [] : rendered.filter(({ stalledMax }) => stalledMax === STALLED_RUNS_MAX).map(stateWith(freeClaims.full))),
        ...rendered.map(stateWith(freeClaims.short)),
      ];
      const shortest = rendered.at(-1)!;
      const shortestRest = (whole: WholeSections, withTitleNote: boolean) => {
        const titleNote = withTitleNote && shortest.withheld ? `${TITLES_WITHHELD_LINE}\n\n` : "";
        return `${whole.gaps && gaps !== "" ? `${gaps}\n\n` : ""}${titleNote}${shortest.workWithoutStalled}${whole.settings ? unsetSettings : ""}${fromRemote}${backfills}${shortest.map}`;
      };
      const attentionWithTitleNote = (max: number) => {
        const text = attentionAt(max).trim();
        return hasWithheldTitle(text) ? `${TITLES_WITHHELD_LINE}\n\n${text}` : text;
      };
      return {
        states,
        news: { claims, claimsFull, pending, outside, pendingFull, outsideFull, freeClaims, frozen, attribution, botob, unsetRemote, open, gaps, unsetSettings, map: { section: shortest.map, short: notComparedShortLine(map.notCompared) }, doctorHasRun, attention: attentionWithTitleNote, stalled, shortestRest },
      };
    } catch (error) {
      return { states: [`tmb could not read the record: ${oneLine(error)}`] };
    } finally {
      opened.store.close();
    }
  }

  /** The claims that an open main planner's session may take over from others; none for any other session. */
  private freeClaims(store: Store, signs: SessionSigns): FreeClaims {
    const session = this.openedSession === null ? null : store.sessions.getFacts(this.openedSession);
    return session === null || !isOpenMainPlanner(store, session) ? { full: "", short: "" } : readFreeClaims(store, store.sessions.newestOf(session.id), signs, new Date());
  }

  /** Routes the changes made outside the chat to the sessions they concern. Never throws: a failure leaves them to the next session that asks. */
  private route(store: Store, signs: SessionSigns): void {
    try {
      routeOutsideChanges(store, this.openedSession, signs);
    } catch {
      // The start tells what was routed before.
    }
  }

  /** The one line on refreshing the project's host files after an update (trustmybot/tmb#128). */
  private hostFilesSection(): string {
    const { refreshed } = this.options;
    if (refreshed === null) return "";
    return `${HOST_FILES_HEADING}\n\n${oneLine(refreshed)}`;
  }

  /**
   * The planner's one line on what \`tmb doctor\` finds (trustmybot/tmb#160), run after the session
   * start's own clean-up so it counts only what is left. Never throws.
   */
  private doctorSection(): string {
    const { projectDir, doctor } = this.options;
    let line: string | null = null;
    try {
      line = doctor?.(projectDir, this.openedSession) ?? null;
    } catch {
      line = null;
    }
    if (line === null) return "";
    return `${namingProgram(DOCTOR_HEADING)}\n\n${oneLine(line)}`;
  }
}

/** The reviewer's role and rules as a session takes them. */
export const reviewerRole = withRules(REVIEWER_FILE.body, REVIEWER_FILE.name);
