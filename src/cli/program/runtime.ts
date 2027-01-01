// The running tmb as its commands see it: the process it runs in, its streams and terminal, and
// the program it is. The entry makes one and hands it to each command; no command reads the
// process itself.
import { spawnSync } from "node:child_process";
import { type ApiKeys, HOST_ADAPTERS, type HookRun, type HostAdapter } from "../../adapters/index.ts";
import { type FeedbackEnv, feedbackEnv, GH_FEEDBACK_GITHUB, ghApi, localSessionOf, type Program, roleStartOf, runningProgram, UNATTENDED_VARIABLE, version, versionLine, withoutKeys } from "../../engine/index.ts";
import type { CodeGraphPorts } from "../code-graph-command/index.ts";
import type { Output } from "./command.ts";
import { ancestorsOf, HANDED_OVER_VARIABLE, INSTALLED_FILE_VARIABLE, isCompiledEntry, isProcessRunning, refreshProject, Updater, type UpdaterOptions, updaterOptions, type WiredProgram, wiredProgramAt } from "../updates/index.ts";
import type { DoctorEnv } from "./doctor-env.ts";
import { mergedPullsByGh } from "./github.ts";
import { colourOn, Paint } from "./help.ts";
import { projectAt } from "./project-home.ts";
import { TerminalPrompt } from "./terminal.ts";

/** How long doctor waits for another tmb program's `--version`. */
const VERSION_TIMEOUT_MS = 5_000;

/** The signals that stop a command, and whatever process it runs. */
export const STOP_SIGNALS = ["SIGINT", "SIGTERM"] as const;

/** The parts of the process a run uses. */
export type ProcessPorts = {
  readonly env: NodeJS.ProcessEnv;
  /** The user's API keys, which `env` no longer holds. */
  readonly apiKeys?: ApiKeys;
  readonly stdin: NodeJS.ReadStream;
  readonly stdout: NodeJS.WriteStream;
  readonly stderr: NodeJS.WriteStream;
  readonly execPath: string;
  readonly pid: number;
  readonly ppid: number;
  readonly platform: NodeJS.Platform;
  readonly cwd: () => string;
  /** The file the run started from: the executable when compiled, else this source's entry. */
  readonly main: string;
  /** Reads all of stdin. */
  readonly readStdin: () => Promise<string>;
  readonly once: (signal: NodeJS.Signals, listener: () => void) => void;
  readonly exit: (code: number) => void;
};

export class Runtime {
  readonly version = version;
  readonly compiled: boolean;
  /** Where the record commands write; what goes to `err` is coloured as stderr allows. */
  readonly output: Output;

  constructor(readonly ports: ProcessPorts) {
    this.compiled = isCompiledEntry(ports.main);
    this.output = {
      out: this.out,
      err: this.err,
      get colour() {
        return colourOn(ports.stderr, ports.env);
      },
    };
  }

  readonly out = (text: string): void => {
    this.ports.stdout.write(`${text}\n`);
  };

  readonly err = (text: string): void => {
    this.errText(`${text}\n`);
  };

  /** Writes text to stderr as it is, but for anything that may be a key: an error may quote what was typed (trustmybot/tmb#1059). */
  errText(text: string): void {
    this.ports.stderr.write(withoutKeys(text));
  }

  get env(): NodeJS.ProcessEnv {
    return this.ports.env;
  }

  cwd(): string {
    return this.ports.cwd();
  }

  outPaint(): Paint {
    return new Paint(colourOn(this.ports.stdout, this.ports.env));
  }

  errPaint(): Paint {
    return new Paint(colourOn(this.ports.stderr, this.ports.env));
  }

  /** The installed file this tmb runs from; null when it runs from source. */
  get installed(): string | null {
    return this.compiled ? this.ports.execPath : null;
  }

  /** Whether a person is at both ends: stdin and stdout are a terminal. */
  get attended(): boolean {
    return this.ports.stdin.isTTY === true && this.ports.stdout.isTTY === true;
  }

  /** A prompt on the terminal when a person is at both ends; null otherwise. The caller closes it. */
  terminal(): TerminalPrompt | null {
    return this.attended ? this.openTerminal() : null;
  }

  /** A prompt on the terminal, whoever is there. The caller closes it. */
  openTerminal(): TerminalPrompt {
    return new TerminalPrompt(this.ports.stdin, this.ports.stdout);
  }

  /** Resolves when the process is asked to stop: Ctrl+C or a termination signal. */
  untilStopped(): Promise<void> {
    return new Promise<void>((resolve) => {
      for (const signal of STOP_SIGNALS) this.ports.once(signal, () => resolve());
    });
  }

