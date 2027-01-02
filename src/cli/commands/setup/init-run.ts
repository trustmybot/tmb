// `tmb init`: picks the host, has its adapter wire tmb into the project, adds git's push hook and
// indexes the code graph. Its screen shows only how to start each host (screen.ts); the details go to
// its log, and what failed without keeping every planner from its prompt is left for the planner. It asks nothing and never waits for input, on a terminal or not
// (trustmybot/tmb#162, trustmybot/tmb#414): it writes each host's default models, leaves the other settings empty for the planner to fill at the first session start, and names the
// languages whose tool is missing. A file of tmb's the Human edited is kept as theirs and named in the
// conflict log; init writes everything else, then ends with exit status 1 while the log names any
// (trustmybot/tmb#461): the planner reads it and asks the Human.
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { applyTmbFiles, CONFLICT_LOG_SHOWN, type HostAdapter, type HostFileConflict, INIT_LOG_SHOWN, type Leftover, readConflictLog, readInitProblems, roleFilesNotWritten, SUPPORTED_HOST_IDS, writeConflictLog, writeInitProblems, writeRoleFiles } from "../../../adapters/index.ts";
import {
  DEFAULT_HOST_ROLE,
  baseGraphStanding,
  cleanMessageOf,
  detectBaseBranch,
  detectBaseBranchWithEvidence,
  detectChecks,
  emptySettings,
  feedbackAtInit,
  gitFailure,
  graphProblem,
  handClaim,
  giveTasksTheirRepos,
  hasNoCommit,
  type HostRole,
  type HostRoleModels,
  inGitWorkTree,
  LANGUAGES,
  installPushGates,
  installsOff,
  hostsSetUp,
  machinePlaces,
  mergedRoleModels,
  lackingRuntime,
  lacksBaseGraph,
  languageList,
  missingTools,
  openProjectStore,
  otherProjectInRepo,
  PROJECT_DIR_NAME,
  projectElsewhereInWorktree,
  PUSH_GATE_NOT_WRITTEN,
  pushGateNothingWritten,
  repoDirOf,
  sharedFoldersOf,
  type Repo,
  type RepoPolicies,
  repoPolicyLine,
  resolveRepo,
  rootCommit,
  runGit,
  runningName,
  type Scan,
  scanWorkspace,
  type Store,
  roleModelText,
  type SetupRoleModel,
  setupRoleModel,
  storableChecks,
  SUBAGENT_ROLES,
  tieProgram,
  tiedProgram,
  version as packageVersion,
  withoutKeys,
  workingRepos,
  type WorktreeProject,
  worktreeProjectOf,
} from "../../../engine/index.ts";
import { HUMAN } from "../../program/index.ts";
import { keepStartChecks, quickLines } from "../doctor/index.ts";
import { graphLanguages, warnedLanguages } from "../code-languages.ts";
import { CONFIG_FILE, howEmptySettingsFill, listed, noCommitYetLine, supportedHosts } from "./lines.ts";
import { DEFAULT_PROGRAM_NAME, FALLBACK_BASE_BRANCH, SetupError, type SetupOptions, validatedFlags } from "./options.ts";
import { NO_SETTINGS, SetupRun } from "./run.ts";
import { leftLine, type ReadyHost, readyLines, startLines } from "./screen.ts";

/** What init did, for the lines that close the run. */
type Initialised = {
  /** Each host this run wired, the stored one first when installed. */
  readonly hosts: readonly ReadyHost[];
  /** Every host set up in the project, those of earlier runs too, in the record's order; one this run could not wire is left out. */
  readonly ready: readonly ReadyHost[];
  /** The role of the project's main host, which init's closing lines speak for; the stored one when this run added none. */
  readonly mainRole: HostRole;
  readonly recorded: number;
  /** Said first and last when the host is not supported in this release. */
  readonly warning: string | null;
  /** The files of tmb's the Human edited, kept as theirs and named in the conflict log. */
  readonly conflicts: readonly HostFileConflict[];
  /** The repos whose graphs the background process builds; none when init built them itself. */
  readonly building: readonly Repo[];
};

/** How init ended, for its exit status: it fails while a file of tmb's the Human edited is in the way. */
export type InitOutcome = { readonly conflicts: readonly HostFileConflict[] };

/** What init says in a linked worktree that already uses a project: nothing to set up. */
function worktreeLine({ mainCheckout, projectDir }: WorktreeProject): string {
  const uses = projectDir === mainCheckout ? "whose tmb project it already uses" : `so it already uses the tmb project in ${projectDir}`;
  return `This folder is a linked worktree of ${mainCheckout}, ${uses}; there is nothing to set up.`;
}

/** The graphs of `repos` as a sentence names them; a project of one repo has one. */
function graphsOf(repos: readonly Repo[]): string {
  const names = repos.flatMap(({ name }) => (name === null ? [] : [name]));
  return names.length === 0 ? "the code graph" : `the code graph${names.length === 1 ? "" : "s"} of ${listed(names)}`;
}

export class InitRun extends SetupRun {
  /** The tools the code graph's build installed in this run, each once. */
  private readonly installedTools = new Set<string>();
  /** The run's details, one line each, for its log. */
  private readonly details: string[];
  /** Whether something is left that the planner's session start finds by itself, such as a repo with no commit. */
  private somethingLeft = false;

  /** The line naming the retired settings this run took out of the config file. */
  private removedLine: string | null = null;

  constructor(options: SetupOptions) {
    const details: string[] = [];
    // The log is plain text, whatever the screen takes.
    super({ ...options, out: (line) => details.push(line), colour: false });
    this.details = details;
    this.screen = options.out;
    this.colour = options.colour === true;
  }

  private readonly screen: (line: string) => void;
  private readonly colour: boolean;

