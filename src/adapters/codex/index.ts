// The Codex adapter: one class over small collaborators, each owning one of the host's files or
// formats. Its names, paths and keys are in host.ts. For now it wires tmb's tool server only: no
// hooks, role or skill files yet.
import { detectProgram, keptRecordLine, setUpRecord, shown } from "../common/index.ts";
import type { HookRun, HostAdapter, HostDetection, HostLimits } from "../host-adapter.ts";
import { CodexConfigFile } from "./config-toml.ts";
import { FILES, HOST_COMMAND, HOST_ID, HOST_NAME, RECONNECT_TOOL_SERVER } from "./host.ts";

/** What the adapter is made of; each part is passed in, so a test can hand in its own. */
export type CodexParts = {
  readonly toolServer: CodexConfigFile;
};

/** The parts as tmb ships them. */
export function defaultParts(): CodexParts {
  return { toolServer: new CodexConfigFile() };
}

export class CodexAdapter implements HostAdapter {
  readonly id = HOST_ID;
  readonly name = HOST_NAME;
  readonly command = HOST_COMMAND;
  readonly reconnectToolServer = RECONNECT_TOOL_SERVER;
  readonly limits: HostLimits = {
    canDenyToolCall: true,
    modelPerRole: false,
    namesAgentOnToolCall: false,
    // No hook is wired yet, so the host raises no tmb event.
    events: [],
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
    return lines;
  }

  /** The config file, when it holds tmb's tool server. */
  ownFiles(projectDir: string): string[] {
    return this.parts.toolServer.registers(projectDir) ? [FILES.configGitignoreEntry] : [];
  }

  remove(projectDir: string): string[] {
    const server = this.parts.toolServer.unregister(projectDir);
    const configFile = shown(projectDir, server.file);
    const lines: string[] = [];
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

  /**
   * This adapter wires no hook yet, so no event reaches it from Codex; any that does is allowed:
   * Codex reads an empty answer with a zero exit as its allow.
   */
  answerHook(_event: string, _stdinText: string, _run: HookRun): string {
    return "";
  }
}

export const adapter = new CodexAdapter();
