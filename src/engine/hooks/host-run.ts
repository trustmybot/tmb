// A role tmb started on another host itself (trustmybot/tmb#802): how the host's session learns of it from its
// environment, and what the host reported of the run, stored once its process ended.
import { claimedRunOf, STOPPED } from "../team/index.ts";
import { API_BILLING, openProjectStore } from "../workspace/index.ts";
import { type HostProcess, type HostRunReading, LOCAL_PROVIDER, REVIEWER, type Run, type StartOptions, type Store, WORKER } from "../record/index.ts";
import { mainSessionEnd, type RoleStart, type SessionReading } from "./main-session.ts";

const LINE_VARIABLE = "TMB_START_LINE";
const ID_VARIABLE = "TMB_START_ID";
const PROJECT_VARIABLE = "TMB_START_PROJECT";
const MODEL_VARIABLE = "TMB_START_MODEL";
const EFFORT_VARIABLE = "TMB_START_EFFORT";
const LOCAL_VARIABLE = "TMB_START_LOCAL";
const IS_LOCAL = "1";
const BILLING_VARIABLE = "TMB_START_BILLING";
const OPTIONS_VARIABLE = "TMB_START_OPTIONS";
const RESUMES_VARIABLE = "TMB_START_RESUMES";
const PARENT_VARIABLE = "TMB_START_PARENT";

/** The environment variable names a role start carries to the started host, its hooks and its tool server. */
export const ROLE_START_VARIABLES: readonly string[] = [LINE_VARIABLE, ID_VARIABLE, PROJECT_VARIABLE, MODEL_VARIABLE, EFFORT_VARIABLE, LOCAL_VARIABLE, BILLING_VARIABLE, OPTIONS_VARIABLE, RESUMES_VARIABLE, PARENT_VARIABLE];

/** The variables tmb starts a host with, which the host's hooks inherit: the start (with the model and effort asked for it alone, whether a local server serves it or the user's API key pays for it, how its command was built, the question whose answer it goes on with, and the session it was started from), and the project folder tmb resolved for it when given. */
export function roleStartEnvironment({ line, id, requestedModel, effort, local, billing, options, resumes, parent }: RoleStart, projectDir?: string): Record<string, string> {
  return {
    [LINE_VARIABLE]: line,
    [ID_VARIABLE]: id,
    ...(projectDir === undefined ? {} : { [PROJECT_VARIABLE]: projectDir }),
    ...(requestedModel === undefined ? {} : { [MODEL_VARIABLE]: requestedModel }),
    ...(effort === undefined ? {} : { [EFFORT_VARIABLE]: effort }),
    ...(local === true ? { [LOCAL_VARIABLE]: IS_LOCAL } : {}),
    ...(billing === undefined ? {} : { [BILLING_VARIABLE]: billing }),
    ...(options === undefined ? {} : { [OPTIONS_VARIABLE]: JSON.stringify(options) }),
    ...(resumes === undefined ? {} : { [RESUMES_VARIABLE]: resumes }),
    ...(parent === undefined ? {} : { [PARENT_VARIABLE]: parent }),
  };
}

/** The options of the start in a process's environment; undefined when it holds none that read as JSON, as a hook must not fail on them. */
function startOptionsIn(env: NodeJS.ProcessEnv): StartOptions | undefined {
  try {
    return JSON.parse(env[OPTIONS_VARIABLE] ?? "") as StartOptions;
  } catch {
    return undefined;
  }
}

