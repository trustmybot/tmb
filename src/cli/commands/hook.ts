// `tmb hook`: answer a host event. A hook must never break the host session: any failure exits 0
// with a note on stderr.
import path from "node:path";
import { parseArgs } from "node:util";
import { activityProbeOf, adapterById, conflictLogLine, DEFAULT_HOST_ID, type HookRun, HOST_ADAPTERS, type HostAdapter, refreshTmbFiles } from "../../adapters/index.ts";
import { hasProject, hostRole, listsSource, markMissingProjectSkills, openProjectStore, PLANNER_ROLE, pushGateOffLine, readSettings, registerRememberedProjects, runningName, settingsSynced, startsRole, syncerRuns, workingRepos } from "../../engine/index.ts";
import { briefSyncedAt, FLOOR_MS, LISTS, listsSynced, pollRunsOrIsDue, renewListener, type SpawnListener, startListener, startPriceCopy, stopListener, unreadReason } from "../../syncer/index.ts";
import { startLookWhenDue, unusedBuildsLine, updateNotice, type Updater } from "../updates/index.ts";
import { connectionsOf, rememberedProjectsOf } from "./connections.ts";
import { skillFolderAdvice } from "./skill-advice.ts";
import { skillReaders } from "./skill-hosts.ts";
import { botobAtStart, comesWithBotob, HIDDEN, ParsedCommand, prepareBotobEnrollment, prepareBotobGroupPosts, prepareCodexGroupPosts, prepareDirectBotobEnrollment, type Runtime, startBotobCompletion } from "../program/index.ts";
import { sessionStartLine, startAfterStart } from "./doctor/index.ts";

/** The one event that may tell the Human about the feedback program, or bring the project's host files to this tmb. */
const SESSION_START_EVENT = "session-start";
/** The event of a prompt, on the hosts that have one. */
const PROMPT_EVENT = "user-prompt-submit";

/** The process seams of the listener controls, the price copy and what follows a session start: how a process is spawned, signalled and looked up, and the clock; the OS's unless a test stands in. */
export type ListenerSeams = { spawn?: SpawnListener; kill?: (pid: number) => void; alive?: (pid: number) => boolean; commandOf?: (pid: number) => string | null; now?: () => Date };

type SkippedHooks = Awaited<ReturnType<NonNullable<HostAdapter["skippedHooks"]>>>[number];

type HookOptions = { readonly event: string; readonly host: string | undefined; readonly shared: boolean };

export class HookCommand extends ParsedCommand<HookOptions> {
  readonly name = "hook";
  readonly summary = "Answer a host event";
  readonly listing = HIDDEN;

