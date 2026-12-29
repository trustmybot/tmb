// Freshness: every read first brings a graph that is behind its base branch forward, and is refused at
// once where there is none, as a first build takes minutes (missing-graph.ts). A read for
// an open task answers from the task's commit, and a read for a feature branch from the branch's
// tip, each in a layer of its own brought forward the same way (trustmybot/tmb#182). Bringing a
// layer forward reparses only the files whose content changed; anything else is a rebuild of it.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { detectBaseBranch } from "./base-branch.ts";
import { baseCommit, HandlerError, resolveCommit, runningName } from "../platform/index.ts";
import { inGitWorkTree, type Repo, repoOfRow, resolveRepo, scanRepos } from "./repos.ts";
import { readSettings, resolutionStrategyOf } from "./settings.ts";
import { graphUnusable, type GraphUnusable, openUsableGraph, readFault } from "./graph-unusable.ts";
import { copyOldGraph } from "./old-graph.ts";
import { noGraph, openBuiltGraph } from "./missing-graph.ts";
import { shareBuild, whileOnlyBuild } from "./one-graph-build.ts";
import { gapWarning, noteOfCounted } from "./tool-gaps.ts";
import { CLOSED, type Feature, MERGED, OPEN, type Store } from "../record/index.ts";
import { BASE_LAYER, buildLayer, type BuildStats, type CopyPlaces, dropLayer, EXTRACTOR_VERSION, featureLayer, graphDbPath, isLeftToNewerReader, layerNotRead, type LayerRow, layerRow, openGraphDbReadOnly, type ResolutionStrategy, stillBuiltWith, taskLayer, TYPE_BASED } from "../graph/index.ts";

/** What a read was answered from, and whether it had to bring the graph forward first. */
export type Freshness = {
  /**
   * Says where the repo's graph is incomplete because a language's tool is missing or could not run,
   * naming the repo, language, file count and fix, or what of an earlier tmb's graph is not copied yet;
   * null when neither is so. First, so it is met first.
   */
  warning: string | null;
  baseBranch: string;
  /** The base branch commit the graph answers from. */
  commit: string;
  /** The commit the graph held before this read brought it forward; null when it was at this commit already. */
  broughtForwardFrom: string | null;
  /** True when this read rebuilt the graph because tmb's reader of the code changed (trustmybot/tmb#232). */
  readerChanged: boolean;
  /**
   * True when this read rebuilt a type-based graph because the language's checker or the installed packages
   * changed since it was built (trustmybot/tmb#325).
   */
  toolChanged: boolean;
  /** Set when the read is for a task: the task's commit, laid on top of the base. */
  task: { id: string; commit: string } | null;
  /** Set when the read is for a feature branch: its name and the tip the read answered from. */
  feature: { name: string; commit: string } | null;
  /**
   * The resolution strategy the repo's setting asks for, and why a language was resolved by name
   * instead: it has no checker, or its checker cannot run in the repo; null when none was (trustmybot/tmb#311).
   */
  resolution: { strategy: ResolutionStrategy; note: string | null };
  /** Statements of the layer read from that its language's parser could not read, each of which gave no edge (CODE_GRAPH.md, "Data sources"). */
  statementsNotRead: number;
  /**
   * Set when a layer the read answered from was written by a newer reader than this build's and the read
   * left it as it is: the note saying so. `commit`, `feature.commit` and `task.commit` then name the
   * commit each such layer holds, which may be behind.
   */
  newerReader: string | null;
};

export type GraphView = { db: Database; layer: string; freshness: Freshness; /** The repo the view reads. */ repo: Repo };

/** The branch a repo's graph is built from: its base branch, else, in a single-repo project, the one tmb detects. */
export function baseBranchOf(repo: Repo): string {
  refuseFolderOfRepos(repo);
  const branch = repo.baseBranch ?? (repo.name === null ? detectBaseBranch(repo.dir) : null);
  if (branch === null) {
    throw new HandlerError(
      "refused",
      repo.name === null ? `the code graph is built from git, and ${repo.dir} is not a git repository` : `the code graph of the repo ${repo.name} is built from its base branch, and it has none set`,
    );
  }
  return branch;
}

