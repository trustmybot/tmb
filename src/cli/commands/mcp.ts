// `tmb mcp`: serve the record's tools over stdio to a host. In a build that tracks its sessions it
// runs as a front: the session's own engine serves the tools, the installed build may take over,
// has the installed build look for updates while the session is open, and may apply one at its end.
import path from "node:path";
import { parseArgs } from "node:util";
import { activityProbeOf, applyTmbFiles, HOST_ADAPTERS, type HostAdapter, roleFilesFailures, sessionNamesOf, sessionWakersOf, writeRoleFiles } from "../../adapters/index.ts";
import { readListsThroughGh, remoteIssueReader, remoteIssueWriter, syncTrigger } from "../../syncer/index.ts";
import { bringGraphTools, codeGraphInUse, findLocalModels, type GraphToolsOptions, hasProject, loadedCodeGraph, localSessionOf, openProjectStore, projectRootOf, recordProgramMove, roleStartOf, runningProgram, SCHEMA_VERSION, serveNoTools, serveTools, type Store, withoutHandOverVariables } from "../../engine/index.ts";
import { type CodeGraphPorts, codeGraphState } from "../code-graph-command/index.ts";
import { connectionsOf } from "./connections.ts";
import { acceptsCodexBotobCall, HIDDEN, HUMAN, managedBotobProvider, ParsedCommand, Runtime } from "../program/index.ts";
import { plannedDoctor } from "./doctor/index.ts";
import { HookCommand } from "./hook.ts";
import { followUpdates, type HandOver, HANDED_OVER_VARIABLE, INSTALLED_FILE_VARIABLE, installedVersionOf, readHandOver, readUpdateMode, replacementBy, runFront, startPlacing, startPlacingAlone, TAKE_OVER_FLAG, TAKES_OVER_FLAG, takesOverAnswer, type Updater, wiredProgramAt } from "../updates/index.ts";

/** Set by a front for the engine it starts in place of an older build's: the version it moved from. */
const MOVED_FROM_VARIABLE = "TMB_MOVED_FROM";
/**
 * Set by a front for each engine it starts, and for the build that replaces it: what the host's adapter said of tmb's hooks
 * at the session's start, empty when they run. A session keeps it over a move to another build, and no engine asks again.
 */
const HOOKS_NOT_RUN_VARIABLE = "TMB_HOOKS_NOT_RUN";
/** The `tmb hook` whose text session_start gives. */
const SESSION_START_HOOK = "session-start";
/** The flag a front starts its engine with. */
const ENGINE_FLAG = "--engine";
const PROJECT_FLAG = "--project";
/** The signals that end a session's tool server. */
const END_SIGNALS = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
/** What a host is told to do when it names no way to restart it. */
const RESTART_HOST_FALLBACK = "restart the host";
/** What loads the new tool definitions after a move to another build in a host that names nothing for it. */
const RELOAD_TOOLS_FALLBACK = "A new session";

/**
 * How long a server whose session ended waits for a build of the background install that is under way:
 * enough for one near its end, and under the 2 seconds the MCP SDK's client gives a stdio server
 * before it signals it. A build cut off leaves the graph as it was (SQLite rolls back), and the next
 * server takes over its claim.
 */
const INSTALL_GRACE_MS = 1500;
/** How often at most a front marks that it heard from the host: to within this, its session is known to be in use. */
const HEARD_MARK_MS = 60_000;
/** The host that runs the server, the project it serves, whether this is the engine behind a front, and the file of the session it goes on with in place of another front, or null. */
type McpOptions = { readonly host: string; readonly projectDir: string; readonly engine: boolean; readonly takeOver: string | null };
/** The host's log line for a code-graph command that could not be put in place. */
function codeGraphFailure(problem: string, program: string): string {
  return `tmb: the code-graph command was not put in place: ${problem}. Run \`${program} update\` to try again`;
}

