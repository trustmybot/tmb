// `tmb init`: prepare the project in the current directory for one host.
import { listed, noArguments } from "../program/index.ts";
import { parseArgs } from "node:util";
import { INIT_OPTIONS, PrepareCommand } from "./prepare.ts";
import { runInit, type SetupFlags } from "./setup.ts";

export class InitCommand extends PrepareCommand {
  readonly name = "init";
  readonly summary = "Prepare this project for tmb";
  readonly listing = listed("Project");

  usage(): string {
    return `  tmb init [--host <id>] [--role planner|reviewer] [--add-push-gate]
                            Prepare the project in the current directory: create its record,
                            wire one host in its role, add git's push hook and index the code
                            graph. --add-push-gate adds tmb's one line first in a pre-push hook
                            that is another tool's; without it that hook is left alone and the
                            push gate is off there. Asks nothing: it stores a default model for
                            each host's worker, reviewer and curator that has none, and leaves the other
                            settings empty for the planner to fill at its first session.
                            Prints how to start each host; the details go to .tmb/init.log.
                            Run it once per host to use two hosts on one record. Exits 1 while
                            a tmb file you edited is kept as yours: .tmb/init-conflicts.log
                            names it`;
  }

  /** init takes only the host, its role and the yes to another tool's push hook, as it asks nothing and the only other setting it stores is the default models (trustmybot/tmb#162). */
  protected parse(args: readonly string[]): SetupFlags {
    const { values, positionals } = parseArgs({ args: [...args], options: INIT_OPTIONS, allowPositionals: true, strict: true });
    noArguments(this.name, positionals);
    return { host: values.host, role: values.role, addPushGate: values["add-push-gate"] };
  }

  protected async execute(flags: SetupFlags): Promise<number> {
    // init never asks or waits for input. The feedback program's notice at its end is for a person
    // at a terminal; with none, the planner gives it.
    const feedback = this.runtime.attended ? this.runtime.feedbackEnvironment() : undefined;
    // A file of tmb's the Human edited fails init once everything else is written: the conflict log names it (trustmybot/tmb#461).
    const { conflicts } = await runInit(this.setupOptions(flags, feedback));
    return conflicts.length > 0 ? 1 : 0;
  }
}
