// The project's checks in the order they print, and the runner that keeps one failing check from
// stopping the rest (trustmybot/tmb#160). The checks themselves live beside this file.
import path from "node:path";
import { projectRootOf, runningName, projectElsewhereLine } from "../../../engine/index.ts";
import { botobEnrollmentCheck, unregisteredChatsCheck } from "./botob-checks.ts";
import { accountCheck } from "./account-check.ts";
import { ghCheck, otherRecordsCheck } from "./place-checks.ts";
import { extensionsCheck } from "./extensions-check.ts";
import { GITHUB_GUARD_CHECK, githubGuardCheck } from "./github-guard-check.ts";
import { accountTeamsCheck } from "./account-teams-check.ts";
import { openEditsCheck, pendingChangesCheck, pendingPostsCheck } from "./pending-changes-check.ts";
import { projectScopeCheck } from "./project-scope-check.ts";
import { retiredKeysCheck } from "./retired-keys-check.ts";
import { finding, holdsRecord, oneLine, recordCheck, type RecordState } from "./record-check.ts";
import { RECORD_SIZE_CHECK, recordSizeCheck } from "./record-size-check.ts";
import { checkoutChecks, graphChecks, reviewWorktreeChecks, openTasksCheck, remoteSyncCheck, settingsCheck, unfinishedCheck } from "./state-checks.ts";
import { ACCOUNT_CHECK, ACCOUNT_TEAMS_CHECK, BOTOB_ENROLLMENT_CHECK, type Check, COMMENT_WAKES_CHECK, type DoctorEnv, type Finding, OPEN_EDITS_CHECK, PENDING_CHANGES_CHECK, PENDING_POSTS_CHECK, PROJECT_SCOPE_CHECK, type ProjectPlace, type RecordContext } from "./types.ts";
import { skippedGateCheck, workAroundCheck } from "./use.ts";
import { unwiredWorktreesCheck } from "./unwired-check.ts";
import { costCheck, hostCostCheck, pricesCheck, repoOfTasksCheck } from "./whole-record-checks.ts";
import { wakeCheck } from "./wake-check.ts";
import { hostFilesChecks, programTieCheck, wiredCommand } from "./wiring-checks.ts";

/** Runs one check; a check that throws becomes a failure that looks like tmb's own bug. */
export function guarded(check: string, scope: Finding["scope"], run: () => Finding | Finding[]): Finding[] {
  try {
    const result = run();
    return Array.isArray(result) ? result : [result];
  } catch (error) {
    return [{ check, scope, status: "fail", summary: `the check itself failed: ${oneLine(error)}`, bug: true, fix: { say: `this looks like tmb's own bug: \`${runningName()} feedback\` drafts a report` } }];
  }
}

/** Runs each check not in `skip`, in order, each one guarded. */
export function runEach<Context>(checks: readonly Check<Context>[], scope: Finding["scope"], context: Context, skip: ReadonlySet<string>): Finding[] {
  return checks.filter((check) => !skip.has(check.name)).flatMap((check) => guarded(check.name, scope, () => check.run(context)));
}

/** The name of the check of runs, sessions and tasks with a start and no end. */
export const UNFINISHED_CHECK = "unfinished work";

