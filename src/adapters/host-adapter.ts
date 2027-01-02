// What the command line asks of a host, whichever it is. An adapter implements this and keeps its
// host's files, formats and numbers to itself: nothing outside src/adapters names them.
import type { ActivityProbe, ActivityTarget, BotobAtStart, FeedbackEnv, GitTarget, HostCommand, HostResume, HostRunReading, LocalSession, ModelAdvice, ModelUsage, ProjectConnections, ProjectSkillHost, QuestionUi, RequestReading, RoleRun, RoleStart, SessionReading, SkillEvaluator, SpawnNamer, SubagentRole, TeamFilesHost, TextUnit, TmbEventType, RoleModelPair } from "../engine/index.ts";

/** Whether the host is installed on this machine, and its version when it says. */
export type HostDetection = { readonly installed: boolean; readonly version?: string };

/** A file of tmb's the Human edited since tmb wrote it: its path from the project folder, and whether this version still ships it. */
export type HostFileConflict = { readonly file: string; readonly shipped: boolean; readonly host?: string };

/** One thing left from setting tmb up, which the planner settles with the user: what is wrong, and what fixes it, a sentence each. `host` is the id of the host a problem of init is about; none for one of the whole project. */
export type Leftover = { readonly problem: string; readonly fix: string; readonly host?: string };

/** One way to start the host in the project: its steps until the planner can read its prompt, with each command to run in backticks. `name` tells it from the host's other ways; null when it is the only one. */
export type StartWay = {
  readonly name: string | null;
  readonly steps: readonly string[];
  /** The first step stands out, as nothing works before it. */
  readonly highlightFirst?: boolean;
  /** Where the first message may be sent, when not only where the steps end, in words that follow "Send it, ". */
  readonly greetWhere?: string;
};

/** Hooks of tmb's that the host does not run as the user has not trusted them, or the one for group posts as the user turned it off: the host's events they are wired at, each once, whether the one for group posts is among them, and what the user does, in words that follow "fix: ". */
export type SkippedHooks = { readonly why: "untrusted" | "turned_off"; readonly events: readonly string[]; readonly groupPosts: boolean; readonly fix: string };

/** How to start the host in the project as it stands now, and the log's line on what the host answered when asked. */
export type HostStart = { readonly ways: readonly StartWay[]; readonly said: string };

/** What the host can do, so the engine can fall back or refuse where it cannot. */
export type HostLimits = {
  /** The host asks before a tool call and obeys a deny. */
  readonly canDenyToolCall: boolean;
  /** The host runs each subagent role on the model its role file names. */
  readonly modelPerRole: boolean;
  /**
   * The host says which agent makes each tool call. When it does not, a subagent's call is
   * judged under the role the host was set up with, so a worker's write cannot be told from
   * the planner's; git's pre-push hook still judges every push.
   */
  readonly namesAgentOnToolCall: boolean;
  /** The tmb events the host raises. */
  readonly events: readonly TmbEventType[];
};

/** The host's cap on one text a hook gives a session, the budget tmb fits each session-start text to, below the cap, and the unit both count. */
export type SessionTextLimit = { readonly cap: number; readonly budget: number; readonly unit: TextUnit };

/**
 * A hook's answer for a host that reads more than stdout: the text for stdout and for stderr, each
 * empty when there is nothing to say, and the code the hook exits with.
 */
export type HookReply = { readonly stdout: string; readonly stderr: string; readonly exitCode: number };

/**
 * Reads what a host's run of one prompt writes on stdout, line by line, into what the record keeps of
 * the run (trustmybot/tmb#802). An event or a field it does not know is kept in the report and never an
 * error, and a stream that ends early gives what it held.
 */
export type HostRunReader = {
  /** Takes one line; false when it is no event of the host's. */
  read(line: string): boolean;
  /** Where the host says its API key came from, in its own word; null when it names no source, undefined until it says. Absent for a host tmb gives no key. */
  apiKeySource?(): string | null | undefined;
  /** The host's own id for the run's session, null until its output names it. Absent for a host whose spending tmb does not watch. */
  hostSessionId?(): string | null;
  /** The run's reading, with the `requests` its `usage` is the sum of where the output gives each and not totals alone. */
  end(): HostRunReading & Pick<RequestReading, "requests">;
};

