// The one place that lists host adapters. Everything else reaches a host through the
// HostAdapter interface, so a new host is a new adapter and an entry here.
import { adapter as antigravity } from "./antigravity/index.ts";
import { adapter as claudeCode, OAUTH_TOKEN_VARIABLE } from "./claude-code/index.ts";
import { adapter as codex } from "./codex/index.ts";
import { registerHostName, registerInteractiveCommand, registerNewsAtStartOnly, registerResume, registerRoleCommand, registerSubscriptionHost } from "../engine/index.ts";
import type { ActivityProbe, SessionNames } from "../engine/index.ts";
import { type HostAdapter, statusLineOf } from "./host-adapter.ts";
import { recordStatusLine } from "./subscription.ts";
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
  if (host.id === codex.id || host.id === antigravity.id || statusLineOf(host.id)) registerSubscriptionHost(host.id);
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

export { type ApiKeys, type KeychainReader, keychainReader, OPENROUTER_KEY, OPENROUTER_KEYCHAIN_ITEM, openRouterKeyOf, takeApiKeys, withoutApiKey } from "./api-keys.ts";
export type { ApiKeyRule, AskHuman, HookReply, HookRun, HostAdapter, HostDetection, HostFileConflict, HostLimits, HostRunReader, HostStart, Leftover, MachineWiring, PaidUse, SessionLook, SessionRequest, SessionTextLimit, SessionWatch, SpendingWatch, StartWay } from "./host-adapter.ts";
// The log of the files of tmb's the Human edited, which init and the session-start refresh write and the session start reads.
export { CONFLICT_LOG_SHOWN, conflictLogLine, readConflictLog, writeConflictLog } from "./common/index.ts";
// Where init's own log is, and the problems it leaves for the planner.
export { INIT_LOG_SHOWN, readInitProblems, writeInitProblems } from "./common/index.ts";
// Which of doctor's gap lines, and of setup's own lines, name a file that setup leaves alone; and how long a session counts as in use.
export { isKeptGap, keptFile, LISTENER_LEASE_MS } from "./common/index.ts";
export { applyTmbFiles, refreshTmbFiles } from "./git-files.ts";
export { roleFilesFailures, roleFilesNotWritten, type RoleFilesWrite, writeRoleFiles } from "./role-files.ts";
export { HostRegistry } from "./registry.ts";
export { probeSubscriptionQuota, readSubscriptionQuota } from "./subscription.ts";

export function recordClaudeQuota(stdin: string, env: NodeJS.ProcessEnv): Promise<void> {
  return recordStatusLine(claudeCode.id, stdin, env);
}

export const quotaRecorderHost = claudeCode.id;

/** The host of an enclosing shell when its session isn't in the project record. */
export function subscriptionPlanner(env: NodeJS.ProcessEnv): string | undefined {
  if (env[claudeCode.sessionIdVariable]) return claudeCode.id;
  return env.CODEX_THREAD_ID ? codex.id : undefined;
}

/** Keep the authenticated subscription provider in force in the child's project too. */
export function subscriptionCommand(host: string, argv: string[]): string[] {
  if (host === codex.id) {
    return [argv[0]!, "-c", 'model_provider="openai"', "-c", 'forced_login_method="chatgpt"', ...argv.slice(1)];
  }
  if (host !== claudeCode.id && host !== antigravity.id) throw new Error("Host has no subscription command");
  const args = [...argv];
  const settings = args.indexOf("--settings", 3);
  const inline = settings < 0 ? {} : JSON.parse(args[settings + 1]!);
  const blocked = [
    "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS",
    "CLAUDE_CODE_API_BASE_URL", OAUTH_TOKEN_VARIABLE, "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
    "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY", "CLAUDE_CODE_USE_GATEWAY", "CLAUDE_CODE_USE_MANTLE",
    "CLAUDE_CODE_USE_ANTHROPIC_AWS", "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  ];
  const value = JSON.stringify(host === antigravity.id ? { ...inline, useG1Credits: false } : {
    ...inline, apiKeyHelper: "", customHeadersHelper: "", forceLoginMethod: "claudeai",
    env: { ...inline.env, ...Object.fromEntries(blocked.map((name) => [name, ""])) },
  });
  if (settings < 0) args.push("--settings", value);
  else args[settings + 1] = value;
  return args;
}
