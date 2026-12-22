// `tmb index`: index the base branch into the code graph now.
import { BASE_LAYER, GraphUnusable, HandlerError, hasNoCommit, indexProject, type LanguageCount, languageCounts, layerRow, LeftToNewerReader, noteOfCounted, notReadSummary, openGraphDb, openProjectStore, projectRootOf, repoOfRow, runningName, workingRepos, workspaceRepos } from "../../engine/index.ts";
import { listed, ParsedCommand, parseWithJson, UsageError } from "../program/index.ts";
import type { ProjectContext } from "./config.ts";
import { callCountsText } from "./graph.ts";
import { cannotOpenLine } from "./record.ts";

type IndexOptions = { readonly rebuild: boolean; readonly repo: string | undefined; readonly json: boolean };
type IndexStats = Awaited<ReturnType<typeof indexProject>>;

export class IndexCommand extends ParsedCommand<IndexOptions> {
  readonly name = "index";
  readonly summary = "Index the base branch now";
  readonly listing = listed("Code");

  constructor(private readonly context: ProjectContext) {
    super();
  }

  usage(): string {
    return `  tmb index [--rebuild] [--repo <name>]
                            Index the base branch into the code graph now, or in a workspace
                            each repo's, or only the repo --repo names; reads keep it current
                            on their own. --rebuild reparses every file`;
  }

  protected parse(args: readonly string[]): IndexOptions {
    const { values, positionals } = parseWithJson(args, { rebuild: { type: "boolean" }, repo: { type: "string" } });
    if (positionals.length > 0) throw new UsageError(`index takes no arguments, got ${positionals.join(" ")}`);
    if (values.repo !== undefined && values.repo.trim() === "") throw new UsageError("--repo needs the name of a repo of the workspace");
    return { rebuild: values.rebuild === true, repo: values.repo, json: values.json === true };
  }

  protected async execute({ rebuild, repo: named, json }: IndexOptions): Promise<number> {
    const projectDir = projectRootOf(this.context.cwd());
    const { output } = this.context;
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
          output.err(`tmb index: no repo ${JSON.stringify(named)} in this workspace; its repos are ${working.join(", ")}`);
          return 1;
        }
        for (const name of named === undefined ? working : [named]) {
          const repo = repoOfRow(opened.store, projectDir, { repo: name });
          if (hasNoCommit(repo.dir)) {
            all.push({ repo: name, skipped: NO_COMMIT });
            if (!json) output.out(skippedLine(name));
            continue;
          }
          try {
            const stats = await indexProject(projectDir, opened.store, { rebuild, repo, installTools: true });
            all.push(stats);
            if (!json) printStats(output, projectDir, stats);
          } catch (error) {
            if (error instanceof LeftToNewerReader) {
              all.push({ repo: name, skipped: error.message });
              if (!json) output.out(error.message);
              continue;
            }
            // A graph file that cannot be read fails its own repo, never the run.
            const message = error instanceof Error ? error.message : String(error);
            failed = true;
            all.push({ repo: name, error: message });
            // A graph's refusal names its repo itself.
            if (!json) output.err(`tmb index: ${error instanceof GraphUnusable ? "" : `${name}: `}${message}`);
          }
        }
        if (json) output.out(JSON.stringify(all, null, 2));
        else if (all.length === 0) output.out(`This workspace has no repo tmb works in; \`${runningName()} init\` finds its repos.`);
        return failed ? 1 : 0;
      }
      if (named !== undefined) {
        output.err(`tmb index: this project is one repo, so --repo names none; run \`${runningName()} index\` without it`);
        return 1;
      }
      if (hasNoCommit(projectDir)) {
        output.out(json ? JSON.stringify({ repo: null, skipped: NO_COMMIT }, null, 2) : skippedLine(null));
        return 0;
      }
      const stats = await indexProject(projectDir, opened.store, { rebuild, installTools: true });
      if (json) output.out(JSON.stringify(stats, null, 2));
      else printStats(output, projectDir, stats);
      return 0;
    } catch (error) {
      if (error instanceof LeftToNewerReader) {
        output.out(json ? JSON.stringify({ repo: null, skipped: error.message }, null, 2) : error.message);
        return 0;
      }
      if (!(error instanceof HandlerError)) throw error;
      output.err(`tmb index: ${error.message}`);
      return 1;
    } finally {
      opened.store.close();
    }
  }
}

/** Why a repo with no commit is not indexed: its graph is built from a commit, and the next index after its first builds it (trustmybot/tmb#464). */
const NO_COMMIT = "no commit yet";

function skippedLine(repo: string | null): string {
  return `Skipped ${repo ?? "the project's repo"}: ${NO_COMMIT}; the next index after its first commit builds its code graph.`;
}

/** The index's line, then the layer's note when it has one, then its files per language on a line of their own. */
function printStats(output: ProjectContext["output"], projectDir: string, stats: IndexStats): void {
  output.out(statsLine(stats));
  const db = openGraphDb(projectDir, stats.repo);
  try {
    // Every part of the layer's note, of either kind, as written (layers.strategy_note), but those of
    // languages with too little of the code to be worth naming.
    const note = noteOfCounted(db, BASE_LAYER, layerRow(db, BASE_LAYER)?.strategy_note ?? null);
    if (note !== null) output.out(`Note: ${note}`);
    const line = languageCountsLine(languageCounts(db, BASE_LAYER));
    if (line !== "") output.out(line);
  } finally {
    db.close();
  }
}

/** "TypeScript 412, Markdown 96, no language 4": the counts in their order; "" when there are none. */
export function languageCountsLine(counts: readonly LanguageCount[]): string {
  return counts.map(({ language, files }) => `${language ?? "no language"} ${files}`).join(", ");
}

/** "; unresolved calls by reason: indirect 12, not-stated 3", the split of the unresolved calls (CODE_GRAPH.md, "The three states of a call site"); "" when there are none. */
export function unresolvedCallsText(counts: IndexStats["unresolvedCalls"]): string {
  return counts.length === 0 ? "" : `; unresolved calls by reason: ${counts.map(({ reason, calls }) => `${reason} ${calls}`).join(", ")}`;
}

function statsLine(stats: IndexStats): string {
  const notRead = notReadSummary(stats.notRead);
  return `Indexed ${stats.repo ? `${stats.repo} from ` : ""}${stats.baseBranch} at ${stats.commit.slice(0, 12)}: ${stats.files} files, ${stats.symbols} symbols, ${stats.functions} functions, ${stats.edges} references, ${callCountsText(stats.calls, unresolvedCallsText(stats.unresolvedCalls))}, ${stats.unresolvedImports} ${stats.unresolvedImports === 1 ? "import" : "imports"} of the repo's own code not resolved to a file; parsed ${stats.parsed}, reused ${stats.reused}; ${stats.notParsed} ${stats.notParsed === 1 ? "file" : "files"} not parsed${notRead === "" ? "" : `; ${notRead}`}.`;
}
