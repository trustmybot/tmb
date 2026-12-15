// `tmb explain [adaptive|plain|technical]`: sets how the planner explains technical work to the
// Human, or shows the current style. The style is the person's, kept in the program's state folder.
import { EXPLANATION_STYLES, readExplanationStyle, setExplanationStyle } from "../../engine/index.ts";
import { asksHelp, type Command, listed, type Runtime } from "../program/index.ts";

export const EXPLAIN_USAGE = `  tmb explain [adaptive|plain|technical]
                            Set how the planner explains technical work to you: adaptive
                            matches your own wording, plain leads with the outcome in everyday
                            words, technical uses precise terms. Without a value, shows the style`;

export type ExplainIo = { out: (line: string) => void; err: (line: string) => void };

function styleLine(stateDir: string): string {
  const { style, isDefault } = readExplanationStyle(stateDir);
  return `The planner's explanation style is ${style} (${isDefault ? "the default" : "as you set it"}).`;
}

export function runExplainCommand(args: string[], stateDir: string, programName: string, io: ExplainIo): number {
  if (args.length > 1) {
    io.err(`${programName} explain takes at most one value, got ${args.join(" ")}`);
    return 2;
  }
  const [value] = args;
  if (value !== undefined) {
    if (!(EXPLANATION_STYLES as readonly string[]).includes(value)) {
      io.err(`${programName} explain takes one of ${EXPLANATION_STYLES.join(", ")}, got '${value}'`);
      return 2;
    }
    setExplanationStyle(stateDir, value);
  }
  io.out(styleLine(stateDir));
  return 0;
}

export class ExplainCommand implements Command {
  readonly name = "explain";
  readonly summary = "Set how the planner explains technical work to you";
  readonly listing = listed("Program");
  readonly handsOver = true;

  constructor(private readonly runtime: Runtime) {}

  usage(): string {
    return EXPLAIN_USAGE;
  }

  asksHelp(args: readonly string[]): boolean {
    return asksHelp([...args]);
  }

  async run(args: readonly string[]): Promise<number> {
    const { runtime } = this;
    const env = runtime.feedbackEnvironment();
    return runExplainCommand([...args], env.stateDir, env.program.name, { out: runtime.out, err: runtime.err });
  }
}
