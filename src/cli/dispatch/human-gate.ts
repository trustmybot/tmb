// The Human's own steps from the permission table run only on a terminal, once the Human types yes there
// (trustmybot/tmb#179): an agent's shell has no terminal, so it is refused before the record is
// opened.
import { HUMAN_YES, humanOnlyStep, humanYesQuestion, isHumanStep, mayTake, notConfirmedRefusal, noTerminalRefusal, withoutKeys } from "../../engine/index.ts";
import { isRefusedSkillInstall, skillPlan, uninstallPlan, uninstallPlanLines } from "../commands/index.ts";
import { type Approved, HUMAN, isFolderName, projectHome, type Runtime } from "../program/index.ts";

/** Whether a call may go on, and what the user said yes to where the lines before the question were made from a reading. */
export type GateAnswer = { allowed: false } | { allowed: true; approved: Approved | null };

const ALLOWED: GateAnswer = { allowed: true, approved: null };
const REFUSED: GateAnswer = { allowed: false };

export class HumanGate {
  constructor(private readonly runtime: Runtime) {}

  /** Whether the call `argv` may go on, asking the user where the yes is theirs. */
  async ask(argv: readonly string[]): Promise<GateAnswer> {
    const step = humanOnlyStep(argv);
    if (step === null) return ALLOWED;
    // The command line records its caller as the user: it asks the same check as a tool call.
    if (!mayTake(HUMAN, step.permission)) {
      this.runtime.err(`tmb: the user may not ${step.what}; nothing was done.`);
      return REFUSED;
    }
    if (!isHumanStep(step.permission)) return ALLOWED;
    // The command refuses a published skill's address and does nothing, so there is no yes to ask for.
    if (step.permission === "extension.install" && isRefusedSkillInstall(argv)) return ALLOWED;
    // remove and purge name the project's home folder; the question names its full path.
    let folder: string | undefined;
    if (step.permission === "project.remove" || step.permission === "project.purge") {
      const given = firstPositional(argv.slice(1));
      // With no name, or a path, the command refuses with its usage, and does nothing.
      if (given === undefined || !isFolderName(given)) return ALLOWED;
      const home = projectHome(this.runtime.cwd(), given);
      if (!home.ok) {
        this.runtime.err(`tmb ${argv[0]}: ${home.reason}`);
        return REFUSED;
      }
      folder = home.dir;
    }
    // uninstall names each path it deletes before the yes, and refuses at once when it cannot run.
    let plan: string[] = [];
    if (step.permission === "tmb.uninstall") {
      const found = uninstallPlan(this.runtime);
      if (!found.ok) {
        this.runtime.err(`tmb uninstall: ${found.reason}`);
        return REFUSED;
      }
      plan = uninstallPlanLines(found.plan);
    }
    if (!this.runtime.attended) {
      this.runtime.err(`tmb: ${noTerminalRefusal(step)}`);
      return REFUSED;
    }
    // An install or a remove of a skill names each folder it writes or deletes and the hosts that read it, an install also what the user approves.
    const isSkillStep = step.permission === "extension.install" || step.permission === "extension.remove";
    const skill = isSkillStep ? skillPlan(this.runtime.cwd(), argv) : null;
    // With nothing to show there is no yes to ask for: the command refuses in its own words, as it does whatever was not shown.
    if (isSkillStep && skill === null) return ALLOWED;
    if (skill !== null) plan = skill.lines;
    for (const line of plan) this.runtime.out(line);
    const terminal = this.runtime.openTerminal();
    let answer: string | null;
    try {
      answer = await terminal.ask(humanYesQuestion(skill?.published === true ? { ...step, what: step.what.replace("a project skill", "a published skill") } : step, argv.map(withoutKeys), folder));
    } finally {
      terminal.close();
    }
    if (answer?.trim().toLowerCase() === HUMAN_YES) return { allowed: true, approved: skill?.approved ?? null };
    this.runtime.err(`tmb: ${notConfirmedRefusal(step)}`);
    return REFUSED;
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
