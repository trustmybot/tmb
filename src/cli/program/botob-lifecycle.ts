import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import { botobOn, isOpenMainPlanner, LOCAL_SESSION_VARIABLES, openProjectStore, projectDbPath, readProjectSettings, readSettings, type Store, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import { botobEnrollmentHandoff, isBotobEnrollmentNonce, isBotobEnrollmentSession, type BotobEnrollmentAttempt, isFreshBotobEnrollment, takeBotobEnrollmentResult } from "./botob-enrollment-helper.ts";
import { inspectActiveBotobRuntime } from "./botob-runtime.ts";
import type { Runtime } from "./runtime.ts";

type EnrollmentContext = { projectDir: string; hostSessionId: string };
type LifecyclePorts = {
  trustedParent?: typeof codexParent;
  inspect?: typeof inspectActiveBotobRuntime;
  handoff?: typeof botobEnrollmentHandoff;
  onPrepared?: (completion: EnrollmentContext & { stateDir: string; home: string; botobHome: string } & BotobEnrollmentAttempt) => void;
};

const CODEX_PROGRAMS = ["codex", "codex-aarch64-apple-darwin", "codex-x86_64-apple-darwin"];
const HOOK_SHELLS = ["/bin/sh", "/bin/bash", "/bin/zsh", "/bin/dash"];
const ROLLOUT_HEADER_BYTES = 64 * 1024;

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

function userRollout(file: string, codexHome: string, sessionId: string, scope: string): boolean {
  const sessions = path.join(codexHome, "sessions");
  const leaf = path.basename(file);
  if (!file.startsWith(sessions + path.sep) || realpathSync(file) !== file ||
      !leaf.startsWith("rollout-") || !leaf.endsWith(`-${sessionId}.jsonl`)) return false;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.uid !== process.geteuid?.() || (info.mode & 0o022) !== 0) return false;
    const buffer = Buffer.alloc(ROLLOUT_HEADER_BYTES);
    const header = buffer.subarray(0, readSync(fd, buffer));
    const newline = header.indexOf(10);
    if (newline < 0) return false;
    const record = JSON.parse(header.toString("utf8", 0, newline));
    const meta = record?.payload;
    return record?.type === "session_meta" && meta?.id === sessionId && meta.thread_source === "user" &&
      meta.parent_thread_id == null && meta.agent_id == null && meta.agent_nickname == null && meta.agent_role == null &&
      typeof meta.cwd === "string" && realpathSync(meta.cwd) === scope &&
      ((meta.originator === "codex-tui" && meta.source === "cli") ||
        (meta.originator === "Codex Desktop" && meta.source === "vscode"));
  } finally {
    closeSync(fd);
  }
}

function eligibleSession(store: Store, { projectDir, hostSessionId }: EnrollmentContext) {
  if (!isBotobEnrollmentSession(hostSessionId) || !path.isAbsolute(projectDir) || realpathSync(projectDir) !== projectDir ||
      realpathSync(store.folder) !== path.dirname(projectDbPath(projectDir)) || !botobOn(readSettings(store))) return null;
  const session = store.sessionOf("codex", hostSessionId);
  return session !== null && (session.launchFolder === "." || session.launchFolder === null) &&
    isOpenMainPlanner(store, session) ? session : null;
}

export function consumeBotobEnrollmentResult(store: Store, options: EnrollmentContext & { managedDir: string; botobHome: string }, attempt?: BotobEnrollmentAttempt): boolean {
  try {
    const session = eligibleSession(store, options);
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

export function prepareBotobEnrollment(
  runtime: Runtime, adapter: HostAdapter, event: string, stdinText: string, occurredMs: number,
  { trustedParent = codexParent, inspect = inspectActiveBotobRuntime, handoff = botobEnrollmentHandoff, onPrepared }: LifecyclePorts = {},
): { helper: string; args: string[]; env: Record<string, string> } | null {
  if (adapter.id !== "codex" || !runtime.compiled || runtime.installed === null || runtime.ports.platform !== "darwin" ||
      !isFreshBotobEnrollment(occurredMs)) return null;
  const { env } = runtime;
  if (env[UNATTENDED_VARIABLE] === "1" ||
      hasBotobRoleMarkers(env) ||
      HOST_ADAPTERS.some(({ id, sessionIdVariable }) => id !== adapter.id && sessionIdVariable !== undefined && env[sessionIdVariable] !== undefined)) return null;
  try {
    const { program, stateDir } = runtime.updaterOptions();
    if (program?.channel !== "dev") return null;
    const hook = adapter.botobHookEvidence?.(event, stdinText);
    const projectDir = adapter.sessionProject?.(stdinText);
    if (!hook || !projectDir || !isBotobEnrollmentSession(hook.hostSessionId) || !path.isAbsolute(hook.cwd) ||
        realpathSync(hook.cwd) !== projectDir || realpathSync(runtime.cwd()) !== projectDir ||
        (env.CODEX_THREAD_ID !== undefined && env.CODEX_THREAD_ID !== hook.hostSessionId)) return null;

    if (!botobOn(readProjectSettings(projectDir))) return null;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return null;
    const { store } = opened;
    try {
      const context = { projectDir, hostSessionId: hook.hostSessionId };
      if (!eligibleSession(store, context) || !trustedParent(runtime.ports.ppid) || !env.HOME || !path.isAbsolute(env.HOME)) return null;
      const home = realpathSync(env.HOME);
      const codexHome = env.CODEX_HOME ?? path.join(home, ".codex");
      if (!path.isAbsolute(codexHome) || !userRollout(hook.rollout, realpathSync(codexHome), hook.hostSessionId, projectDir)) return null;
      if (env.BTB_HOME !== undefined && !path.isAbsolute(env.BTB_HOME)) return null;
      const botobHome = env.BTB_HOME === undefined ? path.join(home, ".btb") : realpathSync(env.BTB_HOME);
      const selected = inspect({ enabled: true, stateDir, home, botobHome });
      if (selected.status !== "ready" || !selected.integrationNoMigrate || !eligibleSession(store, context) || !isFreshBotobEnrollment(occurredMs)) return null;

      consumeBotobEnrollmentResult(store, { ...context, managedDir: selected.managedDir, botobHome });
      const next = handoff({
        managedDir: selected.managedDir, executable: selected.executable, scope: projectDir, botobHome,
        sessionId: hook.hostSessionId, event: hook.event, occurredMs, rollout: hook.rollout,
      });
      if (!next) return null;
      const nonce = next.args.at(-1);
      if (isBotobEnrollmentNonce(nonce)) onPrepared?.({ ...context, stateDir, home, botobHome, occurredMs, nonce });
      return { ...next, env: {
        HOME: home, CODEX_HOME: codexHome, BTB_HOME: botobHome,
        ...(env.CODEX_THREAD_ID === undefined ? {} : { CODEX_THREAD_ID: hook.hostSessionId }),
      } };
    } finally {
      store.close();
    }
  } catch {
    return null;
  }
}
