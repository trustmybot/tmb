// `tmb index`: bring one repo's code graph up to date, and list the areas and concepts that named commits made
// outdated, and the files they added with no concept, for the planner that has their code in its context to settle, which
// then says with `--done` that they are compared. It starts no agent.
import { spawn } from "node:child_process";
import { constants } from "node:os";
import { baseGraphStanding, cleanMessageOf, commitsLeft, type ComparedCommits, HandlerError, holdsBaseCommit, type IndexLine, type IndexOutcome, namedCommits, oneLineText, openProjectStore, outdatedEntries, type OutdatedEntries, type OutdatedEntry, projectRootOf, rememberCompared, type Repo, repoOfRow, runningName, shellWord, type Store, storeStart, withoutKeys, workingRepos, workspaceRepos } from "../../engine/index.ts";
import { listed, type Output, ParsedCommand, parseWithJson, type Runtime, STOP_SIGNALS, UsageError } from "../program/index.ts";
import { BUILD_BEHIND_ARGS, noSuchRepo } from "./graph-build.ts";
import { cannotOpenLine } from "./record.ts";

const COMMAND = "tmb index";
const FAILED = 1;
/** How many of an entry's files the text names; --json has them all. */
const FILES_SHOWN = 10;
/** The most entries a run lists without saying that they can be worked off in parts. */
export const ENTRIES_AT_ONCE_MAX = 50;

type IndexOptions = { readonly repo: string | undefined; readonly commits: string | undefined; readonly area: string | undefined; readonly isNew: boolean; readonly isDone: boolean; readonly json: boolean };

const NOTHING_COMPARED: OutdatedEntries = { compared: null, areas: [], concepts: [], inOtherAreas: 0, outdatedBefore: 0, newFiles: [], newFilesInOtherAreas: 0 };

/** How many entries and new files a run lists for the planner to settle. */
const toSettle = ({ areas, concepts, newFiles }: OutdatedEntries): number => areas.length + concepts.length + newFiles.length;

export class IndexCommand extends ParsedCommand<IndexOptions> {
  readonly name = "index";
  readonly summary = "Update a repo's code graph and list the areas and concepts commits made outdated";
  readonly listing = listed("Code");

  constructor(private readonly runtime: Runtime) {
    super();
  }

  usage(): string {
    return `  tmb index [<repo>] [--commits <range> [--done] | --new] [--area <name>] [--json]
                            Bring the code graph of a repo up to date and count the areas and
                            concepts it marks outdated. It starts no agent and changes none of them.
                            A workspace needs the repo's name; a project of one repo takes none.
                            --commits, one commit such as a pull request's merge, or <old>..<new>,
                            lists the entries those commits made outdated, each with the reason and
                            the changed files: the marked ones they touched, and the concepts whose
                            code they changed in place, whose text may still be true. A concept
                            written again since is listed too, and its reason says when. Entries
                            outdated before are only counted. It also names the code files the
                            commits added that no concept covers, tests and files with only types,
                            constants and re-exports left out. The newer end must be on the base
                            branch; it may be older than its tip. A run that lists any of these ends
                            with the --done command to run once they are settled, except when a
                            session start does not count its commits, as with one commit inside a
                            merged branch.
                            --new, in place of --commits, compares the base commits not compared
                            yet for the area of --area, or for any area without it.
                            --done lists and builds nothing: it remembers the range of --commits as
                            compared for the area of --area, or for all areas without it. A run that
                            lists nothing is remembered by itself.
                            --area lists only the entries and new files of that area and those
                            nested in it, the built-in tests area, the concepts in no area or only
                            in tests, and the new files in no area, and counts the others.
                            Exits 0 also when it lists entries.
                            --json prints one JSON object per line on stdout: the building step as
                            it starts, and last the outcome`;
  }

  protected parse(args: readonly string[]): IndexOptions {
    const { values, positionals } = parseWithJson(args, { commits: { type: "string" }, area: { type: "string" }, new: { type: "boolean" }, done: { type: "boolean" } });
    const { commits, area, json = false, new: isNew = false, done: isDone = false } = values;
    if (positionals.length > 1) throw new UsageError(`index takes one repo, got ${positionals.join(" ")}`);
    if (isNew && commits !== undefined) throw new UsageError("--new names the commits itself, so it takes no --commits");
    if (isNew && isDone) throw new UsageError("--done needs the range that was listed, as commits may have come since: name it with --commits, not --new");
    if (isDone && commits === undefined) throw new UsageError("--done needs the range that was listed: name it with --commits");
    return { repo: positionals[0], commits, area, isNew, isDone, json };
  }

