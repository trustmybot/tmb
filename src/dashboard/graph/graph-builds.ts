// Every code graph build of the dashboard, whoever asked for it: a page's read, a repo's button or
// "Index all repos". Each runs `tmb dashboard --build-graph`, in no help, in the project folder as a
// child process of this dashboard's own executable, so the dashboard keeps answering while it runs. A
// build is of one repo, and builds run one after another; a request for a repo whose build is queued
// or running joins it. Their state lives in this process only.
import { stripVTControlCharacters } from "node:util";
import { baseBranchOf, baseCommit, baseLayerState, HandlerError, isCompiledEntry, type Repo, resolveRepo, type Store, workingRepos, workspaceRepos } from "../../engine/index.ts";
import { HttpError, type Json } from "../http/index.ts";

/** The key a repo's build and status are kept under: its name, or "." for the project folder. */
export const repoKey = (repo: Repo) => repo.name ?? ".";

/**
 * One repo's build as GET /api/graph/builds answers it: `idle` when the dashboard started none,
 * `queued` behind another, `running` since when and to which commit (null when it cannot be read), `succeeded` or `failed` when it ended, a failure
 * with the build's last output lines as its reason. `repo` is null in a project of one repo.
 */
export type GraphBuild =
  | { repo: string | null; state: "idle" }
  | { repo: string | null; state: "queued"; since: string; rebuild: boolean }
  | { repo: string | null; state: "running"; since: string; rebuild: boolean; target: string | null }
  | { repo: string | null; state: "succeeded"; endedAt: string }
  | { repo: string | null; state: "failed"; endedAt: string; reason: string };

/** A build queued or running, which a second request for its repo joins. */
export type ActiveBuild = Extract<GraphBuild, { state: "queued" | "running" }>;

const isActive = (build: GraphBuild | undefined): build is ActiveBuild => build?.state === "queued" || build?.state === "running";

/** What POST /api/graph/build answers for each repo it names: the build it started, or why it started none. */
export type BuildAnswer = { repo: string | null; started: boolean; state: GraphBuild["state"]; message: string };