  async run(): Promise<InitOutcome> {
    // A linked worktree outside its project's folder already uses that project: a second init would make a second one.
    const shared = worktreeProjectOf(this.projectDir);
    if (shared !== null) {
      for (const line of [worktreeLine(shared), ...(await this.feedbackLines())]) this.screen(line);
      return { conflicts: [] };
    }
    try {
      return await this.setUp();
    } catch (error) {
      // The caller prints the error; the log says how far the run came.
      this.writeLog(`Init stopped: ${cleanMessageOf(error)}`);
      throw error;
    }
  }

  private async setUp(): Promise<InitOutcome> {
    const { out } = this;
    const init = await this.wire();
    await this.attempt("show the settings", () => this.printSettings(init.recorded), undefined);
    await this.attempt("look for the language tools the repo misses", () => this.nameMissingTools(init.building), undefined);
    const left = new Map<HostAdapter, readonly Leftover[]>();
    for (const { adapter } of init.ready) left.set(adapter, await this.attempt(`tell what ${adapter.name} still needs`, () => adapter.leftovers?.(this.projectDir) ?? [], []));
    const ready = await this.withWays(init.ready);
    for (const host of init.hosts) this.sayReady(ready.find(({ adapter }) => adapter === host.adapter) ?? host, left.get(host.adapter) ?? []);
    // tmb has no settings command: the Human asks the planner, or edits the config file.
    const config = this.code(CONFIG_FILE);
    const empty = emptySettings(this.storedSettings() ?? NO_SETTINGS).map((name) => name.replace("_", " "));
    if (empty.length === 0) {
      out(`To change the settings, ask the planner, or edit ${config}.`);
    } else {
      out(`The settings are still empty: ${listed(empty)}; ${howEmptySettingsFill(init.mainRole)}. To set them yourself, ask the planner, or edit ${config}.`);
    }
    const program = await this.feedbackLines();
    for (const line of program) out(line);
    if (init.warning) out(init.warning);
    if (init.conflicts.length > 0) out(this.conflictsLine(init.conflicts));

    // An init for one host settles nothing of another's but its agent files, which every init tries again.
    const { host } = this.flags;
    if (host !== undefined) this.problems.push(...readInitProblems(this.projectDir).filter((problem) => problem.host !== undefined && problem.host !== host && problem.agentFiles !== true));
    await this.attempt("keep what is left for the planner", () => writeInitProblems(this.projectDir, this.problems), undefined);
    const found = this.options.doctor === undefined ? [] : quickLines(keepStartChecks(this.options.doctor).filter(({ expectedAtInit }) => expectedAtInit !== true));
    const log = this.writeLog();
    const anyLeft = this.somethingLeft || this.problems.length > 0 || init.conflicts.length > 0 || [...left.values()].some((leftovers) => leftovers.length > 0);
    for (const line of [...readyLines(ready, this.colour), "", ...(this.removedLine === null ? [] : [this.removedLine]), ...(anyLeft ? [leftLine(init.conflicts.length > 0)] : []), ...found, ...program, log]) this.screen(line);
    return { conflicts: init.conflicts };
  }

  /** What init says of the feedback program: nothing while it is off. */
  private async feedbackLines(): Promise<string[]> {
    const { feedback, attended } = this.options;
    return feedback === undefined ? [] : this.attempt("tell about the feedback program", () => feedbackAtInit(feedback, attended === true), []);
  }

  /** Writes the run's log anew, with no key in it, and returns the screen's line on it. Never throws; a project with no `.tmb` folder yet gets none. */
  private writeLog(stopped?: string): string {
    const { projectDir, details, problems } = this;
    if (!existsSync(path.join(projectDir, PROJECT_DIR_NAME))) return "No log was written.";
    const program = this.options.program ?? { name: DEFAULT_PROGRAM_NAME, version: packageVersion };
    const found = problems.length === 0 ? [] : ["", "Problems:", ...problems.map(({ problem, fix }) => `- ${problem} Fix: ${fix}`)];
    const text = [`${new Date().toISOString()} ${program.name} ${program.version} init`, "", ...details, ...found, ...(stopped === undefined ? [] : ["", stopped]), ""].join("\n");
    try {
      writeFileSync(path.join(projectDir, INIT_LOG_SHOWN), withoutKeys(text));
      return `Log: ${INIT_LOG_SHOWN}`;
    } catch (error) {
      return `The log could not be written to ${INIT_LOG_SHOWN}: ${cleanMessageOf(error)}`;
    }
  }

  /** The log's last line while files of tmb's the Human edited are in the way: where the log is, and who settles it. */
  private conflictsLine(conflicts: readonly HostFileConflict[]): string {
    // Two hosts may share a file, and each has its own entry for it.
    const count = new Set(conflicts.map(({ file }) => file)).size;
    const files = count === 1 ? "1 file of tmb's you edited is" : `${count} files of tmb's you edited are`;
    return `${files} kept as yours, so ${runningName()} init ends with exit status 1: ${CONFLICT_LOG_SHOWN} names each and how to settle it. The planner reads it at its session start and asks the user.`;
  }

