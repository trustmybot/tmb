// The commands tmb no longer has: for one release each only says what replaced it. Delete this file,
// and its entry in the command table, with the release after next.
import { runningName } from "../../engine/index.ts";
import { type Command, type Output, REMOVED } from "../program/index.ts";

type Context = { readonly output: Output };

class RemovedCommand implements Command {
  readonly summary = "Removed";
  readonly listing = REMOVED;

  constructor(
    private readonly context: Context,
    readonly name: string,
    private readonly replaced: (program: string) => string,
  ) {}

  usage(): string {
    return `  ${this.replaced(runningName())}`;
  }

  /** Every call, `--help` too, gets the one line. */
  asksHelp(): boolean {
    return false;
  }

  async run(): Promise<number> {
    this.context.output.err(this.replaced(runningName()));
    return 1;
  }
}

/** Every removed command, each with its one line. */
export function removedCommands(context: Context): Command[] {
  return [
    new RemovedCommand(context, "graph", (program) => `${program} graph is gone: run \`code-graph <command>\` in the repo (\`code-graph --help\` lists them); agents use the code_graph_* tools.`),
  ];
}