/** The checks that read the project's record, in the order they print. */
const RECORD_CHECKS: readonly Check<RecordContext>[] = [
  { name: "host files", run: ({ env, projectDir, store, settings }) => hostFilesChecks(env, projectDir, { store, settings }) },
  { name: "program tie", run: ({ env, projectDir, store, settings }) => programTieCheck(env, projectDir, store, settings) },
  { name: "settings", run: ({ env, projectDir, store, settings }) => settingsCheck(env, projectDir, store, settings) },
  // The record's extensions against the disk (trustmybot/tmb#437).
  { name: "extensions", run: ({ env, projectDir, store, settings }) => extensionsCheck(env, projectDir, store, settings) },
  { name: UNFINISHED_CHECK, run: ({ env, projectDir, store }) => unfinishedCheck(env, projectDir, store) },
  { name: "open tasks", run: ({ env, projectDir, store }) => openTasksCheck(projectDir, store, env.showRecordTitles) },
  { name: "done tasks", run: ({ env, projectDir, store }) => checkoutChecks(env, projectDir, store) },
  { name: "review worktrees", run: ({ env, projectDir, store }) => reviewWorktreeChecks(env, projectDir, store) },
  { name: "code graph", run: ({ env, projectDir, settings }) => graphChecks(env, projectDir, settings) },
  { name: "remote sync", run: ({ env, projectDir, store, settings }) => remoteSyncCheck(env, projectDir, store, settings) },
  { name: BOTOB_ENROLLMENT_CHECK, run: ({ env, projectDir, store, settings }) => [...botobEnrollmentCheck(env, projectDir, settings), ...unregisteredChatsCheck(env, projectDir, store)] },
  { name: COMMENT_WAKES_CHECK, run: ({ env, projectDir, store, settings }) => wakeCheck(env, projectDir, store, settings) },
  { name: PENDING_CHANGES_CHECK, run: ({ env, store, settings }) => pendingChangesCheck(env, store, settings) },
  { name: OPEN_EDITS_CHECK, run: ({ env, store }) => openEditsCheck(env, store) },
  { name: PENDING_POSTS_CHECK, run: ({ env, store, settings }) => pendingPostsCheck(env, store, settings) },
  { name: ACCOUNT_CHECK, run: ({ projectDir, store, settings }) => accountCheck(projectDir, store, settings) },
  { name: ACCOUNT_TEAMS_CHECK, run: ({ projectDir, store, settings }) => accountTeamsCheck(projectDir, store, settings) },
  { name: PROJECT_SCOPE_CHECK, run: ({ projectDir, store, settings }) => projectScopeCheck(projectDir, store, settings) },
  // The rules only GitHub can enforce on a Feature branch base; a report only, never a failure.
  { name: GITHUB_GUARD_CHECK, run: ({ env, projectDir, settings }) => githubGuardCheck(env, projectDir, settings) },
  // Whether tmb is used and its record is whole (trustmybot/tmb#257).
  { name: "work around tmb", run: ({ env, projectDir, store, settings }) => workAroundCheck(env, projectDir, store, settings) },
  // A merged pull request whose head no review passed and no waiver names (trustmybot/tmb#70).
  { name: "skipped review gate", run: ({ projectDir, store, settings }) => skippedGateCheck(projectDir, store, settings) },
  { name: "run costs", run: ({ env, store }) => costCheck(store, env.now()) },
  { name: "host costs", run: ({ env, store }) => hostCostCheck(store, env.now()) },
  { name: "prices", run: ({ env, store }) => pricesCheck(env, store) },
  { name: "task repos", run: ({ env, store, settings }) => repoOfTasksCheck(env, store, settings) },
  { name: RECORD_SIZE_CHECK, run: ({ projectDir, store }) => recordSizeCheck(projectDir, store) },
  { name: "unwired sessions", run: ({ env, projectDir, store, settings }) => unwiredWorktreesCheck(env, projectDir, store, settings, wiredCommand(env, projectDir, settings)) },
];

/** The project's checks that need no record, after the record's. */
const PLACE_CHECKS: readonly Check<ProjectPlace>[] = [
  { name: "gh", run: ({ env }) => ghCheck(env) },
  { name: "other records", run: ({ projectDir }) => otherRecordsCheck(projectDir) },
  // Reads the file alone, so a file the loader refuses for an unknown key is still reported.
  { name: "config keys", run: ({ env, projectDir }) => retiredKeysCheck(projectDir, env.program.name) },
];

/** The project's checks, in the order they print; `skip` names checks to leave out. */
export function projectFindings(env: DoctorEnv, skip: ReadonlySet<string> = new Set()): Finding[] {
  const start = path.resolve(env.cwd);
  const projectDir = projectRootOf(start);
  if (!holdsRecord(projectDir)) {
    const skipped = `no tmb record in ${start} or above it: the project's checks are skipped`;
    const elsewhere = projectElsewhereLine(start);
    return [finding("record", elsewhere === null ? { status: "ok", summary: skipped, fix: { say: `\`${env.program.name} init\` sets one up` } } : { status: "ok", summary: `${skipped}. ${elsewhere}` })];
  }
  const findings: Finding[] = [];
  let state: RecordState = { store: null, why: "the record check failed" };
  findings.push(
    ...guarded("record", "project", () => {
      const result = recordCheck(env, projectDir);
      state = result.state;
      return result.finding;
    }),
  );
  try {
    const current = state as RecordState;
    if (current.store !== null) {
      findings.push(...runEach(RECORD_CHECKS, "project", { env, projectDir, store: current.store, settings: current.settings }, skip));
    } else {
      findings.push(finding("record checks", { status: "ok", summary: `the checks that read the record are skipped: ${current.why}` }));
    }
  } finally {
    (state as RecordState).store?.close();
  }
  findings.push(...runEach(PLACE_CHECKS, "project", { env, projectDir }, skip));
  return findings;
}
