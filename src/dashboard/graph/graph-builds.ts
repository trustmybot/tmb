// Code graph builds the Human starts from the dashboard. Each runs `tmb index` in the project folder
// as a child process of this dashboard's own executable, so the dashboard keeps answering while it
// runs: one repo with --repo, or every repo in one run. The builds run one after another, and their
// state lives in this process only.
import { baseBranchOf, baseCommit, HandlerError, isCompiledEntry, type Repo, resolveRepo, type Store, workingRepos, workspaceRepos } from "../../engine/index.ts";
import { HttpError, type Json } from "../http/index.ts";

/** The key a repo's build and status are kept under: its name, or "." for the project folder. */
export const repoKey = (repo: Repo) => repo.name ?? ".";

/**
 * One repo's build as GET /api/graph/builds answers it: `idle` when the dashboard started none,
 * `queued` behind another, `running` since when, `succeeded` or `failed` when it ended, a failure
 * with the build's last output lines as its reason. `repo` is null in a project of one repo.
 */
export type GraphBuild =
  | { repo: string | null; state: "idle" }
  | { repo: string | null; state: "queued"; since: string; rebuild: boolean }
  | { repo: string | null; state: "running"; since: string; rebuild: boolean }
  | { repo: string | null; state: "succeeded"; endedAt: string }
  | { repo: string | null; state: "failed"; endedAt: string; reason: string };

/** What POST /api/graph/build answers for each repo it names: the build it started, or why it started none. */
export type BuildAnswer = { repo: string | null; started: boolean; state: GraphBuild["state"]; message: string };

/** How a build runs: the command, in the project folder, with its exit code and its output. */
export type BuildRunner = (command: readonly string[], cwd: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** How many of a failed build's last output lines its reason keeps. */
export const REASON_LINES = 12;

/** The command that runs this tmb: the executable, plus the entry file when run from source. */
export function ownCommand(main: string = process.argv[1] ?? "", execPath: string = process.execPath): string[] {
  return main === "" || isCompiledEntry(main) ? [execPath] : [execPath, main];
}

/**
 * The `tmb index` command a build runs: for the one repo `repo` names, or, null, for the project's
 * repo or every repo of the workspace, then with --json so each repo's outcome can be told apart.
 */
export function indexCommand(repo: string | null, rebuild: boolean, self: readonly string[] = ownCommand()): string[] {
  return [...self, "index", ...(repo === null ? ["--json"] : ["--repo", repo]), ...(rebuild ? ["--rebuild"] : [])];
}

/** The last `count` lines of `output` that hold text. */
export function lastLines(output: string, count: number = REASON_LINES): string {
  return output
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .slice(-count)
    .join("\n");
}

export const runChild: BuildRunner = async (command, cwd) => {
  const child = Bun.spawn([...command], { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exitCode, stdout, stderr };
};

/** One repo's outcome in `tmb index --json`'s answer: its stats, `skipped` with why, or `error`. */
type IndexOutcome = { repo: string | null; error?: string; skipped?: string };

/** `tmb index --json`'s answer as a list of outcomes, one object in a project of one repo; null when it is not that. */
function outcomesOf(stdout: string): IndexOutcome[] | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.every((item) => typeof item === "object" && item !== null && "repo" in item) ? (list as IndexOutcome[]) : null;
  } catch {
    return null;
  }
}

const nameOf = (repo: Repo) => repo.name ?? "the project's repo";