/**
 * A project folder that is no repo but holds repos the record does not name has no graph of its
 * own: the way on is init run again, which names them (trustmybot/tmb#258), never a build here.
 */
function refuseFolderOfRepos(repo: Repo): void {
  if (repo.name !== null || inGitWorkTree(repo.dir)) return;
  const found = scanRepos(repo.dir);
  if (found.length === 0) return;
  throw new HandlerError(
    "refused",
    `${repo.dir} is not a git repo, so it has no code graph of its own; it holds the repos ${found.join(", ")}, which the record does not name. ` +
      "Run `tmb init` there again: it names them, writes the push hook in each and builds each repo's graph",
  );
}

function currentBaseCommit(projectDir: string, baseBranch: string): string {
  const commit = baseCommit(projectDir, baseBranch);
  if (commit === null) throw new HandlerError("refused", `the code graph is built from the base branch ${baseBranch}, which has no commit in ${projectDir}`);
  return commit;
}

/**
 * Whether a type-based layer was built with a checker or installed packages that have changed
 * since (CODE_GRAPH.md: a type-based graph is stale when the checker or the installed packages
 * change). A layer built by name-based resolution rests on neither.
 */
const toolChangedSince = (row: LayerRow, repoDir: string): boolean => row.strategy === TYPE_BASED && !stillBuiltWith(repoDir, row.built_with);

/** `held` when it is left to the newer reader that wrote it, else null. No path rebuilds or updates such a layer. */
const leftToNewerReader = (held: LayerRow | null): LayerRow | null => (held !== null && isLeftToNewerReader(held) ? held : null);

const newerReaderNote = (): string => `A newer ${runningName()} or code-graph wrote this graph; this session moves to it at its next tool call or after a restart.`;

/**
 * Whether a read leaves `held` as it is: it is left to a newer reader, or the layer is at `commit`, built by this reader with `strategy`,
 * and with a checker and packages unchanged since. Anything else, a read rebuilds or brings forward.
 */
function layerIsCurrent(held: LayerRow | null, repoDir: string, commit: string, strategy: ResolutionStrategy): boolean {
  if (leftToNewerReader(held)) return true;
  return held !== null && held.extractor === EXTRACTOR_VERSION && held.strategy === strategy && held.commit_sha === commit && !toolChangedSince(held, repoDir);
}

/**
 * The commit a repo's base layer is at, and whether the next read of the base branch at `commit`
 * leaves it as it is, by the same test the read makes before it builds: so a caller can say a rebuild
 * is coming without running one. `newerReader` says the layer is left to the newer reader that wrote it. Null when the graph holds no base layer, or its file cannot be read
 * as it is, which an ordinary open then upgrades. Opens the graph read only, so it never waits on a build.
 */
export function baseLayerState(projectDir: string, store: Store, repo: Repo, commit: string | null): { commit: string; current: boolean; newerReader: boolean } | null {
  if (!existsSync(graphDbPath(projectDir, repo.name))) return null;
  let db: Database;
  try {
    db = openGraphDbReadOnly(projectDir, repo.name);
  } catch {
    return null;
  }
  try {
    const held = layerRow(db, BASE_LAYER);
    if (held === null) return null;
    return { commit: held.commit_sha, newerReader: leftToNewerReader(held) !== null, current: commit !== null && layerIsCurrent(held, repo.dir, commit, resolutionStrategyOf(readSettings(store), repo.name)) };
  } catch {
    // A graph file made but never built has no layers table yet.
    return null;
  } finally {
    db.close();
  }
}