/** The start a process's environment names; undefined when tmb did not start its host. */
export function roleStartOf(env: NodeJS.ProcessEnv): RoleStart | undefined {
  const [line, id, model, effort] = [env[LINE_VARIABLE], env[ID_VARIABLE], env[MODEL_VARIABLE], env[EFFORT_VARIABLE]];
  if (line === undefined || line === "" || id === undefined || id === "") return undefined;
  const options = startOptionsIn(env);
  const [resumes, parent] = [env[RESUMES_VARIABLE], env[PARENT_VARIABLE]];
  return {
    line,
    id,
    ...(model === undefined || model === "" ? {} : { requestedModel: model }),
    ...(effort === undefined || effort === "" ? {} : { effort }),
    ...(inLocalRoleStart(env) ? { local: true as const } : {}),
    ...(env[BILLING_VARIABLE] === API_BILLING ? { billing: API_BILLING } : {}),
    ...(options === undefined ? {} : { options }),
    ...(resumes === undefined || resumes === "" ? {} : { resumes }),
    ...(parent === undefined || parent === "" ? {} : { parent }),
  };
}

/** Whether a process's environment is a local role start's: it holds the variable that says so. */
export function inLocalRoleStart(env: NodeJS.ProcessEnv): boolean {
  return env[LOCAL_VARIABLE] === IS_LOCAL;
}

/** The environment without the start it names, so a start made inside a started role's session passes none of that one's on. */
export function withoutRoleStartVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !ROLE_START_VARIABLES.includes(key)));
}

/** The project folder tmb resolved for the start a process's environment names; undefined when it names no start, or a start with no folder. */
export function roleStartProjectOf(env: NodeJS.ProcessEnv): string | undefined {
  const projectDir = env[PROJECT_VARIABLE];
  return roleStartOf(env) === undefined || projectDir === undefined || projectDir === "" ? undefined : projectDir;
}

/**
 * The run the start `startId` was claimed for, else the one the host's own session claimed with its prompt, as
 * a host whose hooks do not inherit the environment does. That one is the run that asked when the start `resumes` a session.
 */
function runStarted(store: Store, host: string, startId: string, hostSessionId: string | null, resumes: boolean): Run | null {
  return store.runOfStart(startId) ?? (hostSessionId === null || resumes ? null : claimedRunOf(store, host, hostSessionId));
}

/** Whether an ended run left the work it claimed to do: a worker's stopped before its task closed or a reviewer's before its verdict, and no newer start took the work over. */
function leftOpen(store: Store, runId: string): boolean {
  const run = store.getRun(runId);
  return run !== null && (run.role === WORKER || run.role === REVIEWER) && run.outcome === STOPPED && !store.hasLaterRun(run);
}

/**
 * Stores what a host that tmb started reported of its run, once its process ended, and ends the run and its
 * session when the host raised no end of them. `readSession` reads the host's own files of a session whose stop
 * left the run no usage. `localModel`, when given, names the model a local server served for the run: every usage
 * entry and the model are stored under that name, the provider is `local` on the run and its session whatever
 * the host called it, and `vendorReportedCost` is stripped. Returns the run's id; null when no session claimed
 * a run, so there is nothing to store it on. Throws when the record cannot be read or written.
 */
export function recordHostRun(
  { projectDir, host, startId, readSession, localModel, resumes = false }: { projectDir: string; host: string; startId: string; readSession?: (hostSessionId: string) => SessionReading; localModel?: string; resumes?: boolean },
  reading: HostRunReading,
  process: HostProcess,
): string | null {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  try {
    const run = runStarted(store, host, startId, reading.report.hostSessionId, resumes);
    if (run === null) return null;
    const session = run.sessionId === null ? null : store.getSession(run.sessionId);
    const unread = run.cost === null && readSession !== undefined;
    if (session !== null && (run.endedAt === null || session.endedAt === null || unread)) mainSessionEnd({ projectDir, host, hostSessionId: session.hostSessionId }, () => readSession?.(session.hostSessionId) ?? { cost: null });
    store.runs.setHostReport({ kind: "tmb", source: "lifecycle" }, run.id, reading, process, leftOpen(store, run.id), localModel);
    if (session !== null) {
      if (localModel !== undefined) store.setSessionProvider(host, session.hostSessionId, LOCAL_PROVIDER);
      else if (store.getSession(session.id)?.provider === null) store.setSessionProvider(host, session.hostSessionId, reading.provider);
    }
    return run.id;
  } finally {
    store.close();
  }
}