/** How a build runs a command: in the project folder, with its exit code and its output. */
export type BuildRunner = (command: readonly string[], cwd: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** How a build of one repo ended: built, or failed with why. */
export type RepoOutcome = { ok: true } | { ok: false; reason: string };

/**
 * Indexes the one repo `repo` names, null in a project of one repo. The only place a build touches the
 * code graph: today a child process, later a direct call of the engine's index, by swapping this one function.
 */
export type Indexer = (repo: string | null, rebuild: boolean) => Promise<RepoOutcome>;

/** How many of a failed build's last output lines its reason keeps. */
export const REASON_LINES = 12;

/** The command that runs this tmb: the executable, plus the entry file when run from source. */
export function ownCommand(main: string = process.argv[1] ?? "", execPath: string = process.execPath): string[] {
  return main === "" || isCompiledEntry(main) ? [execPath] : [execPath, main];
}

/**
 * The command a build runs: for the one repo `repo` names, or, null, for the project's one repo. A run that leaves a graph as it is exits 0, and only the outcome it prints
 * tells that from a build.
 */
export function indexCommand(repo: string | null, rebuild: boolean, self: readonly string[] = ownCommand()): string[] {
  return [...self, "dashboard", "--build-graph", ...(repo === null ? [] : ["--repo", repo]), ...(rebuild ? ["--rebuild"] : [])];
}

/** The last `count` lines of `output` that hold text, with no terminal escape sequence. */
export function lastLines(output: string, count: number = REASON_LINES): string {
  return stripVTControlCharacters(output)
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
 * The indexer that runs a build as a child process in `projectDir`, so the dashboard keeps answering
 * while it runs. A run that gives no outcome for the repo fails it, whatever its exit code: with its
 * last lines when it exits non-zero, else saying it gave no result.
 */
export function childIndexer(projectDir: string, run: BuildRunner = runChild, self: () => readonly string[] = ownCommand): Indexer {
  return async (repo, rebuild) => {
    const { exitCode, stdout, stderr } = await run(indexCommand(repo, rebuild, self()), projectDir);
    const outcome = outcomesOf(stdout)?.find((o) => o.repo === repo);
    if (outcome === undefined) {
      return { ok: false, reason: exitCode === 0 ? `the build gave no result for ${repo ?? "the project's repo"}` : lastLines(`${stdout}\n${stderr}`) || `the build exited ${exitCode} and printed nothing` };
    }
    if (outcome.error !== undefined) return { ok: false, reason: stripVTControlCharacters(outcome.error) };
    if (outcome.skipped !== undefined) return { ok: false, reason: `not built: ${stripVTControlCharacters(outcome.skipped)}` };
    return { ok: true };
  };
}

export const nameOf = (repo: Repo) => repo.name ?? "the project's repo";

/** Every repo whose graph the dashboard can build or update: the workspace's working repos, or the project's one. */
export function graphRepos(store: Store, projectDir: string): Repo[] {
  const repos = workspaceRepos(store);
  if (repos === null) return [resolveRepo(store, projectDir, undefined)];
  return workingRepos(repos).map((name) => resolveRepo(store, projectDir, name));
}

/** The commit a build of `repo` brings its graph to: its base branch's, or null when that cannot be read. */
function targetOf(repo: Repo): string | null {
  try {
    return baseCommit(repo.dir, baseBranchOf(repo));
  } catch {
    return null;
  }
}

export class GraphBuilds {
  private building = false;
  private readonly waiting: { repo: Repo; queued: ActiveBuild }[] = [];
  private readonly builds = new Map<string, GraphBuild>();
  /**
   * Each repo's last build that did not leave its graph current, by `repoKey` the repo: the commit it was
   * for, and whether it left a graph at all. A read starts no second one there, or a page would build it
   * again and again, as when a language tool cannot be installed.
   */
  private readonly unmet = new Map<string, { target: string | null; leftGraph: boolean }>();

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    /** How a build indexes; a test hands one that holds the build open. */
    private readonly index: Indexer = childIndexer(projectDir),
    private readonly now: () => number = Date.now,
  ) {}

  /** The last build of the repo under `key`, or undefined when the dashboard started none. */
  of(key: string): GraphBuild | undefined {
    return this.builds.get(key);
  }

  /** Every repo the dashboard can build, each with its build: the workspace's working repos, or the project's one. */
  list(): GraphBuild[] {
    return this.repos().map((repo) => this.builds.get(repoKey(repo)) ?? { repo: repo.name, state: "idle" });
  }

  /**
   * Starts the builds `body` asks for: `{ repo }` for one repo, none named in a project of one repo,
   * or `{ all: true }` for every repo; `rebuild` reparses every file. A repo whose build is queued or
   * running joins it and says so; a repo with no commit cannot be built, refused alone, skipped in `all`.
   */
  start(body: Json): { builds: BuildAnswer[] } {
    const rebuild = body.rebuild === undefined ? false : body.rebuild;
    if (typeof rebuild !== "boolean") throw new HttpError(400, "invalid_input", "rebuild must be true or false");
    if (body.all !== undefined && typeof body.all !== "boolean") throw new HttpError(400, "invalid_input", "all must be true or false");
    if (body.repo !== undefined && typeof body.repo !== "string") throw new HttpError(400, "invalid_input", "repo must be a repo's name");
    if (body.all === true && body.repo !== undefined) throw new HttpError(400, "invalid_input", "name a repo or ask for all, not both");
    if (body.all === true) return { builds: this.repos().map((repo) => this.request(repo, rebuild)) };
    const named = body.repo === undefined || body.repo === "" ? undefined : body.repo;
    const answer = this.request(resolveRepo(this.store, this.projectDir, named), rebuild);
    if (!answer.started && answer.state !== "queued" && answer.state !== "running") throw new HandlerError("refused", answer.message);
    return { builds: [answer] };
  }

  /**
   * The build a page's read of `repo` waits for, its graph missing or not current at `target`: the one
   * queued or running, or one it starts. Null when the last build of that commit left it so, which only
   * the user's request tries again; a graph gone since that build left one is built again.
   */
  forRead(repo: Repo, target: string, hasGraph: boolean): ActiveBuild | null {
    const key = repoKey(repo);
    const held = this.builds.get(key);
    if (isActive(held)) return held;
    const unmet = this.unmet.get(key);
    return unmet !== undefined && unmet.target === target && unmet.leftGraph === hasGraph ? null : this.queue(repo, false);
  }

  private repos(): Repo[] {
    return graphRepos(this.store, this.projectDir);
  }

  /** Starts the build of `repo`, or joins the one queued or running; a repo that cannot be built is answered as it is, with why. */
  private request(repo: Repo, rebuild: boolean): BuildAnswer {
    const held = this.builds.get(repoKey(repo));
    if (isActive(held)) {
      // Not started yet, so the build that both share can still reparse every file.
      if (held.state === "queued" && rebuild) held.rebuild = true;
      return { repo: repo.name, started: false, state: held.state, message: `the code graph of ${nameOf(repo)} is already ${held.state === "running" ? "being built" : "queued to build"}` };
    }
    const unbuildable = this.unbuildable(repo);
    if (unbuildable !== null) return { repo: repo.name, started: false, state: held?.state ?? "idle", message: unbuildable };
    return { repo: repo.name, started: true, state: this.queue(repo, rebuild).state, message: `building the code graph of ${nameOf(repo)}` };
  }

  /** Queues the build of `repo`, which runs at once when no other does; answers it as it then is. */
  private queue(repo: Repo, rebuild: boolean): ActiveBuild {
    const queued: ActiveBuild = { repo: repo.name, state: "queued", since: this.stamp(), rebuild };
    this.builds.set(repoKey(repo), queued);
    this.waiting.push({ repo, queued });
    return this.runNext() ?? queued;
  }

  /** Runs the first build that waits, unless one runs; answers it as running, or null when it runs none. */
  private runNext(): ActiveBuild | null {
    if (this.building) return null;
    const next = this.waiting.shift();
    if (next === undefined) return null;
    this.building = true;
    const running: ActiveBuild = { repo: next.repo.name, state: "running", since: this.stamp(), rebuild: next.queued.rebuild, target: targetOf(next.repo) };
    this.builds.set(repoKey(next.repo), running);
    void this.build(next.repo, running.rebuild, running.target).then(() => {
      this.building = false;
      this.runNext();
    });
    return running;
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

  private async build(repo: Repo, rebuild: boolean, target: string | null): Promise<void> {
    const key = repoKey(repo);
    let outcome: RepoOutcome;
    try {
      outcome = await this.index(repo.name, rebuild);
    } catch (error) {
      outcome = { ok: false, reason: `the build could not start: ${error instanceof Error ? error.message : String(error)}` };
    }
    const left = this.graphState(repo, target);
    if (outcome.ok && left?.current === true) this.unmet.delete(key);
    else this.unmet.set(key, { target, leftGraph: left !== null });
    this.builds.set(key, outcome.ok ? { repo: repo.name, state: "succeeded", endedAt: this.stamp() } : { repo: repo.name, state: "failed", endedAt: this.stamp(), reason: outcome.reason });
  }

  private graphState(repo: Repo, commit: string | null): ReturnType<typeof baseLayerState> {
    try {
      return baseLayerState(this.projectDir, this.store, repo, commit);
    } catch {
      return null;
    }
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }
}
