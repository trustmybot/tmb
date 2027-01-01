// `tmb role start`: run a role on the host --host or role_hosts names, and keep in the record what that host reported of the
// run (ADAPTERS.md, "A worker or reviewer on another host"). Its stdout is the host's final answer alone.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:os";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { randomUUID } from "node:crypto";
import { type ApiKeyRule, type ApiKeys, type HostAdapter, type KeychainReader, keychainReader, OPENROUTER_KEYCHAIN_ITEM, openRouterKeyOf, withoutApiKey } from "../../adapters/index.ts";
import { API_BILLING, beginHostStart, checkLocalModel, continueStartPlan, endLostStart, HandlerError, type HostProcess, type HostRunReading, type HostStart, type HostStartPlan, hostStartToRun, inLocalRoleStart, isAnotherModel, keepStartProcesses, LocalServerDetails, type LocalServerFetch, type LocalSession, localSessionEnvironment, localSessionOf, mainModelOf, messageOf, openProjectStore, type ProcessMark, processMarkOf, projectRootOf, recordHostRun, requireStartsRoles, reserveContinuation, REVIEWER, type RoleContinueRequest, type RoleStart, type RoleStartRequest, roleStartEnvironment, roleStartOf, runningName, type Store, withoutHandOverVariables, withoutLocalSessionVariables, withoutRoleStartVariables, waitingQuestionText } from "../../engine/index.ts";
import { type SpawnListener, startPriceCopy } from "../../syncer/index.ts";
import { type Output, STOP_SIGNALS } from "../program/index.ts";
import { RealCost } from "./openrouter-run.ts";
import { type NeededPrices, noPriceRefusal, PaidRun, type PaidStop, WATCH_EVERY_MS } from "./paid-run.ts";
import { cannotOpenLine } from "./record.ts";

/** What a start uses of the process it runs in. */
export type RoleStartPorts = {
  readonly env: NodeJS.ProcessEnv;
  /** The user's API keys by host, taken out of `env`; none when absent. */
  readonly apiKeys?: ApiKeys;
  /** The system tmb runs on, whose Keychain may hold the OpenRouter key; defaults to this process's. */
  readonly platform?: NodeJS.Platform;
  /** Reads the macOS Keychain; defaults to the system's own. */
  readonly readKeychain?: KeychainReader;
  readonly stdin: { readonly isTTY?: boolean };
  /** Reads all of stdin. */
  readonly readStdin: () => Promise<string>;
  readonly once: (signal: NodeJS.Signals, listener: () => void) => void;
  /** Registers and removes a repeated signal listener (used for SIGINT during an interactive session, and for each stop signal during the last lookups of a run on OpenRouter); defaults to `process`. */
  readonly on?: (signal: NodeJS.Signals, listener: () => void) => void;
  readonly off?: (signal: NodeJS.Signals, listener: () => void) => void;
  /** Reaches a local model server, or OpenRouter for the reports of a run there; defaults to global fetch. */
  readonly fetch?: LocalServerFetch;
};

/** What a start needs to copy the prices of a model its run used for the first time, or before a run whose limit needs them; the runtime gives `copiesPrices` and `ownCommand`, and `spawn` is the OS's unless a test stands in. */
export type RoleStartPrices = NeededPrices & {
  /** The command of the running build. */
  ownCommand(): readonly string[];
  readonly spawn?: SpawnListener;
};

/** How long the host's output may still arrive after its process ended: a process it left running may hold the pipe open. */
const DRAIN_MS = 2_000;
const NOT_STARTED = 1;
/** How long a host told to end may take before it is killed: until then it may still spend on the wrong account. */
const END_GRACE_MS = 3_000;

/** The user's own API key for one start, and how its host takes it. */
type PaidStart = { readonly key: string; readonly rule: ApiKeyRule };

/** What follows a host's process while it runs: each line it writes on stdout, and a look every WATCH_EVERY_MS; each may end the host. */
type RunFollower = { readonly line: (line: string, endHost: () => void) => void; readonly tick?: (endHost: () => void) => void };