  protected async execute(options: IndexOptions): Promise<number> {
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
    const say = options.json ? (line: IndexLine) => output.out(JSON.stringify(line)) : (line: IndexLine) => sayText(output, line, options, run.canBeDone);
    const run = new IndexRun(this.runtime, say, stop.signal);
    const outcome = await run.run(options);
    say(outcome);
    if (stoppedBy !== null) return 128 + constants.signals[stoppedBy];
    return outcome.state === "done" ? 0 : FAILED;
  }
}

function sayText({ out, err }: Output, line: IndexLine, options: IndexOptions, canBeDone: boolean): void {
  if (line.event === "step") return out("Bringing the code graph up to date.");
  if (line.state === "stopped") return err(`${COMMAND}: stopped`);
  if (line.state === "failed") return err(`${COMMAND}: ${line.reason}`);
  const { compared, areas, concepts, inOtherAreas, outdatedBefore, newFiles, newFilesInOtherAreas } = line;
  const { area, isNew, isDone } = options;
  const within = area === undefined ? "" : ` in the area ${oneLineText(area)}`;
  if (compared === null) {
    if (isNew) return out(`No base commit is left to compare${area === undefined ? "" : ` for the area ${oneLineText(area)}`}.`);
    out(outdatedBefore === 0 ? `No area or concept${within} is marked outdated.` : `${counted(outdatedBefore)}${within} ${outdatedBefore === 1 ? "is" : "are"} marked outdated.`);
    return out(`To list what commits made outdated, name them: ${COMMAND} --commits <commit>, or <old>..<new>.`);
  }
  const range = `${compared.from?.slice(0, 12) ?? "nothing"}..${compared.to.slice(0, 12)}`;
  if (isDone) return out(`Remembered ${range} as compared for ${area === undefined ? "all areas" : `the area ${oneLineText(area)}`}.`);
  out(`Compared ${range}.`);
  if (areas.length + concepts.length === 0) out(`These commits made no area or concept${within} outdated.`);
  sayEntries(out, "Areas", areas);
  sayEntries(out, "Concepts", concepts);
  if (newFiles.length > 0) out(`New files with no concept:\n${newFiles.map((file) => `- ${oneLineText(file)}`).join("\n")}`);
  if (inOtherAreas > 0) out(`Left to the planners of other areas: ${counted(inOtherAreas)}.`);
  if (newFilesInOtherAreas > 0) out(`New files with no concept in other areas: ${newFilesInOtherAreas}.`);
  if (outdatedBefore > 0) out(`Outdated before these commits${within}: ${counted(outdatedBefore)}.`);
  const count = toSettle(line);
  if (count === 0) return;
  if (!canBeDone) return out("A session start does not count these commits, so there is nothing to mark as compared.");
  if (count > ENTRIES_AT_ONCE_MAX) out(`These are ${newFiles.length === 0 ? counted(count) : `${count} entries and new files`}. They can be worked off in parts: name a shorter range with --commits, update what it lists and run its own --done, then name the next.`);
  out(`Once they are settled, run: ${doneCommand(options, compared)}`);
}

/** The command that remembers what a run compared, as a shell takes it. */
function doneCommand({ repo, area }: IndexOptions, { from, to }: ComparedCommits): string {
  const words = ["index", ...(repo === undefined ? [] : [repo]), "--commits", from === null ? to : `${from}..${to}`, ...areaWords(area), "--done"];
  return `${runningName()} ${words.map(shellWord).join(" ")}`;
}

/** A name that starts with a dash is an option's value only in one word with it. */
const areaWords = (area: string | undefined): string[] => (area === undefined ? [] : area.startsWith("-") ? [`--area=${area}`] : ["--area", area]);

function sayEntries(out: Output["out"], heading: string, entries: readonly OutdatedEntry[]): void {
  if (entries.length === 0) return;
  out(`${heading} outdated by these commits:`);
  for (const { name, reason, files } of entries) {
    const more = files.length > FILES_SHOWN ? `, and ${files.length - FILES_SHOWN} more` : "";
    out(`- ${oneLineText(name)}: ${oneLineText(reason)}\n  Files: ${files.slice(0, FILES_SHOWN).map(oneLineText).join(", ")}${more}`);
  }
}

const counted = (count: number): string => (count === 1 ? "1 entry" : `${count} entries`);

/** What stops a run before its end, in words for the user. */
class Refusal extends Error {}

class IndexRun {
  private readonly projectDir: string;
  /** Whether `--done` takes the commits this run listed something for. */
  canBeDone = false;

