import { parseArgs } from "node:util";
import { type BotobUpdatePorts, listed, ParsedCommand, type Runtime, updateManagedBotob, UsageError } from "../program/index.ts";

export class BotobCommand extends ParsedCommand<void> {
  readonly name = "botob";
  readonly summary = "Install or update BoToB";
  readonly listing = listed("Program");
  override readonly actions = ["install"] as const;

  constructor(
    private readonly runtime: Runtime,
    /** What differs in a test. */
    private readonly botob: BotobUpdatePorts = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb-dev botob install     Install the newest BoToB release at ~/.local/bin/btb, or have
                            the one there update itself. Every project on this Mac uses
                            that one. Available on macOS`;
  }

  protected parse(args: readonly string[]): void {
    const { positionals } = parseArgs({ args: [...args], allowPositionals: true, strict: true });
    const [action, ...more] = positionals;
    if (action === undefined) throw new UsageError("botob needs an action: install");
    if (action !== this.actions[0]) throw this.actionError(action);
    if (more.length > 0) throw new UsageError(`botob install takes no version, as BoToB always moves to its newest release; got ${more.join(" ")}`);
  }

  protected execute(): Promise<number> {
    return updateManagedBotob(this.runtime.updater(), this.runtime, { asked: true }, this.botob);
  }
}