/**
 * One request of a paid run: `id` is the one the record holds it by, and `providerRequestId` the one its provider reports it by, null when
 * the host's file names none. `isEnded` is whether that file shows that its answer is no longer being written.
 */
export type SessionRequest = { readonly id: string; readonly providerRequestId: string | null; readonly isEnded: boolean };

/**
 * What a paid run's own session shows so far: the host's id of the provider that serves it, null when it names none that tells who is
 * paid, the run's use, and its requests, left out when there are none.
 */
export type PaidUse = { readonly provider: string | null; readonly cost: ModelUsage[] | null; readonly requests?: readonly SessionRequest[] };

/** What one look at a paid run's session gives: its use, that nothing changed since the last look, or null when it cannot be read. */
export type SessionLook = PaidUse | "unchanged" | null;

/** Watches the session `hostSessionId`, counting its use from `since` on when it is given: each call looks at it once. Never throws. */
export type SessionWatch = (hostSessionId: string, since?: string) => () => SessionLook;

/** How tmb keeps the limit of a paid run on a host that has none for money, and learns who pays there: from the host's file of the session, while the run goes on. */
export type SpendingWatch = {
  /** The provider the record names for such a run, at whose list prices its use is counted. */
  readonly provider: string;
  /** That provider's name, for a message. */
  readonly vendor: string;
  readonly watch: SessionWatch;
};

/**
 * How a host is started on the user's own API key. A host either names its sign-in and limits what a run spends itself
 * (`source`), or does neither, and `tmb role start` does both (`spending`, with the command's `paidProvider`).
 * On OpenRouter, `tmb role start` keeps the limit on every host, by the real cost of the `requests` the host's files name.
 */
export type ApiKeyRule = {
  /** The variable tmb reads the user's key from. */
  readonly variable: string;
  /** The variable the host reads it from, which the started process alone is given. */
  readonly hostVariable: string;
  /** The variable the vendor's own programs read a key from, which tmb never uses by itself. */
  readonly vendorVariable: string;
  /** What the host names as the source of its key when it uses that one. */
  readonly source?: string;
  readonly spending?: SpendingWatch;
  /** Watches the requests of a run whose limit counts their real cost. */
  readonly requests?: SessionWatch;
  /** Who takes the key, as a message names it; left out, the host does. */
  readonly vendor?: string;
  /** Whether the host's `error` says that the vendor refused the key. Absent when the host's own words are clear. */
  readonly refusesKey?: (error: string) => boolean;
};

/** What whoever started this tmb said about the run, as the command line read it. */
export type HookRun = {
  /** The role tmb started this host for, from the environment; absent in a session a person or a planner opened. */
  start?: RoleStart;
  /** The local server, model and optional effort of a local planner session, from the environment; absent otherwise. */
  localSession?: LocalSession;
  /** No one can answer in the run. */
  unattended: boolean;
  /** The feedback program's environment, so a first session can tell the Human about it once. */
  feedback?: FeedbackEnv;
  /**
   * At a session start: brings the project's host files to the running tmb when another version of
   * it wired them, and returns the one line the session start says, or null. Never throws.
   */
  refresh?: (projectDir: string) => string | null;
  /**
   * At a planner's session start: the one line on what \`tmb doctor\` would find, or null when it
   * finds nothing (trustmybot/tmb#160). `startingSession` is the record's id of the session the
   * start opened, which it does not count as unfinished work. Never throws.
   */
  doctor?: (projectDir: string, startingSession: string | null) => string | null;
  /** At a planner's session start: what is wrong with BoToB on this device, or that it does not run on this system; null for nothing. Never throws. */
  botob?: () => BotobAtStart | null;
  /** At a session start and a prompt: when an agent of any host last did something, for judging the runs that may have stalled and the sessions that are open. */
  activity?: ActivityProbe;
  /** At a session start and a prompt: the project's running tool servers, for judging the sessions that are open. */
  connections?: ProjectConnections;
  /** At a main agent's prompt: the line that has the planner tell the Human about a newer tmb build, or null. The engine asks for it only for the planner's session, since it is said once. Never throws. */
  updateNotice?: () => string | null;
};

/** The chat a BoToB hook runs in, from its process alone: the hook's input stays unread, as BoToB reads the host's event from it. */
export type BotobChat = { hostSessionId: string; projectDir: string; env: NodeJS.ProcessEnv; parentPid: number };

