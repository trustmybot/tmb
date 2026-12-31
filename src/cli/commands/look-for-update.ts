// `tmb look-for-update`: one look for a newer build, as the update mode says, with nobody watching. An open
// session starts it in the installed program; what it did is kept for `tmb doctor` and printed nowhere.
import { parseArgs } from "node:util";
import { type CodeGraphPorts, placeCodeGraph } from "../code-graph-command/index.ts";
import { cleanMessageOf } from "../../engine/index.ts";
import { applyUpdate, codeGraphError, installOutcome, LOOK_FOR_UPDATE, type LookOutcome, readUpdateMode, stageBotobRelease, type Updater } from "../updates/index.ts";
import { HIDDEN, ParsedCommand, type Runtime, updateManagedBotob } from "../program/index.ts";

export class LookForUpdateCommand extends ParsedCommand<void> {
  readonly name = LOOK_FOR_UPDATE;
  readonly summary = "Look for a newer build when one is due";
  readonly listing = HIDDEN;

  constructor(
    private readonly runtime: Runtime,
    /** What differs in a test of the code-graph command. */
    private readonly codeGraph: CodeGraphPorts = {},
    private readonly stageBotob: typeof stageBotobRelease = stageBotobRelease,
  ) {
    super();
  }

  usage(): string {
    return `  tmb look-for-update       Look for a newer build and code-graph when a look is due, and do
                            what \`tmb update mode\` says, printing nothing (an open session
                            runs this)`;
  }

  protected parse(args: readonly string[]): void {
    parseArgs({ args: [...args], options: {}, strict: true });
  }

  /** Always exits 0: a look that failed is for doctor to tell. */
  protected async execute(): Promise<number> {
    const updater = this.runtime.updater();
    let endLook: (() => void) | null = null;
    try {
      endLook = updater.claimLook();
      if (endLook === null) return 0;
      updater.tidy();
      updater.keepOutcome(await this.look(updater));
    } catch (error) {
      updater.keepOutcome({ outcome: "failed", error: cleanMessageOf(error) });
    } finally {
      endLook?.();
    }
    return 0;
  }

  private async look(updater: Updater): Promise<LookOutcome | null> {
    const checked = await updater.check();
    // Read once the download is over: the Human may have changed it meanwhile.
    if (readUpdateMode(updater.options.stateDir).mode !== "auto") return checked;
    if (checked.outcome === "staged") {
      // The program just installed brings its own components.
      const applied = applyUpdate(updater, { trustVerified: true }, this.runtime.env);
      if (applied.outcome !== "applied" && !applied.byAnother) {
        await updateManagedBotob(updater, this.runtime, { quiet: true }, this.stageBotob);
      }
      return installOutcome(applied);
    }
    await updateManagedBotob(updater, this.runtime, { quiet: true }, this.stageBotob);
    try {
      const { problem } = await placeCodeGraph(updater.options, { ...this.runtime.codeGraphPorts(), ...this.codeGraph }, { newest: true });
      return { ...checked, ...codeGraphError(problem) };
    } catch (error) {
      return { ...checked, ...codeGraphError(cleanMessageOf(error)) };
    }
  }
}