  /**
   * Wires each host init chose into the project in its role, and stores the default models of every
   * host set up that has none. Asks nothing: the other settings are the planner's at the first
   * session start, or the Human's in the config file.
   */
  private async wire(): Promise<Initialised> {
    const { projectDir, options, out } = this;
    const answered = validatedFlags({ role: this.flags.role });
    const stored = this.storedSettings() ?? NO_SETTINGS;

    const opened = openProjectStore(projectDir, { create: false });
    let previous: ReturnType<typeof tiedProgram> = null;
    if (opened.ok) {
      try { previous = tiedProgram(opened.store); } finally { opened.store.close(); }
    }
    const program = options.program ?? { name: DEFAULT_PROGRAM_NAME, version: packageVersion };
    const commandChanged = (command: readonly string[]) => JSON.stringify(command) !== JSON.stringify(options.tmbCommand);
    const switching = (previous !== null && (previous.program !== program.name || commandChanged(previous.command))) ||
      options.adapters.some((adapter) => {
        if (stored.host_roles?.[adapter.id] === undefined || !adapter.detect().installed) return false;
        const command = adapter.wiredCommand?.(projectDir);
        return command != null && commandChanged(command);
      });
    const chosen = this.chooseHosts(stored.host_roles, switching);
    const supported = options.supportedHostIds ?? SUPPORTED_HOST_IDS;
    // Only a host --host names can be unsupported: without it, init skips every host that is not.
    const unsupported = chosen.find((adapter) => !supported.includes(adapter.id));
    const warning =
      unsupported === undefined ? null : `Warning: ${unsupported.name} is not supported yet in this release: tmb sets it up so you can try it, but nothing guarantees it works.`;
    if (warning) out(warning);

    // One repo holds one tmb project for now: a second project in it would share the first one's push hook (trustmybot/tmb#178).
    const other = inGitWorkTree(projectDir) ? otherProjectInRepo(projectDir, projectDir) : null;
    if (other !== null) {
      const elsewhere = projectElsewhereInWorktree(projectDir);
      // From a linked worktree the same place is named as the other commands name: this worktree's folder of the project.
      const next = elsewhere === null ? `Work in ${other}` : `Work from ${elsewhere.workFrom}`;
      throw new Error(
        `this repo already holds the tmb project in ${other}, whose push gate is the repo's pre-push hook; one repo holds one tmb project for now, so ${runningName()} init stops here. ${next}, or run \`${runningName()} remove\` ${elsewhere === null ? "there" : `in ${other}`} first`,
      );
    }
    // A folder that is not a git work tree and holds repos, or held them at an earlier init, is a workspace.
    // One that holds none, and never did, gets git init: it is then a project of one repo. git init runs
    // before anything is written, so the host's registrations find a work tree and add their .git/info/exclude lines.
    const scan = inGitWorkTree(projectDir) ? null : scanWorkspace(projectDir);
    const workspace = scan !== null && (stored.repos !== null || scan.repos.length > 0);
    if (scan !== null && !workspace) this.initGit();
    // The wiring: the host's registrations, which create the record, then the workspace's repos, then git's push hooks.
    const said = new Set<string>();
    const { wired, failed } = this.wireHosts(chosen, hostsSetUp(stored), said);
    // Before any write of the settings, which would drop them unnamed.
    this.removedLine = await this.attempt("remove the settings it no longer has", () => this.removeRetiredSettings(), null);
    const checked = new Set(wired.map((adapter) => adapter.id));
    await this.attempt("share the project's folders with the hosts' worktrees", () => this.shareFolders(wired, sharedFoldersOf(stored, null)), undefined);
    const repos = workspace && scan !== null ? await this.attempt("register the workspace's repos", () => this.registerRepos(stored.repos, scan), null) : null;
    if (repos !== null) await this.attempt("give earlier tasks their repo", () => this.giveOldTasksRepos(repos), undefined);
    // A workspace whose repos could not be registered is no project of one repo: its hooks and graphs wait for the next init.
    const reposKnown = !workspace || repos !== null;
    if (reposKnown) {
      await this.attempt("record the project's repos", () => this.recordRepoRows(repos), undefined);
      // With --add-push-gate, tmb's line goes first in each hook another tool owns, so the install below finds the gate on there.
      if (this.flags.addPushGate === true) await this.attempt("add the push gate to another tool's hook", () => this.gateForeignHooks(repos), undefined);
      await this.attempt("add git's pre-push hook", () => this.installGates(repos), undefined);
    }
    const configured = hostsSetUp(stored);
    const pending = switching ? configured.filter((id) => {
      if (checked.has(id)) return false;
      const adapter = options.adapters.find((candidate) => candidate.id === id);
      if (!adapter || !adapter.detect().installed) return true;
      const command = adapter.wiredCommand?.(projectDir);
      return command == null || commandChanged(command);
    }) : [];
    if (pending.length === 0) await this.attempt(`tie the project to ${program.name}`, () => this.tieToProgram(program), undefined);
    else {
      const still = `The project still has hosts to wire to ${program.name}: ${listed(pending)}.`;
      out(`${still} Install them and run \`${program.name} init\` again.`);
      this.problem(still, `install them and run \`${program.name} init\` again.`);
    }

    // The role is the host's main agent's: kept from an earlier init of this host unless --role names another.
    const hosts = wired.map((adapter) => ({ adapter, role: (switching && this.flags.host === undefined ? stored.host_roles?.[adapter.id] : undefined) ?? answered.role ?? stored.host_roles?.[adapter.id] ?? DEFAULT_HOST_ROLE }));
    const hostRoles = { ...(stored.host_roles ?? {}), ...Object.fromEntries(hosts.map(({ adapter, role }) => [adapter.id, role])) };
    // Only --host, or a record with no host yet, makes the first host wired the main one: appending leaves the earlier main host and every stored role as they are.
    const first = wired[0];
    const setsHost = first !== undefined && (this.flags.host !== undefined || hostsSetUp(stored).length === 0);
    const rolesRecorded = this.storeAnswers({ host_roles: hostRoles });
    const defaults = await this.attempt(
      "store the hosts' default models",
      () => {
        const { models, hosts: given } = this.withDefaultModels((this.storedSettings() ?? NO_SETTINGS).role_models, options.adapters.filter((adapter) => hostRoles[adapter.id] !== undefined));
        return { given, recorded: given.length === 0 ? 0 : this.storeAnswers({ role_models: models }) };
      },
      { given: [], recorded: 0 },
    );
    await this.attempt("add the settings the config file does not show", () => this.completeSettingsFile(), undefined);
    // The hosts wrote their agent files before the record held the defaults.
    const kept = new Set(readInitProblems(projectDir).flatMap(({ host, agentFiles }) => (agentFiles === true ? [host] : [])));
    const roleFiles = this.writeAgentFiles(options.adapters.filter((adapter) => hostRoles[adapter.id] !== undefined && (defaults.given.includes(adapter) || kept.has(adapter.id))));
    for (const line of [...roleFiles.lines, ...roleFiles.failures.map(({ problem }) => problem)]) if (!said.has(line)) out(line);
    this.problems.push(...roleFiles.failures);
    const conflicts = await this.attempt("log the tmb files the user edited", () => this.logConflicts(new Set([...wired, ...roleFiles.written])), []);
    // A hand edit of tmb_files reaches the hosts set up earlier too, which init wires no second time.
    await this.attempt("keep tmb's files as `tmb_files` asks", () => { for (const line of applyTmbFiles(projectDir, this.options.adapters)) out(line); }, undefined);
    const mainHost = setsHost ? first.id : (hostsSetUp(stored)[0] ?? null);
    const mainRole = (mainHost === null ? undefined : hostRoles[mainHost]) ?? DEFAULT_HOST_ROLE;
    const building = reposKnown ? await this.attempt("build the code graph", () => this.buildGraphs(repos, stored.base_branch), []) : [];
    const ready = Object.entries(hostRoles).flatMap(([id, role]) => {
      const adapter = failed.has(id) ? undefined : options.adapters.find((candidate) => candidate.id === id);
      return adapter === undefined ? [] : [{ adapter, role }];
    });
    return { building, hosts, ready, mainRole, recorded: rolesRecorded + defaults.recorded, warning, conflicts: conflicts.map(({ file, shipped }) => ({ file, shipped })) };
  }

