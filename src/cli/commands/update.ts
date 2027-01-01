// `tmb update`: look for a newer build on this program's channel now, and apply it when it may.
import { parseArgs } from "node:util";
import { type CodeGraphPorts, newerCodeGraph, placeCodeGraph, standingLines } from "../code-graph-command/index.ts";
import { applyUpdate, formatBytes, installedQuickChecks, installOutcome, type OnUpdateProgress, setUpdateMode, UPDATE_MODES, updateModeText, type UpdateProgress, unusedBuildsLine, type Updater } from "../updates/index.ts";
import { type BotobUpdatePorts, listed, ParsedCommand, projectAt, type Runtime, setupBotobForTerminal, updateManagedBotob, UsageError } from "../program/index.ts";

/** Whether the call only reports, or also applies a newer build; or the update mode to set, null to show it. */
type UpdateOptions = { readonly checkOnly: boolean } | { readonly mode: string | null };

export class UpdateCommand extends ParsedCommand<UpdateOptions> {
  readonly name = "update";
  readonly summary = "Look for a newer build";
  readonly listing = listed("Program");

  constructor(
    private readonly runtime: Runtime,
    /** What differs in a test of the code-graph command. */
    private readonly codeGraph: CodeGraphPorts = {},
    private readonly botob: BotobUpdatePorts = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb update [--check]      Look for a newer build on this program's channel now and install
                            it, with the newest code-graph it takes; a running session moves
                            to it at its next tool call. On macOS, dev also installs
                            or updates BoToB. With --check, only say what is newer.
                            After an install inside a project, the new build runs doctor's
                            quick checks there and prints what needs a look.
                            tmb follows stable, tmb-rc rc and tmb-dev dev; tmb-<version>
                            never updates
  tmb update mode [auto|notify|off]
                            Set what tmb does by itself on this machine while a session is
                            open: auto installs a newer build at once, notify keeps it and
                            tells you once, off never looks. Without a value, shows the mode`;
  }

  protected parse(args: readonly string[]): UpdateOptions {
    const { values, positionals } = parseArgs({ args: [...args], options: { check: { type: "boolean" } }, allowPositionals: true, strict: true });
    if (positionals[0] === "mode" && values.check !== true) {
      if (positionals.length > 2) throw new UsageError(`update mode takes at most one value, got ${positionals.slice(1).join(" ")}`);
      const mode = positionals[1] ?? null;
      if (mode !== null && !(UPDATE_MODES as readonly string[]).includes(mode)) throw new UsageError(`update mode takes one of ${UPDATE_MODES.join(", ")}, got '${mode}'`);
      return { mode };
    }
    if (positionals.length > 0) throw new Error(`update takes only mode as an argument, got ${positionals.join(" ")}`);
    return { checkOnly: values.check === true };
  }

  protected async execute(options: UpdateOptions): Promise<number> {
    if ("mode" in options) return this.mode(options.mode);
    const { checkOnly } = options;
    const { out, err, version } = this.runtime;
    const updater = this.runtime.updater();
    const name = updater.program.name;
    if (!updater.active) {
      out(this.inactiveLine(updater));
      // Its code-graph comes on its own: with updates off or a pinned program, one is still brought when there is none.
      if (updater.options.target !== null) await this.updateCodeGraph(updater, checkOnly);
      return 0;
    }
    updater.tidy();
    const stages = new StageLines(this.runtime.ports.stderr);
    const checked = await updater.check({ onProgress: stages.onProgress });
    stages.end();
    if (checked.outcome !== "staged" || checkOnly) updater.keepOutcome(checked);
    const staged = checked.outcome === "staged" ? updater.staged() : null;
    if (staged === null || checkOnly) await updateManagedBotob(updater, this.runtime, { checkOnly }, this.botob);
    if (checked.outcome === "failed") {
      err(`${name} update: could not reach the ${updater.channel} channel: ${checked.error}`);
      // Its releases are elsewhere, so they may be reached all the same.
      await this.updateCodeGraph(updater, checkOnly);
      return 1;
    }
    if (!staged) {
      out(`${name} ${version} is the newest on the ${updater.channel} channel.`);
      await this.updateCodeGraph(updater, checkOnly);
      if (checked.outcome === "current") await setupBotobForTerminal(this.runtime, updater, { checkOnly }, this.botob.setup);
      return 0;
    }
    if (checkOnly) {
      out(`${name} ${staged.version} is ready on the ${updater.channel} channel; this is ${version}.`);
      await this.updateCodeGraph(updater, checkOnly);
      return 0;
    }
    const applied = applyUpdate(updater, { onProgress: stages.onProgress, trustVerified: true }, this.runtime.env);
    updater.keepOutcome(installOutcome(applied));
    if (applied.outcome === "applied") {
      out(`Updated ${name} from ${version} to ${applied.version}.`);
      if (applied.codeGraph.done !== null) out(applied.codeGraph.done);
      if (applied.codeGraph.problem !== null) this.sayCodeGraphFailed(name, applied.codeGraph.problem);
      const waiting = updater.waiting(applied.version!);
      for (const line of waitingLines(waiting)) out(line);
      const unused = unusedBuildsLine(updater);
      if (unused !== null) out(unused);
      const project = projectAt(this.runtime.cwd());
      const found = project === null ? null : installedQuickChecks(updater.options.target!, project, this.runtime.env);
      if (found !== null) out(found);
      await setupBotobForTerminal(this.runtime, updater, { checkOnly }, this.botob.setup);
      return 0;
    }
    if (!applied.byAnother) await updateManagedBotob(updater, this.runtime, {}, this.botob);
    if (applied.outcome === "waiting") {
      out(`${name} ${applied.version} is ready but not installed yet: ${applied.reason}. Run \`${name} update\` again.`);
      this.sayStanding(updater);
      return 0;
    }
    err(`${name} update: could not apply ${applied.version}: ${applied.reason}`);
    this.sayStanding(updater);
    return 1;
  }

  private mode(mode: string | null): number {
    const updater = this.runtime.updater();
    const { stateDir } = updater.options;
    if (mode !== null) setUpdateMode(stateDir, mode);
    this.runtime.out(`The update mode of ${updater.program.name} on this machine is ${updateModeText(stateDir)}.`);
    if (!updater.active) this.runtime.out(this.inactiveLine(updater));
    const staged = updater.staged();
    if (updater.active && staged !== null) this.runtime.out(`${updater.program.name} ${staged.version} is downloaded and not installed; \`${updater.program.name} update\` installs it.`);
    return 0;
  }

  /** Brings the newest code-graph this program takes and puts its command back when it is not in place, then says which one is in use; with `checkOnly`, says that and whether there is a newer one, and changes nothing. */
  private async updateCodeGraph(updater: Updater, checkOnly: boolean): Promise<void> {
    const ports = this.ports();
    if (checkOnly) {
      this.sayStanding(updater);
      return this.sayNewerCodeGraph(updater, ports);
    }
    try {
      const { done, problem } = await placeCodeGraph(updater.options, ports, { newest: true });
      if (done !== null) this.runtime.out(done);
      if (problem !== null) this.runtime.err(`${updater.program.name} update: ${problem}`);
    } catch (error) {
      this.sayCodeGraphFailed(updater.program.name, error instanceof Error ? error.message : String(error));
    }
    this.sayStanding(updater);
  }

  private ports(): CodeGraphPorts {
    return { ...this.runtime.codeGraphPorts(), ...this.codeGraph };
  }

  /** Says which code-graph is in use, and each newer one that was refused, with the reason. */
  private sayStanding({ options }: Updater): void {
    for (const line of standingLines(options, this.ports())) this.runtime.out(line);
  }

  private async sayNewerCodeGraph({ options, program: { name } }: Updater, ports: CodeGraphPorts): Promise<void> {
    try {
      const newer = await newerCodeGraph(options, ports);
      if (newer !== null) this.runtime.out(`code-graph ${newer} is there; \`${name} update\` installs it.`);
    } catch (error) {
      this.runtime.err(`${name} update: could not look for a newer code-graph: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private sayCodeGraphFailed(name: string, problem: string): void {
    this.runtime.err(`${name} update: the code-graph command was not put in place: ${problem}. Run \`${name} update\` to try again.`);
  }

  /** Why this build never updates itself: it is pinned, runs from source, or updates are off. */
  private inactiveLine(updater: Updater): string {
    const name = updater.program.name;
    const { version } = this.runtime;
    if (updater.pinned) return `${name} is pinned to ${version} and never updates itself; install tmb, tmb-rc or tmb-dev to follow a channel.`;
    if (updater.options.enabled) return `tmb ${version} runs from source and does not update itself.`;
    return `Updates are turned off (TMB_NO_UPDATE=1); this is ${name} ${version}.`;
  }
}

