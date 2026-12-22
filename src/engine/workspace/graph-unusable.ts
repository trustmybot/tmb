// A repo whose code graph cannot be built: the one line its lookups, task starts and review briefs
// refuse with. code-graph is a must-have, so they stop; issues, notes and other repos keep working.
import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";
import { HandlerError, runningName } from "../platform/index.ts";
import { graphDbPath, openGraphDb } from "../graph/index.ts";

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
const DAMAGED = /not a database|malformed|database corruption/i;
const NEWER_SCHEMA = /was made by a newer/i;
const NOT_WRITABLE = /readonly|read-only|permission denied|operation not permitted|EACCES|EPERM|EROFS|unable to open database/i;
const DISK_FULL = /disk is full|disk quota|disk I\/O|ENOSPC|EDQUOT/i;
const LOCKED = /database is locked|database is busy/i;

const oneLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim().replace(/\.+$/, "");

/** The files SQLite keeps a graph in. */
const filesOf = (file: string): string[] => [file, `${file}-wal`, `${file}-shm`];

/** The refusal for whatever opening, building or reading the graph of `repo` threw. */
export function graphUnusable(projectDir: string, repo: string | null, error: unknown): GraphUnusable {
  if (error instanceof GraphUnusable) return error;
  const file = graphDbPath(projectDir, repo);
  const said = oneLine(error);
  if (NEWER_SCHEMA.test(said)) return new GraphUnusable(repo, said.replace(/;[^;]*$/, ""), `run \`${runningName()} update\``);
  if (DAMAGED.test(said)) {
    return new GraphUnusable(
      repo,
      `its graph file ${file} is damaged (${said.replace(`${file}: `, "")})`,
      `delete ${filesOf(file).join(", ")} and the next lookup rebuilds the graph; the areas, concepts and databases written into it are lost with it`,
    );
  }
  if (NOT_WRITABLE.test(said)) return notWritable(repo, file, said);
  if (DISK_FULL.test(said)) return new GraphUnusable(repo, `the disk refused a write (${said})`, "free disk space and try again");
  if (LOCKED.test(said)) return new GraphUnusable(repo, `another process holds its graph file ${file} (${said})`, "try again once that process has finished");
  return new GraphUnusable(repo, `the build failed (${said})`, `run \`${runningName()} index-code\` to see the whole failure and fix what it names`);
}

/** The refusal when what a lookup read is damaged or could not be written, else null: a lookup's other errors are its own. */
export function readFault(projectDir: string, repo: string | null, error: unknown): GraphUnusable | null {
  const said = oneLine(error);
  return DAMAGED.test(said) || DISK_FULL.test(said) || /readonly database/i.test(said) ? graphUnusable(projectDir, repo, error) : null;
}

function notWritable(repo: string | null, target: string, said: string): GraphUnusable {
  return new GraphUnusable(repo, `${target} is not writable (${said})`, `make it writable, as with \`chmod u+w ${target}\``);
}

/**
 * Opens a repo's graph for reading and writing; throws GraphUnusable when it cannot. A file or folder
 * that is read-only is refused up front: a current graph would otherwise answer until the first write.
 */
export function openUsableGraph(projectDir: string, repo: string | null): ReturnType<typeof openGraphDb> {
  const file = graphDbPath(projectDir, repo);
  for (const target of [path.dirname(file), ...filesOf(file)]) {
    if (!existsSync(target)) continue;
    try {
      accessSync(target, constants.W_OK);
    } catch (error) {
      throw notWritable(repo, target, oneLine(error));
    }
  }
  try {
    return openGraphDb(projectDir, repo);
  } catch (error) {
    throw graphUnusable(projectDir, repo, error);
  }
}