  /**
   * Wires each of `chosen` into the project: those wired, and the ids of those that could not be. One that fails is
   * left to the planner while a planner can still read its prompt: on another host wired here or, when init chose the
   * hosts, on one the project was set up for before. Else throws the first failure. `said` takes the lines it logs.
   */
  private wireHosts(chosen: readonly HostAdapter[], before: readonly string[], said: Set<string>): { wired: HostAdapter[]; failed: ReadonlySet<string> } {
    const wired: HostAdapter[] = [];
    const failures = new Map<string, unknown>();
    for (const adapter of chosen) {
      try {
        for (const line of adapter.setup(this.projectDir, this.options.tmbCommand)) {
          this.out(line);
          said.add(line);
        }
        wired.push(adapter);
      } catch (error) {
        failures.set(adapter.id, error);
        this.problem(`tmb could not set up ${adapter.name}: ${cleanMessageOf(error)}`, `settle what it names, then run ${this.code(`${this.programName()} init --host ${adapter.id}`)}.`, adapter.id);
      }
    }
    const earlier = this.flags.host === undefined && before.some((id) => !failures.has(id));
    if (failures.size > 0 && wired.length === 0 && !earlier) throw [...failures.values()][0];
    return { wired, failed: new Set(failures.keys()) };
  }

  /** Writes git's pre-push hook into each repo, logs what it did, and notes each repo whose gate is off. */
  private installGates(repos: RepoPolicies | null): void {
    const allExempt = repos !== null && workingRepos(repos).length === 0 && Object.values(repos).some(({ exempt }) => exempt === true);
    for (const line of installPushGates(this.projectDir, repos, this.options.tmbCommand)) {
      this.out(line);
      // The user exempted every repo, so a gate that is off is what they asked for.
      if (allExempt) continue;
      const nothing = pushGateNothingWritten(line);
      const off = nothing !== null && !nothing.gateOn;
      // The session start names another tool's hook itself, while it is there; a folder without git is a problem already.
      if (off && (nothing.anotherTools || repos === null)) this.somethingLeft = true;
      else if (off || PUSH_GATE_NOT_WRITTEN.parse(line) !== null) this.problem(line);
    }
  }

  /** Has the code graphs that are missing or behind built; the repos whose graphs the background process builds. */
  private async buildGraphs(repos: RepoPolicies | null, storedBase: string | null): Promise<readonly Repo[]> {
    const { projectDir } = this;
    // A repo with no commit has no graph to build yet: init names it, and the Human makes its first commit (trustmybot/tmb#464).
    const toBuild: Repo[] = [];
    if (repos !== null) {
      for (const name of workingRepos(repos)) {
        const repo = this.repoOfPolicy(name, repos[name]!);
        if (hasNoCommit(repo.dir)) this.sayLeft(noCommitYetLine(name));
        else if (this.needsBuild(repo)) toBuild.push(repo);
      }
    } else if (hasNoCommit(projectDir)) {
      this.sayLeft(noCommitYetLine(null));
    } else if ((storedBase ?? detectBaseBranch(projectDir)) !== null) {
      // With no base branch set, the graph is built from the one tmb detects.
      const repo = this.withStore("cannot index the code graph", (store) => resolveRepo(store, projectDir, undefined));
      if (this.needsBuild(repo)) toBuild.push(repo);
    }
    return (await this.buildInBackground(toBuild)) ? toBuild : [];
  }

  /** Logs a line on something left that the planner's session start finds by itself. */
  private sayLeft(line: string): void {
    this.out(line);
    this.somethingLeft = true;
  }

