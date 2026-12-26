// The build of the base branches' code graphs in a process of its own (`tmb dashboard --build-graph`, in
// no help), which prints each repo's outcome as JSON. The dashboard starts it for one repo, and `tmb init`,
// with a flag that builds only the repos whose graph is missing or behind, for the whole project. The
// user's command for it is `tmb index`, which starts it with that flag for one repo, then renews what the
// graph says is out of date. One such process builds at a time, under the project's claim.
import path from "node:path";
import { baseGraphStanding, buildClaimed, type Claim, cleanMessageOf, GraphUnusable, HandlerError, hasNoCommit, LeftToNewerReader, openProjectStore, PROJECT_DIR_NAME, projectRootOf, type Repo, repoOfRow, type Store, waitForClaim, workingRepos, workspaceRepos } from "../../engine/index.ts";
import type { ProjectContext } from "./config.ts";
import { cannotOpenLine } from "./record.ts";

/** Why a repo with no commit is not indexed: its graph is built from a commit (trustmybot/tmb#464). */
const NO_COMMIT = "no commit yet";

/** Why a build of the graphs missing or behind leaves a repo out. */
const CURRENT = "its graph is current";

/** The flag a code graph build of its own is started with, in no help, as a front starts its engine. */
export const BUILD_FLAG = "--build-graph";
/** The flag beside it that builds only the graphs that are missing or behind their base branch. */
const BEHIND_FLAG = "--behind";
/** What the running program is started with to build the graphs that are missing or behind: by `tmb init` once for the whole project, by `tmb index` with `--repo` for one repo. */
export const BUILD_BEHIND_ARGS: readonly string[] = ["dashboard", BUILD_FLAG, BEHIND_FLAG];

export type GraphBuildOptions = {
  readonly rebuild: boolean;
  readonly repo: string | undefined;
  /** Build only a repo whose graph is missing or behind when its turn comes; every repo unless given. */
  readonly behind?: boolean;
};

/**
 * Indexes the project's repo, or in a workspace each repo's or only `repo`, installing missing
 * language tools, once no other process builds the project's graphs. The answer on stdout is one
 * outcome, or a workspace's list of them: the build's stats, `skipped` with why, or `error`; for a graph
 * another process brought up to date while this one waited, its commit alone. Resolves to the exit code.
 */
export async function buildGraphs(context: ProjectContext, options: GraphBuildOptions): Promise<number> {
  const { output } = context;
  const projectDir = projectRootOf(context.cwd());
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    output.err(cannotOpenLine(projectDir, opened.error));
    return 1;
  }
  const { store } = opened;
  try {
    const planned = () => {
      const repos = reposToBuild(projectDir, store, options.repo);
      return typeof repos === "string" ? repos : new Build(projectDir, store, repos, options, output);
    };
    const { claimed, waited } = await waitForClaim(path.join(projectDir, PROJECT_DIR_NAME), () => {
      const build = planned();
      return typeof build === "string" ? [] : build.due(!options.rebuild);
    });
    try {
      // Read again, as a wait can take minutes and the settings may have changed meanwhile.
      const build = planned();
      if (typeof build !== "string") return await build.run(claimed, options.behind === true || (waited && !options.rebuild));
      output.err(build);
      return 1;
    } finally {
      claimed.release();
    }
  } finally {
    store.close();
  }
}

/** The refusal of a repo name that is none of the workspace's `working` repos. */
export function noSuchRepo(named: string, working: readonly string[]): string {
  return `no repo ${JSON.stringify(named)} in this workspace; its repos are ${working.join(", ")}`;
}

/** The repo of a single-repo project, a workspace's working repos or the one of them `named`; or why `named` is none. */
function reposToBuild(projectDir: string, store: Store, named: string | undefined): Repo | Repo[] | string {
  const repos = workspaceRepos(store);
  if (repos === null) return named === undefined ? repoOfRow(store, projectDir, { repo: null }) : "this project is one repo, so --repo names none";
  const working = workingRepos(repos);
  if (named !== undefined && !working.includes(named)) return noSuchRepo(named, working);
  return (named === undefined ? working : [named]).map((name) => repoOfRow(store, projectDir, { repo: name }));
}

/** One run of the build of a single-repo project's repo, or of a workspace's `repos`. */
class Build {
  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    private readonly repos: Repo | Repo[],
    private readonly options: GraphBuildOptions,
    private readonly output: ProjectContext["output"],
  ) {}

  /** The repos this run builds as they stand now; with `unlessCurrent`, none whose graph is current. */
  due(unlessCurrent: boolean): Repo[] {
    return [this.repos].flat().filter((repo) => this.whyLeft(repo, unlessCurrent) === null);
  }

  /** Builds under the claim `claimed`; with `unlessCurrent`, leaves a repo whose graph is current when its turn comes. */
  async run(claimed: Claim, unlessCurrent: boolean): Promise<number> {
    const { output, repos } = this;
    const answer = (outcome: unknown) => output.out(JSON.stringify(outcome, null, 2));
    if (Array.isArray(repos)) {
      // Each repo is indexed on its own; one that cannot be indexed yet says why, and the run goes on.
      const all: unknown[] = [];
      let failed = false;
      claimed.queued(this.due(unlessCurrent));
      for (const repo of repos) {
        try {
          all.push(await this.build(repo, claimed, unlessCurrent));
        } catch (error) {
          // A graph file that cannot be read fails its own repo, never the run.
          failed = true;
          all.push({ repo: repo.name, error: cleanMessageOf(error) });
        }
      }
      answer(all);
      return failed ? 1 : 0;
    }
    try {
      answer(await this.build(repos, claimed, unlessCurrent));
      return 0;
    } catch (error) {
      if (!(error instanceof HandlerError)) throw error;
      // A graph's refusal names its repo itself.
      output.err(error instanceof GraphUnusable ? error.message : `the code graph was not built: ${error.message}`);
      return 1;
    }
  }

  /** One repo's outcome; throws why its build failed. */
  private async build(repo: Repo, claimed: Claim, unlessCurrent: boolean): Promise<unknown> {
    const left = this.whyLeft(repo, unlessCurrent);
    if (left !== null) return left;
    const { rebuild } = this.options;
    try {
      return await buildClaimed(this.projectDir, this.store, repo, claimed, { rebuild, installTools: true });
    } catch (error) {
      if (error instanceof LeftToNewerReader) return { repo: repo.name, skipped: cleanMessageOf(error) };
      throw error;
    }
  }

  /** The outcome of a repo this run builds nothing for as it stands now, else null. */
  private whyLeft(repo: Repo, unlessCurrent: boolean): unknown {
    if (hasNoCommit(repo.dir)) return { repo: repo.name, skipped: NO_COMMIT };
    if (!unlessCurrent) return null;
    const standing = baseGraphStanding(this.projectDir, this.store, repo);
    if (standing.kind === "left" || standing.kind === "unbuildable") return { repo: repo.name, skipped: standing.said };
    if (standing.kind !== "current") return null;
    // The graph asked for is there, so a caller that waited for its build is answered as after it.
    return this.options.behind === true ? { repo: repo.name, skipped: CURRENT } : { repo: repo.name, baseBranch: standing.baseBranch, commit: standing.commit };
  }
}
