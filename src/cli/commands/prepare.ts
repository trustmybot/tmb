// What `tmb init` runs with: the setup options, from the call's flags.
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import type { FeedbackEnv } from "../../engine/index.ts";
import { colourOn, ParsedCommand, type Runtime } from "../program/index.ts";
import type { SetupFlags, SetupOptions } from "./setup.ts";

export const INIT_OPTIONS = { host: { type: "string" }, role: { type: "string" }, "add-push-gate": { type: "boolean" } } as const;

export abstract class PrepareCommand extends ParsedCommand<SetupFlags> {
  constructor(protected readonly runtime: Runtime) {
    super();
  }

  /** The setup run's options in the folder the command runs in. */
  protected setupOptions(flags: SetupFlags, feedback: FeedbackEnv | undefined): SetupOptions {
    const { runtime } = this;
    return {
      projectDir: runtime.cwd(),
      tmbCommand: runtime.tmbCommand(),
      program: runtime.runningProgram(),
      adapters: HOST_ADAPTERS,
      flags,
      out: runtime.out,
      colour: colourOn(runtime.ports.stdout, runtime.env),
      feedback,
    };
  }
}