  /** Only `1` turns unattended mode on; unset or any other value leaves the run attended. */
  hookRun(): HookRun {
    // Only this entry point reads the environment; the adapter and the engine get plain values.
    const start = roleStartOf(this.ports.env);
    const localSession = localSessionOf(this.ports.env);
    return {
      unattended: this.ports.env[UNATTENDED_VARIABLE] === "1",
      ...(start === undefined ? {} : { start }),
      ...(localSession === undefined ? {} : { localSession }),
    };
  }

  updaterOptions(): UpdaterOptions {
    return updaterOptions(version, this.compiled, this.ports.env);
  }

  updater(): Updater {
    return new Updater(this.updaterOptions());
  }

  /** Whether tmb copies the price file on its own: an installed build, as only one updates itself, with tmb's own network use not turned off. */
  get copiesPrices(): boolean {
    return this.compiled && this.updaterOptions().enabled;
  }

  /** What placing, checking or releasing the code-graph command reads of this process. */
  codeGraphPorts(): CodeGraphPorts {
    return { env: this.ports.env, platform: this.ports.platform, command: this.ownCommand() };
  }

  /** The program this build is, as its version line names it. */
  program(): Program {
    return this.updaterOptions().program!;
  }

  versionLine(): string {
    return versionLine(this.program());
  }

  /** The running program's name and version, which a project is tied to. */
  runningProgram(): { name: string; version: string } {
    return { name: runningProgram(version).name, version };
  }

  /** The command that runs this tmb: the executable, plus the entry file when run from source. */
  ownCommand(): string[] {
    return this.compiled ? [this.ports.execPath] : [this.ports.execPath, this.ports.main];
  }

  /**
   * The command a project's wiring calls: this tmb, or the installed file when this is a kept build
   * serving a handed-over call, so wiring never names a kept build.
   */
  tmbCommand(): string[] {
    const installed = this.ports.env[HANDED_OVER_VARIABLE] === "1" ? this.ports.env[INSTALLED_FILE_VARIABLE] : undefined;
    return installed ? [installed] : this.ownCommand();
  }

  /** The processes above this one, nearest first. */
  ancestors(): number[] {
    return ancestorsOf(this.ports.pid, this.ports.ppid, this.ports.platform);
  }

  /** The feedback program's environment for this tmb; `hosts` are the ones a report names, every supported one unless given. */
  feedbackEnvironment(hosts: readonly HostAdapter[] = HOST_ADAPTERS): FeedbackEnv {
    const options = this.updaterOptions();
    const program = options.program!;
    return feedbackEnv({ stateDir: options.stateDir, program, version, versionLine: versionLine(program), hosts: () => hostLines(hosts) });
  }

  /** Brings a project's host files to this tmb after an update (trustmybot/tmb#128). Never throws. */
  hostFileRefresh(projectDir: string): string | null {
    return refreshProject({ projectDir, program: this.runningProgram(), tmbCommand: this.tmbCommand(), adapters: HOST_ADAPTERS });
  }

  /** The program the wiring of the project this run is in calls; null outside a project, with no wiring, or on any error. Never throws. */
  projectProgram(): WiredProgram | null {
    try {
      const project = projectAt(this.cwd());
      return project === null ? null : wiredProgramAt(project, HOST_ADAPTERS);
    } catch {
      return null;
    }
  }

  /** What `tmb doctor` works with, for this tmb in `cwd`. */
  doctorEnvironment(cwd: string): DoctorEnv {
    const options = this.updaterOptions();
    return {
      program: options.program!,
      version,
      installed: this.installed,
      stateDir: options.stateDir,
      codeGraph: this.codeGraphPorts(),
      tmbCommand: this.tmbCommand(),
      adapters: HOST_ADAPTERS,
      copiesPrices: this.copiesPrices,
      cwd,
      path: this.ports.env.PATH ?? "",
      platform: this.ports.platform,
      isRunning: isProcessRunning,
      versionOf: (file) => {
        const result = spawnSync(file, ["--version"], { encoding: "utf8", timeout: VERSION_TIMEOUT_MS });
        return result.status === 0 ? result.stdout.trim().split("\n")[0] || null : null;
      },
      gh: () => {
        if (Bun.which("gh") === null) return { installed: false, signedIn: false };
        return { installed: true, signedIn: GH_FEEDBACK_GITHUB.signedIn() };
      },
      now: () => new Date(),
      connections: (projectDir) => this.updater().connections(projectDir),
      mergedPulls: mergedPullsByGh,
      githubApi: (repoDir, repo, endpoint) => ghApi(repoDir, repo, "GET", endpoint),
    };
  }
}

/** Each host with its version, as `<host> 2.1.0`, for a report; a host that is not installed is left out. */
function hostLines(adapters: readonly HostAdapter[]): string[] {
  return adapters.flatMap((adapter) => {
    const found = adapter.detect();
    return found.installed ? [`${adapter.name} ${found.version ?? "(version unknown)"}`] : [];
  });
}
