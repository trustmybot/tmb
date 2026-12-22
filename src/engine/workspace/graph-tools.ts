// The language tools a project's code graph misses are installed, and its base layer rebuilt with them,
// without anyone running a command: a tool server does it once, in the background, as it starts.
// tmb installs a tool, never a language; nothing is downloaded when installs are turned off.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import { BASE_LAYER, baseLanguages, type CopyPlaces, graphDbPath, installsOff, layerRow, machinePlaces, missingTools, openGraphDb, toolRows, TYPE_BASED } from "../graph/index.ts";
import { indexProject, LeftToNewerReader } from "./fresh.ts";
import { openProjectStore } from "./project.ts";
import { type Repo, resolveRepo, workingRepos, workspaceRepos } from "./repos.ts";
import { readSettings, resolutionStrategyOf } from "./settings.ts";
import { layerGaps } from "./tool-gaps.ts";

/** The claim of the one process that installs and rebuilds for a project, in its data folder. */
const CLAIM_FILE = "graph-tools.claim";
/** The builds that did not get a repo its tools, in the project's data folder. */
const RECORD_FILE = "graph-tools.json";
/** How long a failed cause is not tried again. */
const RETRY_AFTER_MS = 24 * 60 * 60 * 1000;
/** A claim older than this is taken over although its process id runs: the system gave the id to another process. */
const CLAIM_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** A claim that cannot be read is another process's write in progress for at most this long. */
const CLAIM_WRITE_MS = 60 * 1000;
/** The wait before the work starts: finding tools runs their version commands, which holds up the server's first answers. */
const START_DELAY_MS = 2000;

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
  startDelayMs?: number;
  now?: () => number;
};

/** Why a repo's base layer is to be rebuilt. `cause` is the same for as long as a rebuild would meet the same facts. */
type Need = { cause: string; reason: string };
type Failure = Need & { at: string };
type Failures = Record<string, Failure>;

/**
 * Installs the tools the project's graphs miss and rebuilds those base layers, and rebuilds one built while a
 * tool was missing or could not run that is found now. One process per project does it at a time; a build that
 * does not get a repo its tools is kept with its reason and not tried again for the same cause for 24 hours.
 * Never throws.
 */
export async function bringGraphTools(projectDir: string, options: GraphToolsOptions): Promise<void> {
  const log = options.log ?? (() => {});
  try {
    const env = options.env ?? process.env;
    if (env.TMB_NO_UPDATE === "1") return;
    // Unreferenced: a server that ends before the work starts does not wait for it.
    await new Promise<void>((resolve) => setTimeout(resolve, options.startDelayMs ?? START_DELAY_MS).unref());
    const places = options.places ?? machinePlaces(env);
    if (installsOff(places.stateDir)) return;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return;
    const { store } = opened;
    try {
      const folder = path.join(projectDir, PROJECT_DIR_NAME);
      const release = claim(folder, options.now ?? Date.now);
      if (release === null) return;
      try {
        const names = workspaceRepos(store);
        const repos: (string | undefined)[] = names === null ? [undefined] : workingRepos(names);
        for (const name of repos) {
          try {
            const repo = resolveRepo(store, projectDir, name);
            if (resolutionStrategyOf(readSettings(store), repo.name) !== TYPE_BASED) continue;
            await bringRepo(projectDir, store, repo, places, folder, options, log);
          } catch (error) {
            log(`the code graph's tools${name === undefined ? "" : ` of ${name}`} were not looked for: ${messageOf(error)}`);
          }
        }
      } finally {
        release();
      }
    } finally {
      store.close();
    }
  } catch (error) {
    log(`the code graph's tools were not looked for: ${messageOf(error)}`);
  }
}

