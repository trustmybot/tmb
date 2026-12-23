// `tmb place-code-graph`: puts the code-graph command this program carries on disk and links it beside
// the program. The installer runs it, and tmb runs it in the program an update just installed.
import { parseArgs } from "node:util";
import { type CodeGraphPorts, placeCodeGraph } from "../code-graph-command/index.ts";
import { HIDDEN, ParsedCommand, type Runtime } from "../program/index.ts";
import { PLACE_CODE_GRAPH } from "../updates/index.ts";

export class PlaceCodeGraphCommand extends ParsedCommand<void> {
  readonly name = PLACE_CODE_GRAPH;
  readonly summary = "Put the code-graph command beside this program";
  readonly listing = HIDDEN;

  constructor(
    private readonly runtime: Runtime,
    /** What differs in a test. */
    private readonly ports: CodeGraphPorts = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb place-code-graph      Put the code-graph command this program carries beside it
                            (the installer and an update run this)`;
  }

  protected parse(args: readonly string[]): void {
    parseArgs({ args: [...args], options: {}, allowPositionals: false, strict: true });
  }

  protected execute(): number {
    const { runtime } = this;
    try {
      const done = placeCodeGraph(runtime.updaterOptions(), { ...runtime.codeGraphPorts(), ...this.ports });
      if (done !== null) runtime.out(done);
      return 0;
    } catch (error) {
      runtime.err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
}
