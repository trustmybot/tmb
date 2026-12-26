// What every command of the command line is: a name, its help, its argument parsing and its run.
// The command table lists them; the entry and the help both read that table.
import type { Actor, SkillInstallReading, SkillRemovalReading } from "../../engine/index.ts";
import { asksHelp } from "./help.ts";

/** The short help's groups, most used first. */
export const GROUP_HEADINGS = ["Project", "Work", "Code", "Program"] as const;
export type GroupHeading = (typeof GROUP_HEADINGS)[number];

/** The heading `tmb help --all` lists the hidden commands under. */
export const HIDDEN_HEADING = "Called by a host, git or tmb itself";

/** Where the help lists a command: under a group, only with `--all` when only a host, git or tmb itself calls it, or nowhere once removed. */
export type Listing = { readonly kind: "listed"; readonly group: GroupHeading } | { readonly kind: "hidden" } | { readonly kind: "removed" };

export const listed = (group: GroupHeading): Listing => ({ kind: "listed", group });
export const HIDDEN: Listing = { kind: "hidden" };
export const REMOVED: Listing = { kind: "removed" };

/** Where a command writes; `colour` says whether what goes to `err` may be coloured. */
export type Output = { readonly out: (text: string) => void; readonly err: (text: string) => void; readonly colour?: boolean };

/** What the user's yes covers: the reading that the lines before the question were made from. */
export type Approved = SkillInstallReading | SkillRemovalReading;

export interface Command {
  readonly name: string;
  /** The short help's line. */
  readonly summary: string;
  readonly listing: Listing;
  /** The actions it takes, in the order its help lists them; a typo of one is told the closest. */
  readonly actions?: readonly string[];
  /** Its detail, as `tmb help <command>` shows it; each entry's head is written `tmb <command>`. */
  usage(): string;
  /** Whether `args` ask for its detail rather than a run. */
  asksHelp(args: readonly string[]): boolean;
  /** Runs it; resolves to the exit code. `approved` is what the user said yes to, for a command that shows it first. */
  run(args: readonly string[], approved?: Approved | null): Promise<number>;
}

/** A command that parses its arguments into its options, then runs with them. */
export abstract class ParsedCommand<Options> implements Command {
  abstract readonly name: string;
  abstract readonly summary: string;
  abstract readonly listing: Listing;
  readonly actions?: readonly string[];

  abstract usage(): string;

  asksHelp(args: readonly string[]): boolean {
    return asksHelp([...args]);
  }

  async run(args: readonly string[], approved: Approved | null = null): Promise<number> {
    return this.execute(this.parse(args), approved);
  }

  protected abstract parse(args: readonly string[]): Options;
  protected abstract execute(options: Options, approved: Approved | null): Promise<number> | number;

  /** The error for a missing or unknown action. */
  protected actionError(action: string | undefined): UsageError {
    if (action !== undefined) return new UnknownActionError(action);
    const actions = this.actions ?? [];
    return new UsageError(`${this.name} needs an action: ${actions.slice(0, -1).join(", ")} or ${actions.at(-1)}`);
  }
}

/** A call the command does not take: written as a usage error, with exit code 2. */
export class UsageError extends Error {
  override name = "UsageError";
}

/** An action the command does not have, such as `tmb task clsoe`. */
export class UnknownActionError extends UsageError {
  override name = "UnknownActionError";
  constructor(readonly action: string) {
    super(`unrecognized command '${action}'`);
  }
}