/** The width of the download's bar, in characters between its brackets. */
const BAR_WIDTH = 30;
const MEGABYTE = 1024 * 1024;

/**
 * Prints each stage of an update to stderr as it starts. On a terminal, with the size known, the
 * download is a byte bar redrawn in place on one line; otherwise every line is plain.
 */
class StageLines {
  /** The bar as last drawn, while its line is still open. */
  private bar: string | null = null;

  constructor(private readonly stderr: { write(text: string): unknown; isTTY?: boolean }) {}

  readonly onProgress: OnUpdateProgress = (progress) => {
    if (progress.stage !== "bytes") {
      this.end();
      this.stderr.write(`${stageLine(progress)}\n`);
      return;
    }
    if (this.stderr.isTTY !== true || progress.totalBytes === null || progress.totalBytes === 0) return;
    const drawn = byteBar(progress.receivedBytes, progress.totalBytes);
    if (drawn === this.bar) return;
    this.stderr.write(`\r${drawn}`);
    this.bar = drawn;
  };

  /** Ends the bar's line, so whatever prints next starts on its own. */
  end(): void {
    if (this.bar === null) return;
    this.stderr.write("\n");
    this.bar = null;
  }
}

function stageLine(progress: Exclude<UpdateProgress, { stage: "bytes" }>): string {
  switch (progress.stage) {
    case "checking":
      return `Checking the ${progress.channel} channel…`;
    case "downloading":
      return `Downloading ${progress.version}${progress.totalBytes === null ? "" : ` (${formatBytes(progress.totalBytes)})`}`;
    case "downloaded":
      return `${progress.version} is already downloaded`;
    case "verifying":
      return "Verifying…";
    case "installing":
      return "Installing…";
  }
}