  constructor(
    private readonly runtime: Runtime,
    private readonly listenerSeams: ListenerSeams = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb hook <event> [--host <id>] [--shared]
                            Answer a host event (the host runs this; reads JSON on stdin);
                            with no host, the event is the first host's tmb wired;
                            --shared marks the hook all projects share, silent
                            where the project's own files wire tmb's hooks`;
  }

  override async run(args: readonly string[]): Promise<number> {
    try {
      return await super.run(args);
    } catch (error) {
      this.runtime.err(`tmb hook: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    }
  }

  protected parse(args: readonly string[]): HookOptions {
    const { values, positionals } = parseArgs({ args: [...args], options: { host: { type: "string" }, shared: { type: "boolean", default: false } }, allowPositionals: true, strict: true });
    const [event, ...extra] = positionals;
    if (!event) throw new Error("missing event name");
    if (extra.length > 0) throw new Error(`hook takes one event name, got ${positionals.join(" ")}`);
    return { event, host: values.host, shared: values.shared };
  }

  protected async execute({ event, host, shared }: HookOptions): Promise<number> {
    const occurredMs = Date.now();
    const adapter = adapterById(host ?? DEFAULT_HOST_ID);
    const { start, prompt } = adapter.botobEnrollment?.hooks ?? {};
    // Before anything reads standard input: BoToB's program, which takes this process's place, reads the host's event from it.
    if (event === start || event === prompt) return this.enrollInBotob(event, adapter);
    if (event === adapter.botobGroupPosts?.hook) return this.giveGroupPosts(adapter, shared);
    const stdinText = await this.runtime.ports.readStdin();
    if (shared && adapter.sharedHookStaysSilent?.(stdinText) === true) return 0;
    if (inNoProject(adapter, stdinText)) {
      if (adapter.nothingToSay !== undefined) this.runtime.out(adapter.nothingToSay);
      return 0;
    }
    const opensPlanner = event === SESSION_START_EVENT && !this.startedForRole(adapter, stdinText);
    const untrusted = opensPlanner ? await this.untrustedHooks(event, adapter, stdinText) : null;
    const exitCode = this.answer(event, adapter, stdinText, opensPlanner, untrusted);
    if (exitCode === 0 && (opensPlanner || event === PROMPT_EVENT) && typeof process.execve === "function") {
      const enrollment = prepareBotobEnrollment(this.runtime, adapter, event, stdinText, occurredMs, {
        onPrepared: completion => startBotobCompletion(this.runtime.installed, completion),
      });
      if (enrollment !== null) {
        await Promise.all([this.runtime.ports.stdout, this.runtime.ports.stderr].map(stream =>
          new Promise<void>(resolve => stream.write("", () => resolve()))));
        try {
          process.execve(enrollment.helper, enrollment.args, enrollment.env);
        } catch {
          // The host already has the hook's ordinary answer.
        }
      }
    }
    return exitCode;
  }

  /** Lets BoToB's program take this process's place when the chat may be registered; else says nothing. */
  private async enrollInBotob(event: string, adapter: HostAdapter): Promise<number> {
    if (typeof process.execve !== "function") return 0;
    const enrollment = await prepareDirectBotobEnrollment(this.runtime, adapter, event, performance.timeOrigin);
    if (enrollment !== null) {
      try {
        process.execve(enrollment.file, enrollment.args, enrollment.env);
      } catch {
        enrollment.abandon();
      }
    }
    return 0;
  }

  /** Lets BoToB's program, or the helper that starts it, take this process's place, its standard output as the host gave it, when the chat may have unread group posts; else says nothing. */
  private async giveGroupPosts(adapter: HostAdapter, shared: boolean): Promise<number> {
    if (typeof process.execve !== "function") return 0;
    // A host that starts the shared program itself leaves its event for the program to read; on another one tmb proves the chat from it.
    const posts = adapter.botobEnrollment !== undefined
      ? prepareBotobGroupPosts(this.runtime, adapter, performance.timeOrigin)
      : prepareCodexGroupPosts(this.runtime, adapter, await this.runtime.ports.readStdin(), shared, performance.timeOrigin);
    if (posts !== null) {
      try {
        process.execve(posts.file, posts.args, posts.env);
      } catch {
        // The posts stay unread, and the next prompt asks again.
        posts.abandon?.();
      }
    }
    return 0;
  }

  /** Whether tmb itself started the session's host for a role, whose start brings in, refreshes and starts nothing. Never throws. */
  private startedForRole(adapter: HostAdapter, stdinText: string): boolean {
    const { start } = this.runtime.hookRun();
    if (start === undefined) return false;
    try {
      const projectDir = adapter.sessionProject?.(stdinText) ?? null;
      return projectDir !== null && startsRole({ projectDir, host: adapter.id, hostSessionId: adapter.sessionId?.(stdinText) ?? undefined, start });
    } catch {
      return false;
    }
  }

  private answer(event: string, adapter: HostAdapter, stdinText: string, opensPlanner: boolean, untrusted: SkippedHooks | null): number {
    // Which sessions are open, asked only when there is news to share among them.
    const signs = { activity: activityProbeOf(HOST_ADAPTERS), connections: (projectDir: string) => connectionsOf(this.runtime.updater())(projectDir) };
    registerRememberedProjects(rememberedProjectsOf(() => this.runtime.updater()));
    let startedSession: string | null = null;
    const run =
      opensPlanner
        ? {
            ...this.runtime.hookRun(),
            ...signs,
            feedback: this.runtime.feedbackEnvironment([adapter]),
            refresh: (projectDir: string) => this.sessionStartLines(projectDir, adapter, stdinText, untrusted),
            doctor: (projectDir: string, startingSession: string | null) => {
              startedSession = startingSession;
              return this.doctorLine(projectDir, adapter);
            },
            botob: () => botobAtStart(this.runtime.doctorEnvironment(this.runtime.cwd()), this.runtime.env.HOME),
          }
        : { ...this.runtime.hookRun(), ...signs, updateNotice: () => this.updateNotice() };
    const reply = adapter.answerHook(event, stdinText, run);
    const { stdout, stderr, exitCode } = typeof reply === "string" ? { stdout: reply, stderr: "", exitCode: 0 } : reply;
    // An empty answer means nothing to say, such as an allow: the host goes on as it would without tmb.
    if (stdout !== "") this.runtime.out(stdout);
    if (stderr !== "") this.runtime.err(stderr);
    // The listener runs this build, the one that answered the hook, not the installed file the wiring
    // names (tmbCommand): a session the front still serves with a kept build gets a listener of that
    // build, and the listener ends at its next check once a newer build reshapes the record. It
    // inherits TMB_HANDED_OVER=1 from a front's engine, so it too never moves the installed file;
    // the spawned process is the listener, whose pid the start's claim names.
    if (event === SESSION_START_EVENT && !opensPlanner) return exitCode;
    // The answer is given, so the remote and doctor's checks are left to a process of their own.
    if (opensPlanner) followStart(adapter, stdinText, this.runtime.ownCommand(), startedSession, this.listenerSeams);
    followSession(adapter, event, stdinText, this.runtime.ownCommand(), this.listenerSeams, this.runtime.version);
    // What renews the listener shows the session in use, as the first prompt after a pause; a session's start has its front look.
    if (adapter.sessionListener?.renew.includes(event)) startLookWhenDue(this.runtime.updater(), this.runtime.env);
    if ((event === SESSION_START_EVENT || adapter.endHooks?.includes(event)) && this.runtime.copiesPrices) followPrices(adapter, stdinText, this.runtime.ownCommand(), this.listenerSeams);
    // The adapter's exit code is part of its answer, such as a host that reads one code as its deny.
    return exitCode;
  }

  /**
   * The hooks of tmb's that the host skips as the user has not trusted them, asked at the start of a main chat in which somebody can
   * answer; null for none. A start that the tool server answers has no event of the host's, and says by itself that the hooks do not run. Never throws.
   */
  private async untrustedHooks(event: string, adapter: HostAdapter, stdinText: string): Promise<SkippedHooks | null> {
    const { unattended, start } = this.runtime.hookRun();
    if (unattended || start !== undefined || adapter.skippedHooks === undefined) return null;
    try {
      const projectDir = adapter.sessionProject?.(stdinText) ?? null;
      if (projectDir === null || (adapter.botobHookEvidence?.(event, stdinText) ?? null) === null) return null;
      return (await adapter.skippedHooks(projectDir, true)).find(({ why }) => why === "untrusted") ?? null;
    } catch {
      return null;
    }
  }

  /** Has the planner tell the user what the untrusted hooks keep from working, and the fix; null for a host whose main chat is no planner's. Never throws. */
  private untrustedHooksLine(projectDir: string, adapter: HostAdapter, untrusted: SkippedHooks | null): string | null {
    if (untrusted === null || !isPlannersHost(projectDir, adapter)) return null;
    const missing = untrusted.groupPosts && this.bringsBotob(projectDir) ? "BoToB group posts and the text of waiting BoToB messages do not reach the chat" : "tmb's hooks at those events do not run";
    return `Tell the user once: ${adapter.name} skips hooks of tmb's that the user has not trusted as they are now, at ${untrusted.events.join(", ")}. Until they are trusted, ${missing}. To fix it: ${untrusted.fix} Only the user can trust them; never do it for them.`;
  }

  /** Whether BoToB comes with this tmb on this platform. Never throws. */
  private bringsBotob(projectDir: string): boolean {
    try {
      const env = this.runtime.doctorEnvironment(projectDir);
      return comesWithBotob(env) && env.platform === "darwin";
    } catch {
      return false;
    }
  }

  /** What a session start says about this tmb's own state: the host files' refresh, the hooks the host skips, the files of tmb's the Human edited, and old builds; it also names the session. Never throws. */
  private sessionStartLines(projectDir: string, adapter: HostAdapter, stdinText: string, untrusted: SkippedHooks | null): string | null {
    // A repo whose pre-push hook is another tool's has no push gate: said at every start until it has (trustmybot/tmb#184).
    // A file of tmb's the Human edited is named at every start while the conflict log, written after the refresh, holds it (trustmybot/tmb#461).
    // The refresh's line comes first: the engine knows a start that refreshed host files by how the text opens.
    const lines = [this.runtime.hostFileRefresh(projectDir), this.untrustedHooksLine(projectDir, adapter, untrusted), tmbFilesLine(projectDir), missingSkillsLine(projectDir, adapter), conflictLogLine(projectDir), pushGateOffLine(projectDir), briefAgeLine(projectDir, this.listenerSeams.now)];
    try {
      const updater = this.runtime.updater();
      if (updater.tracksSessions) {
        const title = adapter.sessionTitle?.(stdinText) ?? null;
        if (title !== null) this.nameSession(updater, projectDir, title);
        lines.push(unusedBuildsLine(updater));
      }
    } catch {
      // Naming the session and counting builds are extras; the session starts without them.
    }
    const said = lines.filter((line): line is string => line !== null);
    return said.length === 0 ? null : said.join("\n");
  }

  /** What `updateNotice` has the planner say; a run no one answers in, or that tmb started for a role, would use it up unread. Never throws. */
  private updateNotice(): string | null {
    const { unattended, start } = this.runtime.hookRun();
    if (unattended || start !== undefined) return null;
    try {
      return updateNotice(this.runtime.updater());
    } catch {
      return null;
    }
  }

  /**
   * Names the running session a session start belongs to with the title the Human gave it: the
   * session whose tool server shares the nearest process above this hook, in the same project.
   */
  private nameSession(updater: Updater, projectDir: string, title: string): void {
    const mine = this.runtime.ancestors();
    const project = path.resolve(projectDir);
    const leases = updater.leases(-1).filter((lease) => path.resolve(lease.project) === project && (lease.ancestors?.length ?? 0) > 0);
    for (const ancestor of mine) {
      const matches = leases.filter((lease) => lease.ancestors!.includes(ancestor));
      if (matches.length === 1) return updater.updateSession(matches[0]!.pid, { title });
      if (matches.length > 1) return;
    }
  }

  /** The planner's one line on what doctor last found, at a session start (trustmybot/tmb#160); a host with no prompt event has the news of a newer build here too. Never throws. */
  private doctorLine(projectDir: string, adapter: HostAdapter): string | null {
    const notice = adapter.sessionListener?.renew.includes(PROMPT_EVENT) === true ? null : this.updateNotice();
    try {
      return [sessionStartLine(this.runtime.doctorEnvironment(projectDir)), notice].filter((line) => line !== null).join(". ") || null;
    } catch {
      return notice;
    }
  }
}

