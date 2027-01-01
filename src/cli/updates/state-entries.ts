// Every top-level entry a tmb program writes into its state folder, by the code that writes it.
// `tmb uninstall` deletes the state folder only when it holds nothing else, so a folder that
// TMB_STATE_DIR points at by mistake, such as a project, is never deleted. A writer that adds an
// entry adds it here too: tests/unit/cli/uninstall.test.ts reads the writers and fails otherwise.
import { readdirSync } from "node:fs";
import { BOTOB_RELEASES_DIR } from "./botob-update.ts";
import { BUILDS_DIR, SESSIONS_DIR } from "./builds.ts";
import { DASHBOARDS_DIR } from "./running-dashboards.ts";

/** The names a tmb program writes at the top of its state folder, each with its writer. */
export const STATE_FOLDER_ENTRIES: readonly string[] = [
  BUILDS_DIR, // the kept builds (updates/builds.ts, Updater.keepInstalled)
  SESSIONS_DIR, // one entry per running session (Updater.startSession)
  DASHBOARDS_DIR, // one entry per running dashboard (updates/running-dashboards.ts)
  "projects", // one file per project a session ran in (Updater.startSession)
  "staged", // a downloaded build waiting to be swapped in (Updater.download)
  "staged.json", // what is staged (Updater.download)
  "update.lock", // the updater's lock (Updater.withLock)
  "check.json", // when the last look for an update started (Updater.claimLook)
  "check.lock", // held while an open session's look runs (Updater.claimLook)
  "last-check.json", // what the last update check found (Updater.keepOutcome)
  "update-mode.json", // the update mode (updates/update-mode.ts, UPDATE_MODE_FILE)
  "notified.json", // the kept build the Human was told of (Updater.firstNoticeOf)
  "feedback.json", // the feedback setting (engine/feedback/setting.ts, FEEDBACK_FILE)
  "feedback", // feedback drafts and the last-error file (engine/feedback/drafts.ts, last-error.ts)
  "explanation.json", // the explanation style (engine/explain/style.ts, EXPLANATION_FILE)
  "tools", // code-graph's tools folder (@trustmybot/code-graph, TOOLS_FOLDER)
  "tools.json", // code-graph's tool path and install settings (@trustmybot/code-graph)
  "scratch", // where code-graph's type tools work (@trustmybot/code-graph, SCRATCH_FOLDER)
  BOTOB_RELEASES_DIR,
  "code-graph", // the downloaded code-graph, one folder per version, and which is in use (cli/code-graph-command, engine/graph/copy.ts)
  "typescript-process", // the runtime tmb gives code-graph's TypeScript process, one folder per version (engine/graph/typescript-runtime.ts)
];

/**
 * A file being written, named `<name>.<pid>.tmp` and renamed into place (update-state.ts writeJson,
 * feedback's writeAtomic, the explanation style), or a build being downloaded (Updater.download).
 */
const TEMPORARY_FILE = /\.\d+\.tmp$/;

/** What a crash in the middle of taking over one of the updater's locks leaves until the next takeover (engine/platform/lock.ts takeLock). */
const LEFT_TAKEOVER = /^(?:update|check)\.lock(?:\.takeover)+$/;

/** Files the operating system's file browser leaves in any folder it shows. */
const FILE_BROWSER_FILES: readonly string[] = [".DS_Store", "Thumbs.db", "desktop.ini"];

/** Whether `name`, at the top of a state folder, is one tmb writes there. */
export function isStateFolderEntry(name: string): boolean {
  return STATE_FOLDER_ENTRIES.includes(name) || TEMPORARY_FILE.test(name) || LEFT_TAKEOVER.test(name) || FILE_BROWSER_FILES.includes(name);
}

/** The top-level entries of `stateDir` that tmb does not write there, sorted; none for a missing or empty folder. */
export function unknownStateEntries(stateDir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(stateDir);
  } catch {
    return [];
  }
  return names.filter((name) => !isStateFolderEntry(name)).sort();
}