/** Tells `ended` once how `child` ended, also when it had ended before `spawn` returned: Bun then may set its exit code at once and never send `exit` (#1179). */
function onceEnded(child: ChildProcess, ended: (code: number | null, signal: NodeJS.Signals | null) => void): void {
  let told = false;
  const tell = (code: number | null, signal: NodeJS.Signals | null) => {
    if (told) return;
    told = true;
    ended(code, signal);
  };
  child.on("exit", tell);
  // A program that could not start has no process id, and its `error` event says why.
  if (child.pid !== undefined && (child.exitCode !== null || child.signalCode !== null)) tell(child.exitCode, child.signalCode);
}

/** What a start tells the user of `error`, which kept `program` from starting. */
const startProblem = (program: string, error: unknown): string =>
  error instanceof Error && "code" in error && error.code === "ENOENT" ? `${program} is not installed, or not on PATH` : messageOf(error);

/** The exit code of a process that ended with `code`, or on `signal`: its name, or its number when it has none. */
const exitCodeOf = (code: number | null, signal: NodeJS.Signals | number | null): number => code ?? 128 + (typeof signal === "string" ? constants.signals[signal] : (signal ?? 0));

/** Tells `told` each line of `output` as it comes: `ended` resolves after the last one, and `letGo` stops reading before it. */
function followLines(output: ReadableStream<Uint8Array>, told: (line: string) => void): { readonly ended: Promise<unknown>; readonly letGo: () => void } {
  const input = Readable.fromWeb(output);
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", told);
  return {
    ended: once(lines, "close"),
    letGo: () => {
      lines.close();
      input.destroy();
    },
  };
}

/** How a start ended: the host's exit code and its answer, or the question the role asked. */
type RoleStartEnd = { readonly exitCode: number; readonly answer: string | null };

export class RoleStarter {
  constructor(
    private readonly output: Output,
    private readonly adapters: readonly HostAdapter[],
    private readonly ports: RoleStartPorts,
    /** Left out, a start copies no prices. */
    private readonly prices?: RoleStartPrices,
  ) {}

  /** Runs the role to its end; resolves to the host's exit code, or to 0 when the role asked a question, which is then printed in place of the host's answer. */
  async start(cwd: string, request: RoleStartRequest | RoleContinueRequest): Promise<number> {
    const { answer, exitCode } = await this.runRole(cwd, request);
    if (answer !== null) this.output.out(answer);
    return exitCode;
  }

  /** Who asks for a start from here; null, with a line that says why, when that session may start no role. */
  private caller(projectDir: string): Pick<RoleStart, "parent"> | null {
    if (!inLocalRoleStart(this.ports.env)) return this.startedFrom(projectDir);
    this.error("a role on a local model starts no other role; start it from the planner's session");
    return null;
  }