async function bringRepo(projectDir: string, store: Parameters<typeof indexProject>[1], repo: Repo, places: CopyPlaces, folder: string, options: GraphToolsOptions, log: (line: string) => void): Promise<void> {
  if (!existsSync(graphDbPath(projectDir, repo.name))) return;
  const key = repo.name ?? "";
  const need = needOf(projectDir, repo, places, options.version);
  if (need === null) return recordFailure(folder, key, null);
  const now = options.now ?? Date.now;
  const failed = readFailures(folder)[key];
  if (failed !== undefined && failed.cause === need.cause && now() - Date.parse(failed.at) < RETRY_AFTER_MS) return;
  const label = repo.name === null ? "the code graph" : `the code graph of ${repo.name}`;
  log(`rebuilding ${label} with its language tools`);
  let left: Need | null;
  try {
    await (options.index ?? indexProject)(projectDir, store, { rebuild: false, repo, installTools: true, places });
    left = needOf(projectDir, repo, places, options.version);
  } catch (error) {
    // Another build's newer reader wrote the layer meanwhile: nothing to do.
    if (error instanceof LeftToNewerReader) return;
    left = { cause: need.cause, reason: messageOf(error) };
  }
  if (left !== null) log(`${label} still misses a language tool, and is tried again in 24 hours: ${left.reason}`);
  recordFailure(folder, key, left === null ? null : { ...left, at: new Date(now()).toISOString() });
}

/** What a rebuild of the repo's base layer would give it that it lacks; null when nothing, or a newer reader wrote it. */
function needOf(projectDir: string, repo: Repo, places: CopyPlaces, version: string): Need | null {
  const db = openGraphDb(projectDir, repo.name);
  try {
    if (layerRow(db, BASE_LAYER) === null) return null;
    const languages = baseLanguages(db);
    const rows = toolRows(languages, places, repo.dir);
    const layer = layerGaps(db, BASE_LAYER, rows);
    if (layer.newer) return null;
    const gaps = [...layer.counted, ...layer.small].filter((gap) => gap.note !== "");
    const found = new Set(rows.filter((row) => row.whose !== null && row.whose !== "missing").map((row) => row.language));
    const builtWithout = gaps.filter((gap) => gap.language !== null && found.has(gap.language));
    const { offers } = missingTools(languages, places, repo.dir);
    if (offers.length === 0 && builtWithout.length === 0) return null;
    const tools = offers.map((offer) => offer.tool).sort();
    const notes = [...new Set(gaps.map((gap) => gap.note))].sort();
    const reasons = [...offers.map((offer) => `${offer.tool}: ${offer.why}`), ...new Set(builtWithout.map((gap) => gap.note))];
    return { cause: JSON.stringify({ version, tools, notes }), reason: reasons.join("; ") };
  } finally {
    db.close();
  }
}

/**
 * Claims the project for this process: a file with its id and the time. Returns the release, or null while
 * another running process holds it; a claim whose process is gone is taken over.
 */
function claim(folder: string, now: () => number): (() => void) | null {
  mkdirSync(folder, { recursive: true });
  const file = path.join(folder, CLAIM_FILE);
  const mine = JSON.stringify({ pid: process.pid, at: new Date(now()).toISOString() });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, mine, { flag: "wx" });
      return () => {
        if (readText(file) === mine) rmSync(file, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const held = readText(file);
    if (held !== null && holds(file, held, now())) return null;
    // Moved aside before it is deleted, so of two processes taking over one claim, one removes it.
    const aside = `${file}.${process.pid}.stale`;
    try {
      renameSync(file, aside);
    } catch {
      continue;
    }
    rmSync(aside, { force: true });
  }
  return null;
}

/** Whether the claim `held`, read from `file`, is a running process's. */
function holds(file: string, held: string, now: number): boolean {
  try {
    const { pid, at } = JSON.parse(held) as { pid: number; at: string };
    if (!Number.isInteger(pid) || now - Date.parse(at) >= CLAIM_MAX_AGE_MS) return false;
    return isRunning(pid);
  } catch {
    try {
      return now - statSync(file).mtimeMs < CLAIM_WRITE_MS;
    } catch {
      return false;
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readFailures(folder: string): Failures {
  try {
    return JSON.parse(readFileSync(path.join(folder, RECORD_FILE), "utf8")) as Failures;
  } catch {
    return {};
  }
}

/** Keeps a repo's failed build, or with null removes it; the file goes with its last entry. */
function recordFailure(folder: string, repo: string, failure: Failure | null): void {
  const file = path.join(folder, RECORD_FILE);
  const failures = readFailures(folder);
  if (failure === null) {
    if (!(repo in failures)) return;
    delete failures[repo];
  } else failures[repo] = failure;
  if (Object.keys(failures).length === 0) return rmSync(file, { force: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(failures, null, 2));
  renameSync(temp, file);
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
