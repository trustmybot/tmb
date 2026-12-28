// The tool server: the way into the engine for agents. Each record operation is one tool
// with the operation's name and input schema, plus the caller's role. Speaks MCP over stdio.
import { type CallToolResult, CLIENT_CAPABILITIES_META_KEY, type ClientCapabilities, inputRequired, type InputRequiredResult, inputResponse, isInputRequiredResult, PROTOCOL_VERSION_META_KEY, ProtocolError, ProtocolErrorCode, Server, type ServerContext, type Tool } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { runningName } from "../platform/index.ts";
import type { ActivityProbe, CommandPlans, FormUi, ProjectConnections, QuestionUi, SessionNames, SessionWakers } from "../session/index.ts";
import { type LocalModelsFinder, type LocalSession, localRoleTools, type ModelAdvice, resumeOf, SUBAGENT_ROLES, TOOL_CALL } from "../team/index.ts";
import type { FeedbackEnv } from "../feedback/index.ts";
import { capAnswer, TOOL_ANSWER_CAP } from "./answer-cap.ts";
import { type CodeGraphListing, codeGraphListingOf, codeGraphTools, HandlerError, inputFieldsOf, isToolName, type LocalRoleStart, needsForms, NO_GRAPH_LISTING, OPERATIONS, type RemoteIssueReader, type RemoteIssueWriter, repeatsOutsideOf, type RoleChangeResult, runTool, type ShownQuestions, type SkillEvaluator, type SpawnNamer } from "./handlers/index.ts";
import { type FormClient, FormNeeded, FormRounds } from "./form-rounds.ts";
import { currentInput, currentToolName } from "./former-names.ts";
import { namesByToolCall, readToolCall, toolCallDefinition, type ToolCallRequest } from "./tool-call.ts";
import { checkSessionStartInput, NOT_THE_MAIN_SESSION, SESSION_START_TOOL, sessionStartAnswer, sessionStartDefinition, type UnrunHooks, unrunHooksInstructions } from "./session-start.ts";
import { TOOL_GROUP_KEY } from "../graph/index.ts";
import { openProjectStore, type RemoteListsReader } from "../workspace/index.ts";
import { HUMAN_ROLE, isRoleName, projectElsewhereLine } from "../gates/index.ts";
import { billingOf, hostNameOf, hostRole, readSettings, sharedFoldersOf } from "../workspace/index.ts";
import { type Actor, NewerRecordError, PLANNER_ROLE, ROLES, type Store } from "../record/index.ts";

export const SERVER_NAME = "tmb";
// Every subagent's prompt says to pass its role (src/engine/team/roles.ts). The description is kept
// short, since every tool carries it, but MCP asks every field to say what it is.
const ROLE_FIELD = { type: "string", description: "Your role; left out, the session's." } as const;

/** The server's instructions, sent in its initialize result; none today but where the host does not run tmb's hooks (session-start.ts). tool-budget.test.ts caps them. */
export const SERVER_INSTRUCTIONS: string | undefined = undefined;

/** The `_meta` key that has a host which defers tools load this one's full definition at session start. */
export const ALWAYS_LOAD_KEY = "anthropic/alwaysLoad";

/**
 * The `_meta` key on the refusal of a call that a newer record stopped and that may be run once more
 * on a build that reads the record; the front does so (src/cli/updates/tool-front.ts). Two builds
 * share it, the old one's engine and the installed one's front, so its name and meaning stay.
 */
export const RERUN_KEY = "trustmybot/rerun";

/**
 * The `_meta` key of the answer to `initialize` and `server/discover` that names the code-graph version
 * this engine loaded. The front reads it, also of another build's engine, so its name and meaning stay.
 */
export const CODE_GRAPH_KEY = "trustmybot/code-graph";

/**
 * tmb's operations, then code-graph's read tools tmb serves, as code-graph lists them for the graph
 * `listing` names. With no listing, the tools for every graph; no tool tmb serves is hidden for any.
 */
export function listTools(listing?: CodeGraphListing): Tool[] {
  const own: Tool[] = Object.entries(OPERATIONS).map(([name, operation]) => {
    const meta = {
      ...("alwaysLoad" in operation && operation.alwaysLoad ? { [ALWAYS_LOAD_KEY]: true } : {}),
      ...("group" in operation && operation.group ? { [TOOL_GROUP_KEY]: operation.group } : {}),
    };
    return {
      name,
      title: operation.title,
      description: operation.description,
      annotations: { ...operation.annotations },
      inputSchema: {
        ...operation.inputSchema,
        properties: { ...operation.inputSchema.properties, role: ROLE_FIELD },
        required: [...operation.inputSchema.required],
      },
      ...(Object.keys(meta).length > 0 ? { _meta: meta } : {}),
    };
  });
  return [...own, ...codeGraphTools(listing ?? NO_GRAPH_LISTING, ROLE_FIELD)];
}

