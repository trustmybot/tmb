// `tmb role start`: run a role on the host --host or role_hosts names, and keep in the record what that host reported of the
// run (ADAPTERS.md, "A worker or reviewer on another host"). Its stdout is the host's final answer alone.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:os";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import type { HostAdapter } from "../../adapters/index.ts";
import { beginHostStart, checkLocalModel, HandlerError, type HostProcess, type HostRunReading, hostStartPlan, type HostStartPlan, inLocalRoleStart, isAnotherModel, type LocalServerFetch, type LocalSession, localSessionEnvironment, localSessionOf, mainModelOf, messageOf, openProjectStore, projectRootOf, recordHostRun, REVIEWER, type RoleStart, type RoleStartRequest, roleStartEnvironment, runningName, withoutHandOverVariables, withoutLocalSessionVariables, withoutRoleStartVariables } from "../../engine/index.ts";
import { type SpawnListener, startPriceCopy } from "../../syncer/index.ts";
import type { Output } from "../program/index.ts";
import { cannotOpenLine } from "./record.ts";

/** What a start uses of the process it runs in. */
export type RoleStartPorts = {
  readonly env: NodeJS.ProcessEnv;
  readonly stdin: { readonly isTTY?: boolean };
  /** Reads all of stdin. */
  readonly readStdin: () => Promise<string>;
  readonly once: (signal: NodeJS.Signals, listener: () => void) => void;
  /** Registers and removes a repeated signal listener (used for SIGINT during an interactive session); defaults to `process`. */
  readonly on?: (signal: NodeJS.Signals, listener: () => void) => void;
  readonly off?: (signal: NodeJS.Signals, listener: () => void) => void;
  /** Checks a local model server before the host starts; defaults to global fetch. */
  readonly fetch?: LocalServerFetch;
};

/** What a start needs to copy the prices of a model its run used for the first time; the runtime gives the first two, and `spawn` is the OS's unless a test stands in. */
export type RoleStartPrices = {
  readonly copiesPrices: boolean;
  /** The command of the running build. */
  ownCommand(): readonly string[];
  readonly spawn?: SpawnListener;
};

/** The signals whoever started this command stops it with, which reach the host too. */
const FORWARDED = ["SIGINT", "SIGTERM"] as const;
/** How long the host's output may still arrive after its process ended: a process it left running may hold the pipe open. */
const DRAIN_MS = 2_000;
const NOT_STARTED = 1;

export class RoleStarter {
  constructor(
    private readonly output: Output,
    private readonly adapters: readonly HostAdapter[],
    private readonly ports: RoleStartPorts,
    /** Left out, a start copies no prices. */
    private readonly prices?: RoleStartPrices,
  ) {}

