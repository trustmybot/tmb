import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import { isOpenMainPlanner, LOCAL_SESSION_VARIABLES, openProjectStore, projectDbPath, SCHEMA_VERSION, type SessionFacts, Store, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import { botobStateRoot } from "../updates/index.ts";
import { botobEnrollmentHandoff, isBotobEnrollmentNonce, isBotobEnrollmentSession, type BotobEnrollmentAttempt, isFreshBotobEnrollment, takeBotobEnrollmentResult } from "./botob-enrollment-helper.ts";
import { rememberBotobHome, resolveBotobHome } from "./botob-home.ts";
import { inspectBotobRuntime } from "./botob-runtime.ts";
import type { Runtime } from "./runtime.ts";

export type EnrollmentContext = { projectDir: string; hostSessionId: string };
type LifecyclePorts = {
  trustedParent?: typeof codexParent;
  inspect?: typeof inspectBotobRuntime;
  handoff?: typeof botobEnrollmentHandoff;
  onPrepared?: (completion: EnrollmentContext & { stateDir: string; home: string; botobHome: string } & BotobEnrollmentAttempt) => void;
};

const CODEX_PROGRAMS = ["codex", "codex-aarch64-apple-darwin", "codex-x86_64-apple-darwin"];
const HOOK_SHELLS = ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/dash"];

function processOf(pid: number): { parent: number; command: string } | null {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const reply = spawnSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "uid=,ppid=,comm="], {
    env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 250, maxBuffer: 8192, killSignal: "SIGKILL",
  });
  if (reply.error || reply.status !== 0) return null;
  const match = /^(\d+)\s+(\d+)\s+([^\r\n]+)$/.exec(reply.stdout.trim());
  return match && Number(match[1]) === process.geteuid?.() ? { parent: Number(match[2]), command: match[3]! } : null;
}

function codexParent(ppid: number): boolean {
  const parent = processOf(ppid);
  if (!parent) return false;
  const host = HOOK_SHELLS.includes(parent.command) ? processOf(parent.parent) : parent;
  return host !== null && CODEX_PROGRAMS.includes(path.basename(host.command));
}

/** The project's record, read only, so one that is busy or of another shape is no wait and no upgrade; null for another shape. Throws when it cannot be read. */
export function openRecordReadOnly(projectDir: string): Store | null {
  const db = new Database(projectDbPath(projectDir), { readonly: true });
  let isCurrent = false;
  try {
    isCurrent = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version === SCHEMA_VERSION;
    return isCurrent ? new Store(db) : null;
  } finally {
    if (!isCurrent) db.close();
  }
}

function openRecord(projectDir: string): Store | null {
  const opened = openProjectStore(projectDir, { create: false });
  return opened.ok ? opened.store : null;
}

/** The open main planner session of `host` launched in the project's own folder; `hasOtherProof` takes one whose launch folder the record does not know. */
export function eligibleSession(store: Store, { projectDir, hostSessionId }: EnrollmentContext, host: string, hasOtherProof = false): SessionFacts | null {
  if (!isBotobEnrollmentSession(hostSessionId) || !path.isAbsolute(projectDir) || realpathSync(projectDir) !== projectDir ||
      realpathSync(store.folder) !== path.dirname(projectDbPath(projectDir))) return null;
  const session = store.sessions.factsOf(host, hostSessionId);
  return session !== null && (session.launchFolder === "." || (hasOtherProof && session.launchFolder === null)) &&
    isOpenMainPlanner(store, session) ? session : null;
}

const eligibleCodexSession = (store: Store, context: EnrollmentContext) => eligibleSession(store, context, "codex", true);

export function consumeBotobEnrollmentResult(store: Store, options: EnrollmentContext & { managedDir: string; botobHome: string }, attempt?: BotobEnrollmentAttempt): boolean {
  try {
    const session = eligibleCodexSession(store, options);
    if (session === null) return false;
    const result = takeBotobEnrollmentResult({ managedDir: options.managedDir, scope: options.projectDir, sessionId: options.hostSessionId, botobHome: options.botobHome }, attempt);
    return result !== null && store.botobDelivery.saveBinding({
      sessionId: session.id, hostSessionId: session.hostSessionId, name: result.name, bindingRef: result.bindingRef,
      scope: result.scope, verifiedAt: new Date(result.occurredMs).toISOString(),
    });
  } catch {
    return false;
  }
}

export function hasBotobRoleMarkers(env: NodeJS.ProcessEnv): boolean {
  return Object.keys(env).some(name => name.startsWith("TMB_START_"))
    || LOCAL_SESSION_VARIABLES.some(name => env[name] !== undefined);
}

/** The state folder of the installed tmb-dev when its process may register a chat of `adapter`'s host; null on another system or program, and in a process with a role's, an unattended run's or another host's variables. */
export function enrollingStateDir(runtime: Runtime, adapter: HostAdapter): string | null {
  const { env } = runtime;
  if (!runtime.compiled || runtime.installed === null || runtime.ports.platform !== "darwin" ||
      env[UNATTENDED_VARIABLE] === "1" || hasBotobRoleMarkers(env) ||
      HOST_ADAPTERS.some(({ id, sessionIdVariable }) => id !== adapter.id && sessionIdVariable !== undefined && env[sessionIdVariable] !== undefined)) return null;
  const { program, stateDir } = runtime.updaterOptions();
  return program?.channel === "dev" ? stateDir : null;
}