function textResult(text: string, isError = false): CallToolResult {
  return isError ? { content: [{ type: "text", text }], isError } : { content: [{ type: "text", text }] };
}

/** The refusal of a call to `name` that a newer record stopped; `ran` says whether the tool had started. */
function newerRecordRefusal(name: string, error: NewerRecordError, ran: boolean): CallToolResult {
  const repeats = ran ? repeatsOutsideOf(name) : null;
  if (repeats !== null) {
    return textResult(`${error.message}. tmb does not run ${name} again by itself: this run may already have ${repeats}, and a second run would do it again. Check that first`, true);
  }
  return { ...textResult(`${error.message}. Call ${name} again once this session runs a tmb that reads the record`, true), _meta: { [RERUN_KEY]: true } };
}

/**
 * Told the project's shared folders each time a tool changes them, so the host's own files
 * catch up: the command line hands it to the host's adapter. The engine names no host.
 */
export type SharedFoldersListener = (projectDir: string, folders: readonly string[]) => void;

/**
 * Told each time a role is created, changed or deleted, or role_models or role_hosts changes, so the
 * agent files of every host the project is set up for catch up, each with that host's roles read from
 * `store`: the command line hands it to the adapters. Returns one line for each host whose files
 * could not be written, which the tool's answer carries. The engine names no host.
 */
export type RolesListener = (projectDir: string, store: Store) => string[];

/** Puts tmb's files in git's view as the project's tmb_files says, for every host set up; the lines to tell the Human. */
export type TmbFilesListener = (projectDir: string) => string[];

/**
 * Told when the session starts and when the planner reads the record's issues, so the remote's
 * changes can be brought in first: the command line hands it to the syncer. The engine names no
 * remote. A read waits for it at most RECORD_READ_WAIT_MS, then answers from the record as it is.
 */
export type RecordReadListener = (projectDir: string) => Promise<void> | void;

/** The tools that read the record's issues, which a poll of the remote may refresh first; each says so when that poll still runs after the wait. */
const RECORD_READ_TOOLS: readonly string[] = ["issue_list", "issue_get", "issue_search"];
/** The longest a read of the record waits for a poll of the remote. */
export const RECORD_READ_WAIT_MS = 1_500;

/** Said after a read of the issues answered while a poll of the remote, above all a first import, still runs. */
export const SYNC_RUNNING_NOTE = "A sync with the remote is still running, so issues from it may be missing here; ask again shortly.";

/**
 * Waits for the listener's work up to the cap; its failure or its lateness never fails the call.
 * Returns false when the work is still running at the cap.
 */