/** Registration by hooks of their own, in which BoToB's shared program takes the place of tmb's process, so the host stays its parent. */
export type DirectBotobEnrollment = {
  /** The `tmb hook` names: at a session start, and at a prompt. */
  readonly hooks: { readonly start: string; readonly prompt: string };
  /** What the shared program must be able to do to register this host's chats, besides all that tmb needs of it anyway. */
  readonly capability: string;
  /** The host as BoToB names it. */
  readonly hostApp: string;
  /** The folder the running host was opened in, from the hook's environment, wherever its agent works by now; null when the host does not name it. */
  openedFolder(env: NodeJS.ProcessEnv): string | null;
  /** Whether the host started this hook for a main chat the user opened and answers; false for whatever `timeoutMs` leaves unproven. Never throws. */
  isUserChat(chat: BotobChat, timeoutMs: number): boolean;
};

/** The unread posts of a chat's BoToB groups, by a prompt hook of their own, in which BoToB's shared program writes the host's hook answer. It takes the place of tmb's process on a host with `botobEnrollment`; on another, tmb's native helper does and starts it. */
export type BotobGroupPosts = {
  /** The `tmb hook` name. */
  readonly hook: string;
  /** The most UTF-8 bytes of posts one answer may hold, so that the host gives the model all of it. */
  readonly maxBytes: number;
  /** The same hook gives the chat the text of its waiting BoToB messages too. Absent on a host whose chats get that from BoToB itself. */
  readonly givesMessages?: true;
};

export type BotobHookEvidence = { event: "SessionStart" | "UserPromptSubmit"; hostSessionId: string; cwd: string; rollout: string };

/**
 * "Ask the Human": the host's own question UI. It lays a whole questionnaire out as the UI takes
 * it, reads the UI's answers back, and tells whether this tmb runs inside one of the host's sessions.
 */
export type AskHuman = QuestionUi & {
  /** Whether the environment is that of a command one of the host's sessions runs. */
  inSession(env: NodeJS.ProcessEnv): boolean;
};

/**
 * How the syncer's session listener lives with the host's sessions (ADAPTERS.md "The session
 * listener follows the host's session"): each list holds `tmb hook` names of this host. The engine
 * and the command line keep no hook list and no lease of their own.
 */
export type SessionListenerHooks = {
  /** The hooks that start the listener, when none is running in the project yet. */
  readonly start: readonly string[];
  /** The hooks that renew its lease, and restart one that has gone, when they come from a session the record holds as open. */
  readonly renew: readonly string[];
  /** The hooks that stop it, once no other session of the project is open in the record. */
  readonly stop: readonly string[];
  /** How long a start or a renew holds the listener's lease, in milliseconds. */
  readonly leaseMs: number;
};

/**
 * What a host's wiring writes into the project. `machine` files, the config and hooks files tmb
 * made, hold paths of one machine and stay out of git whatever `tmb_files` says. `files`, the agent
 * and skill files, stay out of git while it is private and show to git while it is shared.
 */
export type HostGitTargets = { machine: readonly GitTarget[]; files: readonly GitTarget[] };

/**
 * Wiring of tmb's in the user's own files of a host, shared by every project: the tmb command it runs,
 * as `wiredCommand` gives it, and each file with what of it is tmb's.
 */
export type MachineWiring = { readonly command: readonly string[]; readonly files: readonly { readonly file: string; readonly part: string }[] };

