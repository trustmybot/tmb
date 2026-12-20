// The Codex adapter: one class over small collaborators, each owning one of the host's files or
// formats. Its names, paths and keys are in host.ts. It wires tmb's tool server and hooks: no role
// or skill files yet.
import { detectProgram, keptRecordLine, listed, setUpRecord, shown } from "../common/index.ts";
import type { HookReply, HookRun, HostAdapter, HostDetection, HostLimits, SessionListenerHooks } from "../host-adapter.ts";
import { CodexConfigFile } from "./config-toml.ts";
import { CODEX_EVENTS, CodexHookTranslator, sessionIdOfMeta } from "./hook.ts";
import { CodexHooksFile, type HookName } from "./hooks-json.ts";
import { FILES, HOST_COMMAND, HOST_ID, HOST_NAME, LISTENER_LEASE_MS, RECONNECT_TOOL_SERVER } from "./host.ts";

/** What the adapter is made of; each part is passed in, so a test can hand in its own. */
export type CodexParts = {
  readonly toolServer: CodexConfigFile;
  readonly hooksFile: CodexHooksFile;
  readonly hooks: CodexHookTranslator;
};

/** The parts as tmb ships them. */
export function defaultParts(): CodexParts {
  return { toolServer: new CodexConfigFile(), hooksFile: new CodexHooksFile(), hooks: new CodexHookTranslator() };
}

/** The session listener's hooks, typed against tmb's Codex hook names. */
const SESSION_LISTENER = {
  start: ["session-start"],
  // The Human's prompt and a tool call each show the session is still in use.
  renew: ["user-prompt-submit", "pre-tool-use"],
  stop: ["session-end"],
  leaseMs: LISTENER_LEASE_MS,
} as const satisfies { start: readonly HookName[]; renew: readonly HookName[]; stop: readonly HookName[]; leaseMs: number };

const hooksNamed = (events: readonly string[]) => `the ${listed(events)} hook${events.length > 1 ? "s" : ""}`;

export class CodexAdapter implements HostAdapter {
  readonly id = HOST_ID;
  readonly name = HOST_NAME;
  readonly command = HOST_COMMAND;
  readonly reconnectToolServer = RECONNECT_TOOL_SERVER;
  readonly limits: HostLimits = {
    canDenyToolCall: true,
    modelPerRole: false,
    namesAgentOnToolCall: false,
    events: CODEX_EVENTS,
  };

  constructor(readonly parts: CodexParts = defaultParts()) {}

  /** Runs `codex --version`, with no shell, from PATH or from `searchPath` when given. */
  detect(searchPath?: string): HostDetection {
    return detectProgram(HOST_COMMAND, searchPath);
  }

  setup(projectDir: string, tmbCommand: readonly string[]): string[] {
    const lines = setUpRecord(projectDir);
    const server = this.parts.toolServer.register(projectDir, tmbCommand);
    const configFile = shown(projectDir, server.file);
    if (!server.changed) lines.push(`${configFile} already registers the tmb tool server; nothing to add.`);
    else lines.push(server.created ? `Created ${configFile} with the tmb tool server.` : `Registered the tmb tool server in ${configFile}.`);
    if (server.gitignoreChanged) lines.push(`Added ${configFile} to .gitignore.`);

    const hooks = this.parts.hooksFile.install(projectDir, tmbCommand);
    const hooksFile = shown(projectDir, hooks.file);
    if (hooks.hooksAdded.length === 0) lines.push(`${hooksFile} already wires tmb's hooks; nothing to add.`);
    else lines.push(hooks.created ? `Created ${hooksFile} with ${hooksNamed(hooks.hooksAdded)}.` : `Added ${hooksNamed(hooks.hooksAdded)} to ${hooksFile}.`);
    if (hooks.gitignoreChanged) lines.push(`Added ${hooksFile} to .gitignore.`);
    return lines;
  }

  /** The config file, when it holds tmb's tool server, and the hooks file, when it wires tmb's hooks. */
  ownFiles(projectDir: string): string[] {
    const files: string[] = [];
    if (this.parts.toolServer.registers(projectDir)) files.push(FILES.configGitignoreEntry);
    if (this.parts.hooksFile.wiresTmb(projectDir)) files.push(FILES.hooksGitignoreEntry);
    return files;
  }

  remove(projectDir: string): string[] {
    const lines: string[] = [];
    // The hooks go first: the config's removal then deletes the folder tmb created, when left empty, and the marker.
    const hooks = this.parts.hooksFile.remove(projectDir);
    const hooksFile = shown(projectDir, hooks.file);
    if (hooks.hooksRemoved.length > 0) {
      lines.push(hooks.fileDeleted ? `Removed ${hooksNamed(hooks.hooksRemoved)} and the now-empty ${hooksFile}.` : `Removed ${hooksNamed(hooks.hooksRemoved)} from ${hooksFile}.`);
    }
    const server = this.parts.toolServer.unregister(projectDir);
    const configFile = shown(projectDir, server.file);
    if (!server.removed) lines.push(`No tmb tool server found in ${configFile}; nothing to remove.`);
    else lines.push(server.fileDeleted ? `Removed the tmb tool server and the now-empty ${configFile}.` : `Removed the tmb tool server from ${configFile}.`);
    if (server.folderDeleted) lines.push(`Removed the now-empty ${FILES.codexDir}/ tmb created.`);
    lines.push(...keptRecordLine(projectDir));
    return lines;
  }

  /** Codex loads a project's config only in a folder the Human trusted, and runs its hooks only once they reviewed them. */
  pendingSteps(projectDir: string): string[] {
    return [
      `Trust this folder in Codex: start \`${HOST_COMMAND}\` in ${projectDir} and trust it when it asks. Codex keeps trust per path, so each worktree is trusted on its own.`,
      `Review the project's hooks in Codex and allow tmb's.`,
    ];
  }

  wiredCommand(projectDir: string): string[] | null {
    return this.parts.toolServer.wiredCommand(projectDir);
  }

  /** Codex names the session of each tool call in its `_meta.sessionId`, the same id its hooks give as session_id. */
  toolCallSessionId(meta: unknown): string | null {
    return sessionIdOfMeta(meta);
  }

  answerHook(event: string, stdinText: string, run: HookRun): string | HookReply {
    return this.parts.hooks.answer(event, stdinText, run);
  }

  sessionProject(stdinText: string): string | null {
    return this.parts.hooks.projectOf(stdinText);
  }

  sessionId(stdinText: string): string | null {
    return this.parts.hooks.sessionIdOf(stdinText);
  }

  /** SessionStart starts it; UserPromptSubmit and PreToolUse renew it; SessionEnd stops it; a 30-minute lease. */
  readonly sessionListener: SessionListenerHooks = SESSION_LISTENER;
}

export const adapter = new CodexAdapter();