/** Whether the host's main chats in the project are planners; false when the record cannot be read. Never throws. */
function isPlannersHost(projectDir: string, adapter: HostAdapter): boolean {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return false;
    try {
      return hostRole(opened.store, adapter.id) === PLANNER_ROLE;
    } finally {
      opened.store.close();
    }
  } catch {
    return false;
  }
}

/** Whether the hook's input names a folder with no tmb project; false for an input that names none or that the adapter cannot read. Never throws. */
function inNoProject(adapter: HostAdapter, stdinText: string): boolean {
  try {
    const projectDir = adapter.sessionProject?.(stdinText) ?? null;
    return projectDir !== null && !hasProject(projectDir);
  } catch {
    return false;
  }
}

/**
 * After a hook's own answer, does what the adapter's sessionListener names for this event
 * (ADAPTERS.md "The session listener follows the host's session"): a start hook starts the
 * listener; a renew hook renews it, only from a session the record holds as open; a stop hook stops
 * it once no other session of the project is open, after this session's end is recorded. An
 * adapter without the part never runs a listener. `command` is the command of the build running
 * the hook, so the listener runs the same build, and `build` its version, by which it replaces an older build's. Never throws: the hook's answer is already given.
 */
export function followSession(adapter: HostAdapter, event: string, stdinText: string, command: readonly string[], seams: ListenerSeams = {}, build?: string): void {
  try {
    const hooks = adapter.sessionListener;
    if (hooks === undefined) return;
    const action = hooks.start.includes(event) ? "start" : hooks.renew.includes(event) ? "renew" : hooks.stop.includes(event) ? "stop" : null;
    if (action === null) return;
    const projectDir = adapter.sessionProject?.(stdinText) ?? null;
    if (projectDir === null) return;
    const controls = { leaseMs: hooks.leaseMs, command, build, ...seams };
    if (action === "start") {
      startListener(projectDir, controls);
      return;
    }
    const hostSessionId = adapter.sessionId?.(stdinText) ?? null;
    if (hostSessionId === null) return;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return;
    let go: boolean;
    try {
      const { store } = opened;
      if (action === "renew") {
        const session = store.sessions.factsOf(adapter.id, hostSessionId);
        go = session !== null && session.endedAt === null;
      } else {
        // This session is left out of the count, so a stop still comes when its end could not be recorded.
        go = !store.unendedSessions().some((session) => !(session.host === adapter.id && session.hostSessionId === hostSessionId));
      }
    } finally {
      opened.store.close();
    }
    if (!go) return;
    if (action === "renew") renewListener(projectDir, controls);
    else stopListener(projectDir, seams);
  } catch {
    // The listener is an extra: a failing control never fails or changes the hook's answer.
  }
}

