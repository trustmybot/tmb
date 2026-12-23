// `tmb tools`: list each language's tool and whose copy the code graph would use, or install one.
import { installsTool, installTool, type InstallOptions, lackingRuntime, languageList, languageNamed, machinePlaces, missingTools, openProjectStore, projectRootOf, runningName, toolLine, type ToolRow, toolRows, workingRepos, workspaceRepos } from "../../engine/index.ts";
import { listed, type Output, ParsedCommand, parseWithJson, UsageError, writeUsageError } from "../program/index.ts";
import { graphLanguages, projectLanguages } from "./code-languages.ts";
import type { ProjectContext } from "./config.ts";
import { cannotOpenLine } from "./record.ts";

/** A list of whose copy each tool is, or an install of the tool one language, or every indexed one, misses. */
type ToolsOptions = { readonly kind: "list"; readonly json: boolean } | { readonly kind: "install"; readonly language: string | undefined };

export class ToolsCommand extends ParsedCommand<ToolsOptions> {
  readonly name = "tools";
  readonly summary = "List or install each language's tool";
  readonly listing = listed("Code");

  constructor(
    private readonly context: ProjectContext,
    private readonly installOptions?: InstallOptions,
  ) {
    super();
  }

  usage(): string {
    return `  tmb tools [--json]        List each language of the indexed code with its tool and whose
                            copy the code graph would use now: a copy the setting names, the
                            user's own, tmb's, or that it is missing; in a workspace, each
                            repo's. Installs nothing
  tmb tools install [language]
                            Install the tool the language misses, or each one the indexed
                            code's languages miss, into tmb's tools folder, once per machine:
                            its pinned release, from the tool's own release page, checked
                            against the checksum tmb carries. tmb installs a tool, never a
                            language`;
  }

  protected parse(args: readonly string[]): ToolsOptions {
    if (args[0] === "install") {
      const { positionals } = parseWithJson(args.slice(1), {});
      if (positionals.length > 1) throw new UsageError(`tools install takes at most one language, got ${positionals.join(" ")}`);
      return { kind: "install", language: positionals[0] };
    }
    const { values, positionals } = parseWithJson(args, {});
    if (positionals.length > 0) throw new UsageError(`tools takes no arguments but install, got ${positionals.join(" ")}`);
    return { kind: "list", json: values.json === true };
  }

  protected execute(options: ToolsOptions): Promise<number> | number {
    return options.kind === "install" ? this.installTools(options.language) : this.list(options.json);
  }