  /**
   * `current` with a pair not known to fail for each subagent role tmb ships where a host has none stored, and the hosts that
   * got one. A stored pair stays, whatever it is. Logs a line for each host whose pair is not the user's own default, with why.
   */
  private withDefaultModels(current: HostRoleModels | null, adapters: readonly HostAdapter[]): { models: HostRoleModels; hosts: HostAdapter[] } {
    let models = current ?? {};
    const hosts: HostAdapter[] = [];
    for (const adapter of adapters) {
      const unset = SUBAGENT_ROLES.filter(({ name }) => models[adapter.id]?.[name] === undefined);
      if (unset.length === 0) continue;
      const configured = adapter.defaultRoleModel?.();
      // Asking a host for its models can take seconds, so roles with the same recommendations are settled once.
      const settled = new Map<string, SetupRoleModel>();
      const chosen = unset.map(({ name }) => {
        const recommended = adapter.recommendModels?.choices(name) ?? [];
        const key = JSON.stringify(recommended);
        const result = settled.get(key) ?? setupRoleModel(adapter.id, name, configured, recommended, { projectDir: this.projectDir });
        settled.set(key, result);
        return { name, ...result };
      });
      const said = Map.groupBy(chosen.filter(({ why }) => why !== undefined), ({ pair, why }) => `${pair === undefined ? "no stored model" : roleModelText(pair)}, as ${why}`);
      for (const [text, roles] of said) this.out(`${adapter.name} runs the ${roles.map(({ name }) => name).join(" and the ")} on ${text}.`);
      const added = chosen.flatMap(({ name, pair }) => (pair === undefined ? [] : [[name, pair] as const]));
      if (added.length === 0) continue;
      models = mergedRoleModels(models, adapter.id, Object.fromEntries(added));
      hosts.push(adapter);
    }
    return { models, hosts };
  }

  /** Rewrites the agent files of `hosts` with the models the record now holds: the hosts written, the lines to log, and a problem for each host that could not be written. Never throws. */
  private writeAgentFiles(hosts: readonly HostAdapter[]): { written: HostAdapter[]; lines: string[]; failures: Leftover[] } {
    if (hosts.length === 0) return { written: [], lines: [], failures: [] };
    const fix = `settle what it names, then run ${this.code(`${this.programName()} init`)} again.`;
    const failure = (host: HostAdapter, error: string) => ({ problem: roleFilesNotWritten(error, host), fix, host: host.id, agentFiles: true });
    try {
      const writes = this.withStore("cannot write the hosts' agent files", (store) => writeRoleFiles(store, this.projectDir, hosts));
      return {
        written: writes.flatMap((write) => ("lines" in write ? [write.host] : [])),
        lines: writes.flatMap((write) => ("lines" in write ? write.lines : [])),
        failures: writes.flatMap((write) => ("error" in write ? [failure(write.host, write.error)] : [])),
      };
    } catch (error) {
      return { written: [], lines: [], failures: hosts.map((host) => failure(host, cleanMessageOf(error))) };
    }
  }

  /**
   * Writes the conflict log anew for the hosts whose files this run wrote, and returns all it names. An
   * earlier entry of another host, or of none, stays unless one of those hosts manages its file, as two hosts may
   * share a skill, and the file is no conflict now. One with no host gives way to the entry that names it.
   */
  private logConflicts(written: ReadonlySet<HostAdapter>): HostFileConflict[] {
    const { projectDir } = this;
    const found = [...written].flatMap((adapter) => (adapter.conflicts?.(projectDir) ?? []).map((conflict) => ({ ...conflict, host: adapter.id })));
    const ids = new Set([...written].map((adapter) => adapter.id));
    const inConflict = new Set(found.map((conflict) => conflict.file));
    const earlier = readConflictLog(projectDir).filter(({ host, file }) => {
      if (host !== undefined && ids.has(host)) return false;
      if (inConflict.has(file)) return host !== undefined;
      return ![...written].some((adapter) => adapter.managesFile?.(projectDir, file));
    });
    const conflicts = [...earlier, ...found];
    writeConflictLog(projectDir, conflicts);
    return conflicts;
  }

  /** Whether the repo's graph is missing, not readable as it is, or behind; one that is to be left as it is, or cannot be built yet, is said here. */
  private needsBuild(repo: Repo): boolean {
    const standing = this.withStore("cannot index the code graph", (store) => baseGraphStanding(this.projectDir, store, repo));
    if (standing.kind === "left") this.out(standing.said);
    else if (standing.kind === "unbuildable") {
      const line = this.notIndexedLine(repo, standing.said);
      this.out(line);
      this.problem(line);
    }
    else if (standing.kind === "current") this.sayCurrent(repo, standing);
    else return true;
    return false;
  }

  /**
   * Has one background process build the graphs of `repos`, which count as being built from here on;
   * whether it started. When none can start, builds them while init waits.
   */
  private async buildInBackground(repos: readonly Repo[]): Promise<boolean> {
    if (repos.length === 0) return false;
    // Looked at before the process starts, which changes both.
    const problems = new Map(repos.map((repo) => [repo, graphProblem(this.projectDir, repo.name)]));
    const usable = repos.filter((repo) => problems.get(repo) === null);
    const first = usable.filter((repo) => lacksBaseGraph(this.projectDir, repo.name));
    const pid = this.options.startGraphBuild?.() ?? null;
    if (pid === null) {
      for (const repo of repos) await this.indexWaiting(repo);
      return false;
    }
    handClaim(path.join(this.projectDir, PROJECT_DIR_NAME), pid, repos);
    // A file no build can use fails this one too: its fix is said now, not left to the first lookup.
    for (const problem of problems.values()) if (problem !== null) this.sayLeft(problem.message);
    if (usable.length === 0) return true;
    const behind = usable.filter((repo) => !first.includes(repo));
    const doctor = this.code(`${this.programName()} doctor`);
    const updating = behind.length === 0 ? "" : graphsOf(behind);
    this.out(
      first.length === 0
        ? `Updating ${updating} in the background; lookups work meanwhile, and ${doctor} shows the state.`
        : `Building ${graphsOf(first)} for the first time${updating === "" ? "" : ` and updating ${updating}`} in the background; a first graph can take minutes, lookups in its repo work once it is there, and ${doctor} shows the state.`,
    );
    return true;
  }

