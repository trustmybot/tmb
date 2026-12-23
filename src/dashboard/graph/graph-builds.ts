// Code graph builds the Human starts from the dashboard. Each runs `tmb dashboard --build-graph`, in
// no help, in the project folder as a child process of this dashboard's own executable, so the
// dashboard keeps answering while it runs: one repo with --repo, or every repo in one run. The builds
// run one after another, and their state lives in this process only.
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

/** How a build runs a command: in the project folder, with its exit code and its output. */
export type BuildRunner = (command: readonly string[], cwd: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** One repo's outcome of an index run: built, or failed with why. */
export type RepoOutcome = { ok: true } | { ok: false; reason: string };

/**
 * Indexes the one repo `repo` names, or, null, every repo of the project in one run, and tells each
 * repo's outcome by its name. The only place a build touches the code graph: today a child process,
 * later a direct call of the engine's index, by swapping this one function.
 */
export type Indexer = (repo: string | null, rebuild: boolean) => Promise<(repo: string | null) => RepoOutcome>;

/** The graph reads' side of each build: the turn it takes among them, and what it tells them as it starts and ends. */
export type BuildHooks = {
  /** Runs `start` in a turn of the graph reads' queue, so no read updates a graph while the build takes it. */
  turn: (start: () => void) => Promise<void>;
  started: (repo: Repo, since: string) => void;
  ended: (repo: Repo) => void;
};

/** How many of a failed build's last output lines its reason keeps. */
export const REASON_LINES = 12;

/** The command that runs this tmb: the executable, plus the entry file when run from source. */
export function ownCommand(main: string = process.argv[1] ?? "", execPath: string = process.execPath): string[] {
  return main === "" || isCompiledEntry(main) ? [execPath] : [execPath, main];
}

/**
 * The command a build runs: for the one repo `repo` names, or, null, for the project's repo or every
 * repo of the workspace. A run that leaves a graph as it is exits 0, and only the outcome it prints
 * tells that from a build.
 */
export function indexCommand(repo: string | null, rebuild: boolean, self: readonly string[] = ownCommand()): string[] {
  return [...self, "dashboard", "--build-graph", ...(repo === null ? [] : ["--repo", repo]), ...(rebuild ? ["--rebuild"] : [])];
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
  // Bun hands a child the environment tmb started with unless given the one it has now.
  const child = Bun.spawn([...command], { cwd, env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { exitCode, stdout, stderr };
};

/** One repo's outcome in a build's answer: its stats, `skipped` with why, or `error`. */
type IndexOutcome = { repo: string | null; error?: string; skipped?: string };

/** A build's answer as a list of outcomes, one object in a project of one repo; null when it is not that. */
function outcomesOf(stdout: string): IndexOutcome[] | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.every((item) => typeof item === "object" && item !== null && "repo" in item) ? (list as IndexOutcome[]) : null;
  } catch {
    return null;
  }
}

/**
 * The indexer that runs a build as a child process in `projectDir`, so the dashboard keeps
 * answering while it runs: with --repo for one repo, and reading the answer so each repo's outcome is
 * told apart. A run that gives no outcome for a repo fails it, whatever its exit code: with its last
 * lines when it exits non-zero, else saying it gave no result.
 */
export function childIndexer(projectDir: string, run: BuildRunner = runChild, self: () => readonly string[] = ownCommand): Indexer {
  return async (repo, rebuild) => {
    const { exitCode, stdout, stderr } = await run(indexCommand(repo, rebuild, self()), projectDir);
    const outcomes = outcomesOf(stdout);
    const noOutcome = (name: string | null) =>
      exitCode === 0 ? `the build gave no result for ${name ?? "the project's repo"}` : lastLines(`${stdout}\n${stderr}`) || `the build exited ${exitCode} and printed nothing`;
    return (name) => {
      const outcome = outcomes?.find((o) => o.repo === name);
      if (outcome === undefined) return { ok: false, reason: noOutcome(name) };
      if (outcome.error !== undefined) return { ok: false, reason: outcome.error };
      if (outcome.skipped !== undefined) return { ok: false, reason: `not built: ${outcome.skipped}` };
      return { ok: true };
    };
  };
}

const nameOf = (repo: Repo) => repo.name ?? "the project's repo";

export class GraphBuilds {
  private chain: Promise<void> = Promise.resolve();
  private readonly builds = new Map<string, GraphBuild>();
  private hooks: BuildHooks = { turn: async (start) => start(), started: () => {}, ended: () => {} };

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    /** How a build indexes; a test hands one that holds the build open. */
    private readonly index: Indexer = childIndexer(projectDir),
    private readonly now: () => number = Date.now,
  ) {}

  /** Joins the builds to the graph reads: each build's turn among them, and its start and end. */
  attach(hooks: BuildHooks): void {
    this.hooks = hooks;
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
   * Every repo in one build run in the project folder. A repo already queued or running, or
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

  /** Why `repo` cannot be built now, as a build would refuse or skip it; null when it can. */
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

  /**
   * Indexes `repos`: the one `named`, or, null, every repo of the project in one run. It marks them
   * running in a turn of the graph reads, so a read that may update one of their graphs has ended
   * before it, and every read after it finds them busy and updates none.
   */
  private async build(repos: readonly Repo[], named: string | null, rebuild: boolean): Promise<void> {
    await this.hooks.turn(() => {
      const since = this.stamp();
      for (const repo of repos) {
        this.builds.set(repoKey(repo), { repo: repo.name, state: "running", since, rebuild });
        this.hooks.started(repo, since);
      }
    });
    let outcome: (repo: string | null) => RepoOutcome;
    try {
      outcome = await this.index(named, rebuild);
    } catch (error) {
      const reason = `the build could not start: ${error instanceof Error ? error.message : String(error)}`;
      outcome = () => ({ ok: false, reason });
    }
    for (const repo of repos) {
      const ended = outcome(repo.name);
      this.builds.set(repoKey(repo), ended.ok ? { repo: repo.name, state: "succeeded", endedAt: this.stamp() } : { repo: repo.name, state: "failed", endedAt: this.stamp(), reason: ended.reason });
      this.hooks.ended(repo);
    }
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }
}
