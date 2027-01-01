// Registers a main chat of a host that must itself be the parent of BoToB's shared program: after tmb's checks the program takes the
// place of the hook's process, with the host's event still unread on its standard input. tmb's checks are the only gate of such a
// chat, so whatever they leave unproven registers nothing, and a later prompt tries again.
import { Database } from "bun:sqlite";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { projectDbPath, SCHEMA_VERSION, type Session, Store, withoutHandOverVariables } from "../../engine/index.ts";
import { botobStateRoot } from "../updates/index.ts";
import { startBotobCompletion } from "./botob-completion.ts";
import { EnrollmentAnswer } from "./botob-direct-answer.ts";
import { enrollmentResultsDirectory, isBotobEnrollmentSession } from "./botob-enrollment-helper.ts";
import { rememberBotobHome, resolveBotobHome } from "./botob-home.ts";
import { eligibleSession, type EnrollmentContext, enrollingStateDir } from "./botob-lifecycle.ts";
import { botobFileProblem, botobWriterLockedSince, inspectBotobRuntime } from "./botob-runtime.ts";
import type { Runtime } from "./runtime.ts";

/** How long the hook may hold the chat before the program takes its place, the wait for the record included. */
const HOOK_LIMIT_MS = 2_000;
const RECORD_POLL_MS = 50;

/** What Codex sets in the programs its sessions run; its adapter names no session variable. */
const CODEX_VARIABLES = ["CODEX_THREAD_ID", "CODEX_CI"];

const SHELL = "/bin/sh";
/** The shell sends the program's output to the file and becomes the program, so no process stays between the host and it. */
const TAKE_PLACE = 'exec "$0" enroll --json --binding-ref --no-migrate > "$1"';

export type DirectEnrollment = { file: string; args: string[]; env: Record<string, string>; abandon: () => void };
type DirectPorts = {
  inspect?: typeof inspectBotobRuntime;
  complete?: typeof startBotobCompletion;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};
type Recorded = { session: Session; isConfirmed: boolean };

/** When the session last started: its newest event that made it open. */
function lastStartOf(store: Store, { id, startedAt }: Session): string {
  return store.history(id).filter(({ data }) => data.ended_at === null).map(({ at }) => at).toSorted().at(-1) ?? startedAt;
}

/** The chat as the record holds it now, read only, so a record that is busy or of another shape is no wait and no upgrade; null when it holds no eligible session. */
function readRecorded(context: EnrollmentContext, host: string): Recorded | null {
  let db: Database | undefined;
  try {
    db = new Database(projectDbPath(context.projectDir), { readonly: true });
    if ((db.query("PRAGMA user_version").get() as { user_version: number }).user_version !== SCHEMA_VERSION) return null;
    const store = new Store(db);
    const session = eligibleSession(store, context, host);
    if (session === null) return null;
    const binding = store.botobDelivery.getBinding(session.id);
    const isConfirmed = binding !== null && binding.hostSessionId === context.hostSessionId && binding.scope === context.projectDir && binding.verifiedAt >= lastStartOf(store, session);
    return { session, isConfirmed };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** The project whose own folder the chat works in, by its real path; null for a subfolder, a worktree or no project. */
function ownProject(runtime: Runtime, adapter: HostAdapter): string | null {
  const folder = realpathSync(runtime.cwd());
  const project = adapter.sessionProject?.(JSON.stringify({ cwd: folder })) ?? null;
  return project !== null && path.isAbsolute(project) && realpathSync(project) === folder ? folder : null;
}

/**
 * What takes the place of the hook's process to register its chat, or null to do nothing. It reads no standard input and writes
 * nothing to the chat. `startedMs` is when the hook's process started. Never throws.
 */
export async function prepareDirectBotobEnrollment(
  runtime: Runtime, adapter: HostAdapter, event: string, startedMs: number,
  { inspect = inspectBotobRuntime, complete = startBotobCompletion, now = Date.now, sleep = Bun.sleep }: DirectPorts = {},
): Promise<DirectEnrollment | null> {
  const { botobEnrollment, sessionIdVariable } = adapter;
  const { env } = runtime;
  const deadline = Math.floor(startedMs) + HOOK_LIMIT_MS;
  let answer: EnrollmentAnswer | undefined;
  try {
    if (botobEnrollment === undefined || sessionIdVariable === undefined || CODEX_VARIABLES.some((name) => env[name] !== undefined)) return null;
    const stateDir = enrollingStateDir(runtime, adapter);
    const hostSessionId = env[sessionIdVariable];
    if (stateDir === null || hostSessionId === undefined || !isBotobEnrollmentSession(hostSessionId) || !env.HOME || !path.isAbsolute(env.HOME)) return null;
    const projectDir = ownProject(runtime, adapter);
    if (projectDir === null) return null;
    const context = { projectDir, hostSessionId };

    const isStart = event === botobEnrollment.hooks.start;
    let recorded = readRecorded(context, adapter.id);
    // The host runs its start hooks side by side, so the one that records the chat may not be done.
    while (isStart && recorded === null && now() < deadline) {
      await sleep(Math.min(RECORD_POLL_MS, Math.max(1, deadline - now())));
      recorded = readRecorded(context, adapter.id);
    }
    if (recorded === null || (!isStart && recorded.isConfirmed)) return null;

    const home = realpathSync(env.HOME);
    const folder = resolveBotobHome(env, stateDir);
    if ("reason" in folder || botobFileProblem(home) !== null) return null;
    const { botobHome } = folder;
    if (botobWriterLockedSince(botobHome) !== undefined) return null;
    if (now() >= deadline || !botobEnrollment.isUserChat({ hostSessionId, projectDir, env, parentPid: runtime.ports.ppid }, deadline - now())) return null;

    const selected = inspect({ enabled: true, home, botobHome }, { deadline });
    if (selected.status === "disabled" || selected.status === "blocked" || now() >= deadline || !selected.capabilities.includes(botobEnrollment.capability)) return null;
    const managedDir = botobStateRoot(stateDir);
    enrollmentResultsDirectory(managedDir, true);
    if ("reason" in rememberBotobHome(stateDir, botobHome) || selected.status === "empty") return null;
    if (readRecorded(context, adapter.id) === null) return null;

    const nonce = randomBytes(16).toString("hex");
    answer = new EnrollmentAnswer(managedDir, { id: adapter.id, botobEnrollment }, hostSessionId, nonce);
    answer.create();
    const { file } = answer;
    const abandon = () => answer!.remove();
    if (!complete(runtime.installed, { stateDir, projectDir, hostSessionId, home, botobHome, nonce, occurredMs: now() })) {
      abandon();
      return null;
    }
    const given = { ...withoutHandOverVariables(env), HOME: home, BTB_HOME: botobHome, BTB_MAIN_SESSION_ID: hostSessionId, BTB_ENROLL_SCOPE: projectDir };
    return {
      file: SHELL,
      args: [SHELL, "-c", TAKE_PLACE, selected.executable, file],
      env: Object.fromEntries(Object.entries(given).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      abandon,
    };
  } catch {
    answer?.remove();
    return null;
  }
}
