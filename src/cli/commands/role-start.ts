// `tmb role start`: run a role on the host --host or role_hosts names, and keep in the record what that host reported of the
// run (ADAPTERS.md, "A worker or reviewer on another host"). Its stdout is the host's final answer alone.
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:os";
import { createInterface, type Interface } from "node:readline";
import { randomUUID } from "node:crypto";
import { type ApiKeyRule, type ApiKeys, type HostAdapter, withoutApiKey } from "../../adapters/index.ts";
import { API_BILLING, beginHostStart, checkLocalModel, continueStartPlan, endLostStart, HandlerError, hostFailureOf, type HostProcess, type HostRunReading, type HostStart, type HostStartPlan, hostStartToRun, inLocalRoleStart, isAnotherModel, keepStartProcesses, type LocalServerFetch, type LocalSession, localSessionEnvironment, localSessionOf, mainModelOf, messageOf, openProjectStore, type ProcessMark, processMarkOf, projectRootOf, recordHostRun, requireStartsRoles, reserveContinuation, REVIEWER, type RoleContinueRequest, type RoleStart, type RoleStartRequest, roleStartEnvironment, roleStartOf, runIdOfStart, runningName, type Store, withoutHandOverVariables, withoutLocalSessionVariables, withoutRoleStartVariables, waitingQuestionText } from "../../engine/index.ts";
import { type SpawnListener, startPriceCopy } from "../../syncer/index.ts";
import { type Output, STOP_SIGNALS } from "../program/index.ts";
import { type NeededPrices, noPriceRefusal, PaidRun, type PaidStop, WATCH_EVERY_MS } from "./paid-run.ts";
import { cannotOpenLine } from "./record.ts";

