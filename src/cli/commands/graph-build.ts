// The build the dashboard starts in a process of its own (`tmb dashboard --build-graph`, in no help):
// it indexes the base branch into the code graph and prints each repo's outcome as JSON. The Human
// has no command for it: lookups keep a graph current.
import { GraphUnusable, HandlerError, hasNoCommit, indexProject, LeftToNewerReader, openProjectStore, projectRootOf, repoOfRow, workingRepos, workspaceRepos } from "../../engine/index.ts";
import type { ProjectContext } from "./config.ts";
import { cannotOpenLine } from "./record.ts";

/** Why a repo with no commit is not indexed: its graph is built from a commit, which a lookup after its first one finds (trustmybot/tmb#464). */
const NO_COMMIT = "no commit yet";

export type GraphBuildOptions = { readonly rebuild: boolean; readonly repo: string | undefined };

/**
 * Indexes the project's repo, or in a workspace each repo's or only `repo`, installing missing
 * language tools. The answer on stdout is one outcome, or a workspace's list of them: the build's
 * stats, `skipped` with why, or `error`. Resolves to the exit code.
 */
export async function buildGraphs(context: ProjectContext, { rebuild, repo: named }: GraphBuildOptions): Promise<number> {
  const { output } = context;
  const projectDir = projectRootOf(context.cwd());
  const answer = (outcome: unknown) => output.out(JSON.stringify(outcome, null, 2));
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    output.err(cannotOpenLine(projectDir, opened.error));
    return 1;
  }
  try {
    const repos = workspaceRepos(opened.store);
    if (repos !== null) {
      // Each repo is indexed on its own; one that cannot be indexed yet says why, and the run goes on.
      const all: unknown[] = [];
      let failed = false;
      const working = workingRepos(repos);
      if (named !== undefined && !working.includes(named)) {
        output.err(`no repo ${JSON.stringify(named)} in this workspace; its repos are ${working.join(", ")}`);
        return 1;
      }
      for (const name of named === undefined ? working : [named]) {
        const repo = repoOfRow(opened.store, projectDir, { repo: name });
        if (hasNoCommit(repo.dir)) {
          all.push({ repo: name, skipped: NO_COMMIT });
          continue;
        }
        try {
          all.push(await indexProject(projectDir, opened.store, { rebuild, repo, installTools: true }));
        } catch (error) {
          if (error instanceof LeftToNewerReader) {
            all.push({ repo: name, skipped: error.message });
            continue;
          }
          // A graph file that cannot be read fails its own repo, never the run.
          failed = true;
          all.push({ repo: name, error: error instanceof Error ? error.message : String(error) });
        }
      }
      answer(all);
      return failed ? 1 : 0;
    }
    if (named !== undefined) {
      output.err("this project is one repo, so --repo names none");
      return 1;
    }
    answer(hasNoCommit(projectDir) ? { repo: null, skipped: NO_COMMIT } : await indexProject(projectDir, opened.store, { rebuild, installTools: true }));
    return 0;
  } catch (error) {
    if (error instanceof LeftToNewerReader) {
      answer({ repo: null, skipped: error.message });
      return 0;
    }
    if (!(error instanceof HandlerError)) throw error;
    // A graph's refusal names its repo itself.
    output.err(error instanceof GraphUnusable ? error.message : `the code graph was not built: ${error.message}`);
    return 1;
  } finally {
    opened.store.close();
  }
}
