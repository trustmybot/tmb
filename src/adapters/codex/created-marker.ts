// tmb's note of the Codex files and folders it created, so remove deletes only what was tmb's and
// what tmb's removal left empty. Each part records its own file; a record is never taken back but by clearing it.
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { readJsonObject, writeJsonObject } from "../common/index.ts";
import { FILES } from "./host.ts";

/** What setup created: the config file, the hooks file, the .codex folder, and the .agents folder that holds the skills. */
export type Created = { config: boolean; hooks: boolean; folder: boolean; skillsRoot: boolean };

const markerPath = (projectDir: string) => path.join(projectDir, FILES.createdMarker);

/** What the marker records; nothing when there is no marker. */
export function readCreated(projectDir: string): Created {
  const marker = markerPath(projectDir);
  if (!existsSync(marker)) return { config: false, hooks: false, folder: false, skillsRoot: false };
  const recorded = readJsonObject(marker);
  return { config: recorded.config === true, hooks: recorded.hooks === true, folder: recorded.folder === true, skillsRoot: recorded.skillsRoot === true };
}

/** Adds what setup just created to the marker, keeping what it already records. */
export function recordCreated(projectDir: string, created: Partial<Created>): void {
  const now = readCreated(projectDir);
  writeJsonObject(markerPath(projectDir), {
    config: now.config || created.config === true,
    hooks: now.hooks || created.hooks === true,
    folder: now.folder || created.folder === true,
    skillsRoot: now.skillsRoot || created.skillsRoot === true,
  });
}

/** Takes the config and hooks files off the marker, once tmb's part of them is out: what is left in one is the Human's. */
export function forgetWiringFiles(projectDir: string): void {
  const now = readCreated(projectDir);
  if (now.config || now.hooks) writeJsonObject(markerPath(projectDir), { ...now, config: false, hooks: false });
}

/** Deletes the marker, once remove has acted on it. */
export function clearCreated(projectDir: string): void {
  rmSync(markerPath(projectDir), { force: true });
}