/** What a start uses of the process it runs in. */
export type RoleStartPorts = {
  readonly env: NodeJS.ProcessEnv;
  /** The user's API keys by host, taken out of `env`; none when absent. */
  readonly apiKeys?: ApiKeys;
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

/** Resolves once `lines` has read the last of `input`; at once for an input that was over before `lines` was made, which never closes it. */
const readToEnd = async (lines: Interface, input: { readonly destroyed: boolean }): Promise<void> => {
  if (!input.destroyed) await once(lines, "close");
};

/** How a start ended: `failure` says why it did not end well, or why the record holds no run of it; null when neither is so. */
export type RoleStartEnd = { readonly exitCode: number; readonly answer: string | null; readonly runId: string | null; readonly failure: string | null };

/** What a command that starts a role as one of its own steps gives the start. */
export type StartFollower = {
  /** Aborted, it ends the host, or keeps it from starting; the command then listens for the signals itself. */
  readonly stop: AbortSignal;
  /** Told once, right before the host starts: every refusal that can come without starting it is past. */
  readonly starting: () => void;
  /** Told the run's id once, as soon as the host's session claimed it. */
  readonly claimed: (runId: string) => void;
};

/** Who asks for a start: the host of the session the command runs in, null on a terminal, and the record's id of that session when it holds one. */
export type StartCaller = { readonly host: string | null } & Pick<RoleStart, "parent">;

export class RoleStarter {
  /** The last line this starter wrote of its own: the refusal, when nothing started. */
  private said: string | null = null;

  constructor(
    private readonly output: Output,
    private readonly adapters: readonly HostAdapter[],
    private readonly ports: RoleStartPorts,
    /** Left out, a start copies no prices. */
    private readonly prices?: RoleStartPrices,
    /** The command the lines it writes name. */
    private readonly command = "tmb role start",
  ) {}

  /** Runs the role to its end; resolves to the host's exit code, or to 0 when the role asked a question, which is then printed in place of the host's answer. */
  async start(cwd: string, request: RoleStartRequest | RoleContinueRequest): Promise<number> {
    const { answer, exitCode } = await this.runRole(cwd, request);
    if (answer !== null) this.output.out(answer);
    return exitCode;
  }

  /** The last line this starter wrote of its own; null when it wrote none. */
  get lastSaid(): string | null {
    return this.said;
  }

  /** Who asks for a start from here; null, with a line that says why, when that session may start no role. */
  caller(projectDir: string): StartCaller | null {
    if (!inLocalRoleStart(this.ports.env)) return this.startedFrom(projectDir);
    this.error("a role on a local model starts no other role; start it from the planner's session");
    return null;
  }

  /** Runs the role to its end and prints no answer of it. */
  async runRole(cwd: string, request: RoleStartRequest | RoleContinueRequest, follower?: StartFollower): Promise<RoleStartEnd> {
    const notStarted = (): RoleStartEnd => ({ exitCode: NOT_STARTED, answer: null, runId: null, failure: this.said });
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
    const paid = plan.api === undefined ? undefined : this.paidStart(adapter);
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
      return { exitCode: ended.exitCode, answer: null, runId: null, failure: null };
    }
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
    const paidRun =
      paid === undefined
        ? undefined
        : new PaidRun({ projectDir, host: adapter.name, rule: paid.rule, maxUsd: plan.api!.maxUsd, paidProvider: plan.paidProvider, reader, ...(plan.resumes === undefined ? {} : { since: startedAt }) });
    let ending = false;
    const endOn = (stop: PaidStop | undefined, endHost: () => void): void => {
      if (stop === undefined || ending) return;
      ending = true;
      endHost();
    };
    let kept = false;
    let told = false;
    const tellClaimed = (runId: string | null): void => {
      if (told || runId === null) return;
      told = true;
      follower?.claimed(runId);
    };
    const lookForClaim = (): void => {
      if (follower !== undefined && !told) tellClaimed(runIdOfStart(projectDir, start.id));
    };
    const hasSpending = paid?.rule.spending !== undefined;
    if (follower?.stop.aborted === false) follower.starting();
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
          lookForClaim();
          if (line.trim() !== "" && !reader.read(line) && !ending) this.error(`${adapter.name}: ${line}`);
          endOn(paidRun?.afterLine(), endHost);
        },
        ...(!hasSpending && follower === undefined
          ? {}
          : {
              tick: (endHost) => {
                lookForClaim();
                if (hasSpending) endOn(paidRun!.onTick(), endHost);
              },
            }),
      },
      paid,
      follower?.stop,
    );
    if ("problem" in ended) {
      this.error(`${adapter.name} could not start: ${ended.problem}`);
      return notStarted();
    }
    const read = reader.end();
    const stop = paidRun?.atEnd(ended.exitCode, read);
    const isCanceled = follower?.stop.aborted === true && !ending;
    const reading: HostRunReading = isCanceled ? { ...read, stop: { cause: "canceled", detail: `${this.command} was stopped` } } : this.stoppedReading(read, plan, stop);
    if (stop !== undefined) this.error(paid === undefined ? stop.detail : withoutApiKey(stop.detail, paid.key));
    else if (reading.report.error !== null) this.error(`${adapter.name} reported: ${reading.report.error}`);
    let asks: string | null = null;
    let run: string | null = null;
    let unrecorded: string | null = null;
    try {
      run = recordHostRun(
        { projectDir, host: plan.host, startId: start.id, readSession: adapter.readSession, resumes: plan.resumes !== undefined, ...(plan.local === undefined ? {} : { localModel: plan.local.model }) },
        reading,
        ended,
      );
      if (run === null) {
        unrecorded = `no session of ${adapter.name} claimed the ${request.role}'s run, so nothing was recorded of it; ${this.unclaimedCause(adapter, [plan.folder, projectDir], request.role, ended.exitCode)}`;
        this.error(unrecorded);
      } else {
        tellClaimed(run);
        asks = waitingQuestionText(projectDir, run);
        // The host's own hooks may have run before its report named the provider, or not at all.
        if (this.prices?.copiesPrices) startPriceCopy(projectDir, { command: this.prices.ownCommand(), spawn: this.prices.spawn });
      }
    } catch (error) {
      unrecorded = `the run was not recorded: ${messageOf(error)}`;
      this.error(unrecorded);
    }
    const stopped = ({ detail }: PaidStop): RoleStartEnd => ({ exitCode: NOT_STARTED, answer: null, runId: run, failure: paid === undefined ? detail : withoutApiKey(detail, paid.key) });
    if (stop?.cause === "failed") return stopped(stop);
    if (plan.asked?.model !== undefined) this.tellOtherModel(adapter, plan.asked.model, reading, plan.resumes === undefined ? undefined : startedAt);
    if (asks !== null) return { exitCode: 0, answer: asks, runId: run, failure: null };
    if (stop !== undefined) return stopped(stop);
    const hostFailure = hostFailureOf(reading.report, ended);
    // What the host itself reported, such as a missing sign-in, is the cause of an unclaimed run too.
    const failure = reading.report.error === null ? (unrecorded ?? hostFailure) : (hostFailure ?? unrecorded);
    return { exitCode: ended.exitCode, answer: reading.answer?.trimEnd() ?? null, runId: run, failure };
  }

  /** The user's API key for a start on `adapter`'s host; null, with a line that says why, when the environment held none. */
  private paidStart({ id, name, apiKey: rule }: HostAdapter): PaidStart | null {
    const key = this.ports.apiKeys?.get(id);
    if (rule !== undefined && key !== undefined) return { key, rule };
    this.error(rule === undefined ? `${name} takes no API key from tmb yet` : `${rule.variable} holds no API key, so ${name} was not started; set it in the environment of this command. An ${rule.vendorVariable} in the environment is not used by itself`);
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
    this.said = text;
    this.output.err(`${this.command}: ${text}`);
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
  private startedFrom(projectDir: string): StartCaller | null {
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
      return { host: within?.host ?? null, ...(session === undefined ? {} : { parent: session.id }) };
    });
  }

  /** What `use` reads of the project's record; null, with a line that says why, when the record does not open or the start is refused. */
  private onRecord<T>(projectDir: string, use: (store: Store) => T): T | null {
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      this.said = cannotOpenLine(projectDir, opened.error);
      this.output.err(this.said);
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

  /** Builds the child's environment from `baseEnv`, `unsetEnvPrefixes`, `variables` and `commandEnv` (undefined values delete keys), with no API key of the user's and no session of the host this command runs in. */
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
    for (const { sessionIdVariable } of this.adapters) if (sessionIdVariable !== undefined) delete env[sessionIdVariable];
    Object.assign(env, variables);
    for (const [key, value] of Object.entries(commandEnv ?? {})) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    for (const { apiKey } of this.adapters) if (apiKey !== undefined) delete env[apiKey.variable];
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
      onceEnded(child, (code, signal) => {
        off("SIGINT", ignoreSigint);
        resolve({ exitCode: code ?? 128 + (signal === null ? 0 : constants.signals[signal]) });
      });
    });
  }

  /**
   * The host's process from its start to its end, `began` told its process id, with `follow` told of each line it writes on stdout as it comes; `endHost`
   * ends it at once. With `paid`, the host alone is given the key, and nothing it writes shows it. With `stop`, that
   * ends the host in place of the signals this command gets.
   */
  private async run({ argv, stdin, folder, env: commandEnv, unsetEnvPrefixes }: HostStartPlan, variables: Record<string, string>, began: (pid: number) => void, follow: RunFollower, paid?: PaidStart, stop?: AbortSignal): Promise<HostProcess | { problem: string }> {
    if (stop?.aborted === true) return { problem: "this command was stopped first" };
    const startedAt = Date.now();
    const [program, ...args] = argv;
    // A started role gets its own TMB_START_* alone and never the local planner's TMB_LOCAL_* variables.
    const env = this.childEnv(withoutRoleStartVariables(withoutLocalSessionVariables(withoutHandOverVariables(this.ports.env))), variables, commandEnv, unsetEnvPrefixes);
    if (paid !== undefined) env[paid.rule.hostVariable] = paid.key;
    const shown = (line: string) => (paid === undefined ? line : withoutApiKey(line, paid.key));
    const child = spawn(program!, args, { cwd: folder, env, stdio: ["pipe", "pipe", paid === undefined ? "inherit" : "pipe"] });
    if (child.pid !== undefined) began(child.pid);
    // A host that ends before it read its prompt closes the pipe; its exit says why.
    child.stdin!.on("error", () => {});
    child.stdin!.end(stdin);
    if (stop === undefined) for (const signal of STOP_SIGNALS) this.ports.once(signal, () => child.kill(signal));
    let killing: Timer | undefined;
    const endHost = () => {
      child.kill("SIGTERM");
      killing = setTimeout(() => child.kill("SIGKILL"), END_GRACE_MS);
    };
    stop?.addEventListener("abort", endHost, { once: true });
    const lines = createInterface({ input: child.stdout!, crlfDelay: Infinity });
    lines.on("line", (line) => follow.line(shown(line), endHost));
    const watch = follow.tick === undefined ? undefined : setInterval(() => follow.tick!(endHost), WATCH_EVERY_MS);
    const errors = child.stderr === null ? null : createInterface({ input: child.stderr, crlfDelay: Infinity });
    errors?.on("line", (line) => this.output.err(shown(line)));
    const drained = Promise.all([readToEnd(lines, child.stdout!), errors === null ? null : readToEnd(errors, child.stderr!)]);
    return new Promise((resolve) => {
      child.on("error", (error) => {
        if (child.pid !== undefined) return;
        clearInterval(watch);
        resolve({ problem: "code" in error && error.code === "ENOENT" ? `${program} is not installed, or not on PATH` : messageOf(error) });
      });
      onceEnded(child, async (code, signal) => {
        clearInterval(watch);
        const wallMs = Date.now() - startedAt;
        clearTimeout(killing);
        let late: Timer | undefined;
        await Promise.race([drained, new Promise<void>((over) => (late = setTimeout(over, DRAIN_MS)))]);
        clearTimeout(late);
        lines.close();
        errors?.close();
        child.stdout!.destroy();
        child.stderr?.destroy();
        resolve({ exitCode: code ?? 128 + (signal === null ? 0 : constants.signals[signal]), signal, wallMs });
      });
    });
  }
}
