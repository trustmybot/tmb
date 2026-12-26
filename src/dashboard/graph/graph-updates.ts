// The updates of a repo's areas and concepts that the Code Graph page's Update button starts. Each runs
// `tmb index --json` in the project folder as a child process of this dashboard's own executable, and what
// it prints, line by line as it comes, is the update's state. One curator runs in a project at a time, so
// one update does too: a request for the repo it is of joins it, and one for another repo is refused. The
// state lives in this process only.
import { stripVTControlCharacters } from "node:util";
import { HandlerError, type IndexLine, type IndexOutcome, resolveRepo, type Store } from "../../engine/index.ts";
import { HttpError, type Json } from "../http/index.ts";
import { graphRepos, lastLines, nameOf, ownCommand, repoKey } from "./graph-builds.ts";

/** What an update does now: it builds the graph, or an agent writes the areas and concepts that were out of date. */
export type UpdateStep = { name: "building" } | { name: "writing"; areas: number; concepts: number };

export type UpdateOutcome = Omit<IndexOutcome, "event">;

/**
 * One repo's update as GET /api/graph/updates answers it: `idle` when this dashboard started none, `running`
 * with the curator's run once known and whether it was told to stop, or `ended` with the command's outcome.
 * `repo` is null in a project of one repo.
 */
export type GraphUpdate =
  | { repo: string | null; state: "idle" }
  | { repo: string | null; state: "running"; since: string; step: UpdateStep; runId: string | null; stopping: boolean }
  | { repo: string | null; state: "ended"; endedAt: string; outcome: UpdateOutcome };

type RunningUpdate = Extract<GraphUpdate, { state: "running" }>;

export type UpdateAnswer = { repo: string | null; started: boolean; state: "running"; message: string };
export type StopAnswer = { repo: string | null; stopping: true; message: string };

/** A command under way: `stop` sends it SIGTERM, and `ended` resolves once it is gone and its last line was told. */
export type RunningCommand = { stop(): void; ended: Promise<{ exitCode: number; stderr: string }> };

/** How an update runs its command: in the project folder, with each line of its stdout told as it comes. */
export type UpdateRunner = (command: readonly string[], cwd: string, onLine: (line: string) => void) => RunningCommand;

/** How much of the end of a command's stderr is kept, for the reason of a crash. */
const STDERR_KEPT = 64 * 1024;
/** How long an ended command's stderr is still read: a process the agent left behind may hold it open. */
const STDERR_GRACE_MS = 1000;

async function* textOf(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  for await (const chunk of stream) yield decoder.decode(chunk, { stream: true });
}

async function eachLine(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  let rest = "";
  for await (const text of textOf(stream)) {
    const lines = (rest + text).split("\n");
    rest = lines.pop()!;
    lines.forEach(onLine);
  }
  if (rest !== "") onLine(rest);
}

export const runUpdateChild: UpdateRunner = (command, cwd, onLine) => {
  const child = Bun.spawn([...command], { cwd, env: process.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  let stderr = "";
  const stderrRead = (async () => {
    for await (const text of textOf(child.stderr)) stderr = (stderr + text).slice(-STDERR_KEPT);
  })();
  const ended = async () => {
    const [exitCode] = await Promise.all([child.exited, eachLine(child.stdout, onLine)]);
    await Promise.race([stderrRead, Bun.sleep(STDERR_GRACE_MS)]);
    return { exitCode, stderr };
  };
  return { stop: () => child.kill("SIGTERM"), ended: ended() };
};

export const updateCommand = (repo: string | null, self: readonly string[] = ownCommand()): string[] => [...self, "index", ...(repo === null ? [] : [repo]), "--json"];

function lineOf(text: string): IndexLine | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && "event" in parsed ? (parsed as IndexLine) : null;
  } catch {
    return null;
  }
}

/** The outcome of an update whose command gave none. */
const withoutOutcome = (state: "failed" | "stopped", runId: string | null, failedStep: UpdateOutcome["failedStep"], reason: string | null): UpdateOutcome => ({
  state,
  runId,
  nothingOutOfDate: false,
  renewed: 0,
  removed: 0,
  left: 0,
  leftNames: { areas: [], concepts: [] },
  removedUnasked: { areas: [], concepts: [] },
  failedStep,
  reason,
});