/**
 * Where a repo's base layer stands before a build: `current`, at the base branch's newest commit;
 * `left`, a newer reader's, with the line that says so; `behind`, there but not as a read would leave
 * it; `absent`, not there, or not readable as it is; `unbuildable`, with no base branch commit to
 * build from, with the line that says why.
 */
export type BaseGraphStanding =
  | { readonly kind: "current"; readonly baseBranch: string; readonly commit: string }
  | { readonly kind: "left" | "unbuildable"; readonly said: string }
  | { readonly kind: "behind" | "absent" };

/** Where the repo's base layer stands, by `baseLayerState`'s test; it builds nothing. */
export function baseGraphStanding(projectDir: string, store: Store, repo: Repo): BaseGraphStanding {
  let baseBranch: string;
  let commit: string;
  try {
    baseBranch = baseBranchOf(repo);
    commit = currentBaseCommit(repo.dir, baseBranch);
  } catch (error) {
    if (error instanceof HandlerError) return { kind: "unbuildable", said: error.message };
    throw error;
  }
  const held = baseLayerState(projectDir, store, repo, commit);
  if (held === null) return { kind: "absent" };
  if (held.newerReader) return { kind: "left", said: new LeftToNewerReader(repo.name, baseBranch, held.commit).message };
  return held.current ? { kind: "current", baseBranch, commit } : { kind: "behind" };
}

type BroughtForward = { from: string | null; readerChanged: boolean; toolChanged: boolean; stats: BuildStats | null; newer: LayerRow | null };

/**
 * Brings one layer to `commit` unless it is there already or left to a newer reader; returns the commit it
 * held before, or null when current. `newer` is the layer left to its newer reader, at whatever commit it holds.
 * A layer that is behind waits for any build of the graph file going on, which may bring it to `commit`.
 */
async function bringForward(db: Database, projectDir: string, repo: Repo, layer: string, commit: string, strategy: ResolutionStrategy): Promise<BroughtForward> {
  const held = layerRow(db, layer);
  if (layerIsCurrent(held, repo.dir, commit, strategy)) return leftAsItIs(held);
  return shareBuild(projectDir, repo.name, layer, commit, strategy, () => whileOnlyBuild(projectDir, repo.name, () => buildIfBehind(db, repo.dir, layer, commit, strategy)));
}

const leftAsItIs = (held: LayerRow | null): BroughtForward => ({ from: null, readerChanged: false, toolChanged: false, stats: null, newer: leftToNewerReader(held) });

async function buildIfBehind(db: Database, repoDir: string, layer: string, commit: string, strategy: ResolutionStrategy): Promise<BroughtForward> {
  const held = layerRow(db, layer);
  if (layerIsCurrent(held, repoDir, commit, strategy)) return leftAsItIs(held);
  const sameReader = held !== null && held.extractor === EXTRACTOR_VERSION && held.strategy === strategy;
  const toolChanged = sameReader && toolChangedSince(held, repoDir);
  const stats = await buildLayer(db, repoDir, commit, layer, { strategy });
  // A graph at this commit already, built by another reader, or by the strategy another setting asks, or
  // with a tool or packages that changed since, was rebuilt, not brought forward.
  if (held !== null && held.commit_sha === commit) return { from: null, readerChanged: !sameReader, toolChanged, stats, newer: null };
  return { from: held?.commit_sha ?? "none", readerChanged: held !== null && held.extractor !== EXTRACTOR_VERSION, toolChanged, stats, newer: null };
}

/** A task's work is laid on the graph while it is unfinished: in progress, or an old task in review. */
const LAYERED_STATES = new Set(["in_progress", "in_review"]);

/** A feature branch keeps its layer until it is merged or closed. */
const ENDED_FEATURE_STATES = new Set([MERGED, CLOSED]);

function featureIsLive(feature: Feature | null): boolean {
  return feature !== null && !ENDED_FEATURE_STATES.has(feature.state);
}

