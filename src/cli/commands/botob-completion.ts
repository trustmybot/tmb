import { UNATTENDED_VARIABLE } from "../../engine/index.ts";
import { BOTOB_COMPLETION_COMMAND, completeBotobEnrollment, hasBotobRoleMarkers, HIDDEN, ParsedCommand, resolveBotobHome, type Runtime } from "../program/index.ts";

export class BotobCompletionCommand extends ParsedCommand<readonly string[]> {
  readonly name = BOTOB_COMPLETION_COMMAND;
  readonly summary = "Record the verified result of a BoToB enrollment hook";
  readonly listing = HIDDEN;

  constructor(private readonly runtime: Runtime) {
    super();
  }

  usage(): string {
    return "  tmb complete-botob-enrollment <host-session> <occurred-ms> <nonce> (called by tmb)";
  }

  protected parse(args: readonly string[]): readonly string[] {
    return args;
  }

  protected async execute([hostSessionId, timestamp, nonce, ...extra]: readonly string[]): Promise<number> {
    const { runtime } = this;
    if (!hostSessionId || !nonce || !runtime.env.BTB_HOME || !timestamp || !/^\d{13}$/.test(timestamp) || extra.length !== 0 ||
        !runtime.compiled || runtime.ports.platform !== "darwin" ||
        runtime.env[UNATTENDED_VARIABLE] === "1" || hasBotobRoleMarkers(runtime.env)) return 0;
    const { program, stateDir } = runtime.updaterOptions();
    const folder = resolveBotobHome(runtime.env, stateDir);
    if (program?.channel === "dev" && !("reason" in folder)) {
      await completeBotobEnrollment({
        stateDir, projectDir: runtime.cwd(), hostSessionId, occurredMs: Number(timestamp), nonce, botobHome: folder.botobHome,
      });
    }
    return 0;
  }
}
