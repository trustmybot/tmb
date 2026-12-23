// `tmb index` is gone: for one release it only says what replaced it. Delete this file, and its
// entry in the command table, with the release after next.
import { runningName } from "../../engine/index.ts";
import { type Command, type Output, REMOVED } from "../program/index.ts";

const replaced = (program: string): string =>
  `${program} index is gone: the next lookup of the code graph brings it up to date, and the Code Graph page of \`${program} dashboard\` has the Index and Rebuild from scratch buttons; a dashboard started before the update must be started again.`;

export class RemovedIndexCommand implements Command {
  readonly name = "index";
  readonly summary = "Removed";
  readonly listing = REMOVED;

  constructor(private readonly context: { readonly output: Output }) {}

  usage(): string {
    return `  ${replaced(runningName())}`;
  }

  /** Every call, `--help` too, gets the one line. */
  asksHelp(): boolean {
    return false;
  }

  async run(): Promise<number> {
    this.context.output.err(replaced(runningName()));
    return 1;
  }
}
