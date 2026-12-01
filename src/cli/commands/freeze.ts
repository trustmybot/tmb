// `tmb freeze --reason <text>` and `tmb unfreeze`: the Human stops all work in the project, and
// lets it go on again (trustmybot/tmb#64). One freeze is in force at a time. Both are the Human's
// alone, so the command line runs them only on a terminal, after the Human types yes.
import { parseArgs } from "node:util";
import { openProjectStore, projectRootOf, runningName, type Store } from "../../engine/index.ts";
import { HUMAN, listed, ParsedCommand, type Runtime, UsageError } from "../program/index.ts";
import { cannotOpenLine, who } from "./record.ts";

type ActiveFreeze = NonNullable<ReturnType<Store["activeFreeze"]>>;

/** The freeze in force, as a refusal or a notice names it. */
function described(freeze: ActiveFreeze): string {
  return `${freeze.id}, by ${who(freeze.createdBy)} at ${freeze.createdAt}, because: ${freeze.reason}`;
}

/** Runs `work` on the record of the project holding the folder the command was typed in; 1 when there is none. */
function withRecord(runtime: Runtime, work: (store: Store) => number): number {
  const projectDir = projectRootOf(runtime.cwd());
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    runtime.err(cannotOpenLine(projectDir, opened.error));
    return 1;
  }
  try {
    return work(opened.store);
  } finally {
    opened.store.close();
  }
}

export class FreezeCommand extends ParsedCommand<string> {
  readonly name = "freeze";
  readonly summary = "Freeze all work in the project";
  readonly listing = listed("Project");

  constructor(private readonly runtime: Runtime) {
    super();
  }

  usage(): string {
    return `  tmb freeze --reason <text>
                            Freeze all work in the project: starting a task, closing one and
                            opening a pull request are refused until tmb unfreeze (the Human
                            only, on a terminal)`;
  }

  protected parse(args: readonly string[]): string {
    const { values, positionals } = parseArgs({ args: [...args], options: { reason: { type: "string" } }, allowPositionals: true, strict: true });
    if (positionals.length > 0) throw new UsageError(`freeze takes no arguments, got ${positionals.join(" ")}`);
    const reason = values.reason?.trim() ?? "";
    if (reason === "") throw new UsageError("freeze needs --reason <text>: why the work stops, so the planner and the record can say it");
    return reason;
  }

  protected execute(reason: string): number {
    return withRecord(this.runtime, (store) => {
      const active = store.activeFreeze();
      if (active !== null) {
        this.runtime.err(`tmb freeze: the project is already frozen (${described(active)}); nothing was recorded. Run \`${runningName()} unfreeze\` first to freeze it again for another reason.`);
        return 1;
      }
      const id = store.recordFreeze(HUMAN, { reason });
      this.runtime.out(
        `Froze the project (${id}): starting a task, closing one and opening a pull request are refused until you lift the freeze with \`${runningName()} unfreeze\`.`,
      );
      return 0;
    });
  }
}

export class UnfreezeCommand extends ParsedCommand<void> {
  readonly name = "unfreeze";
  readonly summary = "Lift the freeze on the project's work";
  readonly listing = listed("Project");

  constructor(private readonly runtime: Runtime) {
    super();
  }

  usage(): string {
    return `  tmb unfreeze              Lift the freeze tmb freeze put on the project's work (the Human
                            only, on a terminal)`;
  }

  protected parse(args: readonly string[]): void {
    const { positionals } = parseArgs({ args: [...args], options: {}, allowPositionals: true, strict: true });
    if (positionals.length > 0) throw new UsageError(`unfreeze takes no arguments, got ${positionals.join(" ")}`);
  }

  protected execute(): number {
    return withRecord(this.runtime, (store) => {
      const active = store.activeFreeze();
      if (active === null) {
        this.runtime.out("The project is not frozen; nothing was changed.");
        return 0;
      }
      store.liftFreeze(HUMAN, active.id, new Date().toISOString());
      this.runtime.out(`Lifted the freeze ${described(active)}. Work may go on.`);
      return 0;
    });
  }
}
