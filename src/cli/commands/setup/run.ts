// What a setup run works with: the project it works on, where it writes, and its way into the
// project's record.
import path from "node:path";
import { addToForeignHook, baseGraphStanding, buildClaimed, cleanMessageOf, completeConfigFile, foreignHooks, GraphUnusable, HandlerError, LeftToNewerReader, notReadSummary, openProjectStore, PROJECT_DIR_NAME, readSettings, removeRetiredSettings, type Repo, repoDirOf, type RepoPolicies, type RepoPolicy, runningName, SETTING_NAMES, settingLines, type Settings, type SettingValues, waitForClaim, writeSetting } from "../../../engine/index.ts";
import type { HostAdapter, Leftover } from "../../../adapters/index.ts";
import { HUMAN, Paint } from "../../program/index.ts";
import { wiredProgramAt } from "../../updates/index.ts";
import { CONFIG_FILE } from "./lines.ts";
import { DEFAULT_PROGRAM_NAME, type SetupFlags, SetupError, type SetupOptions } from "./options.ts";

export const NO_SETTINGS: Settings = { host_roles: null, role_hosts: null, base_branch: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, account: null, wake_from: null, attribution: null, issue_remote: null, pr_merger: null, pr_tests: null, tmb_files: null, types: null, fields: null, required: null, dashboard: null, botob: null };

export abstract class SetupRun {
  protected readonly projectDir: string;
  protected readonly flags: SetupFlags;
  protected readonly out: (line: string) => void;
  /** What failed without stopping the run, each with its fix, for the planner. */
  protected readonly problems: Leftover[] = [];

  constructor(protected readonly options: SetupOptions) {
    this.projectDir = options.projectDir;
    this.flags = options.flags;
    this.out = options.out;
  }

  /** Throws SetupError or SettingError, before writing anything when it can; resolves to what the command's exit status needs, if anything. */
  abstract run(): Promise<unknown>;

  /** Runs a step the planner can read its prompt without: a failure is kept as a problem, and the run goes on with `otherwise`. `what` is the step as "tmb could not …". */
  protected async attempt<T>(what: string, step: () => T | Promise<T>, otherwise: T): Promise<T> {
    try {
      return await step();
    } catch (error) {
      this.problem(`tmb could not ${what}: ${cleanMessageOf(error)}`);
      return otherwise;
    }
  }

  /** Keeps a problem for the planner; `host` is the id of the host it is about, when it is about one. */
  protected problem(problem: string, fix: string = `settle what it names, then run ${this.code(`${this.programName()} init`)} again.`, host?: string): void {
    this.problems.push({ problem: /[.!?]$/.test(problem) ? problem : `${problem}.`, fix, ...(host === undefined ? {} : { host }) });
  }

  /** The name of the program running setup, as the commands it names are written. */
  protected programName(): string {
    return this.options.program?.name ?? runningName();
  }

  /** A command to run or text to send, painted when the output may be coloured. */
  protected readonly code = (text: string): string => `\`${new Paint(this.options.colour === true).command(text)}\``;