  /** Runs the role to its end and prints no answer of it. */
  private async runRole(cwd: string, request: RoleStartRequest | RoleContinueRequest): Promise<RoleStartEnd> {
    const notStarted = (): RoleStartEnd => ({ exitCode: NOT_STARTED, answer: null });
    const projectDir = projectRootOf(cwd);
    const from = this.caller(projectDir);
    if (from === null) return notStarted();
    const localSession = localSessionOf(this.ports.env);
    if ("resume" in request) endLostStart(projectDir, request.resume, (host) => this.adapters.find(({ id }) => id === host)?.resume?.readSession);
    const plan = this.planOf(projectDir, request, localSession);
    if (plan === null) return notStarted();
    if (plan.local !== undefined) {
      const refusal = await checkLocalModel(plan.local.server, plan.local.model, { fetch: this.ports.fetch });
      if (refusal !== null) {
        this.error(refusal);
        return notStarted();
      }
    }
    const adapter = this.adapters.find(({ id }) => id === plan.host)!;
    const paid = plan.api === undefined ? undefined : plan.api.provider === undefined ? this.paidStart(adapter) : this.openRouterStart(adapter);
    if (paid === null) return notStarted();
    if (paid?.rule.spending !== undefined) {
      const refusal = await noPriceRefusal(projectDir, adapter.name, paid.rule.spending, plan.asked?.model, this.prices);
      if (refusal !== null) {
        this.error(refusal);
        return notStarted();
      }
    }
    if (plan.interactive) {
      if (plan.warning !== undefined) this.error(plan.warning);
      const ended = await this.runInteractive(plan, localSessionEnvironment(plan.local!));
      if ("problem" in ended) {
        this.error(`${adapter.name} could not start: ${ended.problem}`);
        return notStarted();
      }
      return { exitCode: ended.exitCode, answer: null };
    }
    const details = plan.local === undefined ? undefined : new LocalServerDetails(plan.local.server, plan.local.model, { fetch: this.ports.fetch });
    await details?.askBefore();
    if (request.role === REVIEWER && !("resume" in request) && !this.beginReview(projectDir, request, localSession)) return notStarted();
    const reader = adapter.runReader(plan.resumes !== undefined);
    const pair = plan.local ?? plan.asked;
    const start: RoleStart = {
      line: plan.line,
      id: randomUUID(),
      ...(pair?.model === undefined ? {} : { requestedModel: pair.model }),
      ...(pair?.effort === undefined ? {} : { effort: pair.effort }),
      ...(plan.local === undefined ? {} : { local: true }),
      ...(plan.api === undefined ? {} : { billing: API_BILLING }),
      options: plan.options,
      ...(plan.resumes === undefined ? {} : { resumes: plan.resumes }),
      ...(from.parent === undefined ? {} : { parent: from.parent }),
    };
    const processes: ProcessMark[] = [processMarkOf(process.pid)];
    if (plan.resumes !== undefined && !this.reserve(projectDir, plan.resumes, start.id, processes)) return notStarted();
    if (plan.warning !== undefined) this.error(plan.warning);
    const startedAt = new Date().toISOString();
    const realCost = paid === undefined || plan.api?.provider === undefined ? undefined : new RealCost(paid.key, { fetch: this.ports.fetch });
    const paidRun =
      paid === undefined
        ? undefined
        : new PaidRun({ projectDir, host: adapter.name, rule: paid.rule, maxUsd: plan.api!.maxUsd, paidProvider: plan.paidProvider, reader, realCost, ...(plan.resumes === undefined ? {} : { since: startedAt }) });
    let ending = false;
    const endOn = (stop: PaidStop | undefined, endHost: () => void): void => {
      if (stop === undefined || ending) return;
      ending = true;
      endHost();
    };
    let kept = false;
    const ended = await this.run(
      plan,
      roleStartEnvironment(start, projectDir),
      (pid) => {
        processes.push(processMarkOf(pid));
        if (plan.resumes !== undefined) this.reserveForHost(projectDir, plan.resumes, start.id, processes);
      },
      {
        line: (line, endHost) => {
          // The host claims its run with its first hook, before it says anything of its turn.
          kept ||= keepStartProcesses({ projectDir, host: plan.host, startId: start.id }, processes);
          if (line.trim() !== "" && !reader.read(line) && !ending) this.error(`${adapter.name}: ${line}`);
          endOn(paidRun?.afterLine(), endHost);
        },
        ...(paidRun?.isWatched ? { tick: (endHost) => endOn(paidRun.onTick(), endHost) } : {}),
      },
      paid,
    );
    if ("problem" in ended) {
      this.error(`${adapter.name} could not start: ${ended.problem}`);
      return notStarted();
    }
    const endListening = realCost === undefined ? undefined : this.onStopSignals(() => realCost.stopLookups());
    await paidRun?.settle();
    const read = reader.end();
    const stop = paidRun?.atEnd(ended.exitCode, read);
    const reading = this.stoppedReading(read, plan, stop);
    if (stop !== undefined) this.error(paid === undefined ? stop.detail : withoutApiKey(stop.detail, paid.key));
    else if (reading.report.error !== null) this.error(`${adapter.name} reported: ${reading.report.error}`);
    if (realCost !== undefined && realCost.missing > 0) this.error(`OpenRouter reported no cost for ${realCost.missing} of the run's ${realCost.requests} requests, so the record lacks what they really cost`);
    let asks: string | null = null;
    try {
      const run = recordHostRun(
        { projectDir, host: plan.host, startId: start.id, readSession: adapter.readSession, resumes: plan.resumes !== undefined, ...(plan.local === undefined ? {} : { localModel: plan.local.model }) },
        reading,
        ended,
      );
      if (run === null) {
        this.error(`no session of ${adapter.name} claimed the ${request.role}'s run, so nothing was recorded of it; ${this.unclaimedCause(adapter, [plan.folder, projectDir], request.role, ended.exitCode)}`);
      } else {
        asks = waitingQuestionText(projectDir, run);
        // The host's own hooks may have run before its report named the provider, or not at all.
        if (this.prices?.copiesPrices) startPriceCopy(projectDir, { command: this.prices.ownCommand(), spawn: this.prices.spawn });
        if (realCost !== undefined) this.recordReports(projectDir, run, realCost);
        if (details !== undefined) await this.recordLocalDetails(projectDir, run, details);
      }
    } catch (error) {
      this.error(`the run was not recorded: ${messageOf(error)}`);
    } finally {
      endListening?.();
    }
    if (stop?.cause === "failed") return notStarted();
    if (plan.asked?.model !== undefined) this.tellOtherModel(adapter, plan.asked.model, reading, plan.resumes === undefined ? undefined : startedAt);
    if (asks !== null) return { exitCode: 0, answer: asks };
    if (stop !== undefined) return notStarted();
    return { exitCode: ended.exitCode, answer: reading.answer?.trimEnd() ?? null };
  }