/** What every host adapter gives the command line. */
export interface HostAdapter {
  /** The host's id: what `--host` takes and what the record stores as the project's host. */
  readonly id: string;
  /** The host's display name. */
  readonly name: string;
  /** The program the Human runs to start the host in a project, such as `claude`. */
  readonly command: string;
  readonly limits: HostLimits;
  /** The host raises no event before a turn, so a planner's session is told its news at its start and never at a turn; absent when each turn tells it. */
  readonly newsAtStartOnly?: true;
  /** How long a session-start text may be; absent when the host states no cap. */
  readonly sessionText?: SessionTextLimit;
  /**
   * The paths, relative to a folder, the host writes into each folder it let a command write to;
   * a folder holding only these is what is left of a removed worktree (trustmybot/tmb#575). Absent
   * when the host leaves none.
   */
  readonly writeMarkers?: readonly string[];
  /** Looks for the host's program; `searchPath` replaces PATH for the lookup. Never throws. */
  detect(searchPath?: string): HostDetection;
  /**
   * Wires the host to tmb in the project; returns what changed, one line each. `tmbCommand`
   * runs this tmb: its executable, then its entry file when it runs from source. `roles` are
   * the subagent roles to write: unless given, the ones tmb ships and the ones the project's record holds.
   */
  setup(projectDir: string, tmbCommand: readonly string[], roles?: readonly SubagentRole[]): string[];
  /**
   * Brings the project's wiring to this tmb where it already is, as the automatic refresh does: it moves
   * none of it, wires no project that is not wired, and leaves an entry projects share to the program it names. Absent when the refresh may do all that setup does.
   */
  refresh?(projectDir: string, tmbCommand: readonly string[]): string[];
  /** Whether the wiring of a project set up for this host is missing or not where setup puts it, so a plain init sets it up again. Never throws. */
  needsSetup?(projectDir: string): boolean;
  /**
   * Writes the project's subagent roles into the host's agent files and removes tmb's file of a
   * role no longer listed, as setup does; returns what changed, one line each.
   */
  writeRoles?(projectDir: string, roles: readonly SubagentRole[]): string[];
  /**
   * What of this host's wiring git is asked to leave out, which `tmb_files` decides between hidden
   * and shown; absent when the host writes no file into the project. Reads only.
   */
  gitTargets?(projectDir: string): HostGitTargets;
  /**
   * The files of tmb's the Human edited since tmb wrote them, which `setup` keeps as theirs, for the
   * caller's conflict log; none when there are none. Absent when the host writes no file it keeps. Reads only.
   */
  conflicts?(projectDir: string): HostFileConflict[];
  /**
   * Whether `file`, a path as `conflicts` gives it, is where this host keeps an agent or skill file of tmb's,
   * also when it is missing or this version no longer ships it. Absent when `conflicts` is. Reads only.
   */
  managesFile?(projectDir: string, file: string): boolean;
  /** The host's question UI; absent when it has none, and a questionnaire then goes out as tmb words it. */
  readonly askHuman?: AskHuman;
  /** The user's configured default hosted model and effort, as the host's settings write them. */
  defaultRoleModel?(): RoleModelPair | undefined;