/** A session end's update, in mode `auto`: a build kept and not installed yet, as by `tmb update --check`, is applied with no progress hook; its outcome is one line on the host's log, none when nothing is kept. The program just installed brings the newest code-graph it takes on its own time: a host waits a few seconds at most for its server to end. */
export function applyAtSessionEnd(updater: Updater, env: NodeJS.ProcessEnv, err: (line: string) => void): void {
  if (readUpdateMode(updater.options.stateDir).mode !== "auto") return;
  const applied = updater.apply();
  if (applied.outcome === "applied") {
    err(`tmb: updated to ${applied.version}; the next session runs it`);
    startPlacingAlone(updater.options.target!, env, { newest: true });
  }
  // A kept build that stays kept says why, so a host's log shows what holds the update back.
  else if (applied.outcome === "waiting") err(`tmb: the update to ${applied.version} waits: ${applied.reason}`);
  else if (applied.outcome === "failed") err(`tmb: the update to ${applied.version} failed: ${applied.reason}`);
}

/** The hidden probe `--schema-version`: print this build's record schema version, open nothing. Fronts of earlier builds ask it of the installed build before they move. */
type SchemaProbe = { readonly schemaVersion: true };
/** The hidden probe `--takes-over <format>`: say whether this build goes on with a front's session handed over in that format. */
type TakesOverProbe = { readonly takesOver: string };