/**
 * Drops the layers of tasks that are no longer open or in review (their work is on a feature
 * branch, in a pull request, or gone) and of feature branches that are merged or closed. A layer of
 * an id the record does not hold stays: in the shared file it may be another project's.
 */
function dropEndedLayers(db: Database, store: Store): void {
  const layers = db.query("SELECT layer FROM layers WHERE layer LIKE 'task:%' OR layer LIKE 'feature:%'").all() as { layer: string }[];
  for (const { layer } of layers) {
    let ended: boolean;
    if (layer.startsWith("task:")) {
      const task = store.getTask(layer.slice("task:".length));
      ended = task !== null && !LAYERED_STATES.has(task.state);
    } else {
      const feature = store.getFeature(layer.slice("feature:".length));
      ended = feature !== null && !featureIsLive(feature);
    }
    if (ended) db.transaction(() => dropLayer(db, layer))();
  }
}

/** The live feature branch a task's work was folded into, or null. */
function foldedInto(store: Store, taskId: string): Feature | null {
  const task = store.getTask(taskId);
  if (task === null || LAYERED_STATES.has(task.state) || task.featureId === null) return null;
  const feature = store.getFeature(task.featureId);
  return feature !== null && featureIsLive(feature) ? feature : null;
}

function taskCommit(store: Store, taskId: string): string {
  const task = store.getTask(taskId);
  if (task === null) throw new HandlerError("not_found", `no task ${taskId}`);
  if (!LAYERED_STATES.has(task.state) || task.worktree === null) {
    throw new HandlerError("refused", `task ${taskId} is ${task.state}; its work is no longer laid on top of the graph, so look it up without task_id`);
  }
  const commit = resolveCommit(task.worktree, "HEAD");
  if (commit === null) throw new HandlerError("refused", `task ${taskId}'s worktree ${task.worktree} has no commit to read`);
  return commit;
}

/** The feature branch a read names, refused unless the record holds it neither merged nor closed. */
function namedFeature(store: Store, name: string): Feature {
  const feature = store.findFeature(name);
  if (feature === null) throw new HandlerError("not_found", `no feature branch ${name} in the record; feature_list shows them`);
  if (!featureIsLive(feature)) throw new HandlerError("refused", `the feature branch ${name} is ${feature.state}; its graph is gone, so look it up without feature`);
  return feature;
}

/** The only open feature branch in a repo, or null when there is none or more than one. */
function onlyOpenFeature(store: Store, repo: Repo): Feature | null {
  const open = store.listFeatures(OPEN).filter((feature) => feature.repo === repo.name);
  return open.length === 1 ? open[0]! : null;
}

function featureTipCommit(repo: Repo, feature: Feature): string {
  const tip = resolveCommit(repo.dir, `refs/heads/${feature.name}`);
  if (tip === null) throw new HandlerError("refused", `the feature branch ${feature.name} has no commit in ${repo.dir}`);
  return tip;
}

/** What a read is for: a task, a feature branch by name, or a repo's base branch. */
export type ViewTarget = {
  taskId?: string;
  repo?: string;
  feature?: string;
  /** With no task or feature named, read the repo's only open feature branch if it has one: a task is scoped where it will be cut. */
  defaultToFeature?: boolean;
};

/**
 * Opens the graph for a read: brought forward to the base branch's newest commit; for an open
 * task, its commit; for a feature branch, its tip. A task whose work is already folded into a
 * feature branch that is still open reads that branch. The caller closes `view.db`. A repo with no
 * graph is refused, and nothing is built.
 */
