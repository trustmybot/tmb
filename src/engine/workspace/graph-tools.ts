// The language tools a project's code graph misses are installed, and its base layer rebuilt with them,
// without anyone running a command: a tool server does it once, in the background, as it starts.
// tmb installs a tool, never a language; nothing is downloaded when installs are turned off.
import { existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import { BASE_LAYER, baseLanguages, type CopyPlaces, graphDbPath, installsOff, hasJsRuntime, layerRow, machinePlaces, missingTools, openGraphDb, toolRows, TYPE_BASED } from "../graph/index.ts";
import { indexProject, LeftToNewerReader } from "./fresh.ts";
import { type Claim, claim, failureOf, recordFailure, RETRY_AFTER_MS } from "./graph-tools-state.ts";
import { openProjectStore } from "./project.ts";
import { type Repo, resolveRepo, workingRepos, workspaceRepos } from "./repos.ts";
import { readSettings, resolutionStrategyOf } from "./settings.ts";
import { layerGaps } from "./tool-gaps.ts";

/** The wait before the work starts: finding tools runs their version commands, which holds up the server's first answers. */
const START_DELAY_MS = 2000;
/** How often a repo with no graph yet is looked at again. */
const GRAPH_POLL_MS = 2000;
/** code-graph's words, in a layer's note, for a build whose download of a tool failed. */
const DOWNLOAD_FAILED = /install failed|could not be downloaded/;

export type GraphToolsOptions = {
  /** The running program's version: a new one tries a failed build again. */
  version: string;
  env?: NodeJS.ProcessEnv;
  /** Where tools are looked for and installed; this machine's when not given. */
  places?: CopyPlaces;
  /** The build that installs: indexProject when not given, a test's own to download nothing. */
  index?: typeof indexProject;
  /** A line for the host's log; never the protocol's stream. */
  log?: (line: string) => void;
  /** Aborts when the server's session ends: no wait goes on and no further build starts. */
  ended?: AbortSignal;
  startDelayMs?: number;
  pollMs?: number;
  now?: () => number;
};

/** Why a repo's base layer is to be rebuilt. `cause` is the same for as long as a rebuild would meet the same facts. */
type Need = { cause: string; reason: string };

/** A repo to look at, by name; undefined is the project folder's in a single-repo project. */
type Named = string | undefined;

/**
 * Installs the tools the project's graphs miss and rebuilds those base layers, and rebuilds one built while a
 * tool was missing or could not run that is found now. A repo with no graph yet is waited for until a
 * lookup builds it, or the session ends. One process per project does the work at a time; a build that does
 * not get a repo its tools is kept with its reason and not tried again for the same cause for 24 hours.
 * Never throws.
 */
export async function bringGraphTools(projectDir: string, options: GraphToolsOptions): Promise<void> {
  const log = options.log ?? (() => {});
  try {
    const env = options.env ?? process.env;
    if (env.TMB_NO_UPDATE === "1") return;
    if (!(await pause(options.startDelayMs ?? START_DELAY_MS, options.ended))) return;
    const places = options.places ?? machinePlaces(env);
    if (installsOff(places.stateDir)) return;
    let waiting = await bringRepos(projectDir, places, options, log, null);
    while (waiting.length > 0 && (await pause(options.pollMs ?? GRAPH_POLL_MS, options.ended))) {
      if (waiting.some((name) => isIndexed(projectDir, name))) waiting = await bringRepos(projectDir, places, options, log, waiting);
    }
  } catch (error) {
    log(`the code graph's tools were not looked for: ${messageOf(error)}`);
  }
}

/** Waits, without keeping the process running; false when the session ended first. */
function pause(ms: number, ended: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (ended?.aborted === true) return resolve(false);
    const stop = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      ended?.removeEventListener("abort", stop);
      resolve(true);
    }, ms);
    timer.unref();
    ended?.addEventListener("abort", stop, { once: true });
  });
}