  /** Calls `stopped` on each stop signal, none of which then ends tmb, until the function it returns is called. */
  private onStopSignals(stopped: () => void): () => void {
    for (const signal of STOP_SIGNALS) this.listen(signal, stopped);
    return () => STOP_SIGNALS.forEach((signal) => this.unlisten(signal, stopped));
  }

  private listen(signal: NodeJS.Signals, listener: () => void): void {
    (this.ports.on ?? ((name, heard) => void process.on(name, heard)))(signal, listener);
  }

  private unlisten(signal: NodeJS.Signals, listener: () => void): void {
    (this.ports.off ?? ((name, heard) => void process.off(name, heard)))(signal, listener);
  }

  /** Asks the local server how it served the run and stores its details; a failure costs the run nothing but them. */
  private async recordLocalDetails(projectDir: string, runId: string, details: LocalServerDetails): Promise<void> {
    await details.askAfter();
    try {
      this.onRecord(projectDir, (store) => details.record(store, runId));
    } catch (error) {
      this.error(`the local server's details were not stored: ${messageOf(error)}`);
    }
  }

  /** Stores what OpenRouter reported of the run's requests; a failure costs the run nothing but the reports. */
  private recordReports(projectDir: string, runId: string, { reports }: RealCost): void {
    if (reports.length === 0) return;
    try {
      this.onRecord(projectDir, (store) => reports.forEach((report) => store.requestReports.record({ ...report, runId })));
    } catch (error) {
      this.error(`OpenRouter's reports of the run were not stored: ${messageOf(error)}`);
    }
  }

  /** The user's API key for a start on `adapter`'s host; null, with a line that says why, when the environment held none. */
  private paidStart({ id, name, apiKey: rule }: HostAdapter): PaidStart | null {
    const key = this.ports.apiKeys?.get(id);
    if (rule !== undefined && key !== undefined) return { key, rule };
    this.error(rule === undefined ? `${name} takes no API key from tmb yet` : `${rule.variable} holds no API key, so ${name} was not started; set it in the environment of this command. An ${rule.vendorVariable} in the environment is not used by itself`);
    return null;
  }

  /** The user's OpenRouter key for a start on `adapter`'s host; null, with a line that says why, when no place tmb reads holds one. */
  private openRouterStart({ name, openRouter: rule }: HostAdapter): PaidStart | null {
    if (rule === undefined) {
      this.error(`${name} takes no OpenRouter key from tmb yet`);
      return null;
    }
    const platform = this.ports.platform ?? process.platform;
    const key = openRouterKeyOf(this.ports.apiKeys, platform, this.ports.readKeychain ?? keychainReader());
    if (key !== null) return { key, rule };
    const places = platform === "darwin" ? `neither ${rule.variable} nor the Keychain item ${OPENROUTER_KEYCHAIN_ITEM} holds an OpenRouter key` : `${rule.variable} holds no OpenRouter key`;
    this.error(`${places}, so ${name} was not started; set ${platform === "darwin" ? "one of them" : "it in the environment of this command"}. An ${rule.vendorVariable} in the environment is not used by itself`);
    return null;
  }

