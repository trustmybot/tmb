// The Human's own steps from the permission table run only on a terminal, once the Human types yes there
// (trustmybot/tmb#179): an agent's shell has no terminal, so it is refused before the record is
// opened.
import { HUMAN_YES, humanOnlyStep, humanYesQuestion, isHumanStep, mayTake, notConfirmedRefusal, noTerminalRefusal, withoutKeys } from "../../engine/index.ts";
import { isRefusedSkillInstall, skillPlanLines, uninstallPlan, uninstallPlanLines } from "../commands/index.ts";
import { HUMAN, isFolderName, projectHome, type Runtime } from "../program/index.ts";

export class HumanGate {
  constructor(private readonly runtime: Runtime) {}

  /** True when the call `argv` may go on. */
  async allows(argv: readonly string[]): Promise<boolean> {
    const step = humanOnlyStep(argv);
    if (step === null) return true;
    // The command line records its caller as the user: it asks the same check as a tool call.
    if (!mayTake(HUMAN, step.permission)) {
      this.runtime.err(`tmb: the user may not ${step.what}; nothing was done.`);
      return false;
    }
    if (!isHumanStep(step.permission)) return true;
    // The command refuses a published skill's address and does nothing, so there is no yes to ask for.
    if (step.permission === "extension.install" && isRefusedSkillInstall(argv)) return true;
    // remove and purge name the project's home folder; the question names its full path.
    let folder: string | undefined;
    if (step.permission === "project.remove" || step.permission === "project.purge") {
      const given = firstPositional(argv.slice(1));
      // With no name, or a path, the command refuses with its usage, and does nothing.
      if (given === undefined || !isFolderName(given)) return true;
      const home = projectHome(this.runtime.cwd(), given);
      if (!home.ok) {
        this.runtime.err(`tmb ${argv[0]}: ${home.reason}`);
        return false;
      }
      folder = home.dir;
    }
    // uninstall names each path it deletes before the yes, and refuses at once when it cannot run.
    let plan: string[] = [];
    if (step.permission === "tmb.uninstall") {
      const found = uninstallPlan(this.runtime);
      if (!found.ok) {
        this.runtime.err(`tmb uninstall: ${found.reason}`);
        return false;
      }
      plan = uninstallPlanLines(found.plan);
    }
    if (!this.runtime.attended) {
      this.runtime.err(`tmb: ${noTerminalRefusal(step)}`);
      return false;
    }
    // An install or a remove of a skill names each folder it writes or deletes and the hosts that read it, an install also what the user approves.
    if (step.permission === "extension.install" || step.permission === "extension.remove") plan = skillPlanLines(this.runtime.cwd(), argv);
    for (const line of plan) this.runtime.out(line);
    const terminal = this.runtime.openTerminal();
    let answer: string | null;
    try {
      answer = await terminal.ask(humanYesQuestion(step, argv.map(withoutKeys), folder));
    } finally {
      terminal.close();
    }
    if (answer?.trim().toLowerCase() === HUMAN_YES) return true;
    this.runtime.err(`tmb: ${notConfirmedRefusal(step)}`);
    return false;
  }
}

/** The first word of `args` that is not an option or an option's value (`--host <id>`). */
function firstPositional(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--host") i += 1;
    else if (!arg.startsWith("--")) return arg;
  }
  return undefined;
}