export async function briefly(work: Promise<void> | void): Promise<boolean> {
  if (work === undefined) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), RECORD_READ_WAIT_MS);
  });
  try {
    return await Promise.race([work.then(() => true, () => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The tools whose change to the project's roles or their permissions reaches the host's agent files. */
const ROLE_TOOLS: readonly string[] = ["team_role_create", "team_role_delete", "team_role_permission_set"];
/** The tools whose failed agent-file write marks a role's agent row broken, each naming that role from its input. */
const AGENT_FILE_TOOLS: Partial<Record<string, (input: Record<string, unknown>) => string | undefined>> = {
  team_role_create: (input) => (typeof input.name === "string" ? input.name : undefined),
  team_role_permission_set: (input) => (typeof input.for_role === "string" ? input.for_role : undefined),
};
/** The tools that store settings; the shared folders and a role's model or host reach the hosts' own files too. */
const SETTINGS_TOOLS: readonly string[] = ["settings_set", "settings_answer"];

/** The settings that say which model each role runs on, on each host, and which host starts it. */
function roleSettings(store: Store): string {
  const { role_models, role_hosts } = readSettings(store);
  return JSON.stringify({ role_models, role_hosts });
}

/** The project's shared folders as stored, to tell whether a call changed them. */
function sharedFolders(store: Store): string {
  return JSON.stringify(readSettings(store).shared_folders);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Answers tool calls for one project, acting as an agent of the given host. */
export class ToolSession {
  private store: Store | null = null;
  /** The `sessions` row of each host session id a call named, once a call has found or opened it. */
  private readonly sessionIds = new Map<string, string>();
  /** The questions as they were last shown, which their answers are read against. */
  readonly shownQuestions: ShownQuestions = new Map();

  constructor(
    readonly projectDir: string,
    readonly host: string,
    /** True when no one can answer in the run this server serves. */
    readonly unattended = false,
    /** The feedback program's environment, for the planner's feedback tools. */
    readonly feedback?: FeedbackEnv,
    private readonly onSharedFolders?: SharedFoldersListener,
    private readonly onRoles?: RolesListener,
    private readonly onRecordRead?: RecordReadListener,
    /** Writes a change to a mirrored issue on its remote: the command line hands it the syncer's writer. */
    private readonly remoteIssues?: RemoteIssueWriter,
    /** The host's own way to ask the Human: the command line hands it the adapter's. */
    private readonly questionUi?: QuestionUi,
    /** The host's advice on the models its subagents run on: the command line hands it the adapter's. */
    private readonly modelAdvice?: ModelAdvice,
    /** The host's way to evaluate a skill: the command line hands it the adapter's. */
    private readonly skillEvaluator?: SkillEvaluator,
    /** The host's own id for the session this server serves; each call's actor names its row. Null when the host gave none. */
    readonly hostSessionId: string | null = null,
    /** The files tmb's wiring wrote for the host: the command line hands it the adapter's. */
    private readonly hostOwnFiles?: (projectDir: string) => string[],
    /** The host's variables a check must not inherit: the command line hands it the adapter's. */
    private readonly hostCheckVariables?: readonly string[],
    /**
     * Reads the host's own session id from one tools/call's `params._meta`, for a host that puts none
     * in the server's environment: the command line hands it the adapter's. Null when the call carries none.
     */
    private readonly hostSessionOf?: (meta: unknown) => string | null,
    /** The host's `task_name` for a start of a worker or reviewer: the command line hands it the adapter's. */
    private readonly spawnName?: SpawnNamer,
    /** When a host's agent last did something: the command line hands it the adapters'. */
    private readonly activity?: ActivityProbe,
    /** Puts tmb's files in git's view as tmb_files says, for every host set up: the command line hands it the adapters'. */
    private readonly onTmbFiles?: TmbFilesListener,
    /** Reads a repo's lists from its remote: the command line hands it the syncer's reader. */
    private readonly remoteLists?: RemoteListsReader,
    /** Brings an issue the record lacks in from its remote: the command line hands it the syncer's reader. */
    private readonly readRemoteIssue?: RemoteIssueReader,
    /** The command that runs this tmb, for a start of a role on another host. */
    private readonly tmbCommand?: readonly string[],
    /** The local server, model and optional effort of a local planner session, when the server runs in one. */
    private readonly localSession?: LocalSession,
    /** The family of the host's own models: the command line hands it the adapter's. */
    private readonly hostFamily?: string,
    /** The start id and model of a local role start, when the server runs in one. */
    private readonly localRoleStart?: LocalRoleStart,
    /** Finds local model servers on this machine when settings_questions is asked for a role's model, never on a plain call; without it none is searched. */
    private readonly localModels?: LocalModelsFinder,
    /** The sessions whose tool servers run: the command line hands it the leases' reader. */
    private readonly connections?: ProjectConnections,
    /** The names a host's sessions show: the command line hands it the adapters'. */
    private readonly sessionNames?: SessionNames,
    /** The plans of the commands that ask: the command line hands it doctor's. */
    private readonly commandPlans?: CommandPlans,
    /** The commands that wake a host's idle session: the command line hands it the adapters'. */
    private readonly sessionWakers?: SessionWakers,
    /** The host's forms, for a client that shows them: the command line hands it the adapter's. */
    private readonly formUi?: FormUi,
    /** Whether tool_call's description names the tools it reaches, for a host whose planner instruction has no room for them. */
    private readonly namesInToolCall = false,
    /** What stands in for the session start hook, on a host that does not run tmb's hooks; absent when it does. */
    private readonly unrunHooks?: UnrunHooks,
    /** The program the project's wiring calls: the command line hands it the wiring's reader. */
    private readonly wiredProgram?: () => string | null,
  ) {
    if (host.trim() === "") throw new Error("the tool server needs a host id");
  }

  /** Opens the record on first use, and again after a failure, so a record set up later is found. */
  private openStore(): Store {
    if (this.store) return this.store;
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) {
      if (opened.error.failure === "missing") {
        const elsewhere = projectElsewhereLine(this.projectDir);
        if (elsewhere !== null) throw new Error(`There is no tmb record in ${this.projectDir}. ${elsewhere}`);
        throw new Error(`There is no tmb record in ${this.projectDir}: run \`${runningName()} init\` in the project first, then try again.`);
      }
      const message = `tmb cannot use the record: ${opened.error.message}`;
      throw opened.error.failure === "newer" ? new NewerRecordError(message) : new Error(message);
    }
    this.store = opened.store;
    return this.store;
  }

  /**
   * The session each call acts in: the row the host's session start opened, or one opened now with
   * the host's role when no hook has opened it yet (trustmybot/tmb#63). The id from the server's
   * environment wins; else the one the call's `meta` carries, so two calls naming two ids act in two
   * sessions. Null with neither.
   */
  private session(store: Store, meta: unknown): string | null {
    const hostSessionId = this.hostSessionId ?? this.metaSessionId(meta);
    if (hostSessionId === null) return null;
    let id = this.sessionIds.get(hostSessionId);
    if (id === undefined) {
      id = store.sessionOf(this.host, hostSessionId)?.id ?? store.openSession({ host: this.host, hostSessionId, role: hostRole(store, this.host), billing: billingOf(store, this.host) });
      this.sessionIds.set(hostSessionId, id);
    }
    // The server keeps the id it was started with, while a clear carries the session on under another.
    return store.sessions.newestOf(id);
  }

  /** The role of a call that names none: that of the run its session claimed, else the host's. */
  private sessionRole(store: Store, session: string | null): string {
    return (session === null ? null : store.claimedRun(session)?.role) ?? hostRole(store, this.host);
  }

  /** Whether `role` can call `tool` here: on a local model a shipped role's host is given a short list of tmb's tools, and the planner reaches the rest with tool_call. */
  private hasTool(role: string, tool: string): boolean {
    if (this.localSession !== undefined && role === PLANNER_ROLE) return true;
    const local = this.localSession !== undefined || this.localRoleStart !== undefined;
    return !local || (localRoleTools(role, resumeOf(this.host) !== null)?.includes(tool) ?? true);
  }

  /** The host session id the reader finds in a call's `meta`; null with no reader, or no id or a blank one. */
  private metaSessionId(meta: unknown): string | null {
    if (this.hostSessionOf === undefined || meta === undefined) return null;
    const id = this.hostSessionOf(meta)?.trim();
    return id === undefined || id === "" ? null : id;
  }

  /**
   * Answers one tools/call. A refusal of a known tool is an isError result the agent reads; a name no
   * tool has is a protocol error, JSON-RPC -32602, as MCP asks (modelcontextprotocol.io, Tools, Error Handling).
   * A former name of a tool or an input is read as the name now, before the permission check and all else.
   * With `client`, a tool may ask in a form: the answer is then a request for its input when the client calls again with it.
   */
  async call(named: string, args: Record<string, unknown> | undefined, meta: unknown, client: FormClient): Promise<CallToolResult | InputRequiredResult>;
  async call(named: string, args: Record<string, unknown> | undefined, meta?: unknown): Promise<CallToolResult>;
  async call(named: string, args: Record<string, unknown> | undefined, meta?: unknown, client?: FormClient): Promise<CallToolResult | InputRequiredResult> {
    if (named === TOOL_CALL && this.localSession !== undefined) return this.callByName(args, meta, client);
    if (named === SESSION_START_TOOL && this.unrunHooks !== undefined) return this.startSession(this.unrunHooks, args, meta);
    const name = currentToolName(named);
    if (!isToolName(name)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${name}`);
    const { role, ...given } = args ?? {};
    if (role !== undefined && (typeof role !== "string" || !isRoleName(role) || role === HUMAN_ROLE)) {
      return textResult(`role must be ${ROLES.join(", ")} or a role the project created, got ${JSON.stringify(role)}`, true);
    }
    const forms = client === undefined ? undefined : new FormRounds(name, this.formUi, client, this);
    if (client?.repeated !== undefined) return this.repeated(name, given, forms!.repeat(client.repeated));
    const settled = RECORD_READ_TOOLS.includes(name) ? await this.recordRead() : true;
    let ran = false;
    try {
      const input = currentInput(name, given);
      const store = this.openStore();
      const session = this.session(store, meta);
      const agent: Actor = { kind: "agent", role: (role as string | undefined) ?? this.sessionRole(store, session), host: this.host };
      const actor: Actor = session === null ? agent : { ...agent, session };
      const storesSettings = SETTINGS_TOOLS.includes(name);
      const modelsBefore = storesSettings ? roleSettings(store) : null;
      const foldersBefore = storesSettings ? sharedFolders(store) : null;
      ran = true;
      const result = await runTool(name, store, actor, input, {
        remoteLists: this.remoteLists,
        localModels: this.localModels,
        projectDir: this.projectDir,
        unattended: this.unattended,
        feedback: this.feedback,
        remoteIssues: this.remoteIssues,
        readRemoteIssue: this.readRemoteIssue,
        questionUi: this.questionUi,
        askInForms: forms === undefined || !client!.shows || this.formUi === undefined || this.unattended ? undefined : (asking) => forms.ask(asking),
        shownQuestions: this.shownQuestions,
        commandPlans: this.commandPlans,
        modelAdvice: this.modelAdvice,
        host: this.host,
        hostFamily: this.hostFamily,
        skillEvaluator: this.skillEvaluator,
        hostOwnFiles: this.hostOwnFiles,
        hostCheckVariables: this.hostCheckVariables,
        spawnName: this.spawnName,
        tmbCommand: this.tmbCommand,
        wiredProgram: this.wiredProgram,
        localSession: this.localSession,
        localRoleStart: this.localRoleStart,
        activity: this.activity,
        connections: this.connections,
        sessionNames: this.sessionNames,
        sessionWakers: this.sessionWakers,
        onPostQueued: () => void this.recordRead(),
      });
      if (foldersBefore !== null && foldersBefore !== sharedFolders(store)) {
        try {
          this.onSharedFolders?.(this.projectDir, sharedFoldersOf(readSettings(store), null));
        } catch {
          // The setting is recorded either way; tmb doctor's host-files check names a host file left behind.
        }
      }
      let notes: string[] = [];
      if (name === "settings_set" && (result as { changed: string[] }).changed.includes("tmb_files")) {
        try {
          notes = this.onTmbFiles?.(this.projectDir) ?? [];
        } catch {
          // The setting is recorded either way; the next init or session start puts the files in git's view.
        }
      }
      // A grant or revoke that changed nothing leaves the agent files as they are.
      const rolesChanged = ROLE_TOOLS.includes(name) && (name !== "team_role_permission_set" || (result as RoleChangeResult).changed);
      if (rolesChanged || (modelsBefore !== null && modelsBefore !== roleSettings(store))) {
        let unwritten: string[];
        let detail: string | null = null;
        try {
          unwritten = this.onRoles?.(this.projectDir, store) ?? [];
        } catch (error) {
          detail = describe(error);
          unwritten = [`the change is recorded, but the agent files were not rewritten: ${detail}`];
        }
        if (unwritten.length > 0) {
          // The role is recorded either way; its agent row turns broken, which the next session start
          // names, and tmb doctor's host-files check names an agent file left behind.
          const written = AGENT_FILE_TOOLS[name]?.(input);
          const agent = written === undefined ? null : store.findExtension("agent", written, null);
          if (agent !== null && agent.state !== "removed") store.markExtensionBroken(agent.id, detail ?? unwritten.join(" "), actor);
          notes = [...notes, ...unwritten];
        }
      }
      // The cap holds the whole call's text, the sync note included; isError answers are never cut.
      const syncNote = !settled;
      const cap = syncNote ? TOOL_ANSWER_CAP - SYNC_RUNNING_NOTE.length : TOOL_ANSWER_CAP;
      const answer = textResult(capAnswer(JSON.stringify(notes.length === 0 ? result : { ...(result as object), notes }), inputFieldsOf(name), cap, input, (tool) => this.hasTool(agent.role, tool)));
      if (syncNote) answer.content.push({ type: "text", text: SYNC_RUNNING_NOTE });
      return answer;
    } catch (error) {
      if (error instanceof FormNeeded) return inputOf(error);
      if (error instanceof NewerRecordError) return newerRecordRefusal(name, error, ran);
      return textResult(error instanceof HandlerError ? error.message : describe(error), true);
    }
  }

  /** Answers session_start: the session start hook's text, for the main session alone. It opens no session itself, as the hook's event does. */
  private async startSession({ remedy, startText, isSubagentCall }: UnrunHooks, args: Record<string, unknown> | undefined, meta: unknown): Promise<CallToolResult> {
    const { role, ...given } = args ?? {};
    try {
      checkSessionStartInput(given);
      const store = this.openStore();
      const hostSessionId = this.hostSessionId ?? this.metaSessionId(meta);
      const held = hostSessionId === null ? null : store.sessionOf(this.host, hostSessionId);
      // The caller calls to learn its role, so a word that names no subagent's role says nothing of who it is.
      const isAnotherRole = role !== hostRole(store, this.host) && [...SUBAGENT_ROLES, ...store.listRoles()].some(({ name }) => name === role);
      if (isAnotherRole || isSubagentCall(meta) || (held !== null && store.claimedRun(store.sessions.newestOf(held.id)) !== null)) return textResult(NOT_THE_MAIN_SESSION, true);
      return textResult(sessionStartAnswer(hostNameOf(this.host), remedy, await startText(meta)));
    } catch (error) {
      return error instanceof NewerRecordError ? newerRecordRefusal(SESSION_START_TOOL, error, false) : textResult(describe(error), true);
    }
  }

  /** Answers tool_call: a tool's definition, or the answer of `call` for the tool it names, in the role either input gives. */
  private async callByName(args: Record<string, unknown> | undefined, meta: unknown, client: FormClient | undefined): Promise<CallToolResult | InputRequiredResult> {
    const { role, ...given } = args ?? {};
    let request: ToolCallRequest;
    try {
      request = readToolCall(given, this.tools());
    } catch (error) {
      return textResult(describe(error), true);
    }
    if ("definition" in request) {
      const { name, description, inputSchema } = request.definition;
      return textResult(JSON.stringify({ name, description, inputSchema }));
    }
    const input = role === undefined ? request.input : { role, ...request.input };
    return client === undefined ? this.call(request.name, input, meta) : this.call(request.name, input, meta, client);
  }

  /** The answer of a call that repeats one which asked in a form; the tool ran in that one. */
  private async repeated(name: string, input: Record<string, unknown>, completed: Promise<unknown>): Promise<CallToolResult | InputRequiredResult> {
    try {
      return textResult(capAnswer(JSON.stringify(await completed), inputFieldsOf(name), TOOL_ANSWER_CAP, input));
    } catch (error) {
      return error instanceof FormNeeded ? inputOf(error) : textResult(describe(error), true);
    }
  }

  /** Where tools/list reads which code-graph tools the project's graph lists: its default repo's graph, or the project's own folder with no record. */
  listing(): CodeGraphListing {
    return codeGraphListingOf(this.storeIfAny(), this.projectDir);
  }

  /** The instructions the server sends this session; none when its host runs tmb's hooks. */
  instructions(): string | undefined {
    if (this.unrunHooks === undefined) return SERVER_INSTRUCTIONS;
    const store = this.storeIfAny();
    return unrunHooksInstructions(hostNameOf(this.host), store === null ? undefined : hostRole(store, this.host));
  }

  /** The tools tools/list gives this session: tool_call is one in a planner's session on a local model alone, session_start where the host does not run tmb's hooks, and a tool that needs forms where the host has them. */
  tools(): Tool[] {
    const listed = [...listTools(this.listing()).filter(({ name }) => this.formUi !== undefined || !needsForms(name)), ...(this.unrunHooks === undefined ? [] : [sessionStartDefinition()])];
    if (this.localSession === undefined) return listed;
    const names = this.namesInToolCall ? namesByToolCall(listed.map((tool) => tool.name), this.storeIfAny()) : [];
    return [...listed, toolCallDefinition(ROLE_FIELD, names)];
  }

  private storeIfAny(): Store | null {
    try {
      return this.openStore();
    } catch {
      return null;
    }
  }

  /** Tells the listener the record is read; never throws. False while its poll still runs after the wait. */
  async recordRead(): Promise<boolean> {
    try {
      return await briefly(this.onRecordRead?.(this.projectDir));
    } catch {
      // The record answers as it is.
      return true;
    }
  }

  close(): void {
    this.store?.close();
    this.store = null;
  }
}

/** A server that names the code-graph it loaded, if any, as it answers the host's opening. */
class EngineServer extends Server {
  constructor(serverInfo: ConstructorParameters<typeof Server>[0], options: ConstructorParameters<typeof Server>[1], private readonly codeGraph: string | null) {
    super(serverInfo, options);
  }

  // The SDK sets both handlers itself, one of them again for each connection.
  protected override _wrapHandler(...[method, handler]: Parameters<Server["_wrapHandler"]>): ReturnType<Server["_wrapHandler"]> {
    const wrapped = super._wrapHandler(method, handler);
    if (method !== "initialize" && method !== "server/discover") return wrapped;
    return async (request, context) => {
      const result = await wrapped(request, context);
      return this.codeGraph === null ? result : { ...result, _meta: { ...result._meta, [CODE_GRAPH_KEY]: this.codeGraph } };
    };
  }
}

/** The name of a form among a call's requests for input; a call asks for one at a time. */
const FORM_KEY = "questions";
/** The longest timer there is, about 24 days: a user may leave a form open while they are away. */
const FORM_WAIT_MS = 2 ** 31 - 1;

function inputOf({ form, state }: FormNeeded): InputRequiredResult {
  return inputRequired({ inputRequests: { [FORM_KEY]: inputRequired.elicit(form) }, requestState: state });
}

/** Whether a client shows forms; one that names no mode of elicitation means forms, as MCP says. */
function showsForms(capabilities: ClientCapabilities | undefined): boolean {
  const elicitation = capabilities?.elicitation;
  return elicitation !== undefined && (elicitation.form !== undefined || elicitation.url === undefined);
}

/** What the client of one tools/call can do with a form, by the protocol of the call. */
function formClientOf(server: Server, { mcpReq }: ServerContext): FormClient {
  const envelope = mcpReq.envelope as Record<string, unknown> | undefined;
  if (envelope?.[PROTOCOL_VERSION_META_KEY] === undefined) {
    // Not the SDK's own answer to an input request here: it turns a form that failed into the tool's error, and the questions would be lost.
    const ask: FormClient["ask"] = (form) => server.elicitInput({ mode: "form", ...form }, { relatedRequestId: mcpReq.id, signal: mcpReq.signal, timeout: FORM_WAIT_MS });
    return { shows: showsForms(server.getClientCapabilities()), ask };
  }
  const shows = showsForms(envelope[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined);
  const state = mcpReq.requestState();
  if (typeof state !== "string") return { shows };
  const response = inputResponse(mcpReq.inputResponses, FORM_KEY);
  return { shows, repeated: { state, result: response.kind === "elicit" ? response : null } };
}

/** An MCP server answering tools/list and tools/call from `session`, with the code-graph version `codeGraph`. */
export function toolServer(session: ToolSession, version: string, codeGraph: string | null = null): Server {
  // The low-level Server, not McpServer: each tool keeps its own JSON Schema and its own refusals,
  // which McpServer would validate first.
  const instructions = session.instructions();
  const server = new EngineServer({ name: SERVER_NAME, version }, {
    capabilities: { tools: {} },
    ...(instructions === undefined ? {} : { instructions }),
  }, codeGraph);
  server.setRequestHandler("tools/list", async () => ({ tools: session.tools() }));
  server.setRequestHandler("tools/call", async (request, context) => {
    const result = await session.call(request.params.name, request.params.arguments, request.params._meta, formClientOf(server, context));
    return isInputRequiredResult(result) ? result : server.projectCallToolResult(result, undefined);
  });
  return server;
}

/** An MCP server for a folder with no tmb project: it lists no tool and sends no instructions. */
function emptyToolServer(version: string): Server {
  const server = new Server({ name: SERVER_NAME, version }, { capabilities: { tools: {} } });
  server.setRequestHandler("tools/list", async () => ({ tools: [] }));
  server.setRequestHandler("tools/call", async (request) => {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown tool: ${request.params.name}`);
  });
  return server;
}

/** Serves what `makeServer` builds on stdin and stdout; resolves once the client is gone. `makeServer` may be called more than once for a connection, while the protocol revision settles. */
function serveUntilClosed(makeServer: () => Server): Promise<void> {
  const { stdin, stdout } = process;
  const handle = serveStdio(makeServer);
  return new Promise<void>((resolve) => {
    const gone = () =>
      void handle.close().finally(() => {
        // A paused stdin at its end keeps the process alive, on a full core.
        stdin.destroy();
        resolve();
      });
    stdin.once("end", gone);
    stdin.once("close", gone);
    // A client that died before its first answer shows here first: the transport then stops reading
    // stdin, whose end is never told.
    stdout.once("error", gone);
  });
}

/** Serves an empty tool list on stdin and stdout until stdin closes; opens no record and writes nothing. */
export function serveNoTools(version: string): Promise<void> {
  return serveUntilClosed(() => emptyToolServer(version));
}

/** Serves the tools on stdin and stdout until stdin closes. */
export async function serveTools(options: {
  projectDir: string;
  host: string;
  version: string;
  /** The version of the code-graph this process loaded; none when not given. */
  codeGraph?: string | null;
  unattended?: boolean;
  feedback?: FeedbackEnv;
  onSharedFolders?: SharedFoldersListener;
  onRoles?: RolesListener;
  onRecordRead?: RecordReadListener;
  remoteIssues?: RemoteIssueWriter;
  remoteLists?: RemoteListsReader;
  localModels?: LocalModelsFinder;
  /** The plans of the commands that ask, for the planner's command_ tools; without them those tools refuse. */
  commandPlans?: CommandPlans;
  readRemoteIssue?: RemoteIssueReader;
  questionUi?: QuestionUi;
  /** The host's forms, which the tool server asks in where the connected client shows them; none when not given. */
  formUi?: FormUi;
  modelAdvice?: ModelAdvice;
  skillEvaluator?: SkillEvaluator;
  /** The files tmb's wiring wrote for the host, from the project folder; none when not given. */
  hostOwnFiles?: (projectDir: string) => string[];
  /** The host's own id for the session this server serves, which its adapter reads; none when not given. */
  hostSessionId?: string | null;
  /** Reads the host's own session id from a tool call's `_meta`, which its adapter does; none when not given. The environment's id wins. */
  hostSessionOf?: (meta: unknown) => string | null;
  /** The host's environment variables a check must not inherit, which its adapter names; none when not given. */
  hostCheckVariables?: readonly string[];
  /** The host's `task_name` for a start of a worker or reviewer, which its adapter encodes; none when not given. */
  spawnName?: SpawnNamer;
  /** The command that runs this tmb, for a start of a role on another host; its name alone when not given. */
  tmbCommand?: readonly string[];
  /** The local server, model and optional effort of a local planner session, when the server runs in one. */
  localSession?: LocalSession;
  /** The start id and model of a local role start, when the server runs in one. */
  localRoleStart?: LocalRoleStart;
  /** The family of the host's own models, such as Claude, which its adapter names; none when not given. */
  hostFamily?: string;
  /** When a host's agent last did something, which the adapters read; no host can tell when not given. */
  activity?: ActivityProbe;
  /** The sessions whose tool servers run; recent activity alone tells which are open when not given. */
  connections?: ProjectConnections;
  /** The names a host's sessions show, which the adapters read; none when not given. */
  sessionNames?: SessionNames;
  /** The commands that wake a host's idle session, which the adapters give; none when not given. */
  sessionWakers?: SessionWakers;
  /** Puts tmb's files in git's view as tmb_files says, for every host set up; none when not given. */
  onTmbFiles?: TmbFilesListener;
  /** Whether a local planner's tool_call names the tools it reaches in its description, as its host's instruction has no room for them. */
  namesInToolCall?: boolean;
  /** What stands in for the session start hook where the host does not run tmb's hooks, which its adapter tells; none when not given. */
  unrunHooks?: UnrunHooks;
  /** The program the project's wiring calls, by name, which the adapters' files tell; the running one when not given. */
  wiredProgram?: () => string | null;
}): Promise<void> {
  const session = new ToolSession(
    options.projectDir,
    options.host,
    options.unattended === true,
    options.feedback,
    options.onSharedFolders,
    options.onRoles,
    options.onRecordRead,
    options.remoteIssues,
    options.questionUi,
    options.modelAdvice,
    options.skillEvaluator,
    options.hostSessionId ?? null,
    options.hostOwnFiles,
    options.hostCheckVariables,
    options.hostSessionOf,
    options.spawnName,
    options.activity,
    options.onTmbFiles,
    options.remoteLists,
    options.readRemoteIssue,
    options.tmbCommand,
    options.localSession,
    options.hostFamily,
    options.localRoleStart,
    options.localModels,
    options.connections,
    options.sessionNames,
    options.commandPlans,
    options.sessionWakers,
    options.formUi,
    options.namesInToolCall,
    options.unrunHooks,
    options.wiredProgram,
  );
  // Every server built for the connection answers from the one session.
  const closed = serveUntilClosed(() => toolServer(session, options.version, options.codeGraph));
  // The session starts: a poll of the remote begins in the background and holds up nothing.
  void session.recordRead();
  await closed;
  session.close();
}
