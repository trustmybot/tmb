import { parseArgs } from "node:util";
import { listed, ParsedCommand, type Runtime, updateManagedBotob, UsageError } from "../program/index.ts";
import { botobVersionOf, stageBotobRelease } from "../updates/index.ts";

export class BotobCommand extends ParsedCommand<string | null> {
  readonly name = "botob";
  readonly summary = "Stage a managed BoToB release";
  readonly listing = listed("Program");
  override readonly actions = ["install"] as const;

  constructor(
    private readonly runtime: Runtime,
    private readonly stage: typeof stageBotobRelease = stageBotobRelease,
  ) {
    super();
  }

  usage(): string {
    return `  tmb-dev botob install [<version>]
                            Verify and stage a published BoToB release, then select it
                            for managed updates. With no version, select the latest.
                            Available on macOS. TMB activates it
                            automatically in projects with BoToB enabled.`;
  }

  protected parse(args: readonly string[]): string | null {
    const { positionals } = parseArgs({ args: [...args], allowPositionals: true, strict: true });
    const [action, named, ...more] = positionals;
    if (action === undefined) throw new UsageError("botob needs an action: install");
    if (action !== this.actions[0]) throw this.actionError(action);
    if (more.length > 0) throw new UsageError(`botob install takes one version, got ${positionals.length - 1}`);
    if (named === undefined) return null;
    const version = botobVersionOf(named);
    if (version === null) throw new UsageError("Name a published BoToB version such as 0.1.0-dev.22.gh22");
    return version;
  }

  protected execute(version: string | null): Promise<number> {
    return updateManagedBotob(this.runtime.updater(), this.runtime, { install: { version } }, this.stage);
  }
}