type BotobHookEvidence = NonNullable<ReturnType<NonNullable<HostAdapter["botobHookEvidence"]>>>;
type ProvenCodexChat = EnrollmentContext & {
  store: Store; stateDir: string; home: string; botobHome: string; hook: BotobHookEvidence;
  /** What the native helper that takes the hook's place is given of the environment. */
  helperEnv: Record<string, string>;
  /** Asks the record and the rollout again, after something that took time. */
  isStillProven: () => boolean;
};

/**
 * Calls `act` with the Codex chat the hook's event names, once it is proven as an open main planner the user started in the project's own
 * folder; null without that proof. `mayAct` is asked first, before anything that may start a process. `readOnly` opens the record as
 * `openRecordReadOnly` does, for an `act` that writes nothing. Throws what a check throws.
 */
export function withProvenCodexChat<T>(
  runtime: Runtime, adapter: HostAdapter, event: string, stdinText: string, act: (chat: ProvenCodexChat) => T | null,
  { trustedParent = codexParent, mayAct = () => true, readOnly = false }: { trustedParent?: typeof codexParent; mayAct?: (botobHome: string) => boolean; readOnly?: boolean } = {},
): T | null {
  const { env } = runtime;
  const stateDir = enrollingStateDir(runtime, adapter);
  const hook = adapter.botobHookEvidence?.(event, stdinText);
  if (stateDir === null || !hook || !isBotobEnrollmentSession(hook.hostSessionId)) return null;
  const folder = resolveBotobHome(env, stateDir);
  if ("reason" in folder || !mayAct(folder.botobHome)) return null;
  const { botobHome } = folder;
  const projectDir = adapter.sessionProject?.(stdinText);
  if (!projectDir || !path.isAbsolute(hook.cwd) || realpathSync(hook.cwd) !== projectDir || realpathSync(runtime.cwd()) !== projectDir ||
      (env.CODEX_THREAD_ID !== undefined && env.CODEX_THREAD_ID !== hook.hostSessionId)) return null;

  const store = (readOnly ? openRecordReadOnly : openRecord)(projectDir);
  if (store === null) return null;
  try {
    const context = { projectDir, hostSessionId: hook.hostSessionId };
    if (!eligibleCodexSession(store, context) || !trustedParent(runtime.ports.ppid) || !env.HOME || !path.isAbsolute(env.HOME)) return null;
    const home = realpathSync(env.HOME);
    const codexHome = adapter.userFolder?.(env, home);
    if (!codexHome) return null;
    const provesSession = () => adapter.provesBotobSession?.(hook, realpathSync(codexHome), projectDir) === true;
    if (!provesSession()) return null;
    return act({
      ...context, store, stateDir, home, botobHome, hook,
      helperEnv: {
        HOME: home, CODEX_HOME: codexHome, BTB_HOME: botobHome,
        ...(env.CODEX_THREAD_ID === undefined ? {} : { CODEX_THREAD_ID: hook.hostSessionId }),
      },
      isStillProven: () => eligibleCodexSession(store, context) !== null && provesSession(),
    });
  } finally {
    store.close();
  }
}

export function prepareBotobEnrollment(
  runtime: Runtime, adapter: HostAdapter, event: string, stdinText: string, occurredMs: number,
  { trustedParent, inspect = inspectBotobRuntime, handoff = botobEnrollmentHandoff, onPrepared }: LifecyclePorts = {},
): { helper: string; args: string[]; env: Record<string, string> } | null {
  if (adapter.id !== "codex" || !isFreshBotobEnrollment(occurredMs)) return null;
  try {
    return withProvenCodexChat(runtime, adapter, event, stdinText, ({ store, stateDir, home, botobHome, hook, helperEnv, isStillProven, projectDir, hostSessionId }) => {
      const context = { projectDir, hostSessionId };
      const selected = inspect({ enabled: true, home, botobHome });
      if (selected.status === "disabled" || selected.status === "blocked" || !isStillProven() || !isFreshBotobEnrollment(occurredMs)) return null;
      if ("reason" in rememberBotobHome(stateDir, botobHome) || selected.status === "empty") return null;

      const managedDir = botobStateRoot(stateDir);
      consumeBotobEnrollmentResult(store, { ...context, managedDir, botobHome });
      const next = handoff({
        managedDir, home, executable: selected.executable, scope: projectDir, botobHome,
        sessionId: hostSessionId, event: hook.event, occurredMs, rollout: hook.rollout,
      });
      if (!next) return null;
      const nonce = next.args.at(-1);
      if (isBotobEnrollmentNonce(nonce)) onPrepared?.({ ...context, stateDir, home, botobHome, occurredMs, nonce });
      return { ...next, env: helperEnv };
    }, { trustedParent });
  } catch {
    return null;
  }
}