/** After the answer to a planner's session start, starts the poll of the remote and doctor's quick checks in one process of their own. Never throws. */
function followStart(adapter: HostAdapter, stdinText: string, command: readonly string[], startingSession: string | null, { spawn, now }: ListenerSeams): void {
  try {
    const projectDir = adapter.sessionProject?.(stdinText) ?? null;
    if (projectDir !== null) startAfterStart(projectDir, { command, startingSession, spawn, now });
  } catch {
    // An input the adapter cannot read never fails the hook.
  }
}

/**
 * After the answer to a session start or to the end of a run or a session, starts the price copy when
 * one is due, in a process of its own, with the command of the build running the hook, on any host
 * whose input names the project. Never throws.
 */
export function followPrices(adapter: HostAdapter, stdinText: string, command: readonly string[], { spawn, now }: ListenerSeams = {}): void {
  try {
    const projectDir = adapter.sessionProject?.(stdinText) ?? null;
    if (projectDir !== null) startPriceCopy(projectDir, { command, spawn, now });
  } catch {
    // The copy is an extra: an input the adapter cannot read never fails the hook.
  }
}

/**
 * At a session start, marks broken each installed skill that no set-up host's folder holds
 * (trustmybot/tmb#437), as the session's own role on the host, and names those only some of the
 * folders hold, with `skill restore`, and each folder without its SKILL.md. Null when there is
 * nothing to say, no host reads project skills, or there is no record. Never throws.
 */
