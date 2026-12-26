// The languages of a project's indexed code, as its code graphs record them.
import { existsSync } from "node:fs";
import { baseLanguages, countedLanguages, graphDbPath, graphProblem, graphUnusable, type GraphUnusable, openGraphDb, openProjectStore, workingRepos, workspaceRepos } from "../../engine/index.ts";

/** The languages of one graph's indexed base branch; null when the graph is not indexed yet. */
export function indexedLanguages(projectDir: string, repo: string | null): string[] | null {
  if (!existsSync(graphDbPath(projectDir, repo))) return null;
  const db = openGraphDb(projectDir, repo);
  try {
    const languages = baseLanguages(db);
    return languages.length === 0 && db.query("SELECT 1 FROM layers WHERE layer = 'base'").get() === null ? null : languages;
  } finally {
    db.close();
  }
}

/** A graph's indexed languages, or why it cannot be used. */
export type GraphLanguages = { readonly languages: string[] | null; readonly problem: null } | { readonly languages: null; readonly problem: GraphUnusable };

/** `indexedLanguages`, with a graph that cannot be used told apart, so the other graphs are still read. */
export function graphLanguages(projectDir: string, repo: string | null): GraphLanguages {
  const problem = graphProblem(projectDir, repo);
  if (problem !== null) return { languages: null, problem };
  try {
    return { languages: indexedLanguages(projectDir, repo), problem: null };
  } catch (error) {
    return { languages: null, problem: graphUnusable(projectDir, repo, error) };
  }
}

/** The graphs of a project whose record is open: one per repo tmb works in, or the one graph of a single repo (null). */
export function projectGraphs(projectDir: string): (string | null)[] | null {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return null;
  try {
    const repos = workspaceRepos(opened.store);
    return repos === null ? [null] : workingRepos(repos);
  } finally {
    opened.store.close();
  }
}

/**
 * The languages of every graph of the project, each once; null when the project has no record or no graph is indexed yet.
 * A graph that cannot be used is left out and told to `unusable`.
 */
export function projectLanguages(projectDir: string, unusable: (problem: GraphUnusable) => void = () => {}): string[] | null {
  const graphs = projectGraphs(projectDir);
  if (graphs === null) return null;
  const each = graphs.flatMap((repo) => {
    const { languages, problem } = graphLanguages(projectDir, repo);
    if (problem !== null) unusable(problem);
    return languages === null ? [] : [languages];
  });
  return each.length === 0 ? null : [...new Set(each.flat())].sort();
}

/** The languages of the project's indexed code that hold enough of some repo's code to be named when their tool is missing; the repos `leftOut` names are not read. */
export function warnedLanguages(projectDir: string, leftOut: ReadonlySet<string | null> = new Set()): string[] | null {
  const graphs = projectGraphs(projectDir);
  if (graphs === null) return null;
  const counted = graphs.filter((repo) => !leftOut.has(repo)).flatMap((repo) => {
    // A graph that cannot be used was named by its own build.
    if (graphLanguages(projectDir, repo).languages === null) return [];
    const db = openGraphDb(projectDir, repo);
    try {
      return countedLanguages(db);
    } finally {
      db.close();
    }
  });
  return [...new Set(counted)].sort();
}
