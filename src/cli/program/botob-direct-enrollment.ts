// Registers a main chat of a host that must itself be the parent of BoToB's shared program: after tmb's checks the program takes the
// place of the hook's process, with the host's event still unread on its standard input. tmb's checks are the only gate of such a
// chat, so whatever they leave unproven registers nothing. A later prompt tries again, spaced out once two tries in a row did not succeed.
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../adapters/index.ts";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { botobStateRoot } from "../updates/index.ts";
import { startBotobCompletion } from "./botob-completion.ts";
import { EnrollmentAnswer, readDirectChat } from "./botob-direct-answer.ts";
import { enrollmentResultsDirectory, isBotobEnrollmentSession } from "./botob-enrollment-helper.ts";
import { rememberBotobHome, resolveBotobHome } from "./botob-home.ts";
import { enrollingStateDir } from "./botob-lifecycle.ts";
import { ChatRefusal, failuresWithThis, type RefusalReason, waitsUntil } from "./botob-refusals.ts";
import { botobFileProblem, botobProgramIdentity, botobWriterLockedSince, inspectBotobRuntime } from "./botob-runtime.ts";
import type { Runtime } from "./runtime.ts";

/** How long the hook may hold the chat before the program takes its place, the wait for the record included. */
const HOOK_LIMIT_MS = 2_000;
const RECORD_POLL_MS = 50;

/** What Codex sets in the programs its sessions run; its adapter names no session variable. */
const CODEX_VARIABLES = ["CODEX_THREAD_ID", "CODEX_CI"];

const SHELL = "/bin/sh";
/** The shell sends the program's output to the file and becomes the program, so no process stays between the host and it. */
const TAKE_PLACE = 'exec "$0" enroll --json --binding-ref --no-migrate > "$1"';
/** The same for a program that can end with exit status 0 at a refusal too, of which the host then tells the user nothing. */
const TAKE_PLACE_QUIETLY = 'exec "$0" enroll --json --binding-ref --exit-zero --no-migrate > "$1"';
const EXIT_ZERO_CAPABILITY = "enroll_exit_zero";

export type DirectEnrollment = { file: string; args: string[]; env: Record<string, string>; abandon: () => void };
type DirectPorts = {
  inspect?: typeof inspectBotobRuntime;
  complete?: typeof startBotobCompletion;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};
/**
 * The project in whose own folder the running host was opened, by its real path; null for a subfolder, a worktree, no project or a host
 * that does not name the folder. The hook's working folder does not count, as it follows the agent. The record alone is not enough, as it
 * keeps the first folder of a session that is resumed elsewhere.
 */
function ownProject(runtime: Runtime, adapter: HostAdapter): string | null {
  const opened = adapter.botobEnrollment?.openedFolder(runtime.env) ?? null;
  if (opened === null || !path.isAbsolute(opened)) return null;
  const folder = realpathSync(opened);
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
    if (botobEnrollment === undefined || sessionIdVariable === undefined) return null;
    const stateDir = enrollingStateDir(runtime, adapter);
    const hostSessionId = env[sessionIdVariable];
    if (stateDir === null || hostSessionId === undefined || !isBotobEnrollmentSession(hostSessionId)) return null;
    const isStart = event === botobEnrollment.hooks.start;
    const managedDir = botobStateRoot(stateDir);
    const refusal = new ChatRefusal(managedDir, adapter.id, hostSessionId);
    // Before any check that can end the hook: whatever becomes of this start, a registration from before it counts as confirmed no more.
    if (isStart) refusal.keepStart(Math.floor(startedMs));
    if (CODEX_VARIABLES.some((name) => env[name] !== undefined) || !env.HOME || !path.isAbsolute(env.HOME)) return null;
    const projectDir = ownProject(runtime, adapter);
    if (projectDir === null) return null;
    const context = { projectDir, hostSessionId };

    let recorded = readDirectChat(context, adapter.id, managedDir);
    // The host runs its start hooks side by side, so the one that records the chat may not be done.
    while (isStart && recorded === null && now() < deadline) {
      await sleep(Math.min(RECORD_POLL_MS, Math.max(1, deadline - now())));
      recorded = readDirectChat(context, adapter.id, managedDir);
    }
    if (recorded === null || (!isStart && recorded.isConfirmed)) return null;

    const home = realpathSync(env.HOME);
    const kept = isStart ? null : refusal.read();
    const program = botobProgramIdentity(home);
    const standing = { program, startedAt: recorded.startedAt, now: now() };
    if (waitsUntil(kept, standing) !== null) return null;
    const count = failuresWithThis(kept, standing);
    const { isConfirmed } = recorded;
    const failed = (reason: RefusalReason, at = now()): null => {
      if (!isConfirmed) refusal.keep({ count, at, reason, program });
      return null;
    };

    const folder = resolveBotobHome(env, stateDir);
    if ("reason" in folder) return null;
    const problem = botobFileProblem(home);
    if (problem !== null) return failed(problem.code);
    const { botobHome } = folder;
    if (botobWriterLockedSince(botobHome) !== undefined) return null;
    const occurredMs = now();
    if (occurredMs >= deadline) return null;
    // From here processes start, so the try of a prompt counts as one without an answer, whatever stops it, until something says better.
    if (!isStart) failed("no_answer", occurredMs);
    const isProven = botobEnrollment.isUserChat({ hostSessionId, projectDir, env, parentPid: runtime.ports.ppid }, deadline - occurredMs);
    if (!isProven && isStart) {
      // At a fork, or a resume in a running process, the host lists the session under its old id until this hook ends: the first prompt registers it.
      refusal.clear();
      return null;
    }
    if (!isProven) return failed(now() >= deadline ? "out_of_time" : "chat_unproven", occurredMs);
    if (isStart) failed("no_answer", occurredMs);
    const selected = inspect({ enabled: true, home, botobHome }, { deadline });
    if (selected.status === "disabled") return null;
    if (now() >= deadline) return failed("out_of_time", occurredMs);
    if (selected.status === "blocked") return failed(selected.code, occurredMs);
    if (!selected.capabilities.includes(botobEnrollment.capability)) return failed("capability_missing", occurredMs);
    enrollmentResultsDirectory(managedDir, true);
    if ("reason" in rememberBotobHome(stateDir, botobHome)) return null;
    if (selected.status === "empty") return failed("store_missing", occurredMs);
    if (readDirectChat(context, adapter.id, managedDir) === null) return null;

    const nonce = randomBytes(16).toString("hex");
    answer = new EnrollmentAnswer(managedDir, { id: adapter.id, botobEnrollment }, hostSessionId, nonce);
    answer.create();
    const { file } = answer;
    const abandon = () => answer!.remove();
    if (!complete(runtime.installed, { stateDir, projectDir, hostSessionId, home, botobHome, nonce, occurredMs })) {
      abandon();
      return null;
    }
    const given = { ...withoutHandOverVariables(env), HOME: home, BTB_HOME: botobHome, BTB_MAIN_SESSION_ID: hostSessionId, BTB_ENROLL_SCOPE: projectDir };
    return {
      file: SHELL,
      args: [SHELL, "-c", selected.capabilities.includes(EXIT_ZERO_CAPABILITY) ? TAKE_PLACE_QUIETLY : TAKE_PLACE, selected.executable, file],
      env: Object.fromEntries(Object.entries(given).filter((entry): entry is [string, string] => entry[1] !== undefined)),
      abandon,
    };
  } catch {
    answer?.remove();
    return null;
  }
}
