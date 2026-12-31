// `tmb config`: print the project's settings.
import { listsInForce, openProjectStore, projectRootOf, readSettingsWithSource, runningName, settingLines, projectElsewhereLine } from "../../engine/index.ts";
import { listed, type Output, ParsedCommand, parseWithJson, UsageError } from "../program/index.ts";

type ConfigOptions = { readonly json: boolean };

/** What a project command works with: where it writes, and the folder it was typed in, whose project it acts on (projectRootOf). */
export type ProjectContext = { readonly output: Output; cwd(): string };

export class ConfigCommand extends ParsedCommand<ConfigOptions> {
  readonly name = "config";
  readonly summary = "Print the project's settings";
  readonly listing = listed("Project");

  constructor(private readonly context: ProjectContext) {
    super();
  }

  usage(): string {
    return `  tmb config [--json]       Print the project's settings`;
  }

  protected parse(args: readonly string[]): ConfigOptions {
    const { values, positionals } = parseWithJson(args, {});
    if (positionals.length > 0) throw new UsageError(`config takes no arguments, got ${positionals.join(" ")}`);
    return { json: values.json === true };
  }

  protected execute({ json }: ConfigOptions): number {
    const projectDir = projectRootOf(this.context.cwd());
    const { output } = this.context;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      // With no record, a linked worktree whose project is elsewhere is told where, not sent to init.
      const elsewhere = opened.error.failure === "missing" ? projectElsewhereLine(projectDir) : null;
      output.err(
        elsewhere !== null
          ? `tmb: no tmb record in ${projectDir}. ${elsewhere}`
          : opened.error.failure === "missing"
            ? `tmb: ${runningName()} init has not run in ${projectDir}, so it has no settings; run \`${runningName()} init\` there first.`
            : `tmb: cannot use the record: ${opened.error.message}`,
      );
      return 1;
    }
    try {
      const { settings, configFileFound } = readSettingsWithSource(opened.store);
      // A single-repo project has no repos, and prints its settings as it always has.
      const { repos, ...rest } = settings;
      const printed = repos === null ? rest : settings;
      output.out(json ? JSON.stringify(printed, null, 2) : settingLines(settings, (repo) => listsInForce(opened.store, settings, repo), configFileFound).join("\n"));
      return 0;
    } finally {
      opened.store.close();
    }
  }
}