  constructor(
    private readonly runtime: Runtime,
    private readonly say: (line: IndexLine) => void,
    private readonly stop: AbortSignal,
  ) {
    this.projectDir = projectRootOf(runtime.cwd());
  }

  /** Takes every step; whatever stops it is the outcome's reason. */
  async run(options: IndexOptions): Promise<IndexOutcome> {
    const ended = (state: IndexOutcome["state"], reason: string | null, entries = NOTHING_COMPARED): IndexOutcome => ({ event: "outcome", state, ...entries, reason });
    try {
      const entries = await this.steps(options);
      return this.stop.aborted ? ended("stopped", null) : ended("done", null, entries);
    } catch (error) {
      if (this.stop.aborted) return ended("stopped", null);
      const reason = error instanceof Refusal || error instanceof HandlerError ? error.message : cleanMessageOf(error);
      return ended("failed", withoutKeys(oneLineText(reason)));
    }
  }

  private async steps(options: IndexOptions): Promise<OutdatedEntries> {
    const { area } = options;
    const repo = this.onRecord((store) => this.repoOf(store, options.repo));
    if (options.isDone) return this.done(repo, options.commits!, area);
    this.say({ event: "step", step: "building" });
    await this.build(repo);
    if (this.stop.aborted) return NOTHING_COMPARED;
    if (options.isNew || options.commits !== undefined) this.storeStart(repo);
    const left = options.isNew ? this.onRecord((store) => commitsLeft(this.projectDir, store, repo, area)) : null;
    const commits = left === null ? options.commits : `${left.from}..${left.to}`;
    const entries = outdatedEntries(this.projectDir, repo, { commits, area });
    if (entries === null) throw new Refusal("the build left no code graph to read");
    if (entries.compared === null) return entries;
    if (toSettle(entries) === 0) this.rememberEmpty(repo, area, entries.compared);
    else this.canBeDone = holdsBaseCommit(repo, entries.compared);
    return entries;
  }

  /** Stores where counting starts when no session start did. A failure is said beside the run's outcome instead of taking its place. */
  private storeStart(repo: Repo): void {
    try {
      this.onRecord((store) => storeStart(this.projectDir, store, repo));
    } catch (error) {
      this.runtime.output.err(`${COMMAND}: ${withoutKeys(oneLineText(`the commit that counting starts after could not be stored: ${cleanMessageOf(error)}`))}`);
    }
  }

  /** What `--done` does: what the run listed is settled, so their commits count as compared. */
  private done(repo: Repo, commits: string, area: string | undefined): OutdatedEntries {
    const compared = namedCommits(this.projectDir, repo, { commits, area });
    if (compared === null) throw new Refusal(`the code graph is not built yet, so nothing was compared with it; ${COMMAND} builds it`);
    let remembered: number;
    try {
      remembered = this.remember(repo, area, compared);
    } catch (error) {
      throw new Refusal(notRemembered(error));
    }
    if (remembered === 0) throw new Refusal(`nothing to remember: ${JSON.stringify(commits)} holds no base commit with its whole change`);
    return { ...NOTHING_COMPARED, compared };
  }

  /** Remembers a run that listed nothing, as nothing is left to settle. A failure is said beside its outcome instead of taking its place. */
  private rememberEmpty(repo: Repo, area: string | undefined, compared: ComparedCommits): void {
    try {
      this.remember(repo, area, compared);
    } catch (error) {
      this.runtime.output.err(`${COMMAND}: ${withoutKeys(oneLineText(notRemembered(error)))}`);
    }
  }

  private remember(repo: Repo, area: string | undefined, compared: ComparedCommits): number {
    return this.onRecord((store) => rememberCompared(store, repo, area, compared));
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
    if (stderr.trim() !== "") this.runtime.output.err(stderr.trimEnd());
    const standing = this.onRecord((store) => baseGraphStanding(this.projectDir, store, repoOfRow(store, this.projectDir, { repo: name })));
    if (standing.kind === "unbuildable") throw new Refusal(standing.said);
    // A graph a newer code-graph built is the one the lookups answer from, so its marks count.
    if (standing.kind === "left") this.runtime.output.err(`${COMMAND}: ${standing.said}`);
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

const notRemembered = (error: unknown): string => `the next session start counts these commits again, as they could not be remembered: ${cleanMessageOf(error)}`;

/** Why a workspace's build failed, as its answer on stdout says; null when it says nothing of it. */
function buildFailure(stdout: string): string | null {
  try {
    const outcomes = [JSON.parse(stdout)].flat() as { error?: string }[];
    return outcomes.find(({ error }) => error !== undefined)?.error ?? null;
  } catch {
    return null;
  }
}