/** Whether the repo has a graph with a base layer; false too for one that cannot be read. */
function isIndexed(projectDir: string, repo: Named): boolean {
  if (!existsSync(graphDbPath(projectDir, repo ?? null))) return false;
  try {
    const db = openGraphDb(projectDir, repo ?? null);
    try {
      return layerRow(db, BASE_LAYER) !== null;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/**
 * One pass over the repos `only` names, every working repo when null, under the project's claim. Returns
 * those still to be waited for: each with no graph yet, and all of `only` while another process holds the claim.
 */
async function bringRepos(projectDir: string, places: CopyPlaces, options: GraphToolsOptions, log: (line: string) => void, only: Named[] | null): Promise<Named[]> {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return [];
  const { store } = opened;
  try {
    const folder = path.join(projectDir, PROJECT_DIR_NAME);
    const claimed = claim(folder, options.now ?? Date.now);
    if (claimed === null) return only ?? [];
    const waiting: Named[] = [];
    try {
      const names = workspaceRepos(store);
      for (const name of only ?? (names === null ? [undefined] : workingRepos(names))) {
        if (options.ended?.aborted === true) break;
        try {
          const repo = resolveRepo(store, projectDir, name);
          if (resolutionStrategyOf(readSettings(store), repo.name) !== TYPE_BASED) continue;
          if (!isIndexed(projectDir, name)) waiting.push(name);
          else await bringRepo(projectDir, store, repo, places, folder, claimed, options, log);
        } catch (error) {
          log(`the code graph's tools${name === undefined ? "" : ` of ${name}`} were not looked for: ${messageOf(error)}`);
        }
      }
    } finally {
      claimed.release();
    }
    return waiting;
  } finally {
    store.close();
  }
}

async function bringRepo(projectDir: string, store: Parameters<typeof indexProject>[1], repo: Repo, places: CopyPlaces, folder: string, claimed: Claim, options: GraphToolsOptions, log: (line: string) => void): Promise<void> {
  const need = needOf(projectDir, repo, places, options.version);
  if (need === null) return recordFailure(folder, repo.name, null);
  const now = options.now ?? Date.now;
  const failed = failureOf(projectDir, repo.name);
  if (failed !== null && failed.cause === need.cause && now() - Date.parse(failed.at) < RETRY_AFTER_MS) return;
  const label = repo.name === null ? "the code graph" : `the code graph of ${repo.name}`;
  log(`rebuilding ${label} with its language tools`);
  claimed.building(repo);
  let left: Need | null;
  try {
    await (options.index ?? indexProject)(projectDir, store, { rebuild: false, repo, installTools: true, places });
    left = needOf(projectDir, repo, places, options.version);
  } catch (error) {
    // Another build's newer reader wrote the layer meanwhile: nothing to do.
    if (error instanceof LeftToNewerReader) return;
    left = { cause: need.cause, reason: messageOf(error) };
  } finally {
    claimed.building(null);
  }
  if (left !== null) log(`${label} still misses a language tool, and is tried again in 24 hours: ${left.reason}`);
  recordFailure(folder, repo.name, left === null ? null : { ...left, at: new Date(now()).toISOString(), download: DOWNLOAD_FAILED.test(left.reason) });
}

/** What a rebuild of the repo's base layer would give it that it lacks; null when nothing, or it is left to a newer reader. */
function needOf(projectDir: string, repo: Repo, places: CopyPlaces, version: string): Need | null {
  const db = openGraphDb(projectDir, repo.name);
  try {
    if (layerRow(db, BASE_LAYER) === null) return null;
    const languages = baseLanguages(db);
    const rows = toolRows(languages, places, repo.dir);
    const layer = layerGaps(db, BASE_LAYER, rows);
    if (layer.newer) return null;
    const gaps = [...layer.counted, ...layer.small].filter((gap) => gap.note !== "");
    const present = rows.filter((row) => row.whose !== null && row.whose !== "missing");
    const found = new Set(present.map((row) => row.language));
    const builtWithout = gaps.filter((gap) => gap.language !== null && found.has(gap.language));
    const { offers } = missingTools(languages, places, repo.dir);
    if (offers.length === 0 && builtWithout.length === 0) return null;
    // The cause holds only what a retry could turn on, never a note's words, which a later read's build rewrites.
    const cause = JSON.stringify({
      version,
      offered: offers.map((offer) => offer.tool).sort(),
      found: [...new Set(present.map((row) => JSON.stringify([row.tool, row.whose, row.version, row.path])))].sort(),
      runtime: hasJsRuntime(places),
    });
    const reasons = [...offers.map((offer) => `${offer.tool}: ${offer.why}`), ...new Set(gaps.map((gap) => gap.note))];
    return { cause, reason: reasons.join("; ") };
  } finally {
    db.close();
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
