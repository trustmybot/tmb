// `tmb index`: bring one repo's code graph up to date, then have one curator renew the areas and concepts the graph
// marks out of date. What it reports is read from the graph, never from the agent's words.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import path from "node:path";
import { activityProbeOf, HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import { baseGraphStanding, cleanMessageOf, CURATOR, curatorStart, HandlerError, type IndexLine, type IndexOutcome, type IndexStep, isProcessGone, type KnowledgeNames, type KnowledgeNow, oneLineText, openProjectStore, PROJECT_DIR_NAME, type ProcessMark, processMarkOf, projectRootOf, readKnowledge, renewalOf, type Repo, repoOfRow, type RoleStartRequest, type Store, takeLock, unendedRunStillRuns, withoutKeys, workingRepos, workspaceRepos } from "../../engine/index.ts";
import { listed, type Output, ParsedCommand, parseWithJson, type Runtime, STOP_SIGNALS, UsageError } from "../program/index.ts";
import { BUILD_BEHIND_ARGS, noSuchRepo } from "./graph-build.ts";
import { cannotOpenLine } from "./record.ts";
import { RoleStarter, type StartCaller } from "./role-start.ts";

const COMMAND = "tmb index";
const FAILED = 1;
/** Held from the look for a running curator to the end of the one started, so that two calls never start two. */
const LOCK_FILE = "index.lock";

const NO_NAMES: KnowledgeNames = { areas: [], concepts: [] };
const countOf = ({ areas, concepts }: KnowledgeNames): number => areas.length + concepts.length;

type IndexOptions = { readonly repo: string | undefined; readonly json: boolean };

/** What of an outcome a step gives; the rest is as for a run that changed nothing. */
type Ended = Pick<IndexOutcome, "state"> & Partial<IndexOutcome>;
const outcomeOf = ({ state, ...rest }: Ended): IndexOutcome => ({ event: "outcome", state, runId: null, nothingOutOfDate: false, renewed: 0, removed: 0, left: 0, leftNames: NO_NAMES, removedUnasked: NO_NAMES, failedStep: null, reason: null, ...rest });

const NOTHING_OUT_OF_DATE: Ended = { state: "done", nothingOutOfDate: true };
const leftAsFound = (names: KnowledgeNames): Pick<IndexOutcome, "left" | "leftNames"> => ({ left: countOf(names), leftNames: names });

export class IndexCommand extends ParsedCommand<IndexOptions> {
  readonly name = "index";
  readonly summary = "Update a repo's code graph and renew its outdated areas and concepts";
  readonly listing = listed("Code");

  constructor(
    private readonly runtime: Runtime,
    private readonly adapters: readonly HostAdapter[] = HOST_ADAPTERS,
  ) {
    super();
  }

  usage(): string {
    return `  tmb index [<repo>] [--json]
                            Bring the code graph of a repo up to date, then start one curator, an
                            agent, that renews the areas and concepts the graph marks out of date:
                            broken areas, areas for review and broken concepts. The marks show
                            whether the code and the design page an entry names still exist, not
                            whether its text still fits code that changed in place. It does not ask
                            first, and starts no agent when nothing is out of date, or while another
                            curator runs in the project. At the end it says how many were renewed,
                            removed and left, and names those left and any other entry that is gone;
                            run it again to go on with those left.
                            A workspace needs the repo's name; a project of one repo takes none.
                            The curator runs on the host role_hosts names for it, else on the host
                            of the session this runs in, else on that of the newest planner session,
                            each only while that host is set up in the project, else on the one host
                            set up as the planner's.
                            Exits 0 only when the agent ended well or had nothing to do. Ctrl+C
                            ends the agent too; what it wrote stays.
                            --json prints one JSON object per line on stdout: each step as it
                            starts, the agent's run, and last the outcome`;
  }

  protected parse(args: readonly string[]): IndexOptions {
    const { values, positionals } = parseWithJson(args, {});
    if (positionals.length > 1) throw new UsageError(`index takes one repo, got ${positionals.join(" ")}`);
    return { repo: positionals[0], json: values.json === true };
  }

  protected async execute({ repo, json }: IndexOptions): Promise<number> {
    const { output } = this.runtime;
    const stop = new AbortController();
    let stoppedBy: NodeJS.Signals | null = null;
    const listenFor = (signal: NodeJS.Signals): void =>
      this.runtime.ports.once(signal, () => {
        stoppedBy ??= signal;
        // Before the abort, so that a second signal never ends this command before its outcome is printed.
        listenFor(signal);
        stop.abort();
      });
    for (const signal of STOP_SIGNALS) listenFor(signal);
    const report = json ? new JsonReport(output) : new TextReport(output);
    const outcome = await new IndexRun(this.runtime, this.adapters, report, stop.signal).run(repo);
    report.say(outcome);
    if (stoppedBy !== null) return 128 + constants.signals[stoppedBy];
    return outcome.state === "done" ? 0 : FAILED;
  }
}

/** Where a run of the command is told. */
interface Report {
  readonly errors: Output;
  say(line: IndexLine): void;
  /** The agent's own report. */
  agentReport(text: string): void;
}

/** One JSON object per line on stdout; everything else goes to stderr. */
class JsonReport implements Report {
  readonly errors: Output;

  constructor(private readonly output: Output) {
    this.errors = { ...output, out: output.err };
  }

  say(line: IndexLine): void {
    this.output.out(JSON.stringify(line));
  }

  agentReport(text: string): void {
    this.output.err(text);
  }
}

class TextReport implements Report {
  readonly errors: Output;
  private readonly written: string[] = [];
  private agentSaid: string | null = null;

  constructor(private readonly output: Output) {
    this.errors = {
      ...output,
      err: (text) => {
        this.written.push(text);
        output.err(text);
      },
    };
  }

  say(line: IndexLine): void {
    switch (line.event) {
      case "step":
        return this.output.out(line.step === "building" ? "Bringing the code graph up to date." : `Out of date: ${counted(line.areas, "area")} and ${counted(line.concepts, "concept")}. Starting one curator to renew them.`);
      case "run":
        return this.output.out(`The curator's run is ${line.runId}.`);
      case "outcome":
        return this.outcome(line);
    }
  }

  agentReport(text: string): void {
    this.agentSaid = text;
  }

  private outcome({ state, nothingOutOfDate, renewed, removed, left, leftNames, removedUnasked, failedStep, reason }: IndexOutcome): void {
    const { out } = this.output;
    if (nothingOutOfDate) return out("Every area and concept still matches code that exists.");
    if (failedStep === "writing" || renewed + removed + left > 0) out(`Renewed ${renewed}, removed ${removed}, left ${left}.`);
    if (leftNames.areas.length > 0) out(`Areas still out of date: ${leftNames.areas.map(oneLineText).join(", ")}`);
    if (leftNames.concepts.length > 0) out(`Concepts still out of date: ${leftNames.concepts.map(oneLineText).join(", ")}`);
    if (removedUnasked.areas.length > 0) out(`Areas gone that the curator was not given: ${removedUnasked.areas.map(oneLineText).join(", ")}`);
    if (removedUnasked.concepts.length > 0) out(`Concepts gone that the curator was not given: ${removedUnasked.concepts.map(oneLineText).join(", ")}`);
    if (this.agentSaid !== null) out(`\nThe curator's report:\n\n${this.agentSaid}`);
    if (state === "stopped") return this.output.err(`${COMMAND}: stopped`);
    // The reason of a refused start is on stderr already.
    if (reason !== null && !this.written.some((text) => oneLineText(text).includes(reason))) this.output.err(`${COMMAND}: ${reason}`);
  }
}

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** What stops a run before its end, in words for the user. */
class Refusal extends Error {}

class IndexRun {
  private step: IndexStep | null = null;
  /** The run of the agent this started, once its session claimed it. */
  private runId: string | null = null;
  private readonly starter: RoleStarter;
  private readonly projectDir: string;

  constructor(
    private readonly runtime: Runtime,
    private readonly adapters: readonly HostAdapter[],
    private readonly report: Report,
    private readonly stop: AbortSignal,
  ) {
    this.starter = new RoleStarter(report.errors, adapters, runtime.ports, runtime, COMMAND);
    this.projectDir = projectRootOf(runtime.cwd());
  }

  /** Takes every step; whatever stops it is the outcome's reason. */
  async run(named: string | undefined): Promise<IndexOutcome> {
    try {
      return await this.steps(named);
    } catch (error) {
      if (this.stop.aborted) return this.ended({ state: "stopped" });
      return this.failed(error instanceof Refusal || error instanceof HandlerError ? error.message : cleanMessageOf(error));
    }
  }

  private ended(as: Ended): IndexOutcome {
    return outcomeOf({ runId: this.runId, ...as });
  }

  private failed(reason: string, more: Partial<IndexOutcome> = {}): IndexOutcome {
    return this.ended({ ...more, state: "failed", failedStep: this.step, reason: withoutKeys(oneLineText(reason)) });
  }

  /** The end of a call that found another curator at work, in the run `runId` when the record holds one. */
  private busy(runId: string | null, outOfDate: KnowledgeNames): IndexOutcome {
    const atWork = runId === null ? `another \`${COMMAND}\` is running in this project` : `a curator is running in this project already, run ${runId}`;
    return outcomeOf({ state: "busy", runId, ...leftAsFound(outOfDate), reason: `${atWork}; run this again once it ended` });
  }

  private async steps(named: string | undefined): Promise<IndexOutcome> {
    const caller = this.starter.caller(this.projectDir);
    if (caller === null) return this.failed(this.starter.lastSaid!);
    const repo = this.onRecord((store) => this.repoOf(store, named));

    this.step = "building";
    this.report.say({ event: "step", step: "building" });
    await this.build(repo);
    if (this.stop.aborted) return this.ended({ state: "stopped" });
    const { outOfDate } = this.knowledgeOf(repo);
    if (countOf(outOfDate) === 0) return this.ended(NOTHING_OUT_OF_DATE);

    this.step = "writing";
    const release = this.takeTurn();
    if (release === null) return this.busy(this.runningCurator(), outOfDate);
    try {
      return await this.renew(repo, caller);
    } finally {
      release();
    }
  }

  private knowledgeOf(repo: Repo): KnowledgeNow {
    const knowledge = readKnowledge(this.projectDir, repo.name);
    if (knowledge === null) throw new Refusal("the build left no code graph to read");
    return knowledge;
  }

  /** The one repo this run is for; a workspace needs its name, and a project of one repo takes none. */
  private repoOf(store: Store, named: string | undefined): Repo {
    const repos = workspaceRepos(store);
    if (repos === null) {
      if (named !== undefined) throw new Refusal(`this project is one repo, so it takes no repo name, got ${JSON.stringify(named)}`);
      return repoOfRow(store, this.projectDir, { repo: null });
    }
    const working = workingRepos(repos);
    if (named === undefined) throw new Refusal(`this project is a workspace, so name one of its repos: ${working.join(", ")}`);
    if (!working.includes(named)) throw new Refusal(noSuchRepo(named, working));
    return repoOfRow(store, this.projectDir, { repo: named });
  }

  /** Builds the repo's graph when it is missing or behind, in the process every build runs in, so that a stop ends it at once. */
  private async build({ name }: Repo): Promise<void> {
    const args = [...BUILD_BEHIND_ARGS, ...(name === null ? [] : ["--repo", name])];
    const { exitCode, stdout, stderr } = await this.runSelf(args);
    if (this.stop.aborted) return;
    if (exitCode !== 0) throw new Refusal(buildFailure(stdout) ?? (stderr.trim() || `the build of the code graph exited with code ${exitCode}`));
    if (stderr.trim() !== "") this.report.errors.err(stderr.trimEnd());
    const standing = this.onRecord((store) => baseGraphStanding(this.projectDir, store, repoOfRow(store, this.projectDir, { repo: name })));
    if (standing.kind === "unbuildable") throw new Refusal(standing.said);
    // A graph a newer code-graph built is the one the lookups answer from, so its marks count.
    if (standing.kind === "left") this.report.errors.err(`${COMMAND}: ${standing.said}`);
  }

  private runSelf(args: readonly string[]): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
    const [program, ...entry] = this.runtime.ownCommand();
    return new Promise((resolve, reject) => {
      if (this.stop.aborted) return resolve({ exitCode: null, stdout: "", stderr: "" });
      const child = spawn(program!, [...entry, ...args], { cwd: this.projectDir, env: this.runtime.env, stdio: ["ignore", "pipe", "pipe"] });
      const said = { stdout: "", stderr: "" };
      child.stdout.setEncoding("utf8").on("data", (text: string) => (said.stdout += text));
      child.stderr.setEncoding("utf8").on("data", (text: string) => (said.stderr += text));
      this.stop.addEventListener("abort", () => child.kill("SIGTERM"), { once: true });
      child.once("error", reject);
      child.once("close", (exitCode) => resolve({ exitCode, ...said }));
    });
  }

  /**
   * Has one curator renew what is out of date, and reads from the graph what became of it, however it ended. It runs
   * under the lock and reads the graph itself: another call may have renewed entries before it let the lock go.
   */
  private async renew(repo: Repo, caller: StartCaller): Promise<IndexOutcome> {
    const before = this.knowledgeOf(repo);
    const { outOfDate } = before;
    if (countOf(outOfDate) === 0) return this.ended(NOTHING_OUT_OF_DATE);
    const running = this.runningCurator();
    if (running !== null) return this.busy(running, outOfDate);
    const request = this.requestOf(repo, outOfDate, caller);
    if (typeof request === "string") return this.failed(request, leftAsFound(outOfDate));

    const starting = (): void => this.report.say({ event: "step", step: "writing", areas: outOfDate.areas.length, concepts: outOfDate.concepts.length });
    const claimed = (runId: string): void => {
      this.runId = runId;
      this.report.say({ event: "run", runId });
    };
    const { answer, failure, exitCode } = await this.starter.runRole(this.projectDir, request, { stop: this.stop, starting, claimed });
    if (answer !== null) this.report.agentReport(answer);
    const { result, unread } = this.resultOf(repo, before);
    if (this.stop.aborted) return this.ended({ ...result, state: "stopped" });
    if (unread !== null) return this.failed(`the code graph could not be read again, so what the curator changed is not known: ${unread}`, result);
    if (failure !== null || exitCode !== 0) return this.failed(failure ?? `the curator's host exited with code ${exitCode}`, result);
    return this.ended({ ...result, state: "done" });
  }

  /** What became of the entries out of date `before`; all of them left, and why, when the graph cannot be read again. */
  private resultOf(repo: Repo, before: KnowledgeNow): { result: Partial<IndexOutcome>; unread: string | null } {
    const asFound = leftAsFound(before.outOfDate);
    try {
      const now = readKnowledge(this.projectDir, repo.name);
      if (now === null) return { result: asFound, unread: "it is gone" };
      const { left, ...changed } = renewalOf(before, now);
      return { result: { ...changed, ...leftAsFound(left) }, unread: null };
    } catch (error) {
      return { result: asFound, unread: cleanMessageOf(error) };
    }
  }

  /** Takes the project's lock on renewing; null while another live process holds it. */
  private takeTurn(): (() => void) | null {
    const file = path.join(this.projectDir, PROJECT_DIR_NAME, LOCK_FILE);
    return takeLock(file, JSON.stringify(processMarkOf(process.pid)), ({ detail }) => detail !== null && isProcessGone(JSON.parse(detail) as ProcessMark));
  }

  /** The id of a curator's run that the record holds and that still runs; null when there is none. */
  private runningCurator(): string | null {
    const activity = { projectDir: this.projectDir, probe: activityProbeOf(this.adapters) };
    return this.onRecord((store) => store.unendedRuns().find((run) => run.role === CURATOR && unendedRunStillRuns(store, run, new Date(), activity))?.id ?? null);
  }

  /** The curator's start, or why it is refused. */
  private requestOf(repo: Repo, named: KnowledgeNames, { host }: StartCaller): RoleStartRequest | string {
    return this.onRecord((store) => {
      try {
        return curatorStart(store, repo.name, named, host);
      } catch (error) {
        if (error instanceof HandlerError) return error.message;
        throw error;
      }
    });
  }

  private onRecord<T>(use: (store: Store) => T): T {
    const opened = openProjectStore(this.projectDir, { create: false });
    if (!opened.ok) throw new Refusal(cannotOpenLine(this.projectDir, opened.error));
    try {
      return use(opened.store);
    } finally {
      opened.store.close();
    }
  }
}

/** Why a workspace's build failed, as its answer on stdout says; null when it says nothing of it. */
function buildFailure(stdout: string): string | null {
  try {
    const outcomes = [JSON.parse(stdout)].flat() as { error?: string }[];
    return outcomes.find(({ error }) => error !== undefined)?.error ?? null;
  } catch {
    return null;
  }
}