  /** Builds a repo's graph while init waits, saying so first: a build prints nothing until it ends. */
  private async indexWaiting(repo: Repo): Promise<void> {
    this.out(`Indexing the code graph of ${repo.name ?? "this project"}; this can take minutes.`);
    await this.indexNamingInstalls(repo);
  }

  /**
   * Indexes a repo's code graph, noting each tool the build installed: one the find order had no
   * copy of before the build and has one of after it.
   */
  private async indexNamingInstalls(repo: Repo): Promise<void> {
    const places = this.options.tools?.places ?? machinePlaces();
    if (installsOff(places.stateDir)) return this.indexCodeGraph(repo);
    const missing = () => missingTools(LANGUAGES.map((language) => language.name), places, repo.dir).offers.map((offer) => offer.tool);
    const before = missing();
    await this.indexCodeGraph(repo);
    const after = new Set(missing());
    for (const tool of before) if (!after.has(tool)) this.installedTools.add(tool);
  }

  /**
   * The hosts init wires: the one --host names, else every supported host installed, the first one
   * in host_roles first and the rest in adapter order. On a project whose host_roles is set, without --host, only the
   * installed supported hosts not yet in host_roles or whose wiring is not where setup puts it, or all installed hosts on a program change. A host
   * that is installed but not supported is skipped, unnamed. Never asks.
   */
  private chooseHosts(storedRoles: Readonly<Record<string, HostRole>> | null, switching: boolean): readonly HostAdapter[] {
    const { out, flags } = this;
    const { adapters } = this.options;
    const supportedAdapters = adapters.filter((adapter) => (this.options.supportedHostIds ?? SUPPORTED_HOST_IDS).includes(adapter.id));
    if (flags.host !== undefined) {
      const named = adapters.find((adapter) => adapter.id === flags.host);
      if (!named) throw new SetupError(`unknown host '${flags.host}'; tmb supports ${supportedHosts(supportedAdapters)}`);
      if (!named.detect().installed) throw new SetupError(`${named.name} is not installed; install it, then run ${runningName()} init again`);
      out(`Setting tmb up for ${named.name}, as --host asked.`);
      return [named];
    }

    const installed = supportedAdapters.filter((adapter) => adapter.detect().installed);
    if (installed.length === 0) {
      throw new SetupError(`no supported host is installed; tmb supports ${supportedHosts(supportedAdapters)}. Install one, then run ${runningName()} init again.`);
    }
    if (switching) {
      const configured = installed.filter((adapter) => storedRoles?.[adapter.id] !== undefined);
      if (configured.length > 0) {
        out(`Setting tmb up for ${listed(configured.map((adapter) => adapter.name))} for the program change.`);
        return configured;
      }
    }
    const wired = storedRoles === null ? [] : installed.filter((adapter) => storedRoles[adapter.id] !== undefined);
    if (wired.length > 0) {
      const added = installed.filter((adapter) => !wired.includes(adapter));
      const again = wired.filter((adapter) => adapter.needsSetup?.(this.projectDir) === true);
      if (again.length > 0) {
        out(`${listed(again.map((adapter) => adapter.name))} ${again.length === 1 ? "is" : "are"} set up here, but not wired where this tmb wires it; setting it up again${added.length === 0 ? "" : ` and adding ${listed(added.map((adapter) => adapter.name))}`}.`);
        return installed.filter((adapter) => again.includes(adapter) || added.includes(adapter));
      }
      const kept = listed(wired.map((adapter) => adapter.name));
      if (added.length === 0) {
        out(`${kept} ${wired.length === 1 ? "is" : "are"} already set up here; nothing to add. Pass --host to set one up again.`);
      } else {
        out(`${kept} ${wired.length === 1 ? "is" : "are"} already set up here; adding ${listed(added.map((adapter) => adapter.name))}.`);
      }
      return added;
    }
    if (installed.length === 1) {
      out(`Found ${installed[0]!.name}, the one supported host installed; setting tmb up for it.`);
      return installed;
    }
    const storedHost = storedRoles === null ? undefined : Object.keys(storedRoles)[0];
    const ordered = [...installed.filter((adapter) => adapter.id === storedHost), ...installed.filter((adapter) => adapter.id !== storedHost)];
    out(`Several hosts are installed (${listed(ordered.map((adapter) => adapter.name))}); setting tmb up for each. Pass --host to set up one.`);
    return ordered;
  }

