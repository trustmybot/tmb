// A role tmb started on another host itself (trustmybot/tmb#802): how the host's session learns of it from its
// environment, and what the host reported of the run, stored once its process ended.
import { claimedRunOf } from "../team/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import type { HostProcess, HostRunReading, Run, Store } from "../record/index.ts";
import { mainSessionEnd, type RoleStart } from "./main-session.ts";

const LINE_VARIABLE = "TMB_START_LINE";
const ID_VARIABLE = "TMB_START_ID";

/** The variables tmb starts a host with, which the host's hooks inherit. */
export function roleStartEnvironment({ line, id }: RoleStart): Record<string, string> {
  return { [LINE_VARIABLE]: line, [ID_VARIABLE]: id };
}

/** The start a process's environment names; undefined when tmb did not start its host. */
export function roleStartOf(env: NodeJS.ProcessEnv): RoleStart | undefined {
  const [line, id] = [env[LINE_VARIABLE], env[ID_VARIABLE]];
  return line === undefined || line === "" || id === undefined || id === "" ? undefined : { line, id };
}

/**
 * The run the start `startId` was claimed for, else the one the host's own session claimed with its prompt, as
 * a host whose hooks do not inherit the environment does.
 */
function runStarted(store: Store, host: string, startId: string, hostSessionId: string | null): Run | null {
  return store.runOfStart(startId) ?? (hostSessionId === null ? null : claimedRunOf(store, host, hostSessionId));
}

/**
 * Stores what a host that tmb started reported of its run, once its process ended, and ends the run and its
 * session when the host raised no end of them. Returns the run's id; null when no session claimed a run, so
 * there is nothing to store it on. Throws when the record cannot be read or written.
 */
export function recordHostRun({ projectDir, host, startId }: { projectDir: string; host: string; startId: string }, reading: HostRunReading, process: HostProcess): string | null {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  try {
    const run = runStarted(store, host, startId, reading.report.hostSessionId);
    if (run === null) return null;
    const session = run.sessionId === null ? null : store.getSession(run.sessionId);
    if (session !== null && (run.endedAt === null || session.endedAt === null)) mainSessionEnd({ projectDir, host, hostSessionId: session.hostSessionId }, { cost: null });
    store.setHostReport({ kind: "tmb", source: "lifecycle" }, run.id, reading, process);
    return run.id;
  } finally {
    store.close();
  }
}