export async function openView(projectDir: string, store: Store, options: ViewTarget = {}): Promise<GraphView> {
  const repo = viewRepo(store, projectDir, options);
  const baseBranch = baseBranchOf(repo);
  const commit = currentBaseCommit(repo.dir, baseBranch);
  const strategy = resolutionStrategyOf(readSettings(store), repo.name);
  const db = openBuiltGraph(projectDir, repo.name);
  if (db === null) throw noGraph(projectDir, repo.name);
  try {
    const { from, readerChanged, toolChanged, newer } = await bringForward(db, projectDir, repo, BASE_LAYER, commit, strategy);
    const notCopied = copyOldGraph(projectDir, repo, db);
    dropEndedLayers(db, store);
    const freshness: Freshness = {
      warning: [gapWarning(projectDir, repo.name, db), notCopied].filter((warning) => warning !== null).join(" ") || null,
      baseBranch,
      commit: newer?.commit_sha ?? commit,
      broughtForwardFrom: from,
      readerChanged,
      toolChanged,
      task: null,
      feature: null,
      resolution: { strategy: (newer?.strategy as ResolutionStrategy | undefined) ?? strategy, note: noteOfCounted(db, BASE_LAYER, layerRow(db, BASE_LAYER)?.strategy_note ?? null) },
      statementsNotRead: layerNotRead(db, BASE_LAYER).statements ?? 0,
      newerReader: newer === null ? null : newerReaderNote(),
    };
    const feature =
      options.feature !== undefined
        ? namedFeature(store, options.feature)
        : options.taskId !== undefined
          ? foldedInto(store, options.taskId)
          : options.defaultToFeature === true
            ? onlyOpenFeature(store, repo)
            : null;
    if (feature !== null) {
      const tip = featureTipCommit(repo, feature);
      const layer = featureLayer(feature.id);
      const left = (await bringForward(db, projectDir, repo, layer, tip, strategy)).newer;
      return {
        db,
        layer,
        repo,
        freshness: {
          ...freshness,
          feature: { name: feature.name, commit: left?.commit_sha ?? tip },
          statementsNotRead: layerNotRead(db, layer).statements ?? 0,
          newerReader: left === null ? freshness.newerReader : newerReaderNote(),
        },
      };
    }
    if (options.taskId === undefined) return { db, layer: BASE_LAYER, repo, freshness };
    const onTop = taskCommit(store, options.taskId);
    const layer = taskLayer(options.taskId);
    const left = (await bringForward(db, projectDir, repo, layer, onTop, strategy)).newer;
    return {
      db,
      layer,
      repo,
      freshness: {
        ...freshness,
        task: { id: options.taskId, commit: left?.commit_sha ?? onTop },
        statementsNotRead: layerNotRead(db, layer).statements ?? 0,
        newerReader: left === null ? freshness.newerReader : newerReaderNote(),
      },
    };
  } catch (error) {
    db.close();
    // A HandlerError is the read's own refusal, such as an unknown task; anything else is the graph failing.
    throw error instanceof HandlerError ? error : graphUnusable(projectDir, repo.name, error);
  }
}

/**
 * Whether a repo's graph can be brought to its base branch's commit, which it does when behind: null
 * when it can, else the refusal to give. A repo with no base branch or commit to build from is null too,
 * as its own rules refuse it. A current graph costs one read. A repo with no graph is never built here:
 * it is null, as work goes on from the files, whether or not a build of it failed.
 */
export async function graphFault(projectDir: string, store: Store, repo: Repo): Promise<GraphUnusable | null> {
  let commit: string;
  try {
    commit = currentBaseCommit(repo.dir, baseBranchOf(repo));
  } catch (error) {
    if (error instanceof HandlerError) return null;
    throw error;
  }
  // Before the open, which refuses a folder no graph can be written in.
  if (!existsSync(graphDbPath(projectDir, repo.name))) return null;
  const strategy = resolutionStrategyOf(readSettings(store), repo.name);
  let db: Database | null = null;
  try {
    db = openBuiltGraph(projectDir, repo.name);
    if (db === null) return null;
    await bringForward(db, projectDir, repo, BASE_LAYER, commit, strategy);
    copyOldGraph(projectDir, repo, db);
    return null;
  } catch (error) {
    return graphUnusable(projectDir, repo.name, error);
  } finally {
    db?.close();
  }
}

