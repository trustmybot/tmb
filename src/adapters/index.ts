// The one place that lists host adapters. Everything else reaches a host through the
// HostAdapter interface, so a new host is a new adapter and an entry here.
import { adapter as antigravity } from "./antigravity/index.ts";
import { adapter as claudeCode } from "./claude-code/index.ts";
import { adapter as codex } from "./codex/index.ts";
import { registerHostName, registerInteractiveCommand, registerNewsAtStartOnly, registerResume, registerRoleCommand } from "../engine/index.ts";
import type { ActivityProbe, EndedUsage, SessionNames, SessionWakers, SplitReader } from "../engine/index.ts";
import type { HostAdapter } from "./host-adapter.ts";
import { HostRegistry } from "./registry.ts";

/**
 * The hosts this release supports: Claude Code, Codex and Antigravity, each alone in a project. Mixing
 * them in one project is the milestone's later step (trustmybot/tmb#18). A hook that names no host comes
 * from Claude Code, the first host tmb wired.
 */
const registry = new HostRegistry([claudeCode, codex, antigravity], [claudeCode.id, codex.id, antigravity.id], claudeCode.id);

export const HOST_ADAPTERS: readonly HostAdapter[] = registry.all;
export const SUPPORTED_HOST_IDS: readonly string[] = registry.supportedIds;
export const DEFAULT_HOST_ID: string = registry.defaultId;

// A planner on one host asks the engine for the command of another, so every adapter registers its own.
for (const host of HOST_ADAPTERS) {
  registerRoleCommand(host.id, (role, startLine, folder, projectDir) => host.roleCommand(role, startLine, folder, projectDir));
  if (host.interactiveCommand !== undefined) {
    registerInteractiveCommand(host.id, (role, prompt, folder, projectDir) => host.interactiveCommand!(role, prompt, folder, projectDir));
  }
  if (host.resume !== undefined) registerResume(host.id, host.resume);
  registerHostName(host.id, host.name);
  if (host.newsAtStartOnly === true) registerNewsAtStartOnly(host.id);
}

/** The adapter with the id; throws, naming the hosts tmb knows, when there is none. */
export function adapterById(id: string): HostAdapter {
  return registry.byId(id);
}

/** When an agent on one of `adapters`' hosts last did something, asked of that host's adapter; null for a host that cannot tell. */
export function activityProbeOf(adapters: readonly HostAdapter[]): ActivityProbe {
  return (host, target) => adapters.find((adapter) => adapter.id === host)?.lastActivity?.(target) ?? null;
}

/** The names a host's open sessions show, asked of that host's adapter; none for a host that cannot list them. */
export function sessionNamesOf(adapters: readonly HostAdapter[]): SessionNames {
  return (host) => adapters.find((adapter) => adapter.id === host)?.sessionNames?.() ?? new Map();
}

/** The vendor whose subscription each host signs in with, by host id; a host whose adapter states none is left out. */
export function subscriptionVendorsOf(adapters: readonly HostAdapter[]): ReadonlyMap<string, string> {
  return new Map(adapters.flatMap(({ id, subscriptionVendor }) => (subscriptionVendor === undefined ? [] : [[id, subscriptionVendor] as const])));
}

/** The command each host has to wake an idle session, from that host's adapter; undefined for a host with none. */
export function sessionWakersOf(adapters: readonly HostAdapter[]): SessionWakers {
  return (host) => {
    const adapter = adapters.find(({ id }) => id === host);
    return adapter?.wakeSession === undefined ? undefined : (hostSessionId) => adapter.wakeSession!(hostSessionId);
  };
}

/** The split usage each waiting run and session's host finds for it; a run that names no host is asked of every one of `adapters`. */
export function splitReaderOf(adapters: readonly HostAdapter[]): SplitReader {
  return (waiting, split) =>
    new Map(
      adapters.flatMap((adapter) => {
        const ofHost = (usages: readonly EndedUsage[]) => usages.filter(({ host }) => host === null || host === adapter.id);
        return [...(adapter.splitsOf?.(ofHost(waiting), ofHost(split)) ?? [])];
      }),
    );
}

export { type ApiKeys, takeApiKeys, withoutApiKey } from "./api-keys.ts";
export { botobSender } from "./host-adapter.ts";
export type { ApiKeyRule, AskHuman, BotobRun, HookReply, HookRun, HostAdapter, HostDetection, HostFileConflict, HostLimits, HostRunReader, HostStart, Leftover, MachineWiring, PaidUse, SessionLook, SessionTextLimit, SpendingWatch, StartWay } from "./host-adapter.ts";
// The log of the files of tmb's the Human edited, which init and the session-start refresh write and the session start reads.
export { CONFLICT_LOG_SHOWN, conflictLogLine, readConflictLog, writeConflictLog } from "./common/index.ts";
// Where init's own log is, and the problems it leaves for the planner.
export { INIT_LOG_SHOWN, readInitProblems, writeInitProblems } from "./common/index.ts";
// Which of doctor's gap lines, and of setup's own lines, name a file that setup leaves alone; and how long a session counts as in use.
export { isKeptGap, keptFile, LISTENER_LEASE_MS } from "./common/index.ts";
export { applyTmbFiles, refreshTmbFiles } from "./git-files.ts";
export { roleFilesFailures, roleFilesNotWritten, type RoleFilesWrite, writeRoleFiles } from "./role-files.ts";
export { HostRegistry } from "./registry.ts";
