// `tmb sync`: poll every repo's remote now, at the Human's request (trustmybot/tmb#70). The request
// skips the two-minute floor between polls, never another poll's live claim or the remote's own wait.
import { parseArgs } from "node:util";
import { HOST_ADAPTERS, splitReaderOf } from "../../adapters/index.ts";
import { projectRootOf } from "../../engine/index.ts";
import { copyPrices, type CopyPricesOptions, runListener, type RunListenerOptions, type SyncOptions, type SyncOutcome, syncProject } from "../../syncer/index.ts";
import { listed, ParsedCommand, type Runtime, UsageError } from "../program/index.ts";

/** What the command lets a test set: how each repo's remote is asked, and the clock; for `listen`, the listener's seams; for `prices`, how the file is read. */
export type SyncCommandOptions = Pick<SyncOptions, "askFor" | "now"> & { listener?: Omit<RunListenerOptions, "signal" | "log">; prices?: CopyPricesOptions };

/** Plain `tmb sync` polls; `tmb sync listen` runs the session listener; `tmb sync prices` copies the price file. */
type SyncAction = "poll" | "listen" | "prices";

export class SyncCommand extends ParsedCommand<SyncAction> {
  readonly name = "sync";
  readonly summary = "Bring the remote's changes into the record now";
  readonly listing = listed("Work");
  override readonly actions = ["prices", "listen"] as const;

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
                            GitHub has nothing to sync and exits 0)
  tmb sync prices           Copy what is new in tmb's public price file into the record now, for
                            the models your runs and sessions used, and split older usage stored
                            as totals only from the host's transcripts, so it can be priced. tmb
                            does it by itself once a day. Prints one line; exits 1 when the
                            prices could not be copied
  tmb sync listen           Run the session listener in the foreground. Started by tmb itself
                            when a session opens, never typed by the Human: it waits for the
                            remote's events on the open pull requests of tmb's own work and
                            ends when its lease runs out, its claim is taken, or 24 hours pass`;
  }

  protected parse(args: readonly string[]): SyncAction {
    const { positionals } = parseArgs({ args: [...args], options: {}, allowPositionals: true, strict: true });
    const [action, ...rest] = positionals;
    if (action === undefined) return "poll";
    if (action !== "listen" && action !== "prices") throw this.actionError(action);
    if (rest.length > 0) throw new UsageError(`sync ${action} takes no arguments, got ${rest.join(" ")}`);
    return action;
  }

  protected async execute(action: SyncAction): Promise<number> {
    if (action === "listen") return this.listen();
    if (action === "prices") return this.copyPrices();
    const outcomes = await syncProject(projectRootOf(this.runtime.cwd()), { ...this.options, force: true });
    for (const outcome of outcomes) this.runtime.out(syncLine(outcome));
    return outcomes.every(polled) ? 0 : 1;
  }

  /** Copies the price file, whatever the time of the last copy: TMB_NO_UPDATE stops only the copies tmb starts by itself. */
  private async copyPrices(): Promise<number> {
    const copy = await copyPrices(projectRootOf(this.runtime.cwd()), { splitsOf: splitReaderOf(HOST_ADAPTERS), ...this.options.prices });
    if (!copy.ok) {
      this.runtime.out(`prices: not copied: ${copy.why}`);
      return 1;
    }
    const failed = copy.splitFailure === undefined ? "" : `; ${copy.splitFailure}`;
    this.runtime.out(`prices: rows added: ${copy.added.rows}, exchange days added: ${copy.added.days}, runs and sessions split: ${copy.split}${failed}`);
    return 0;
  }

  /** Runs the listener until it ends, or until the process is asked to stop; its lines go to its log. */
  private async listen(): Promise<number> {
    const stop = new AbortController();
    void this.runtime.untilStopped().then(() => stop.abort());
    const ended = await runListener(projectRootOf(this.runtime.cwd()), { ...this.options.listener, signal: stop.signal, log: (line) => this.runtime.out(line) });
    return ended.end === "no_record" ? 1 : 0;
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
