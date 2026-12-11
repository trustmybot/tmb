// The entry point to the code graph: the @trustmybot/code-graph package, bound to tmb's data folder (.tmb),
// the running program's name (tmb or tmb-dev) and tmb's machine places. Other engine folders import the
// graph only through this file.
import type { Database } from "bun:sqlite";
import * as cg from "@trustmybot/code-graph";
import { PROJECT_DIR_NAME, programStateDir, runningName } from "../platform/index.ts";

export * from "@trustmybot/code-graph";

/** What the package needs to speak as tmb: its data folder, and the running program's name for the commands its messages name. */
const graphFiles = (): cg.GraphFiles => ({ dataDir: PROJECT_DIR_NAME, program: runningName() });

/** tmb's places: the PATH, and the running program's state folder (TMB_STATE_DIR when set). */
export function machinePlaces(env: NodeJS.ProcessEnv = process.env): cg.CopyPlaces {
  const program = runningName();
  return { ...cg.machinePlaces(env, program), stateDir: programStateDir(program, env) };
}

export const graphDbPath = (projectDir: string, repo: string | null = null): string => cg.graphDbPath(projectDir, repo, PROJECT_DIR_NAME);
export const openGraphDb = (projectDir: string, repo: string | null = null): Database => cg.openGraphDb(projectDir, repo, graphFiles());
export const openGraphDbReadOnly = (projectDir: string, repo: string | null = null): Database => cg.openGraphDbReadOnly(projectDir, repo, graphFiles());
export const newerGraphRefusal = (file: string, version: number): string => cg.newerGraphRefusal(file, version, runningName());
export const buildLayer = (db: Database, repoDir: string, commit: string, layer: string, options: cg.BuildOptions = {}): Promise<cg.BuildStats> =>
  cg.buildLayer(db, repoDir, commit, layer, { ...options, places: options.places ?? machinePlaces() });
export const stillBuiltWith = (repoDir: string, recorded: string | null, places: cg.CopyPlaces = machinePlaces()): boolean => cg.stillBuiltWith(repoDir, recorded, places);
export const toolRows = (languages: readonly string[], places: cg.CopyPlaces = machinePlaces()): cg.ToolRow[] => cg.toolRows(languages, places);
