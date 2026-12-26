// The build of the base branches' code graphs in a process of its own (`tmb dashboard --build-graph`, in
// no help), which prints each repo's outcome as JSON. The dashboard starts it for one repo, and `tmb init`,
// with a flag that builds only the repos whose graph is missing or behind, for the whole project. The
// Human has no command for it. One such process builds at a time, under the project's claim.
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
/** What `tmb init` starts the running program with, once for the whole project, to build its graphs. */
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
    const { claimed, waited } = await waitForClaim(path.join(projectDir, PROJECT_DIR_NAME));
    try {
      return await new Build(projectDir, store, claimed, { ...options, unlessCurrent: options.behind === true || (waited && !options.rebuild) }, output).run();
    } finally {
      claimed.release();
    }
  } finally {
    store.close();
  }
}

/** One run of the build, by the process that holds the claim. */
class Build {
  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    private readonly claimed: Claim,
    private readonly options: GraphBuildOptions & { readonly unlessCurrent: boolean },
    private readonly output: ProjectContext["output"],
  ) {}

  async run(): Promise<number> {
    const { projectDir, store, output } = this;
    const { repo: named } = this.options;
    const answer = (outcome: unknown) => output.out(JSON.stringify(outcome, null, 2));
    const repos = workspaceRepos(store);
    if (repos !== null) {
      const working = workingRepos(repos);
      if (named !== undefined && !working.includes(named)) {
        output.err(`no repo ${JSON.stringify(named)} in this workspace; its repos are ${working.join(", ")}`);
        return 1;
      }
      // Each repo is indexed on its own; one that cannot be indexed yet says why, and the run goes on.
      const all: unknown[] = [];
      let failed = false;
      const turns = (named === undefined ? working : [named]).map((name) => repoOfRow(store, projectDir, { repo: name }));
      this.claimed.queued(turns.filter((repo) => this.whyLeft(repo) === null));
      for (const repo of turns) {
        try {
          all.push(await this.build(repo));
        } catch (error) {
          // A graph file that cannot be read fails its own repo, never the run.
          failed = true;
          all.push({ repo: repo.name, error: cleanMessageOf(error) });
        }
      }
      answer(all);
      return failed ? 1 : 0;
    }
    if (named !== undefined) {
      output.err("this project is one repo, so --repo names none");
      return 1;
    }
    try {
      answer(await this.build(repoOfRow(store, projectDir, { repo: null })));
      return 0;
    } catch (error) {
      if (!(error instanceof HandlerError)) throw error;
      // A graph's refusal names its repo itself.
      output.err(error instanceof GraphUnusable ? error.message : `the code graph was not built: ${error.message}`);
      return 1;
    }
  }

  /** One repo's outcome; throws why its build failed. */
  private async build(repo: Repo): Promise<unknown> {
    const left = this.whyLeft(repo);
    if (left !== null) return left;
    const { rebuild } = this.options;
    try {
      return await buildClaimed(this.projectDir, this.store, repo, this.claimed, { rebuild, installTools: true });
    } catch (error) {
      if (error instanceof LeftToNewerReader) return { repo: repo.name, skipped: cleanMessageOf(error) };
      throw error;
    }
  }

  /** The outcome of a repo this run builds nothing for as it stands now, else null. */
  private whyLeft(repo: Repo): unknown {
    if (hasNoCommit(repo.dir)) return { repo: repo.name, skipped: NO_COMMIT };
    if (!this.options.unlessCurrent) return null;
    const standing = baseGraphStanding(this.projectDir, this.store, repo);
    if (standing.kind === "left" || standing.kind === "unbuildable") return { repo: repo.name, skipped: standing.said };
    if (standing.kind !== "current") return null;
    // The graph asked for is there, so a caller that waited for its build is answered as after it.
    return this.options.behind === true ? { repo: repo.name, skipped: CURRENT } : { repo: repo.name, baseBranch: standing.baseBranch, commit: standing.commit };
  }
}