export class GraphUpdates {
  private readonly updates = new Map<string, GraphUpdate>();
  private current: { key: string; update: RunningUpdate; command: RunningCommand; ended: Promise<void> } | null = null;

  constructor(
    private readonly projectDir: string,
    private readonly store: Store,
    private readonly run: UpdateRunner = runUpdateChild,
    private readonly self: () => readonly string[] = ownCommand,
    private readonly now: () => number = Date.now,
  ) {}

  /** Every repo the dashboard can update, each with its update. */
  list(): GraphUpdate[] {
    return graphRepos(this.store, this.projectDir).map((repo) => this.updates.get(repoKey(repo)) ?? { repo: repo.name, state: "idle" });
  }

  /** Starts the update of the repo `body` names, none in a project of one repo, or joins the one that runs. */
  start(body: Json): UpdateAnswer {
    const repo = this.repoOf(body);
    const key = repoKey(repo);
    if (this.current?.key === key) return { repo: repo.name, started: false, state: "running", message: `the areas and concepts of ${nameOf(repo)} are already being updated` };
    if (this.current !== null) throw new HandlerError("refused", `${this.current.update.repo} is being updated, and one repo is updated at a time; try again once it ended`);
    const update: RunningUpdate = { repo: repo.name, state: "running", since: this.stamp(), step: { name: "building" }, runId: null, stopping: false };
    this.begin(key, update);
    return { repo: repo.name, started: true, state: "running", message: `updating the areas and concepts of ${nameOf(repo)}` };
  }

  /** Tells the running update of the repo `body` names to stop; it ends once its command has. */
  stop(body: Json): StopAnswer {
    const repo = this.repoOf(body);
    if (this.current?.key !== repoKey(repo)) throw new HandlerError("refused", `no update of ${nameOf(repo)} is running`);
    this.stopCurrent();
    return { repo: repo.name, stopping: true, message: `stopping the update of ${nameOf(repo)}` };
  }

  /** Stops the update that runs, if one does, and waits for its end, so that no agent outlives the dashboard. */
  async close(): Promise<void> {
    const ended = this.current?.ended;
    this.stopCurrent();
    await ended;
  }

  private repoOf(body: Json) {
    if (body.repo !== undefined && typeof body.repo !== "string") throw new HttpError(400, "invalid_input", "repo must be a repo's name");
    return resolveRepo(this.store, this.projectDir, body.repo || undefined);
  }

  private stopCurrent(): void {
    if (this.current === null || this.current.update.stopping) return;
    this.current.update.stopping = true;
    this.current.command.stop();
  }

  private begin(key: string, update: RunningUpdate): void {
    let outcome: UpdateOutcome | null = null;
    let step: UpdateStep["name"] | null = null;
    const follow = (text: string): void => {
      const line = lineOf(text);
      if (line === null) return;
      if (line.event === "step") {
        step = line.step;
        update.step = line.step === "writing" ? { name: "writing", areas: line.areas, concepts: line.concepts } : { name: "building" };
      } else if (line.event === "run") update.runId = line.runId;
      else if (line.event === "outcome") {
        const { event: _, ...told } = line;
        outcome = { ...told, reason: told.reason === null ? null : stripVTControlCharacters(told.reason) };
      }
    };
    const end = (without: () => UpdateOutcome): void => {
      this.updates.set(key, { repo: update.repo, state: "ended", endedAt: this.stamp(), outcome: outcome ?? without() });
      this.current = null;
    };
    const failed = (reason: string) => withoutOutcome("failed", update.runId, step, reason);
    let command: RunningCommand;
    try {
      command = this.run(updateCommand(update.repo, this.self()), this.projectDir, follow);
    } catch (error) {
      end(() => failed(couldNotRun(error)));
      return;
    }
    this.updates.set(key, update);
    const ended = command.ended.then(
      ({ exitCode, stderr }) =>
        end(() =>
          // Stopped before the command listened for the signal, it ends with no outcome, which is no crash.
          update.stopping ? withoutOutcome("stopped", update.runId, null, null) : failed(lastLines(stderr) || `the command ended with exit code ${exitCode} and gave no reason`),
        ),
      (error: unknown) => end(() => failed(couldNotRun(error))),
    );
    this.current = { key, update, command, ended };
  }

  private stamp(): string {
    return new Date(this.now()).toISOString();
  }
}

const couldNotRun = (error: unknown) => `the command could not run: ${error instanceof Error ? error.message : String(error)}`;