  /** The reading with why the run was stopped, where a start on the API knows it: tmb's own `stop`, the limit the host kept, or the host's own error. */
  private stoppedReading(reading: HostRunReading, { api }: HostStartPlan, stop: PaidStop | undefined): HostRunReading {
    if (stop !== undefined) return { ...reading, stop };
    if (api === undefined) return reading;
    const { isError, error } = reading.report;
    // An account with no credit ends its run so, under a status that says success.
    if (reading.stop === undefined && isError === true && error !== null) return { ...reading, stop: { cause: "failed", detail: error } };
    if (reading.stop?.cause !== "max_budget") return reading;
    return { ...reading, stop: { cause: "max_budget", detail: `the run reached its limit of $${api.maxUsd}: ${reading.stop.detail}` } };
  }

  /** Says when the host reports that it ran another model than the full id this start named: its output's model, else the one its session's own files name, from `since` on when it is given. */
  private tellOtherModel(adapter: HostAdapter, named: string, { model, report }: HostRunReading, since?: string): void {
    const ran = model ?? (report.hostSessionId === null ? null : mainModelOf(adapter.readSession?.(report.hostSessionId, since).cost ?? []));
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

  private planOf(projectDir: string, request: RoleStartRequest | RoleContinueRequest, localSession?: LocalSession): HostStart | null {
    return this.onRecord(projectDir, (store) => ("resume" in request ? continueStartPlan(store, projectDir, request) : hostStartToRun(store, projectDir, request, localSession)));
  }

  /** Keeps the question a start goes on from for it, by the processes that run it; false, with a line that says why, when another start has it. */
  private reserve(projectDir: string, questionId: string, startId: string, processes: ProcessMark[]): boolean {
    return this.onRecord(projectDir, (store) => (reserveContinuation(store, projectDir, questionId, startId, processes), true)) !== null;
  }

  /** Adds the host that now runs to the processes that keep the question, until its run is claimed; a failure leaves this process alone to keep it, as the host runs on. */
  private reserveForHost(projectDir: string, questionId: string, startId: string, processes: ProcessMark[]): void {
    try {
      this.onRecord(projectDir, (store) => {
        const question = store.questions.get(questionId);
        if (question !== null && store.questions.over(question) === null) reserveContinuation(store, projectDir, questionId, startId, processes);
      });
    } catch {
      return;
    }
  }

  /** Ends the runs a reviewer's start replaces in a panel review; false, with a line that says why, when it may not start now. */
  private beginReview(projectDir: string, request: RoleStartRequest, localSession?: LocalSession): boolean {
    return this.onRecord(projectDir, (store) => beginHostStart(store, projectDir, request, localSession)) !== null;
  }

  /**
   * The host session this command runs in, with the record's id of it as `parent`; none on a terminal, or in a session the project's
   * record does not hold. Null, with a line that says why, when that session's role starts no other, or the record does not open.
   */
  private startedFrom(projectDir: string): Pick<RoleStart, "parent"> | null {
    const named = this.adapters.flatMap((adapter) => {
      const id = adapter.toolServerSessionId?.(this.ports.env) ?? null;
      return id === null ? [] : [{ host: adapter.id, id }];
    });
    const start = roleStartOf(this.ports.env);
    return this.onRecord(projectDir, (store) => {
      const session = named.map(({ host, id }) => store.sessionOf(host, id)).find((each) => each !== null);
      // A host that names no session to its commands still hands them the variables tmb started it with.
      const within = session ?? (start === undefined ? null : store.runOfStart(start.id));
      if (within !== null) requireStartsRoles(store, within.role, within.host ?? "");
      return session === undefined ? {} : { parent: session.id };
    });
  }

  /** What `use` reads of the project's record; null, with a line that says why, when the record does not open or the start is refused. */
  private onRecord<T>(projectDir: string, use: (store: Store) => T): T | null {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      this.output.err(cannotOpenLine(projectDir, opened.error));
      return null;
    }
    try {
      return use(opened.store);
    } catch (error) {
      if (!(error instanceof HandlerError)) throw error;
      this.error(error.message);
      return null;
    } finally {
      opened.store.close();
    }
  }

