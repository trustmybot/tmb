// A repo whose code graph cannot be built: the one line its lookups, task starts and review briefs
// refuse with. code-graph is a must-have, so they stop; issues, notes and other repos keep working.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { HandlerError, notWritableParts, runningName, unwritableOf, DAMAGED } from "../platform/index.ts";
import { GRAPH_SCHEMA_VERSION, graphDbPath, loadedCodeGraph, newerGraphRefusal, openGraphDb, runsChosenCodeGraph } from "../graph/index.ts";

/** The refusal of a repo whose graph cannot be built; `reason` and `fix` are its two parts, the message the whole line. */
export class GraphUnusable extends HandlerError {
  constructor(
    repo: string | null,
    readonly reason: string,
    readonly fix: string,
  ) {
    super("refused", `The code graph of ${repo === null ? "this project" : `the repo ${repo}`} cannot be built: ${reason}. To fix it, ${fix}. Until then its lookups, new tasks and reviews stop; issues, notes and other repos keep working.`);
  }
}

/** What SQLite says of a file that is not the database it was. */
const NEWER_SCHEMA = /was made by a newer/i;
const NOT_WRITABLE = /readonly|read-only|permission denied|operation not permitted|EACCES|EPERM|EROFS|unable to open database/i;
const DISK_FULL = /disk is full|disk quota|disk I\/O|ENOSPC|EDQUOT/i;
const LOCKED = /database is locked|database is busy/i;
/** What code-graph puts before a read-only open's error; dropped, so every caller's line is the same. */
const READ_ONLY_OPEN = /^could not read the code graph /;

const oneLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim().replace(/\.+$/, "");

/** The files SQLite keeps a graph in. */
const filesOf = (file: string): string[] => [file, `${file}-wal`, `${file}-shm`];

/** The refusal for whatever opening, building or reading the graph of `repo` threw. */
export function graphUnusable(projectDir: string, repo: string | null, error: unknown): GraphUnusable {
  if (error instanceof GraphUnusable) return error;
  const file = graphDbPath(projectDir, repo);
  const said = oneLine(error);
  if (NEWER_SCHEMA.test(said)) return newerSchema(repo, file, said);
  if (DAMAGED.test(said)) {
    return new GraphUnusable(
      repo,
      `its graph file ${file} is damaged (${said.replace(READ_ONLY_OPEN, "").replace(`${file}: `, "")})`,
      `delete ${filesOf(file).join(", ")} then run \`${runningName()} init\` again, which rebuilds the graph in the background; the areas, concepts and databases written into it are lost with it`,
    );
  }
  if (NOT_WRITABLE.test(said)) return notWritable(repo, file, said);
  if (DISK_FULL.test(said)) return new GraphUnusable(repo, `the disk refused a write (${said})`, "free disk space and try again");
  if (LOCKED.test(said)) return new GraphUnusable(repo, `another process holds its graph file ${file} (${said})`, "try again once that process has finished");
  return new GraphUnusable(repo, `the build failed (${said})`, `fix what the failure names, then run \`${runningName()} init\` again, which builds the graph in the background`);
}

/** The refusal when what a lookup read is damaged or could not be written, else null: a lookup's other errors are its own. */
export function readFault(projectDir: string, repo: string | null, error: unknown): GraphUnusable | null {
  const said = oneLine(error);
  return DAMAGED.test(said) || DISK_FULL.test(said) || /readonly database/i.test(said) ? graphUnusable(projectDir, repo, error) : null;
}

/** A tmb update brings no newer code-graph past a version chosen by name or outside its range, so the fix is the command that does. */
function newerSchema(repo: string | null, file: string, said: string): GraphUnusable {
  const schema = /\(schema \d+\)/.exec(said)?.[0];
  const inUse = loadedCodeGraph();
  const install = `${runningName()} code-graph install`;
  const written = `its graph file ${file}${schema === undefined ? "" : ` ${schema}`} was written by a code-graph newer than`;
  if (runsChosenCodeGraph()) {
    return new GraphUnusable(
      repo,
      `${written} ${inUse}, which was chosen by name and cannot read it`,
      `use a later one: \`${install}\` returns to the newest, or name a release after ${inUse}: \`${install} <version>\``,
    );
  }
  return new GraphUnusable(
    repo,
    `${written} ${inUse === null ? "the one in use" : `${inUse}, the one in use`}`,
    `run \`${install}\`; if the one it installs is still older, name the version that wrote the graph: \`${install} <version>\``,
  );
}

function notWritable(repo: string | null, target: string, said: string): GraphUnusable {
  const { reason, fix } = notWritableParts(target, said);
  return new GraphUnusable(repo, reason, fix);
}

/** The refusal of a graph whose file, or its folder, is read-only; else null. */
function readOnlyFault(projectDir: string, repo: string | null): GraphUnusable | null {
  const found = unwritableOf(graphDbPath(projectDir, repo));
  return found === null ? null : notWritable(repo, found.target, oneLine(found.error));
}

/**
 * The refusal of a repo's graph that cannot be used, found without building or writing it, for the
 * commands and reports that only look; null when it can be used, or none is made yet.
 */
export function graphProblem(projectDir: string, repo: string | null): GraphUnusable | null {
  const readOnly = readOnlyFault(projectDir, repo);
  if (readOnly !== null || !existsSync(graphDbPath(projectDir, repo))) return readOnly;
  const file = graphDbPath(projectDir, repo);
  try {
    // Read as it is, never upgraded: an older graph is the next lookup's to bring forward. Opened for
    // writing all the same, as a read-only open of a WAL database whose side files are gone fails.
    const db = new Database(file, { readwrite: true });
    try {
      const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
      if (version > GRAPH_SCHEMA_VERSION) return graphUnusable(projectDir, repo, new Error(newerGraphRefusal(file, version)));
      db.query("SELECT name FROM sqlite_master").all();
    } finally {
      db.close();
    }
    return null;
  } catch (error) {
    return graphUnusable(projectDir, repo, error);
  }
}

/**
 * Opens a repo's graph for reading and writing; throws GraphUnusable when it cannot. A file or folder
 * that is read-only is refused up front: a current graph would otherwise answer until the first write.
 */
export function openUsableGraph(projectDir: string, repo: string | null): ReturnType<typeof openGraphDb> {
  const readOnly = readOnlyFault(projectDir, repo);
  if (readOnly !== null) throw readOnly;
  try {
    return openGraphDb(projectDir, repo);
  } catch (error) {
    throw graphUnusable(projectDir, repo, error);
  }
}
