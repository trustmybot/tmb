// The folder inside a project that holds tmb's record, its code graph and its worktrees.
export const PROJECT_DIR_NAME = ".tmb";

/**
 * The environment variable that marks a test run (trustmybot/tmb#444). Set to "1", a project's
 * record is looked for only in the folder given, never in its parents, so a test started inside
 * a real tmb project cannot reach that project's record.
 */
export const TEST_FLAG_ENV = "TMB_TEST";

/** Whether the environment marks a test run: only "1" counts. */
export function isTestRun(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[TEST_FLAG_ENV] === "1";
}
/** The file in that folder naming each file of tmb's the Human edited, kept as theirs by the last init or refresh, and how to settle it. */
export const INIT_CONFLICTS_LOG_NAME = "init-conflicts.log";