export function missingSkillsLine(projectDir: string, adapter: HostAdapter, adapters: readonly HostAdapter[] = HOST_ADAPTERS): string | null {
  try {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return null;
    try {
      const hosts = skillReaders(opened.store, [adapter, ...adapters]).map(({ skills }) => skills);
      if (hosts.length === 0) return null;
      const actor = { kind: "agent", role: hostRole(opened.store, adapter.id), host: adapter.id } as const;
      const { marked, incomplete, withoutFile } = markMissingProjectSkills(opened.store, projectDir, hosts, actor);
      const lines: string[] = [];
      if (marked.length > 0) lines.push(`Marked the project skill${marked.length === 1 ? "" : "s"} ${marked.join(", ")} broken: ${marked.length === 1 ? "its skill file is" : "their skill files are"} missing; \`${runningName()} doctor\` says what settles it.`);
      if (incomplete.length > 0) lines.push(`A host's skill folder lacks the installed skill${incomplete.length === 1 ? "" : "s"} ${incomplete.join(", ")}: run \`${runningName()} skill restore\`, which copies the approved files there and needs no yes.`);
      for (const { name, folder } of withoutFile) lines.push(`${folder} is there without the SKILL.md of the installed skill ${name}: ${skillFolderAdvice(opened.store, hosts, projectDir, name, folder)}.`);
      return lines.length === 0 ? null : lines.join("\n");
    } finally {
      opened.store.close();
    }
  } catch {
    return null;
  }
}