  /** Runs the role to its end; resolves to the host's exit code. */
  async start(cwd: string, request: RoleStartRequest): Promise<number> {
    if (inLocalRoleStart(this.ports.env)) {
      this.error("a role on a local model starts no other role; start it from the planner's session");
      return NOT_STARTED;
    }
    const projectDir = projectRootOf(cwd);
    const localSession = localSessionOf(this.ports.env);
    const plan = this.planOf(projectDir, request, false, localSession);
    if (plan === null) return NOT_STARTED;
    if (plan.local !== undefined) {
      const refusal = await checkLocalModel(plan.local.server, plan.local.model, { fetch: this.ports.fetch });
      if (refusal !== null) {
        this.error(refusal);
        return NOT_STARTED;
      }
    }
    const adapter = this.adapters.find(({ id }) => id === plan.host)!;
    if (plan.interactive) {
      if (plan.warning !== undefined) this.error(plan.warning);
      const ended = await this.runInteractive(plan, localSessionEnvironment(plan.local!));
      if ("problem" in ended) {
        this.error(`${adapter.name} could not start: ${ended.problem}`);
        return NOT_STARTED;
      }
      return ended.exitCode;
    }
    if (request.role === REVIEWER && this.planOf(projectDir, request, true, localSession) === null) return NOT_STARTED;
    const reader = adapter.runReader();
    const pair = plan.local ?? plan.asked;
    const start: RoleStart = {
      line: request.prompt,
      id: randomUUID(),
      ...(pair?.model === undefined ? {} : { requestedModel: pair.model }),
      ...(pair?.effort === undefined ? {} : { effort: pair.effort }),
      ...(plan.local === undefined ? {} : { local: true }),
    };
    if (plan.warning !== undefined) this.error(plan.warning);
    const ended = await this.run(plan, roleStartEnvironment(start, projectDir), (line) => {
      if (line.trim() !== "" && !reader.read(line)) this.error(`${adapter.name}: ${line}`);
    });
    if ("problem" in ended) {
      this.error(`${adapter.name} could not start: ${ended.problem}`);
      return NOT_STARTED;
    }
    const reading = reader.end();
    if (reading.report.error !== null) this.error(`${adapter.name} reported: ${reading.report.error}`);
    try {
      const run = recordHostRun(
        { projectDir, host: plan.host, startId: start.id, readSession: adapter.readSession, ...(plan.local === undefined ? {} : { localModel: plan.local.model }) },
        reading,
        ended,
      );
      if (run === null) this.error(`no session of ${adapter.name} claimed the ${request.role}'s run, so nothing was recorded of it; ${this.unclaimedCause(adapter, [plan.folder, projectDir], request.role, ended.exitCode)}`);
      // The host's own hooks may have run before its report named the provider, or not at all.
      else if (this.prices?.copiesPrices) startPriceCopy(projectDir, { command: this.prices.ownCommand(), spawn: this.prices.spawn });
    } catch (error) {
      this.error(`the run was not recorded: ${messageOf(error)}`);
    }
    if (plan.asked?.model !== undefined) this.tellOtherModel(adapter, plan.asked.model, reading);
    if (reading.answer !== null) this.output.out(reading.answer.trimEnd());
    return ended.exitCode;
  }

  /** Says when the host reports that it ran another model than the full id this start named: its output's model, else the one its session's own files name. */
  private tellOtherModel(adapter: HostAdapter, named: string, { model, report }: HostRunReading): void {
    const ran = model ?? (report.hostSessionId === null ? null : mainModelOf(adapter.readSession?.(report.hostSessionId).cost ?? []));
    if (ran !== null && isAnotherModel(adapter.id, named, ran)) this.error(`this start named the model ${named}, and ${adapter.name} reports that it ran on ${ran}`);
  }

  /**
   * Why no session claimed a run: a host that failed and holds no agent file for the role, in the folder it
   * ran in or the project's, could not start the role at all; any other host may run none of tmb's hooks.
   */
  private unclaimedCause(adapter: HostAdapter, folders: readonly string[], role: string, exitCode: number): string {
    const held = adapter.teamFiles === undefined || folders.some((folder) => adapter.teamFiles!.agentFiles(folder).some(({ name }) => name === role));
    if (exitCode === 0 || held) return `${adapter.name} may not run tmb's hooks here`;
    return `${adapter.name} has no agent file for the ${role} in this project, so it could not start it. Run \`${runningName()} init\` to write the agent files of every host the project is set up for, then start the ${role} again`;
  }

  private error(text: string): void {
    this.output.err(`tmb role start: ${text}`);
  }

