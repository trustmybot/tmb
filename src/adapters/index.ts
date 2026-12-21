// The one place that lists host adapters. Everything else reaches a host through the
// HostAdapter interface, so a new host is a new adapter and an entry here.
import { adapter as antigravity } from "./antigravity/index.ts";
import { adapter as claudeCode } from "./claude-code/index.ts";
import { adapter as codex } from "./codex/index.ts";
import type { HostAdapter } from "./host-adapter.ts";
import { HostRegistry } from "./registry.ts";

/**
 * The hosts this release supports: Claude Code and Codex, each alone in a project. Mixing them in one
 * project is the milestone's later step (trustmybot/tmb#18). A hook that names no host comes from
 * Claude Code, the first host tmb wired. Antigravity is registered, so its setup can be tried, but not
 * supported until its hooks are wired (trustmybot/tmb#784).
 */
const registry = new HostRegistry([claudeCode, codex, antigravity], [claudeCode.id, codex.id], claudeCode.id);

export const HOST_ADAPTERS: readonly HostAdapter[] = registry.all;
export const SUPPORTED_HOST_IDS: readonly string[] = registry.supportedIds;
export const DEFAULT_HOST_ID: string = registry.defaultId;

/** The adapter with the id; throws, naming the hosts tmb knows, when there is none. */
export function adapterById(id: string): HostAdapter {
  return registry.byId(id);
}

export type { AskHuman, HookReply, HookRun, HostAdapter, HostDetection, HostFileConflict, HostLimits, SessionTextLimit } from "./host-adapter.ts";
// The log of the files of tmb's the Human edited, which init and the session-start refresh write and the session start reads.
export { CONFLICT_LOG_SHOWN, conflictLogLine, writeConflictLog } from "./common/index.ts";
export { HostRegistry } from "./registry.ts";