  /** Builds the child's environment from `baseEnv`, `unsetEnvPrefixes`, `variables` and `commandEnv` (undefined values delete keys), with no API key of the user's and no session or conversation of the host this command runs in. */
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
    for (const { sessionIdVariable, conversationIdVariable } of this.adapters) {
      for (const variable of [sessionIdVariable, conversationIdVariable]) if (variable !== undefined) delete env[variable];
    }
    Object.assign(env, variables);
    for (const [key, value] of Object.entries(commandEnv ?? {})) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    for (const { apiKey, openRouter } of this.adapters) for (const rule of [apiKey, openRouter]) if (rule !== undefined) delete env[rule.variable];
    return env;
  }

  /** Runs an interactive host session with inherited stdio; SIGINT goes to the host and tmb does not end on it. */
  private async runInteractive({ argv, folder, env: commandEnv, unsetEnvPrefixes }: HostStartPlan, variables: Record<string, string>): Promise<{ exitCode: number } | { problem: string }> {
    const [program, ...args] = argv;
    // A nested local planner keeps no TMB_LOCAL_* of an outer local session; its own `variables` set what this start asked for.
    const env = this.childEnv(withoutLocalSessionVariables(withoutHandOverVariables(this.ports.env)), variables, commandEnv, unsetEnvPrefixes);
    const child = spawn(program!, args, { cwd: folder, env, stdio: "inherit" });
    const ignoreSigint = () => {};
    this.listen("SIGINT", ignoreSigint);
    this.ports.once("SIGTERM", () => child.kill("SIGTERM"));
    return new Promise((resolve) => {
      child.on("error", (error) => {
        this.unlisten("SIGINT", ignoreSigint);
        if (child.pid === undefined) resolve({ problem: startProblem(program!, error) });
      });
      onceEnded(child, (code, signal) => {
        this.unlisten("SIGINT", ignoreSigint);
        resolve({ exitCode: exitCodeOf(code, signal) });
      });
    });
  }

  /**
   * The host's process from its start to its end, `began` told its process id, with `follow` told of each line it writes on stdout as it comes; `endHost`
   * ends it at once. With `paid`, the host alone is given the key, and nothing it writes shows it.
   */
  private async run({ argv, stdin, folder, env: commandEnv, unsetEnvPrefixes }: HostStartPlan, variables: Record<string, string>, began: (pid: number) => void, follow: RunFollower, paid?: PaidStart): Promise<HostProcess | { problem: string }> {
    // A started role gets its own TMB_START_* alone and never the local planner's TMB_LOCAL_* variables.
    const env = this.childEnv(withoutRoleStartVariables(withoutLocalSessionVariables(withoutHandOverVariables(this.ports.env))), variables, commandEnv, unsetEnvPrefixes);
    if (paid !== undefined) env[paid.rule.hostVariable] = paid.key;
    const shown = (line: string) => (paid === undefined ? line : withoutApiKey(line, paid.key));
    const startHost = () =>
      Bun.spawn([...argv], { cwd: folder, env, stdin: new TextEncoder().encode(stdin), stdout: "pipe", stderr: paid === undefined ? "inherit" : "pipe" });
    let child: ReturnType<typeof startHost>;
    try {
      // `spawn` of node:child_process loses the output of a host that ended before it returned (#1221).
      child = startHost();
    } catch (error) {
      return { problem: startProblem(argv[0]!, error) };
    }
    began(child.pid);
    for (const signal of STOP_SIGNALS) this.ports.once(signal, () => child.kill(signal));
    let killing: Timer | undefined;
    const endHost = () => {
      child.kill("SIGTERM");
      killing = setTimeout(() => child.kill("SIGKILL"), END_GRACE_MS);
    };
    const outputs = [followLines(child.stdout, (line) => follow.line(shown(line), endHost))];
    if (child.stderr !== undefined) outputs.push(followLines(child.stderr, (line) => this.output.err(shown(line))));
    const watch = follow.tick === undefined ? undefined : setInterval(() => follow.tick!(endHost), WATCH_EVERY_MS);
    await child.exited;
    clearInterval(watch);
    let late: Timer | undefined;
    await Promise.race([Promise.all(outputs.map(({ ended }) => ended)), new Promise<void>((over) => (late = setTimeout(over, DRAIN_MS)))]);
    clearTimeout(late);
    clearTimeout(killing);
    for (const { letGo } of outputs) letGo();
    return { exitCode: exitCodeOf(child.exitCode, child.signalCode), signal: child.signalCode === null ? null : String(child.signalCode) };
  }
}
