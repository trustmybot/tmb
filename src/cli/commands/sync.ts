// `tmb sync`: poll every repo's remote now, at the Human's request (trustmybot/tmb#70). The request
// skips the two-minute floor between polls, never another poll's live claim or the remote's own wait.
import { parseArgs } from "node:util";
import { projectRootOf } from "../../engine/index.ts";
import { type SyncOptions, type SyncOutcome, syncProject } from "../../syncer/index.ts";
import { listed, ParsedCommand, type Runtime } from "../program/index.ts";

/** What the command lets a test set: how each repo's remote is asked, and the clock. */
export type SyncCommandOptions = Pick<SyncOptions, "askFor" | "now">;

export class SyncCommand extends ParsedCommand<void> {
  readonly name = "sync";
  readonly summary = "Bring the remote's changes into the record now";
  readonly listing = listed("Work");

  constructor(
    private readonly runtime: Runtime,
    private readonly options: SyncCommandOptions = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb sync                  Poll every repo's remote now and fold its changes into the record.
                            Skips the two-minute floor between polls, never another poll's
                            claim or the remote's own wait. Prints one line per repo; exits 1
                            when a repo's remote could not be read (an origin not on
                            GitHub has nothing to sync and exits 0)`;
  }

  protected parse(args: readonly string[]): void {
    parseArgs({ args: [...args], options: {}, allowPositionals: false, strict: true });
  }

  protected async execute(): Promise<number> {
    const outcomes = await syncProject(projectRootOf(this.runtime.cwd()), { ...this.options, force: true });
    for (const outcome of outcomes) this.runtime.out(syncLine(outcome));
    return outcomes.every(polled) ? 0 : 1;
  }
}

/** True when the poll read the remote, or rightly did not: held by a claim or the remote's wait, issue sync off, or an origin not on GitHub, which has nothing to sync. */
function polled(outcome: SyncOutcome): boolean {
  return outcome.ok || outcome.cannot === "held" || outcome.cannot === "off" || outcome.cannot === "not_github";
}

/** One repo's line: what changed, until when it is held, or why it was not read. */
export function syncLine(outcome: SyncOutcome): string {
  const where = outcome.remote === null ? outcome.repo : `${outcome.repo} (${outcome.remote})`;
  if (outcome.ok) {
    const { created, updated, skipped } = outcome.count;
    return `${where}: ${outcome.changed ? "changed" : "unchanged"}, ${created} created, ${updated} updated, ${skipped} skipped`;
  }
  if (outcome.cannot === "held") return `${where}: held until ${outcome.until} (${outcome.why})`;
  if (outcome.cannot === "not_github") return `${where}: not_github: ${outcome.why}, so there is nothing to sync`;
  return `${where}: ${outcome.cannot}: ${outcome.why}`;
}