/** `[#####-----] 12.3 / 105.0 MB`. */
function byteBar(received: number, total: number): string {
  const filled = Math.min(BAR_WIDTH, Math.floor((received / total) * BAR_WIDTH));
  return `[${"#".repeat(filled)}${"-".repeat(BAR_WIDTH - filled)}] ${(received / MEGABYTE).toFixed(1)} / ${(total / MEGABYTE).toFixed(1)} MB`;
}

type Waiting = ReturnType<Updater["waiting"]>[number];

/**
 * One line per group of sessions that wait for the same reason, in the same project, on the same
 * build: a session alone is named by its title and start time, several are counted.
 */
export function waitingLines(waiting: Waiting[]): string[] {
  const groups = new Map<string, Waiting[]>();
  for (const entry of waiting) {
    const key = JSON.stringify([entry.lease.project, entry.lease.build, entry.front, entry.reason]);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  return [...groups.values()].map((group) => {
    const { lease, reason, front } = group[0]!;
    if (group.length === 1) {
      const title = lease.title ? `"${lease.title}", ` : "";
      const stays = front === undefined ? `stays on ${lease.build}` : `runs ${lease.build}, but its front stays on ${front}`;
      return `The session in ${lease.project} (${title}started ${new Date(lease.startedAt).toLocaleString()}) ${stays}: ${reason}.`;
    }
    const plural = reason
      .replace(/\bit moves at its\b/, "they move at their")
      .replace(/\bit moves\b/, "they move")
      .replace(/^it could not move/, "they could not move")
      .replace(/\bits front stays\b/, "their fronts stay")
      .replace(/\bthe session keeps working, and gets\b/, "the sessions keep working, and get");
    const stay = front === undefined ? `stay on ${lease.build}` : `run ${lease.build}, but their fronts stay on ${front}`;
    return `${group.length} sessions in ${lease.project} ${stay}: ${plural}.`;
  });
}
