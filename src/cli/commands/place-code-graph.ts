// `tmb place-code-graph`: makes sure this program has a code-graph it can use, downloading it when it has
// none, and links its command beside the program. The installer runs it, and tmb runs it in the program an
// update just installed. With --check, the process of its own that a download is checked in.
import { parseArgs } from "node:util";
import { checkCodeGraph } from "../../engine/index.ts";
import { CHECK_FLAG, type CodeGraphPorts, codeGraphStanding, isMachineError, NOT_CHECKED_EXIT, placeCodeGraph, standingLines } from "../code-graph-command/index.ts";
import { HIDDEN, ParsedCommand, type Runtime, updateManagedBotob } from "../program/index.ts";
import { PLACE_BOTOB_VARIABLE, PLACE_CODE_GRAPH, stageBotobRelease } from "../updates/index.ts";

/** Whether to look for a newer code-graph too, or the hidden check of the one in `copy` on the sample repo. */
type PlaceOptions = { readonly newest: boolean } | { readonly copy: string; readonly sample: string };

export class PlaceCodeGraphCommand extends ParsedCommand<PlaceOptions> {
  readonly name = PLACE_CODE_GRAPH;
  readonly summary = "Put a code-graph this program can use in place";
  readonly listing = HIDDEN;

  constructor(
    private readonly runtime: Runtime,
    /** What differs in a test. */
    private readonly ports: CodeGraphPorts = {},
    private readonly stageBotob: typeof stageBotobRelease = stageBotobRelease,
  ) {
    super();
  }

  usage(): string {
    return `  tmb place-code-graph [--newest]
                            Download the newest code-graph this program takes when it has none
                            it can use, and put its command beside the program. With --newest,
                            look for a newer one too (an update runs this)`;
  }

  protected parse(args: readonly string[]): PlaceOptions {
    const { values, positionals } = parseArgs({ args: [...args], options: { newest: { type: "boolean" }, [CHECK_FLAG]: { type: "string" } }, allowPositionals: true, strict: true });
    const copy = values[CHECK_FLAG];
    if (typeof copy === "string" && positionals.length === 1) return { copy, sample: positionals[0]! };
    if (positionals.length > 0 || copy !== undefined) throw new Error(`${PLACE_CODE_GRAPH} takes no arguments`);
    return { newest: values.newest === true };
  }

  protected async execute(options: PlaceOptions): Promise<number> {
    const { runtime } = this;
    try {
      if ("copy" in options) {
        await checkCodeGraph(options.copy, options.sample);
        return 0;
      }
      const install = runtime.updaterOptions();
      const ports = { ...runtime.codeGraphPorts(), ...this.ports };
      const { done, problem } = await placeCodeGraph(install, ports, options);
      if (done !== null) runtime.out(done);
      // The update that installed this program prints these; an install hears only why it did not get a newer one.
      const standing = options.newest ? standingLines(install, ports) : done === null ? [] : codeGraphStanding(install, ports).refused;
      for (const line of standing) runtime.out(line);
      if (problem !== null) runtime.err(problem);
      return 0;
    } catch (error) {
      runtime.err(error instanceof Error ? error.message : String(error));
      return "copy" in options && isMachineError(error) ? NOT_CHECKED_EXIT : 1;
    } finally {
      if (!("copy" in options) && runtime.env[PLACE_BOTOB_VARIABLE] === "1") {
        await updateManagedBotob(runtime.updater(), runtime, {}, this.stageBotob);
      }
    }
  }
}
