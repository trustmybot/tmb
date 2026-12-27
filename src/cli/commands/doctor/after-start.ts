// What a planner's session start leaves to a process of its own, so no session waits for it: the poll
// of the remote, the fetch of the base branches work waits on, then doctor's quick checks, whose count the next session starts say.
import path from "node:path";
import { parseArgs } from "node:util";
import { fetchDeliveryBases, openProjectStore, PROJECT_DIR_NAME, projectRootOf } from "../../../engine/index.ts";
import { FLOOR_MS, type SpawnListener, spawnDetached, syncProject } from "../../../syncer/index.ts";
import { HIDDEN, ParsedCommand, type Runtime } from "../../program/index.ts";
import { keepStartChecks } from "./start-line.ts";

/** The command that polls and checks, which only tmb itself runs. */
const AFTER_START = "after-session-start";
/** The process's log, in the project's .tmb folder: its stdout and stderr, so the hook that starts it holds neither. */
const AFTER_START_LOG = "after-session-start.log";

export type AfterStartOptions = {
  /** The command of the build running the hook. */
  command: readonly string[];
  /** The record's id of the session that started, when the start opened one. */
  startingSession: string | null;
  now?: () => Date;
  /** How the process is started; detached, through the OS, unless a test stands in. */
  spawn?: SpawnListener;
};

/**
 * Starts `tmb after-session-start` detached, unless another start did less than the floor between two
 * polls ago. Returns whether it did. Never throws, and never waits for it.
 */
export function startAfterStart(projectDir: string, { command, startingSession, now = () => new Date(), spawn = spawnDetached }: AfterStartOptions): boolean {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return false;
    const { store } = opened;
    try {
      const at = now();
      // Claimed under the write lock before the process starts, so starts that run together start one.
      const claimed = store.transaction(() => {
        const { startedAt } = store.startChecks.state();
        if (startedAt !== null && Math.abs(at.getTime() - Date.parse(startedAt)) < FLOOR_MS) return false;
        store.startChecks.setState({ startedAt: at.toISOString(), startingSession });
        return true;
      });
      if (!claimed) return false;
      const started = didSpawn(spawn, [...command, AFTER_START], projectDir);
      // One that did not start holds the next start's back no longer.
      if (!started) store.startChecks.setState({ startedAt: null });
      return started;
    } finally {
      store.close();
    }
  } catch {
    return false;
  }
}

function didSpawn(spawn: SpawnListener, command: readonly string[], projectDir: string): boolean {
  try {
    return spawn(command, { cwd: projectDir, logFile: path.join(projectDir, PROJECT_DIR_NAME, AFTER_START_LOG) }) !== null;
  } catch {
    return false;
  }
}

export class AfterStartCommand extends ParsedCommand<null> {
  readonly name = AFTER_START;
  readonly summary = "Poll the remote and check the project after a session start";
  readonly listing = HIDDEN;

  constructor(
    private readonly runtime: Runtime,
    /** Polls the project's remotes, under the ordinary floor and claim; the syncer unless a test stands in. */
    private readonly poll: (projectDir: string) => Promise<unknown> = syncProject,
  ) {
    super();
  }

  usage(): string {
    return `  tmb after-session-start   Read what changed on the remote, fetch the base branches that
                            reviewed work waits on, then run tmb doctor's quick checks and keep how many things need a look for the next session start.
                            Started by tmb itself when a session opens, never typed by the user`;
  }

  protected parse(args: readonly string[]): null {
    parseArgs({ args: [...args], options: {}, strict: true });
    return null;
  }

  protected async execute(): Promise<number> {
    const projectDir = projectRootOf(this.runtime.cwd());
    try {
      await this.poll(projectDir);
    } catch (error) {
      // The checks need no remote.
      this.runtime.err(`the poll failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    fetchBases(projectDir);
    keepStartChecks(this.runtime.doctorEnvironment(projectDir), justStarted(projectDir));
    return 0;
  }
}

/** Fetches the base branches the start judged by as they were; the next refresh of the record records a merge this brings. */
function fetchBases(projectDir: string): void {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return;
  try {
    fetchDeliveryBases(opened.store, projectDir);
  } finally {
    opened.store.close();
  }
}

/** The session whose start this process follows, and when it did, from the claim. */
function justStarted(projectDir: string): { startingSession: string | null; startedAt: string | null } {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return { startingSession: null, startedAt: null };
  try {
    const { startingSession, startedAt } = opened.store.startChecks.state();
    return { startingSession, startedAt };
  } finally {
    opened.store.close();
  }
}