  /**
   * "Recommend models": the host's model-and-effort pairs for each role, the recommended one first,
   * used by init when the user's default is unavailable, and how one start names another.
   * Absent when the host runs no role on a model of its own.
   */
  readonly recommendModels?: ModelAdvice;
  /**
   * "Evaluate a skill": starts a run of a skill folder's cases with the skill and without it, and
   * reads where a run stands. Absent when the host has none, and the skill_eval tools then refuse.
   */
  readonly evaluateSkill?: SkillEvaluator;
  /**
   * "Project skills": where the host reads a project skill's file from, and whether a file carries
   * tmb's mark, for `tmb skill install` and `tmb skill remove`. Absent when the host reads no project skills.
   */
  readonly projectSkills?: ProjectSkillHost;
  /**
   * "Team files": the skill folders and agent files in the folders the host reads them from, and
   * whether tmb wrote each agent file, for checking the record's extensions against the disk. Reads
   * only. Absent when the host keeps neither.
   */
  readonly teamFiles?: TeamFilesHost;
  /** The environment variable the host names its session in, for the servers and commands it starts; a host tmb starts from there is not given it. */
  readonly sessionIdVariable?: string;
  /** The environment variable the host names its conversation in, which whatever starts inside it inherits; a host tmb starts from there is not given it. */
  readonly conversationIdVariable?: string;
  /**
   * The host's own id for the session that started the tool server, or a command such as `tmb role start`, from that
   * process's environment `env`; null when the host set none. Absent when the host passes no session id to its servers.
   */
  toolServerSessionId?(env: Readonly<Record<string, string | undefined>>): string | null;
  /**
   * The host's own id for the session that made one tool call, from that tools/call's
   * `params._meta`; null when the call carries none. The tool server asks it only when
   * `toolServerSessionId` found none. Absent when the host passes no session id in its calls.
   */
  toolCallSessionId?(meta: unknown): string | null;
  /**
   * What the user does so that the host runs tmb's hooks, in words that follow "To fix it: ", when it does not run tmb's session start
   * hook in the project; null when it does, or when that cannot be told. The tool server asks it once, before it serves.
   * Never throws. Absent when the host never skips a hook unsaid. With it comes the method below.
   */
  hooksNotRun?(projectDir: string): Promise<string | null>;
  /**
   * What keeps tmb's wired hooks in the project from running, one entry for each cause: those the user has not trusted as they are now, and the
   * hook of the group posts when it is trusted and turned off. None when nothing does, when the host is not wired here or not on this
   * machine, or when it does not say in time. It asks the host itself, so it takes a few seconds at most, or about one
   * with `atStart`, for the start of a chat that waits for it. Never throws. Absent when the
   * host needs no such trust.
   */
  skippedHooks?(projectDir: string, atStart?: boolean): Promise<SkippedHooks[]>;
  /**
   * The line of `wiringGaps`'s kind that names the hooks file acting in the project when it lacks the hook for group posts, as one an earlier
   * tmb wrote; null when the hook is there, the host is not wired here or the file cannot be read. Reads only. Never throws. Absent when
   * `wiringGaps` tells of every such file.
   */
  groupPostsGap?(projectDir: string): string | null;
  /** The stdin the host's session start hook would have had for the session of the tool call whose `params._meta` is `meta`, in `folder`. */
  sessionStartInput?(meta: unknown, folder: string): string;
  /**
   * Whether `meta`, a tool call's `params._meta`, shows that a subagent made the call, as its session id may be the main
   * session's. Only certain evidence counts: false when `meta` does not tell. The tool server asks it of the calls that are
   * the main session's alone. Absent when the host's calls never tell.
   */
  isSubagentCall?(meta: unknown): boolean;
  /**
   * The host's environment variables a project's check must not inherit from tmb, such as one that
   * names the real project, so a check that starts tmb acts on its own worktree. Absent when there are none.
   */
  readonly checkHiddenVariables?: readonly string[];
  /** How this host runs on the user's own API key (`billing` of a role's start). Absent when tmb starts none of its roles on one yet. */
  readonly apiKey?: ApiKeyRule;
  /** How this host runs on the user's own OpenRouter key (`provider` of a role's start). Absent when tmb starts none of its roles there. */
  readonly openRouter?: ApiKeyRule & Required<Pick<ApiKeyRule, "requests">>;
  /** The family of the host's own models, such as Claude: what an agent's entry in the record names when its model is not known. Absent when the host names none. */
  readonly modelFamily?: string;
  /** The vendor whose subscription the host signs in with, by its name in the price list, such as `openai`: who served a subscription run that names no provider. Absent when the host has none of its own. */
  readonly subscriptionVendor?: string;
  /**
   * The `task_name` a start of a worker or reviewer on the record `id` carries, for a host that
   * encrypts the start's message before tmb's hook reads it and so identifies the start by its name
   * alone. Absent when the host passes the message plain.
   */
  readonly spawnName?: SpawnNamer;
  /**
   * "Start a role from another host": this host's own run of one prompt as `role`, on the
   * role's model and effort here, telling its run in the host's machine-readable output, with `prompt`
   * opening with the start line. tmb runs it in `folder`, the folder of the role's work, for the project in
   * `projectDir`, the folder tmb resolved for the start; a caller that resolved none leaves it out.
   */
  roleCommand(role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand;
  /**
   * "Start an interactive local planner": this host's own interactive session as `role` on a local
   * server, with optional opening `prompt` (empty when none was given), in `folder` for the project
   * in `projectDir`. Absent when the host does not support starting an interactive local planner yet.
   */
  interactiveCommand?(role: RoleRun, prompt: string, folder: string, projectDir?: string): HostCommand;
  /** True when the instruction this host gives a local planner has no room for the names tool_call reaches, so the tool's description holds them. */
  readonly namesInToolCall?: boolean;
  /**
   * "Continue a role": how this host goes on with a session of `roleCommand` that ended to wait for an answer. Absent when
   * the host does not support it yet; a role there cannot ask the planner midway. `readSession` reads the host's own files of
   * such a session, from `since` on when it is given, for a run whose processes were killed before its stop hook. Never throws.
   */
  readonly resume?: HostResume & { readSession(hostSessionId: string, since?: string): SessionReading };
  /**
   * Reads the output of one run of `roleCommand`, or with `continues` of one that `resume` goes on with, whose
   * reading never holds what the conversation's earlier runs used.
   */
  runReader(continues?: boolean): HostRunReader;
  /**
   * What the host's own files say of the session `hostSessionId`, for a run whose stop hook never ran: a worker's
   * close removes the folder its session runs in, and Codex runs no hook there after. A run tmb ends at its limit has none either. From `since` on when it is given, as
   * for a run that goes on with an earlier one's conversation. Never throws. Absent when no run needs it.
   */
  readSession?(hostSessionId: string, since?: string): SessionReading;
  /**
   * The command the project's wiring runs tmb with, as the host's files hold it: the program, then
   * its entry file when it runs from source, without the words the adapter adds after them. Null
   * when the host's files wire no tmb here, or cannot be read. Never throws.
   */
  wiredCommand?(projectDir: string): string[] | null;
  /** Whether that command is in an entry other projects share, which an init in any of them changes. Absent when the host has none. Never throws. */
  sharesWiring?(projectDir: string): boolean;
  /**
   * The files tmb's wiring wrote for the host in the project, paths from the project folder with `/`
   * between their parts, such as tmb's agent files; none when it wrote none. A reviewer's folder is
   * clean with these left aside, and each one tmb keeps out of git is a .git/info/exclude line of tmb's. Reads only.
   */
  ownFiles?(projectDir: string): string[];
  /** Undoes exactly what init added, except wiring in the user's files other projects still use; returns what changed, one line each. */
  remove(projectDir: string): string[];
  /** tmb's wiring in the user's own files, for uninstall; null when there is none. Absent when the host has none shared by projects. Throws, naming the file, when it cannot tell. */
  machineWiring?(): MachineWiring | null;
  /** Takes that wiring out whichever projects use it; returns what changed, one line each. */
  removeMachineWiring?(): string[];
  /**
   * The ways to start the host in a project, each with what the user must do before the planner can read its
   * prompt, such as trust the folder or tmb's hooks. Init shows them and adds the first message to send.
   * Absent when running the host's command in the folder is all.
   */
  readonly startWays?: readonly StartWay[];
  /**
   * The same for a host whose steps depend on what the user did already, such as trust tmb's hooks: init asks it once the
   * project is wired, and shows its ways in place of `startWays`. It takes a few seconds at most. Never throws.
   */
  startNow?(projectDir: string): Promise<HostStart>;
  /** What init's log adds to those steps, one line each, such as when they are needed again. */
  readonly startNotes?: readonly string[];
  /**
   * What the host still needs from the user though the planner can read its prompt without it, such as a wider
   * sandbox; looked up now, so one that is done is not named. The planner settles them: tmb never does these itself. Reads only.
   */
  leftovers?(projectDir: string): Leftover[];
  /**
   * Makes the host link the project's shared folders, paths inside the repo, from the main folder
   * into every worktree it makes, keeping the Human's own entries; an empty list takes tmb's away.
   * `remove` takes them away too. Returns what changed, one line each.
   */
  shareFolders?(projectDir: string, folders: readonly string[]): string[];
  /**
   * What `tmb doctor` finds different from what `setup` and `shareFolders` would write with
   * `tmbCommand` and `sharedFolders`, one line each; none when nothing differs.
   * `isKeptGap` tells the line of a file `setup` leaves alone. Reads only.
   */
  wiringGaps?(projectDir: string, tmbCommand: readonly string[], sharedFolders?: readonly string[]): string[];
  /**
   * Answers a host event: the host's stdin in; out, the host's stdout (empty when there is nothing to
   * say) with exit code 0, or a reply when the host also reads stderr or the exit code. Throws on bad input.
   */
  answerHook(event: string, stdinText: string, run: HookRun): string | HookReply;
  /**
   * Whether a hook line all projects share says and records nothing for this input, because the project's own
   * files wire tmb's hooks too and the host runs both. Absent when the host has no shared hooks. Never throws.
   */
  sharedHookStaysSilent?(stdinText: string): boolean;
  /** What a hook of any event prints, with exit code 0, when it has nothing to say. Absent when the host reads empty output as that. */
  readonly nothingToSay?: string;
  /** What the Human does in this host to restart the host, which starts tmb's tool server on the installed build, in the host's own words. */
  readonly restartHost: string;
  /** What loads a tool server's new tool definitions into the work of a running session, in the host's own words: the subject of "loads the full new definitions", at a sentence's start. */
  readonly reloadTools: string;
  /** The project a session start's input names: the folder that holds its record. Null when the input cannot be read. Never throws. */
  sessionProject?(stdinText: string): string | null;
  /** The host's own id for the session a hook's input comes from; null when the input names none or cannot be read. Never throws. */
  sessionId?(stdinText: string): string | null;
  /** How this host's main chats register in BoToB when the host itself must start the shared program. Absent for a host whose chats register another way, or not at all. */
  readonly botobEnrollment?: DirectBotobEnrollment;
  /** How this host's main chats get the unread posts of their BoToB groups. Absent for a host whose chats get none. */
  readonly botobGroupPosts?: BotobGroupPosts;
  botobHookEvidence?(event: string, stdinText: string): BotobHookEvidence | null;
  /** Whether the hook's own transcript is the one the host writes now for a main conversation the user started in `projectDir`. `userFolder` is canonical. Never throws. */
  provesBotobSession?(evidence: BotobHookEvidence, userFolder: string, projectDir: string): boolean;
  /** The user's own folder of this host, from the environment given or else under `home`; null when that is no absolute path. */
  userFolder?(env: Readonly<Record<string, string | undefined>>, home: string): string | null;
  /** How the session listener follows this host's sessions; absent when the host runs no listener, and the syncer then polls only. */
  readonly sessionListener?: SessionListenerHooks;
  /** The `tmb hook` names of this host that end a run or a session with its usage recorded, after which the prices of a model used for the first time are copied. Absent when the host raises none. */
  readonly endHooks?: readonly string[];
  /** The title the Human gave the session, from a session start's input, when the host passes it; null otherwise. Never throws. */
  sessionTitle?(stdinText: string): string | null;
  /**
   * The names the host's open sessions show, by the host's own id for each; asked only when a session's name is needed.
   * Never throws: a failure gives none. Absent when the host has no way to list them.
   */
  sessionNames?(): ReadonlyMap<string, string>;
  /** The tokens per model a subagent's transcript holds, or null when the host keeps none tmb can read. Never throws. */
  readUsage?(transcriptFile: string | undefined): ModelUsage[] | null;
  /**
   * "Last activity": when the subagent, or with no subagent the whole session, last did something, or
   * null when the host's files do not show it. Reads files' times only, never their content. Never
   * throws. Absent when the host keeps nothing tmb can tell it from.
   */
  lastActivity?(target: ActivityTarget): Date | null;
}

export type QuotaWindow = { used: number; resetAt: number; scoringResetAt?: number };
export type SubscriptionQuota = { account: string; source: string; observedAt: number; validUntil?: number; five_hour?: QuotaWindow; weekly?: QuotaWindow };

/** Native tools report percentages and Unix seconds. A reset outside its window cannot describe current usage. */
export function quotaWindow(used: unknown, seconds: unknown, minutes: number, now: number): QuotaWindow {
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0 || used > 100 ||
      typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds * 1000 <= now ||
      seconds * 1000 > now + minutes * 60_000) throw new Error("Invalid or expired quota window");
  return { used, resetAt: seconds * 1000 };
}

/** A single JSON document on successful or explicitly accepted exit, or a line-oriented conversation. */
export type QuotaProbe = (program: string, args: string[], env: NodeJS.ProcessEnv,
  start?: (send: (message: object) => void) => (message: unknown) => object | undefined,
  acceptExit?: (code: number, result: unknown) => boolean,
  options?: { timeoutMs?: number }) => Promise<unknown>;

/** A host that accepts status line reports registers its reader and recorder. */
type StatusLineSource = {
  readQuota(env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<
    { quota: SubscriptionQuota; recheck?: () => SubscriptionQuota } | { reason: string }
  >;
  recordSnapshot(stdin: string, env: NodeJS.ProcessEnv, probe: QuotaProbe): Promise<void>;
};

const statusLines = new Map<string, StatusLineSource>();

export function registerStatusLine(host: string, source: StatusLineSource): void {
  statusLines.set(host, source);
}

export function statusLineOf(host: string): StatusLineSource | undefined {
  return statusLines.get(host);
}