  /** The settings stored so far; null when the project has no record yet. */
  protected storedSettings(): Settings | null {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) {
      if (opened.error.failure === "missing") return null;
      throw new SetupError(`cannot ${opened.error.failure === "unwritable" ? "open" : "read"} the record: ${opened.error.message}`);
    }
    try {
      return readSettings(opened.store);
    } finally {
      opened.store.close();
    }
  }

  /** Records each answer that differs from the stored one; returns how many it recorded. */
  protected storeAnswers(answers: Partial<SettingValues>): number {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) throw new SetupError(`cannot store the settings: ${opened.error.message}`);
    try {
      // All or none: a setting refused late leaves the ones before it as they were.
      return opened.store.transaction(() => {
        let recorded = 0;
        for (const name of SETTING_NAMES) {
          const value = answers[name];
          if (value === undefined) continue;
          if (writeSetting(opened.store, HUMAN, name, value)) recorded++;
        }
        return recorded;
      });
    } finally {
      opened.store.close();
    }
  }

  /** Adds the lines the config file lacks for the settings left unset, and logs when it did. */
  protected completeSettingsFile(): void {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) throw new SetupError(`cannot complete the config file: ${opened.error.message}`);
    try {
      if (completeConfigFile(opened.store)) this.out(`Wrote ${this.code(CONFIG_FILE)} with a line for every setting; no value changed.`);
    } finally {
      opened.store.close();
    }
  }

  /** Takes the settings tmb no longer has out of the config file, and logs which; returns the line it logged, null when there was none. */
  protected removeRetiredSettings(): string | null {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) throw new SetupError(`cannot clean the config file: ${opened.error.message}`);
    try {
      const removed = removeRetiredSettings(opened.store);
      if (removed.length === 0) return null;
      const line = `Removed from ${this.code(CONFIG_FILE)} what tmb no longer uses: ${removed.join(", ")}.`;
      this.out(line);
      return line;
    } finally {
      opened.store.close();
    }
  }

  /** Hands the project's shared folders to each host's adapter, so the worktrees the host makes link them too. */
  protected shareFolders(adapters: readonly HostAdapter[], folders: readonly string[]): void {
    for (const adapter of adapters) for (const line of adapter.shareFolders?.(this.projectDir, folders) ?? []) this.out(line);
  }

  /** Prints the settings in force and how many changes this run recorded. */
  protected printSettings(recorded: number): void {
    const { out } = this;
    out("Settings in the record:");
    for (const line of settingLines(this.storedSettings() ?? NO_SETTINGS)) out(`  ${line}`);
    out(recorded === 0 ? "No setting changed, so nothing was recorded." : `Recorded ${recorded} change${recorded === 1 ? "" : "s"} in the record's setting changes.`);
  }

  /**
   * Indexes a repo's base branch into its code graph once no other process builds the project's graphs,
   * unless that one left it current; a repo that cannot be indexed yet is told why, and the run goes on.
   */
  protected async indexCodeGraph(repo: Repo): Promise<void> {
    const { projectDir, out } = this;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) throw new SetupError(`cannot index the code graph: ${opened.error.message}`);
    const of = repo.name ? ` of ${repo.name}` : "";
    const { claimed, waited } = await waitForClaim(path.join(projectDir, PROJECT_DIR_NAME), () => [repo]);
    try {
      const standing = waited ? baseGraphStanding(projectDir, opened.store, repo) : null;
      if (standing?.kind === "current") return this.sayCurrent(repo, standing);
      const stats = await buildClaimed(projectDir, opened.store, repo, claimed, { rebuild: false, installTools: true, places: this.options.tools?.places });
      const what = repo.name ? `of ${repo.name} from ${stats.baseBranch}` : `of ${stats.baseBranch}`;
      out(`Indexed the code graph ${what} at ${stats.commit.slice(0, 12)}: ${stats.files} files, ${stats.symbols} symbols, ${stats.functions} functions; ${stats.notParsed} ${stats.notParsed === 1 ? "file" : "files"} not parsed${notReadSummary(stats.notRead) === "" ? "" : `; ${notReadSummary(stats.notRead)}`}.`);
    } catch (error) {
      // The settings are stored by now, and init run again builds the graph, so a failed index never fails the run.
      const message = cleanMessageOf(error);
      // Both say themselves what is wrong and what comes next.
      if (error instanceof LeftToNewerReader || error instanceof GraphUnusable) return out(message);
      const said =
        error instanceof HandlerError
          ? this.notIndexedLine(repo, message)
          : `The code graph${of} could not be indexed now (${message}); run ${this.code(`${this.programName()} init`)} again to build it.`;
      out(said);
      this.problem(said);
    } finally {
      claimed.release();
      opened.store.close();
    }
  }

  /** What init says of a repo whose graph has nothing to be built from yet. */
  protected notIndexedLine(repo: Repo, why: string): string {
    return `The code graph${repo.name === null ? "" : ` of ${repo.name}`} is not indexed yet: ${why}. Once the base branch has a commit, run ${this.code(`${this.programName()} init`)} again to build it.`;
  }

  protected sayCurrent(repo: Repo, { baseBranch, commit }: { baseBranch: string; commit: string }): void {
    this.out(`The code graph${repo.name === null ? "" : ` of ${repo.name}`} is current with ${baseBranch} at ${commit.slice(0, 12)}.`);
  }

  /**
   * A pre-push hook that is another tool's, as husky and lefthook write, leaves the push gate off
   * (trustmybot/tmb#184). On the Human's yes, `init --add-push-gate`, tmb adds its one line first in
   * each. A hook in another language is left alone: tmb says how to call the gate from it.
   */
  protected gateForeignHooks(repos: RepoPolicies | null): void {
    const { projectDir, out } = this;
    const hooks = foreignHooks(projectDir, repos);
    if (hooks.length === 0) return;
    const program = this.tiedProgramName() ?? this.options.program?.name ?? DEFAULT_PROGRAM_NAME;
    for (const hook of hooks) out(addToForeignHook(hook, program, projectDir));
  }

  /** The program the project's wiring calls, by name, as the line tmb adds to another tool's hook calls it. */
  private tiedProgramName(): string | null {
    return wiredProgramAt(this.projectDir, this.options.adapters)?.program ?? null;
  }

  /** A workspace repo as the code graph indexes it. */
  protected repoOfPolicy(name: string, policy: RepoPolicy): Repo {
    return { name, dir: repoDirOf(this.projectDir, name), baseBranch: policy.base_branch ?? null, checks: policy.checks ?? [] };
  }
}