/** Whether `work` ends within `ms`. */
async function endsWithin(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

export class McpCommand extends ParsedCommand<McpOptions | SchemaProbe | TakesOverProbe> {
  readonly name = "mcp";
  readonly summary = "Serve the record's tools to a host";
  readonly listing = HIDDEN;

  constructor(
    private readonly runtime: Runtime,
    /** Where and how the server installs the code graph's missing tools; a test's own, to download nothing. */
    private readonly graphTools: Partial<GraphToolsOptions> = {},
    /** What differs in a test of the code-graph command. */
    private readonly codeGraph: CodeGraphPorts = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb mcp --host <id> [--project <dir>]
                            Serve the record's tools over stdio (the host runs this)`;
  }

  protected parse(args: readonly string[]): McpOptions | SchemaProbe | TakesOverProbe {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: { host: { type: "string" }, project: { type: "string" }, engine: { type: "boolean" }, "schema-version": { type: "boolean" }, [TAKES_OVER_FLAG]: { type: "string" }, [TAKE_OVER_FLAG]: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
    if (positionals.length > 0) throw new Error(`mcp takes no arguments, got ${positionals.join(" ")}`);
    if (values["schema-version"] === true) return { schemaVersion: true };
    if (values[TAKES_OVER_FLAG] !== undefined) return { takesOver: values[TAKES_OVER_FLAG] };
    if (values.host === undefined || values.host.trim() === "") throw new Error("mcp needs --host <id>, the host that runs it");
    // A host may start the server in a subfolder; the record is in the project that holds it.
    const projectDir = values.project === undefined ? projectRootOf(this.runtime.cwd()) : path.resolve(values.project);
    return { host: values.host, projectDir, engine: values.engine === true, takeOver: values[TAKE_OVER_FLAG] ?? null };
  }

  protected async execute(options: McpOptions | SchemaProbe | TakesOverProbe): Promise<number> {
    // A front asks an installed build this before it starts its engine, which may upgrade the record.
    if ("schemaVersion" in options) {
      this.runtime.out(String(SCHEMA_VERSION));
      return 0;
    }
    if ("takesOver" in options) {
      this.runtime.out(takesOverAnswer(options.takesOver, this.runtime.version));
      return 0;
    }
    // The session it goes on with had its project and its entry; a hand-over it cannot read ends it here.
    if (options.takeOver !== null) return this.goOnWith(options, options.takeOver);
    if (!hasProject(options.projectDir)) {
      await serveNoTools(this.runtime.version);
      return 0;
    }
    if (options.engine) {
      // The engine behind a front: it serves the tools and nothing else.
      const from = this.runtime.env[MOVED_FROM_VARIABLE];
      if (from) {
        this.movedIn(options.projectDir, from);
        this.leaseForOlderFront();
      }
      await this.serve(options);
      return 0;
    }
    const updater = this.runtime.updater();
    this.bringCodeGraph(updater);
    if (!updater.tracksSessions) {
      await this.serve(options, this.leaseCodeGraph(updater, options.projectDir));
      return 0;
    }
    return this.front(options, updater);
  }

  /**
   * At a session start, has the installed program put its code-graph in place when it is not, as after
   * an update from a build that knew nothing of it. A newer one comes with the look for updates.
   * Only file sizes and small files are read here; the download runs in a process of its own, so
   * neither the server's start nor its answers wait for it.
   */
  private bringCodeGraph(updater: Updater): void {
    const { runtime } = this;
    const failed = (problem: string) => runtime.err(codeGraphFailure(problem, updater.program.name));
    const { target } = updater.options;
    try {
      const { state } = codeGraphState(updater.options, { ...runtime.codeGraphPorts(), ...this.codeGraph });
      if (state === "missing" || state === "damaged" || state === "unusable") startPlacing(target!, runtime.env, (problem) => problem !== null && failed(problem));
    } catch (error) {
      failed(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * For a server without a front, which never moves: an entry that names no build, so nothing waits for it
   * to move, and the code-graph it loaded, so that copy is not deleted. Returns what removes the entry.
   */
  private leaseCodeGraph(updater: Updater, projectDir: string): () => void {
    const codeGraph = loadedCodeGraph();
    if (codeGraph === null) return () => {};
    const { ports } = this.runtime;
    updater.startSession(projectDir, ports.pid, { ancestors: this.runtime.ancestors(), codeGraphs: [codeGraph] });
    updater.updateSession(ports.pid, { build: undefined, front: undefined });
    const end = () => updater.endSession(ports.pid);
    for (const signal of END_SIGNALS) ports.once(signal, () => (end(), ports.exit(0)));
    return end;
  }

  /** For an engine an older build's front started, which leaves the code-graph out of the session's entry: names it there, so that copy is not deleted. */
  private leaseForOlderFront(): void {
    const codeGraph = loadedCodeGraph();
    if (codeGraph === null) return;
    const updater = this.runtime.updater();
    const lease = updater.leases().find(({ pid }) => pid === this.runtime.ports.ppid);
    if (lease !== undefined && lease.codeGraph === undefined) updater.updateSession(lease.pid, { codeGraphs: [...(lease.codeGraphs ?? []), codeGraph] });
  }

  /** What the user does so that the host runs tmb's hooks; null when it runs them, cannot tell, or tmb started the session for a role or a local model. */
  private async hooksNotRun(adapter: HostAdapter | undefined, projectDir: string): Promise<string | null> {
    const { env } = this.runtime;
    const told = env[HOOKS_NOT_RUN_VARIABLE];
    // It speaks of this session alone, so no tmb a check or another command starts inherits it.
    delete env[HOOKS_NOT_RUN_VARIABLE];
    if (adapter?.hooksNotRun === undefined || roleStartOf(env) !== undefined || localSessionOf(env) !== undefined) return null;
    return told === undefined ? await adapter.hooksNotRun(projectDir) : told || null;
  }

  /** The text of the host's session start hook for the session of the tool call with this `_meta`, from the hook's own command. */
  private async sessionStartText(adapter: HostAdapter, projectDir: string, meta: unknown): Promise<string> {
    // The host starts the server in the session's folder, which may be a worktree of the project.
    const cwd = this.runtime.cwd();
    const folder = projectRootOf(cwd) === projectDir ? cwd : projectDir;
    const [said, failed]: [string[], string[]] = [[], []];
    const into = (texts: string[]) => ({ write: (text: string) => texts.push(text) > 0 }) as unknown as NodeJS.WriteStream;
    const ports = { ...this.runtime.ports, stdout: into(said), stderr: into(failed), readStdin: async () => adapter.sessionStartInput!(meta, folder) };
    await new HookCommand(new Runtime(ports)).run([SESSION_START_HOOK, "--host", adapter.id]);
    const problem = failed.join("").trim();
    if (problem !== "") this.runtime.err(problem);
    const text = said.join("").trim();
    if (text === "") throw new Error(`tmb could not give the session its start${problem === "" ? "" : `: ${problem}`}`);
    return text;
  }

  /** Serves the tools until the host is gone, then calls `onEnd`. */
  private async serve({ host, projectDir }: McpOptions, onEnd: () => void = () => {}): Promise<void> {
    const adapter = HOST_ADAPTERS.find((candidate) => candidate.id === host);
    const remedy = await this.hooksNotRun(adapter, projectDir);
    const unrunHooks = remedy === null ? undefined : { remedy, startText: (meta: unknown) => this.sessionStartText(adapter!, projectDir, meta) };
    // The report the planner's tools send names the host that runs them.
    const feedback = this.runtime.feedbackEnvironment(adapter === undefined ? [] : [adapter]);
    // A change to the shared folders reaches the host's own files, so the worktrees it makes link them too.
    const onSharedFolders = adapter?.shareFolders === undefined ? undefined : (dir: string, folders: readonly string[]) => void adapter.shareFolders!(dir, folders);
    // A role created or deleted, a grant or revoke that changed a role's permissions, or a change of role_models or role_hosts, reaches the agent files of every host the project is set up for, as `tmb role grant` does, so each of them starts the agent.
    const onRoles = (dir: string, store: Store) => roleFilesFailures(writeRoleFiles(store, dir, HOST_ADAPTERS));
    // A change to tmb_files reaches git's view of the agent and skill files of every host the project is set up for.
    const onTmbFiles = (dir: string) => applyTmbFiles(dir, HOST_ADAPTERS);
    // The session's start and the planner's reads of the issues bring the remote's changes in, at most once a floor.
    const onRecordRead = syncTrigger();
    // A change to a mirrored issue is written to its remote first, through the syncer.
    const remoteIssues = remoteIssueWriter(projectDir);
    // The host's own id for the session that started this server, so each call names its row.
    const hostSessionId = adapter?.toolServerSessionId?.(process.env) ?? null;
    // A host that puts no session id in the environment may name it in each call's metadata instead.
    const hostSessionOf = adapter?.toolCallSessionId === undefined ? undefined : (meta: unknown) => adapter.toolCallSessionId!(meta);
    // A subagent's call carries the main session's id, so the adapter tells the two apart, whether or not the hooks run.
    const isSubagentCall = adapter?.isSubagentCall === undefined ? undefined : (meta: unknown) => adapter.isSubagentCall!(meta);
    // tmb's own files in the host's folders never count against a reviewer's clean folder (trustmybot/tmb#303).
    const hostOwnFiles = adapter?.ownFiles === undefined ? undefined : (dir: string) => adapter.ownFiles!(dir);
    // The language tools the code graph misses are installed, and the graph rebuilt, while the server answers.
    const ended = new AbortController();
    const installing = bringGraphTools(projectDir, { version: this.runtime.version, env: this.runtime.env, log: (line) => this.runtime.err(`tmb: ${line}`), ended: ended.signal, ...this.graphTools });
    const start = roleStartOf(this.runtime.env);
    const localRoleStart = start?.local !== true || start.requestedModel === undefined ? undefined : { id: start.id, model: start.requestedModel };
    // Read afresh at each call, with doctor's own environment for the project this server serves.
    const commandPlans = { "doctor --fix": () => plannedDoctor(this.runtime.doctorEnvironment(projectDir), { inSession: true }) };
    const { unattended } = this.runtime.hookRun();
    const { env } = this.runtime;
    const { stateDir, program } = this.runtime.updaterOptions();
    const otherHost = HOST_ADAPTERS.some(candidate => candidate.id !== host && candidate.sessionIdVariable !== undefined && Boolean(env[candidate.sessionIdVariable]));
    const botobService = host === "codex" && !otherHost ? managedBotobProvider({
      projectDir, stateDir, env, installedDev: this.runtime.compiled && program?.channel === "dev",
    }) : undefined;
    const botobServiceCaller = (meta: unknown, id: string) => acceptsCodexBotobCall(meta, id, env.CODEX_THREAD_ID);
    // A check that starts tmb must not find the host's variables naming the real project.
    await serveTools({ projectDir, host, version: this.runtime.version, codeGraph: loadedCodeGraph(), unattended, feedback, onSharedFolders, onRoles, onRecordRead, remoteIssues, readRemoteIssue: remoteIssueReader(), remoteLists: readListsThroughGh, localModels: (roleModels) => findLocalModels({ roleModels }), questionUi: adapter?.askHuman, commandPlans, modelAdvice: adapter?.recommendModels, skillEvaluator: adapter?.evaluateSkill, hostOwnFiles, hostSessionId, hostSessionOf, hostCheckVariables: adapter?.checkHiddenVariables, spawnName: adapter?.spawnName, tmbCommand: this.runtime.tmbCommand(), localSession: localSessionOf(this.runtime.env), localRoleStart, hostFamily: adapter?.modelFamily, activity: activityProbeOf(HOST_ADAPTERS), connections: connectionsOf(this.runtime.updater()), sessionNames: sessionNamesOf(HOST_ADAPTERS), sessionWakers: sessionWakersOf(HOST_ADAPTERS), onTmbFiles, namesInToolCall: adapter?.namesInToolCall, unrunHooks, wiredProgram: () => wiredProgramAt(projectDir, HOST_ADAPTERS)?.program ?? null, botobService, botobServiceCaller, isSubagentCall });
    onEnd();
    ended.abort();
    // A download or a build still running would keep the process alive, however long it takes.
    if (!(await endsWithin(installing, INSTALL_GRACE_MS))) this.runtime.ports.exit(0);
  }

  /** Goes on with the session another build's front left to this process in `file`. */
  private async goOnWith(options: McpOptions, file: string): Promise<number> {
    const updater = this.runtime.updater();
    let handOver: HandOver;
    try {
      handOver = readHandOver(file);
    } catch (error) {
      updater.endSession(this.runtime.ports.pid);
      throw error;
    }
    return this.front(options, updater, handOver);
  }

  /**
   * A session's front: its engine serves the tools; while it runs, the installed program is started to look
   * for updates, and the session's end may apply one. With `takeOver` the session started in another build's
   * front, in this same process: its entry stays.
   */
  private async front({ host, projectDir }: McpOptions, updater: Updater, takeOver?: HandOver): Promise<number> {
    const { runtime } = this;
    const pid = runtime.ports.pid;
    const adapter = HOST_ADAPTERS.find((candidate) => candidate.id === host);
    // This process loaded one too, whose files it holds until it ends or is replaced.
    const loaded = loadedCodeGraph();
    const codeGraphs = loaded === null ? [] : [loaded];
    const hostSessionId = adapter?.toolServerSessionId?.(runtime.env) ?? null;
    const named = hostSessionId === null ? {} : { hostSession: { host, id: hostSessionId } };
    if (takeOver === undefined) {
      if (updater.active) updater.tidy();
      updater.startSession(projectDir, pid, { build: runtime.version, ancestors: runtime.ancestors(), codeGraphs, ...named });
    } else updater.updateSession(pid, { build: takeOver.engineVersion, front: runtime.version, codeGraph: null, codeGraphs, moveError: null, waitReason: null, frontError: null, ...named });
    const writtenSessions = new Set<string>();
    const onToolCallMeta =
      hostSessionId === null && adapter?.toolCallSessionId !== undefined
        ? (meta: unknown) => {
            const id = adapter.toolCallSessionId!(meta)?.trim() ?? "";
            if (id === "" || writtenSessions.has(id)) return;
            if (updater.addHostSession(pid, { host, id })) writtenSessions.add(id);
          }
        : undefined;
    let heardAt = Date.now();
    const onHostMessage = () => {
      if (Date.now() - heardAt < HEARD_MARK_MS) return;
      heardAt = Date.now();
      updater.heardFromHost(pid);
    };
    const stopLooking = followUpdates(updater, runtime.env, activityProbeOf(HOST_ADAPTERS));
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      stopLooking();
      updater.endSession();
      applyAtSessionEnd(updater, runtime.env, runtime.err);
    };
    const onSignal = () => {
      end();
      runtime.ports.exit(0);
    };
    for (const signal of END_SIGNALS) runtime.ports.once(signal, onSignal);
    const engineArgs = [this.name, ENGINE_FLAG, "--host", host, PROJECT_FLAG, projectDir];
    const installed = updater.options.target!;
    // What this process set for itself, such as its own code-graph's addon, is no other build's.
    const ownEnv = withoutHandOverVariables(runtime.env);
    try {
      const env = { ...ownEnv, [HOOKS_NOT_RUN_VARIABLE]: (await this.hooksNotRun(adapter, projectDir)) ?? "" };
      // The engines know they are behind a front, so none hands the call over again.
      return await runFront({
        ownEngine: [...runtime.ownCommand(), ...engineArgs],
        installedEngine: [installed, ...engineArgs],
        installedVersion: () => installedVersionOf(installed),
        codeGraphInUse: (version) => {
          const inUse = codeGraphInUse(updater.options.stateDir);
          return inUse?.checkedBy === version ? inUse.version : null;
        },
        onCodeGraphs: (engine, all) => updater.updateSession(pid, { codeGraph: engine, codeGraphs: [...new Set([...codeGraphs, ...all])] }),
        env: { ...env, [HANDED_OVER_VARIABLE]: "1", [INSTALLED_FILE_VARIABLE]: installed },
        onVersion: (running) => updater.updateSession(pid, { build: running, moveError: null }),
        onWait: (reason) => updater.updateSession(pid, { waitReason: reason }),
        onMoveFailed: (reason) => updater.updateSession(pid, { moveError: reason }),
        onToolCallMeta,
        onHostMessage,
        restartHost: adapter?.restartHost ?? RESTART_HOST_FALLBACK,
        reloadTools: adapter?.reloadTools ?? RELOAD_TOOLS_FALLBACK,
        directSkillPath: adapter?.projectSkills && path.relative(projectDir, adapter.projectSkills.skillFile(projectDir, "<name>")),
        program: updater.program.name,
        takeOver,
        replacement: replacementBy({
          file: installed,
          args: [this.name, "--host", host, PROJECT_FLAG, projectDir],
          env,
          handOverFile: updater.handOverFile(pid),
          onStays: (reason) => updater.updateSession(pid, { frontError: reason }),
        }),
      });
    } finally {
      end();
    }
  }

  /** An engine that replaced an older build's in a running session: the record keeps it, and the host files catch up. */
  private movedIn(projectDir: string, from: string): void {
    const program = runningProgram(this.runtime.version).name;
    try {
      const opened = openProjectStore(projectDir, { create: false });
      if (opened.ok) {
        try {
          recordProgramMove(opened.store, HUMAN, { program, from, to: this.runtime.version });
        } finally {
          opened.store.close();
        }
      }
    } catch {
      // The move stands without its entry.
    }
    // The host files refresh as at a session start; the line goes to stderr, never into the protocol.
    const line = this.runtime.hostFileRefresh(projectDir);
    if (line !== null) this.runtime.err(`tmb: ${line}`);
  }
}
