// A project's first code graph, built before a test looks something up: a lookup never builds one, and
// `tmb init` has a background process build it, which a test waits for before it reads the graph or
// removes the folder.
import { spawnSync } from "node:child_process";
import { indexProject, resolveRepo, type Store } from "../../src/engine/index.ts";
import { CLI_ENTRY } from "./paths.ts";

/** What builds every graph of a project that is missing or behind, once the process an init started is done. */
export const BUILD_GRAPHS = ["dashboard", "--build-graph", "--behind"] as const;

/** Builds the graphs of the project at `cwd` as `tmb` does there, or waits for the build its init started. */
export function buildGraphsAt(cwd: string, env: NodeJS.ProcessEnv, tmb: readonly string[] = [process.execPath, CLI_ENTRY]): void {
  spawnSync(tmb[0]!, [...tmb.slice(1), ...BUILD_GRAPHS], { cwd, env, stdio: "ignore", timeout: 60_000 });
}

/** Builds the graph of the project's one repo, or of `repo`, in this process, installing no tool. */
export async function buildFirstGraph(projectDir: string, store: Store, repo?: string): Promise<void> {
  await indexProject(projectDir, store, { rebuild: false, repo: resolveRepo(store, projectDir, repo) });
}