  /** Ties the project to the program running init, and says so when it moved from another. */
  private tieToProgram(program: { name: string; version: string }): void {
    const { out } = this;
    const command = this.options.tmbCommand;
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) throw new SetupError(`cannot tie the project to ${program.name}: ${opened.error.message}`);
    try {
      const { from } = tieProgram(opened.store, HUMAN, { program: program.name, version: program.version, command: [...command] });
      if (from !== null && from.program !== program.name) out(`Moved this project from ${from.program} ${from.version} to ${program.name} ${program.version}.`);
      // Another version of the same program, run the same way, is recorded (trustmybot/tmb#128) but not worth a line.
      const rewired = from === null || from.program !== program.name || JSON.stringify(from.command) !== JSON.stringify([...command]);
      if (rewired) out(`This project runs ${program.name}: its hooks and tool server call ${command.join(" ")}.`);
    } finally {
      opened.store.close();
    }
  }

  /**
   * A workspace's repos, found again: each repo the scan finds is registered, with the base branch
   * its own git points at; a repo already registered keeps its policy, and one that is gone is
   * dropped. Says each change and the evidence for each new base branch. Stores and returns them.
   */
  private registerRepos(stored: RepoPolicies | null, scan: Scan): RepoPolicies {
    const { projectDir, out } = this;
    const before = stored ?? {};
    const found = scan.repos;
    const repos: RepoPolicies = {};
    out(`This folder is not a git work tree, so it is a workspace: its repos share one record.`);
    // A repo gone from the scan may be one of the new folders, renamed or moved: its first commit tells.
    const gone = Object.keys(before).filter((name) => before[name]!.git !== false && !found.includes(name) && !scan.folders.includes(name));
    const renamed = new Set<string>();
    for (const name of found) {
      const kept = before[name];
      if (kept !== undefined && kept.git !== false) {
        repos[name] = kept;
        out(`  ${repoPolicyLine(name, kept)}`);
        continue;
      }
      const from = this.renamedFrom(name, gone.filter((other) => !renamed.has(other)));
      if (from !== null) {
        repos[name] = before[from]!;
        renamed.add(from);
        continue;
      }
      const detected = detectBaseBranchWithEvidence(repoDirOf(projectDir, name));
      // A scanned repo is a git work tree, so a base branch is always found; the fallback keeps the type honest.
      const base = detected?.branch ?? FALLBACK_BASE_BRANCH;
      const found = detectChecks(repoDirOf(projectDir, name));
      // Nobody judges the checks here, so only what the repo names and can run is stored; the rest is named for the planner.
      const { checks, leftOut } = storableChecks(found);
      repos[name] = { base_branch: base, checks };
      out(`  Added repo ${name}: base branch ${base}, from ${detected?.from ?? "the fallback"}.`);
      if (leftOut.length > 0) out(`  Checks found in ${name} and not stored: ${leftOut.join("; ")}.`);
      for (const note of found.notes) out(`  Checks of ${name}: ${note}.`);
    }
    // A folder that is no repo is recorded and left alone: no hook, no task, no graph.
    for (const name of scan.folders) {
      repos[name] = { git: false };
      out(before[name]?.git === false ? `  ${repoPolicyLine(name, repos[name]!)}` : `  Recorded folder ${name}: it is not a repo, so tmb does no work in it.`);
    }
    for (const name of Object.keys(before)) {
      if (repos[name] !== undefined || renamed.has(name)) continue;
      out(before[name]!.git === false ? `  Dropped folder ${name}: it is no longer in this folder.` : `  Dropped repo ${name}: it is no longer a repo in this folder.`);
    }
    if (found.length === 0) out(`  No repo found: tmb looks for git repos up to two folders down. Clone one here and run ${runningName()} init again.`);
    this.storeAnswers({ repos });
    return repos;
  }

  /**
   * The gone repo a new folder of the workspace is, renamed or moved: the one gone repo whose row holds the
   * folder's root commit. Its row then takes the new name, keeping its id and every record that names it, and
   * init says so. Null, and the folder is added as a new repo, when the folder has no commit, no gone repo
   * matches, or several do (init then names them and picks none), or the record already holds a row of the
   * new name. A repo still in the scan is never gone, so a second clone of it is never taken for it.
   */
  private renamedFrom(name: string, gone: readonly string[]): string | null {
    if (gone.length === 0) return null;
    const root = rootCommit(repoDirOf(this.projectDir, name));
    if (root === null) return null;
    return this.withStore("cannot find the workspace's renamed repos", (store) => {
      const matches = gone.filter((other) => store.repoRootCommit(other) === root);
      const short = root.slice(0, 7);
      if (matches.length > 1) {
        this.out(`  Did not rename a repo to ${name}: the gone repos ${listed(matches)} all have its first commit ${short}, so tmb picked none.`);
        return null;
      }
      const from = matches[0];
      if (from === undefined || store.findRepo(name) !== null) return null;
      store.renameRepo(HUMAN, from, name);
      this.out(`  Renamed repo ${from} to ${name}: the same first commit ${short}.`);
      return from;
    });
  }

  /** Runs `work` on the project's store, and closes it; `failing` says what cannot be done when the store does not open. */
  private withStore<T>(failing: string, work: (store: Store) => T): T {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) throw new SetupError(`${failing}: ${opened.error.message}`);
    try {
      return work(opened.store);
    } finally {
      opened.store.close();
    }
  }

  /**
   * Gives the record a repos row for the project folder and for each repo of a workspace, so the
   * records that belong to a repo name it by foreign key (trustmybot/tmb#466). A folder that is no
   * repo gets none. A row already there is kept, so a second init adds none. A row that holds no root
   * commit takes its folder's once the folder has one, so a later rename is known by it.
   */
  private recordRepoRows(repos: RepoPolicies | null): void {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) throw new SetupError(`cannot record the project's repos: ${opened.error.message}`);
    const store = opened.store;
    try {
      const names = Object.keys(repos ?? {}).filter((name) => repos![name]!.git !== false);
      store.transaction(() => {
        store.registerRepoRoot(HUMAN, null, rootCommit(this.projectDir));
        for (const name of names) store.registerRepoRoot(HUMAN, name, rootCommit(repoDirOf(this.projectDir, name)));
      });
    } finally {
      store.close();
    }
  }

  /**
   * Gives each task made before the project became a workspace the repo the evidence names, and says
   * each; its runs and checks follow it. A task the evidence leaves open is named for the Human (trustmybot/tmb#257).
   */
  private giveOldTasksRepos(repos: RepoPolicies): void {
    const { projectDir, out } = this;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return;
    try {
      const { given, left } = giveTasksTheirRepos(opened.store, HUMAN, projectDir, repos);
      if (given.length + left.length === 0) return;
      out(`  Tasks made before this was a workspace: ${given.length} given their repo, ${left.length} left with none.`);
      for (const gave of given) out(`  Gave task ${gave.task} its repo ${gave.repo}: ${gave.from}.`);
      if (left.length > 0) {
        out(`  ${left.length === 1 ? "1 task names" : `${left.length} tasks name`} no repo: nothing shows one repo ${left.length === 1 ? "it was" : "each was"} cut in (${left.map((task) => task.id).join(", ")}). \`tmb doctor\` lists ${left.length === 1 ? "it" : "them"}.`);
      }
    } finally {
      opened.store.close();
    }
  }

  /**
   * Makes a folder that holds no repo into one, so the project is a single repo. Only called when the
   * folder is in no git work tree, holds no repo below it and the record registers none: init never
   * runs git init over repos it found. A folder that held nothing at all also gets an empty first
   * commit, under the Human's own git identity, so work can start (trustmybot/tmb#464); one with files
   * gets none, as the files are the Human's to commit.
   */
  private initGit(): void {
    const empty = readdirSync(this.projectDir).length === 0;
    const result = runGit(this.projectDir, ["init", "--quiet"]);
    // Without git, init goes on as it always has: the project works, with the push gate off.
    if (!result.ok) {
      const line = `This folder holds no git repo, and git init could not run in it (${withoutKeys(result.stderr || result.stdout) || "no output"}); tmb goes on without git.`;
      this.out(line);
      this.problem(line);
      return;
    }
    if (!empty) {
      this.out("This folder held no git repo, so tmb ran git init in it: it is a project of one repo.");
      return;
    }
    const commit = runGit(this.projectDir, ["commit", "--allow-empty", "--quiet", "-m", "first commit"]);
    if (commit.ok) {
      this.out("This folder was empty, so tmb ran git init and made an empty first commit in it: it is a project of one repo.");
      return;
    }
    // The commit is a convenience: without it init goes on, and its line below says the user makes the first commit.
    this.out(`This folder was empty, so tmb ran git init in it: it is a project of one repo. The empty first commit failed (${withoutKeys(gitFailure(commit))}), so the user makes the first commit.`);
  }

  /** `hosts`, each that tells how to start it as the project stands now with those ways; what it answered goes to the log. */
  private async withWays(hosts: readonly ReadyHost[]): Promise<ReadyHost[]> {
    const asked: ReadyHost[] = [];
    for (const host of hosts) {
      const start = await this.attempt(`tell how to start ${host.adapter.name}`, () => host.adapter.startNow?.(this.projectDir), undefined);
      if (start !== undefined) this.out(start.said);
      asked.push(start === undefined ? host : { ...host, ways: start.ways });
    }
    return asked;
  }

  /** The log's lines on a host this run wired: how to start it, when those steps are needed again, and what the planner settles after. */
  private sayReady(host: ReadyHost, leftovers: readonly Leftover[]): void {
    const { out } = this;
    out(`tmb is set up for ${host.adapter.name}. Next:`);
    for (const line of [...startLines(host), ...(host.adapter.startNotes ?? []).map((note) => `  ${note}`)]) out(line);
    if (leftovers.length === 0) return;
    out(`Left for the planner to settle with the user, for ${host.adapter.name}:`);
    for (const { problem, fix } of leftovers) out(`  - ${problem} Fix: ${fix}`);
  }

  /**
   * The tools the repo's languages still miss after the build, which installs the ones it can
   * (CODE_GRAPH.md, "Where a language's tool comes from"): one line per language, saying what falls back
   * and the one action that fixes it. A tool the build installed is not missing, so it gets no line; a
   * failed install or installs turned off still does. Nor does one the background build of `building`
   * installs itself, for a language those graphs already hold. It asks nothing and downloads nothing itself (2_ONBOARD.md). A language's own command is never offered: it is named, as tmb
   * installs no language.
   */
  private nameMissingTools(building: readonly Repo[]): void {
    const { out } = this;
    const places = this.options.tools?.places ?? machinePlaces();
    for (const tool of this.installedTools) out(`Installed ${tool}, a language tool the code graph uses.`);
    // A language with little of the code is left to `tools` and doctor.
    // A first graph has nothing to read yet, and its file is the background process's to make.
    const first = building.filter((repo) => lacksBaseGraph(this.projectDir, repo.name));
    const languages = warnedLanguages(this.projectDir, new Set(first.map(({ name }) => name)));
    if (languages === null || languages.length === 0) return;
    const { offers, notes } = missingTools(languages, places);
    const falls = "its calls are resolved name-based, so the code graph's answers for it are less precise";
    // A note reads "<language>: <missing>; <fix>, as <program> installs no language; name-based resolution makes its edges":
    // the line says the fix and the fallback once itself, so it keeps only what is missing.
    for (const note of notes) {
      const at = note.indexOf(": ");
      const language = note.slice(0, at);
      const [why = "", ...rest] = note.slice(at + 2).split("; ");
      const missing = [why, ...rest.filter((part) => !part.includes("installs no language") && !part.startsWith("name-based resolution"))].join("; ");
      this.sayLeft(`${language}: ${missing}; ${falls}. Install ${language}'s own toolchain to fix that.`);
    }
    const off = installsOff(places.stateDir);
    const command = this.code(`${this.programName()} tools install`);
    const installed = new Set(off ? [] : building.flatMap((repo) => (first.includes(repo) ? [] : (graphLanguages(this.projectDir, repo.name).languages ?? []))));
    for (const offer of offers) {
      if (offer.languages.some((language) => installed.has(language))) continue;
      // With installs off, the reason's own advice to run `tools install` would not work: only what is missing is kept.
      const line = off
        ? `${offer.why.split(/[:;] /)[0]}, so its calls are resolved name-based; installs are off on this machine, so install ${offer.tool} yourself.`
        : `${offer.why.split("; ").filter((part) => !part.includes("tools install`")).join("; ")}; ${falls}. Run ${command} to install ${offer.tool}.`;
      this.sayLeft(`${languageList(offer.languages)}: ${line}`);
    }
    const stuck = lackingRuntime(languages, places);
    if (stuck.length > 0) this.sayLeft(`${languageList(stuck)}: no \`node\` or \`bun\` on PATH to run the TypeScript compiler; ${falls}. Install Node.js or Bun; the next lookup of the code graph then rebuilds it.`);
  }
}