  private list(json: boolean): number {
    const projectDir = projectRootOf(this.context.cwd());
    const { output } = this.context;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      output.err(cannotOpenLine(projectDir, opened.error));
      return 1;
    }
    let graphs: (string | null)[];
    try {
      const repos = workspaceRepos(opened.store);
      graphs = repos === null ? [null] : workingRepos(repos);
    } finally {
      opened.store.close();
    }
    const all = graphs.map((repo) => {
      const { languages, problem } = graphLanguages(projectDir, repo);
      return { repo, tools: languages === null ? null : withRuntimeNotes(toolRows(languages)), problem };
    });
    const failed = all.some(({ problem }) => problem !== null) ? 1 : 0;
    if (json) {
      const entries = all.map(({ repo, tools, problem }) => (problem === null ? { repo, tools } : { repo, tools, error: problem.message }));
      output.out(JSON.stringify(graphs.length === 1 && graphs[0] === null ? (all[0]!.problem === null ? all[0]!.tools : entries[0]) : entries, null, 2));
      return failed;
    }
    for (const { repo, tools, problem } of all) {
      const head = repo === null ? "" : `${repo}: `;
      if (problem !== null) output.err(`tmb tools: ${problem.message}`);
      else if (tools === null) output.out(`${head}not indexed yet; the next lookup of the code graph builds it`);
      else if (tools.length === 0) output.out(`${head}no language tmb reads`);
      else for (const line of toolLines(tools)) output.out(`${head}${line}`);
    }
    return failed;
  }

  /**
   * Installs the tool the language misses, or each one the indexed code's languages miss. A tool
   * the find order finds a copy of is not installed again; a language's own command never is.
   */
  private async installTools(named: string | undefined): Promise<number> {
    const program = runningName();
    const { output } = this.context;
    let languages: string[];
    let unusable = false;
    if (named !== undefined) {
      const language = languageNamed(named);
      if (language === null) throw new UsageError(`${named} is not a language tmb reads`);
      const tool = language.tool;
      if (tool === undefined) {
        output.out(`${named} has no language tool: it is resolved name-based, and there is nothing to install`);
        return 0;
      }
      if ("program" in tool.copy && !tool.copy.programInstalls) {
        output.err(`tmb: ${named}: ${tool.copy.what} is the user's own: tmb installs a tool, never a language`);
        return 1;
      }
      languages = [named];
    } else {
      const projectDir = projectRootOf(this.context.cwd());
      // A record tmb may not write says nothing of what is indexed, so it is named instead.
      const opened = openProjectStore(projectDir, { create: false });
      if (opened.ok) opened.store.close();
      else if (opened.error.failure === "unwritable") {
        output.err(cannotOpenLine(projectDir, opened.error));
        return 1;
      }
      const indexed = projectLanguages(projectDir, (problem) => {
        output.err(`tmb tools: ${problem.message}`);
        unusable = true;
      });
      if (indexed === null) {
        if (unusable) return 1;
        output.err(`tmb: no indexed code here to read the languages of; a lookup of the code graph indexes it, or name a language: \`${program} tools install <language>\``);
        return 1;
      }
      languages = indexed;
    }
    const install = this.installOptions ?? { places: machinePlaces() };
    const { offers, notes } = missingTools(languages, install.places);
    for (const note of notes) output.out(note);
    // A language whose own toolchain is missing is the user's to install, so it alone fails nothing
    // unless the command line named it.
    let failed = unusable || (named !== undefined ? notes.length > 0 : !notes.every(aboutToolchains));
    if (offers.length === 0) {
      if (notes.length === 0) output.out(`Nothing to install: the find order finds a copy of the tool of ${languages.join(", ")}; \`${program} tools\` lists whose`);
      const stuck = lackingRuntime(languages, install.places);
      if (stuck.length > 0) output.out(`${languageList(stuck)}: ${noRuntimeNote()}`);
      return failed ? 1 : 0;
    }
    for (const offer of offers) {
      const result = await installTool(offer.copy, install);
      if ("installed" in result) output.out(`Installed ${offer.tool} for ${offer.languages.join(", ")} at ${result.installed}`);
      else {
        output.err(`tmb: ${offer.tool} was not installed: ${result.failed}`);
        failed = true;
      }
    }
    return failed ? 1 : 0;
  }
}

/** What is wrong with a tool nothing can run, with the fix. */
const noRuntimeNote = (): string => `the TypeScript compiler cannot run: no \`node\` or \`bun\` on PATH; install Node.js or Bun; the next lookup of the code graph rebuilds it`;

/** The rows, a tool that is there but has no runtime to run on saying so. */
function withRuntimeNotes(rows: ToolRow[]): ToolRow[] {
  const stuck = new Set(lackingRuntime(rows.map((row) => row.language)));
  return rows.map((row) => (stuck.has(row.language) && row.whose !== "missing" ? { ...row, note: noRuntimeNote() } : row));
}

/** One line per tool: the languages that share a tool and its state are named together. */
function toolLines(rows: readonly ToolRow[]): string[] {
  const lines = new Map<string, { row: ToolRow; languages: string[] }>();
  for (const row of rows) {
    const { language, ...state } = row;
    const key = row.tool === null ? language : JSON.stringify(state);
    const line = lines.get(key);
    if (line === undefined) lines.set(key, { row, languages: [language] });
    else line.languages.push(language);
  }
  return [...lines.values()].map(({ row, languages }) => toolLine({ ...row, language: languageList(languages) }));
}

/** Whether a note of missingTools ("<language>, <language>: ...") speaks only of languages whose own toolchain is missing. */
function aboutToolchains(note: string): boolean {
  return note.slice(0, note.indexOf(":")).split(", ").every((language) => languageNamed(language) !== null && !installsTool(language));
}

/** Runs `tmb tools` in `projectDir`, a usage error written as the command line writes it; resolves to the exit code. */
export async function runToolsCommand(args: string[], projectDir: string, output: Output, install?: InstallOptions): Promise<number> {
  const command = new ToolsCommand({ output, cwd: () => projectDir }, install);
  try {
    return await command.run(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    writeUsageError(command, error, output);
    return 2;
  }
}
