// What `tmb init` runs with: the setup options, from the call's flags.
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import type { FeedbackEnv } from "../../engine/index.ts";
import { colourOn, ParsedCommand, type Runtime } from "../program/index.ts";
import { startAlone } from "../updates/index.ts";
import { BUILD_BEHIND_ARGS } from "./graph-build.ts";
import type { SetupFlags, SetupOptions } from "./setup.ts";

export const INIT_OPTIONS = { host: { type: "string" }, role: { type: "string" }, "add-push-gate": { type: "boolean" } } as const;

export abstract class PrepareCommand extends ParsedCommand<SetupFlags> {
  constructor(protected readonly runtime: Runtime) {
    super();
  }

  /** The setup run's options in the folder the command runs in. */
  protected setupOptions(flags: SetupFlags, feedback: FeedbackEnv | undefined): SetupOptions {
    const { runtime } = this;
    const projectDir = runtime.cwd();
    const [program, ...entry] = runtime.ownCommand();
    return {
      projectDir,
      tmbCommand: runtime.tmbCommand(),
      program: runtime.runningProgram(),
      adapters: HOST_ADAPTERS,
      flags,
      out: runtime.out,
      colour: colourOn(runtime.ports.stdout, runtime.env),
      feedback,
      doctor: runtime.doctorEnvironment(projectDir),
      attended: runtime.attended,
      startGraphBuild: () => startAlone(program!, [...entry, ...BUILD_BEHIND_ARGS], runtime.env, projectDir),
    };
  }
}