export class GraphBuilds {
  private chain: Promise<void> = Promise.resolve();
  private readonly builds = new Map<string, GraphBuild>();
  private readonly ended: Array<(key: string) => void> = [];

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    /** How a build runs; a test hands one that holds the build open. */
    private readonly run: BuildRunner = runChild,
    private readonly now: () => number = Date.now,
    private readonly self: () => readonly string[] = ownCommand,
  ) {}

  /** Calls `listener` with a repo's key each time one of its builds ends. */
  onEnd(listener: (key: string) => void): void {
    this.ended.push(listener);
  }

  /** The running build of the repo under `key`, or null. */
  runningOf(key: string): { since: string } | null {
    const build = this.builds.get(key);
    return build?.state === "running" ? { since: build.since } : null;
  }

  /** Whether the repo under `key` has a build queued or running, so a read must not build it too. */
  busy(key: string): boolean {
    const state = this.builds.get(key)?.state;
    return state === "queued" || state === "running";
  }

  /** Every repo the dashboard can build, each with its build: the workspace's working repos, or the project's one. */
  list(): GraphBuild[] {
    return this.repos().map((repo) => this.builds.get(repoKey(repo)) ?? { repo: repo.name, state: "idle" });
  }

  /**
   * Starts the builds `body` asks for: `{ repo }` for one repo, none named in a project of one repo,
   * or `{ all: true }` for every repo; `rebuild` reparses every file. A repo whose build is queued or
   * running starts nothing and says so; a repo with no commit cannot be built, refused alone, skipped in `all`.
   */
  start(body: Json): { builds: BuildAnswer[] } {
    const rebuild = body.rebuild === undefined ? false : body.rebuild;
    if (typeof rebuild !== "boolean") throw new HttpError(400, "invalid_input", "rebuild must be true or false");
    if (body.all !== undefined && typeof body.all !== "boolean") throw new HttpError(400, "invalid_input", "all must be true or false");
    if (body.repo !== undefined && typeof body.repo !== "string") throw new HttpError(400, "invalid_input", "repo must be a repo's name");
    if (body.all === true && body.repo !== undefined) throw new HttpError(400, "invalid_input", "name a repo or ask for all, not both");
    if (body.all === true) return { builds: this.startAll(rebuild) };
    const named = body.repo === undefined || body.repo === "" ? undefined : body.repo;
    return { builds: [this.startOne(resolveRepo(this.store, this.projectDir, named), rebuild)] };
  }

  private repos(): Repo[] {
    const repos = workspaceRepos(this.store);
    if (repos === null) return [resolveRepo(this.store, this.projectDir, undefined)];
    return workingRepos(repos).map((name) => resolveRepo(this.store, this.projectDir, name));
  }

  /** One repo's build with --repo, or the project's own in a project of one repo; a repo that cannot be built is refused. */
  private startOne(repo: Repo, rebuild: boolean): BuildAnswer {
    const already = this.already(repo);
    if (already !== null) return already;
    const unbuildable = this.unbuildable(repo);
    if (unbuildable !== null) throw new HandlerError("refused", unbuildable);
    this.queue(repo, rebuild);
    this.chain = this.chain.then(() => this.build([repo], repo.name, rebuild));
    return { repo: repo.name, started: true, state: "queued", message: `building the code graph of ${nameOf(repo)}` };
  }

  /**
   * Every repo in one `tmb index` run in the project folder. A repo already queued or running, or
   * with nothing to build, is answered as it is; the run builds the others, and none starts when
   * there are none.
   */
  private startAll(rebuild: boolean): BuildAnswer[] {
    const answers: BuildAnswer[] = [];
    const run: Repo[] = [];
    for (const repo of this.repos()) {
      const already = this.already(repo);
      const unbuildable = already === null ? this.unbuildable(repo) : null;
      if (already !== null) answers.push(already);
      else if (unbuildable !== null) answers.push({ repo: repo.name, started: false, state: this.builds.get(repoKey(repo))?.state ?? "idle", message: unbuildable });
      else {
        this.queue(repo, rebuild);
        run.push(repo);
        answers.push({ repo: repo.name, started: true, state: "queued", message: `building the code graph of ${nameOf(repo)}` });
      }
    }
    if (run.length > 0) this.chain = this.chain.then(() => this.build(run, null, rebuild));
    return answers;
  }

  /** The answer for a repo whose build is queued or running already, which starts nothing; null when none is. */
  private already(repo: Repo): BuildAnswer | null {
    const held = this.builds.get(repoKey(repo));
    if (held === undefined || (held.state !== "queued" && held.state !== "running")) return null;
    return { repo: repo.name, started: false, state: held.state, message: `the code graph of ${nameOf(repo)} is already ${held.state === "running" ? "being built" : "queued to build"}` };
  }

  private queue(repo: Repo, rebuild: boolean): void {
    this.builds.set(repoKey(repo), { repo: repo.name, state: "queued", since: this.stamp(), rebuild });
  }

  /** Why `repo` cannot be built now, as `tmb index` would refuse or skip it; null when it can. */
  private unbuildable(repo: Repo): string | null {
    try {
      const branch = baseBranchOf(repo);
      if (baseCommit(repo.dir, branch) === null) return `${nameOf(repo)} has no commit on its base branch ${branch} yet, so it has no code to build a graph from`;
      return null;
    } catch (error) {
      if (error instanceof HandlerError) return error.message;
      throw error;
    }
  }

  /** Runs `tmb index` for `repos`: with --repo `named`, or, null, for every repo of the project in one run. */
  private async build(repos: readonly Repo[], named: string | null, rebuild: boolean): Promise<void> {
    const since = this.stamp();
    for (const repo of repos) this.builds.set(repoKey(repo), { repo: repo.name, state: "running", since, rebuild });
    let ended: (repo: Repo) => GraphBuild;
    try {
      const { exitCode, stdout, stderr } = await this.run(indexCommand(named, rebuild, this.self()), this.projectDir);
      const outcomes = named === null ? outcomesOf(stdout) : null;
      const failed = (reason: string) => ({ state: "failed" as const, endedAt: this.stamp(), reason });
      const whole = exitCode === 0 ? { state: "succeeded" as const, endedAt: this.stamp() } : failed(lastLines(`${stdout}\n${stderr}`) || `the build exited ${exitCode} and printed nothing`);
      ended = (repo) => {
        const outcome = outcomes?.find((o) => o.repo === repo.name);
        if (outcome === undefined) return { repo: repo.name, ...whole };
        if (outcome.error !== undefined) return { repo: repo.name, ...failed(outcome.error) };
        if (outcome.skipped !== undefined) return { repo: repo.name, ...failed(`not built: ${outcome.skipped}`) };
        return { repo: repo.name, state: "succeeded", endedAt: this.stamp() };
      };
    } catch (error) {
      const reason = `the build could not start: ${error instanceof Error ? error.message : String(error)}`;
      ended = (repo) => ({ repo: repo.name, state: "failed", endedAt: this.stamp(), reason });
    }
    for (const repo of repos) {
      this.builds.set(repoKey(repo), ended(repo));
      for (const listener of this.ended) listener(repoKey(repo));
    }
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }
}