/**
 * The session start's one line on how old its brief is, from what the polls kept in the record: when the oldest
 * list the brief rests on was read, once that is past a finished poll's floor. It says GitHub is being read only
 * while a poll runs or can start, and why the last poll could not read a repo's remote, such as with no network.
 * Nothing for a repo whose sync is off, or whose lists come from no GitHub repository. Never throws, a `clock` that does included.
 */
function briefAgeLine(projectDir: string, clock: () => Date = () => new Date()): string | null {
  try {
    const now = clock();
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return null;
    const { store } = opened;
    try {
      const settings = readSettings(store);
      const synced = settingsSynced(projectDir, settings);
      const remotes = new Map<string, { why: string | null; last: string; read: boolean; old: boolean }>();
      for (const name of settings.repos === null ? [null] : workingRepos(settings.repos)) {
        const inForce = name === null ? settings : synced(name);
        if (!syncerRuns(inForce)) continue;
        const { remote } = listsSource(projectDir, settings, name);
        if (remote === null || remotes.has(remote)) continue;
        const rows = store.mirror.syncRows(remote);
        const lists = listsSynced(inForce, LISTS);
        if (lists.length === 0) continue;
        const at = briefSyncedAt(rows, lists);
        remotes.set(remote, { why: unreadReason(rows, lists), last: at === null ? "never synced" : `last synced ${at}`, read: pollRunsOrIsDue(rows, lists, now), old: at === null || now.getTime() - Date.parse(at) >= FLOOR_MS });
      }
      const said = [...remotes].filter(([, { why, read, old }]) => read || old || why !== null);
      if (said.length === 0) return null;
      if (said.every(([, { why, read }]) => !read && why !== null)) return `The remote could not be read at the last try, so this brief is from the record as it is: ${said.map(([remote, { why, last }]) => `${remote} (${why}; ${last})`).join("; ")}.`;
      const reading = said.some(([, { read }]) => read);
      const unread = (why: string | null, read: boolean): string => (why !== null ? `not read at the last try, ${why}; ` : reading && !read ? "not read again yet; " : "");
      const each = said.map(([remote, { why, last, read }]) => `${remote} (${unread(why, read)}${last})`);
      return `${reading ? "GitHub is being read now, so this" : "This"} brief is the record as of the last sync: ${each.join("; ")}. Read an issue again before you act on it.`;
    } finally {
      store.close();
    }
  } catch {
    return null;
  }
}

/** What a hand edit of tmb_files in config.toml changed in git's view of tmb's files, put right at this start; null when the setting is as it was, which costs a read of two small files. Never throws. */
function tmbFilesLine(projectDir: string): string | null {
  try {
    const lines = refreshTmbFiles(projectDir, HOST_ADAPTERS);
    return lines.length === 0 ? null : lines.join("\n");
  } catch {
    return null;
  }
}