  private planOf(projectDir: string, request: RoleStartRequest, commit: boolean, localSession?: LocalSession): HostStartPlan | null {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      this.output.err(cannotOpenLine(projectDir, opened.error));
      return null;
    }
    try {
      return commit ? beginHostStart(opened.store, projectDir, request, localSession) : hostStartPlan(opened.store, projectDir, request, localSession);
    } catch (error) {
      if (!(error instanceof HandlerError)) throw error;
      this.error(error.message);
      return null;
    } finally {
      opened.store.close();
    }
  }

  /** Builds the child's environment from `baseEnv`, `unsetEnvPrefixes`, `variables` and `commandEnv` (undefined values delete keys). */
  private childEnv(
    baseEnv: NodeJS.ProcessEnv,
    variables: Record<string, string>,
    commandEnv: HostStartPlan["env"],
    unsetEnvPrefixes: HostStartPlan["unsetEnvPrefixes"],
  ): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...baseEnv };
    if (unsetEnvPrefixes !== undefined && unsetEnvPrefixes.length > 0) {
      for (const key of Object.keys(env)) {
        if (unsetEnvPrefixes.some((prefix) => key.startsWith(prefix))) delete env[key];
      }
    }
    Object.assign(env, variables);
    for (const [key, value] of Object.entries(commandEnv ?? {})) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    return env;
  }

  /** Runs an interactive host session with inherited stdio; SIGINT goes to the host and tmb does not end on it. */
  private async runInteractive({ argv, folder, env: commandEnv, unsetEnvPrefixes }: HostStartPlan, variables: Record<string, string>): Promise<{ exitCode: number } | { problem: string }> {
    const [program, ...args] = argv;
    // A nested local planner keeps no TMB_LOCAL_* of an outer local session; its own `variables` set what this start asked for.
    const env = this.childEnv(withoutLocalSessionVariables(withoutHandOverVariables(this.ports.env)), variables, commandEnv, unsetEnvPrefixes);
    const child = spawn(program!, args, { cwd: folder, env, stdio: "inherit" });
    const on = this.ports.on ?? ((signal, listener) => void process.on(signal, listener));
    const off = this.ports.off ?? ((signal, listener) => void process.off(signal, listener));
    const ignoreSigint = () => {};
    on("SIGINT", ignoreSigint);
    this.ports.once("SIGTERM", () => child.kill("SIGTERM"));
    return new Promise((resolve) => {
      child.on("error", (error) => {
        off("SIGINT", ignoreSigint);
        if (child.pid === undefined) resolve({ problem: "code" in error && error.code === "ENOENT" ? `${program} is not installed, or not on PATH` : messageOf(error) });
      });
      child.on("exit", (code, signal) => {
        off("SIGINT", ignoreSigint);
        resolve({ exitCode: code ?? 128 + (signal === null ? 0 : constants.signals[signal]) });
      });
    });
  }

  /** The host's process from its start to its end, with each line it writes on stdout read as it comes. */
  private async run({ argv, stdin, folder, env: commandEnv, unsetEnvPrefixes }: HostStartPlan, variables: Record<string, string>, read: (line: string) => void): Promise<HostProcess | { problem: string }> {
    const began = Date.now();
    const [program, ...args] = argv;
    // A started role gets its own TMB_START_* alone and never the local planner's TMB_LOCAL_* variables.
    const env = this.childEnv(withoutRoleStartVariables(withoutLocalSessionVariables(withoutHandOverVariables(this.ports.env))), variables, commandEnv, unsetEnvPrefixes);
    const child = spawn(program!, args, { cwd: folder, env, stdio: ["pipe", "pipe", "inherit"] });
    // A host that ends before it read its prompt closes the pipe; its exit says why.
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
    for (const signal of FORWARDED) this.ports.once(signal, () => child.kill(signal));
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", read);
    const drained = once(lines, "close");
    return new Promise((resolve) => {
      child.on("error", (error) => {
        if (child.pid === undefined) resolve({ problem: "code" in error && error.code === "ENOENT" ? `${program} is not installed, or not on PATH` : messageOf(error) });
      });
      child.on("exit", async (code, signal) => {
        const wallMs = Date.now() - began;
        await Promise.race([drained, Bun.sleep(DRAIN_MS)]);
        lines.close();
        child.stdout.destroy();
        resolve({ exitCode: code ?? 128 + (signal === null ? 0 : constants.signals[signal]), signal, wallMs });
      });
    });
  }
}