/** The repo a read is for: a task's own, else a named feature branch's, else the repo named, else the only one. */
function viewRepo(store: Store, projectDir: string, options: ViewTarget): Repo {
  if (options.taskId !== undefined && options.feature !== undefined) throw new HandlerError("invalid_input", "name a task_id or a feature, not both");
  if (options.feature !== undefined) {
    const feature = namedFeature(store, options.feature);
    const repo = repoOfRow(store, projectDir, feature);
    if (options.repo !== undefined && resolveRepo(store, projectDir, options.repo).name !== repo.name) {
      throw new HandlerError("refused", `the feature branch ${feature.name} is in the repo ${repo.name ?? "(the project folder)"}, not ${options.repo}; leave repo out with feature`);
    }
    return repo;
  }
  if (options.taskId === undefined) return resolveRepo(store, projectDir, options.repo);
  const task = store.getTask(options.taskId);
  if (task === null) throw new HandlerError("not_found", `no task ${options.taskId}`);
  const repo = repoOfRow(store, projectDir, task);
  if (options.repo !== undefined && resolveRepo(store, projectDir, options.repo).name !== repo.name) {
    throw new HandlerError("refused", `task ${task.id} works in the repo ${repo.name ?? "(the project folder)"}, not ${options.repo}; leave repo out with task_id`);
  }
  return repo;
}

/**
 * An index that found the base layer written by a newer reader, and left it. A caller says its message,
 * one line, and counts the run as done, not failed.
 */
export class LeftToNewerReader extends HandlerError {
  constructor(repo: string | null, baseBranch: string, commit: string) {
    super("refused", `Left the code graph of ${repo === null ? "" : `${repo} from `}${baseBranch} at ${commit.slice(0, 12)} as it is. ${newerReaderNote()}`);
  }
}

/**
 * Indexes a repo's base branch now (the project folder's in a single-repo project), once any build of its graph going on has ended; with `rebuild`, forgets every cached parse and rebuilds from scratch.
 * With `installTools`, the build installs the pinned tool of each detected language whose tool is missing (code-graph's `installTools`); a read never does.
 * `places` are where the build looks for tools; this machine's when not given.
 * A base layer left to a newer reader stays as it is, `rebuild` or not: it throws LeftToNewerReader.
 * A graph that cannot be opened or written throws GraphUnusable.
 */
export async function indexProject(
  projectDir: string,
  store: Store,
  options: { rebuild: boolean; repo?: Repo; installTools?: boolean; places?: CopyPlaces },
): Promise<BuildStats & { baseBranch: string; repo: string | null }> {
  const repo = options.repo ?? resolveRepo(store, projectDir, undefined);
  const baseBranch = baseBranchOf(repo);
  // Refused before the open, which makes the graph's file.
  currentBaseCommit(repo.dir, baseBranch);
  const db = openUsableGraph(projectDir, repo.name);
  try {
    const stats = await whileOnlyBuild(projectDir, repo.name, () => {
      const newer = leftToNewerReader(layerRow(db, BASE_LAYER));
      if (newer !== null) throw new LeftToNewerReader(repo.name, baseBranch, newer.commit_sha);
      if (options.rebuild) db.run("DELETE FROM parsed");
      // Read once the lock is held, as the branch may move while this waits.
      return buildLayer(db, repo.dir, currentBaseCommit(repo.dir, baseBranch), BASE_LAYER, {
        force: true,
        strategy: resolutionStrategyOf(readSettings(store), repo.name),
        ...(options.installTools === true ? { installTools: true } : {}),
        ...(options.places === undefined ? {} : { places: options.places }),
      });
    });
    // What is not copied is said by the next lookup and by doctor.
    copyOldGraph(projectDir, repo, db);
    dropEndedLayers(db, store);
    return { ...stats, baseBranch, repo: repo.name };
  } catch (error) {
    throw readFault(projectDir, repo.name, error) ?? error;
  } finally {
    db.close();
  }
}
