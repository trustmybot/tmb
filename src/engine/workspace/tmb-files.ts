// What the `tmb_files` setting says about git, and what tmb last did about it. The setting is in the
// config file; the stamp is one small file beside it, `tmb-files-applied`, that holds the value tmb
// last put its files in git's view by and told the Human of. A session start compares the two
// without a git call, and does git work only when they differ.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../platform/index.ts";
import { readProjectSettings } from "./config-file.ts";
import { DEFAULT_TMB_FILES, type Settings, type TmbFiles } from "./setting-types.ts";

const STAMP_NAME = "tmb-files-applied";

/** Whether tmb's agent and skill files show to git: the setting, else private. */
export function tmbFilesOf(settings: Settings): TmbFiles {
  return settings.tmb_files ?? DEFAULT_TMB_FILES;
}

/** The project's tmb_files, read from its config file alone; null when the file does not read, as a refresh must neither fail on it nor take it for a change. */
export function configuredTmbFiles(projectDir: string): TmbFiles | null {
  try {
    return tmbFilesOf(readProjectSettings(projectDir));
  } catch {
    return null;
  }
}

function stampPath(projectDir: string): string {
  return path.join(projectDir, PROJECT_DIR_NAME, STAMP_NAME);
}

/** The value last applied; private with no stamp, which is what init did before the setting existed. */
export function appliedTmbFiles(projectDir: string): TmbFiles {
  const file = stampPath(projectDir);
  return existsSync(file) && readFileSync(file, "utf8").trim() === "shared" ? "shared" : DEFAULT_TMB_FILES;
}

/** Records that `value` is applied. A record folder that cannot be written leaves the stamp as it was; the next refresh does the work again. */
export function markTmbFilesApplied(projectDir: string, value: TmbFiles): void {
  if (appliedTmbFiles(projectDir) === value) return;
  try {
    writeFileSync(stampPath(projectDir), `${value}\n`);
  } catch {
    // Only a stamp; see above.
  }
}

/** Whether the config file says something other than what tmb last applied: a read of two small files, no git call. */
export function tmbFilesChanged(projectDir: string): boolean {
  const configured = configuredTmbFiles(projectDir);
  return configured !== null && configured !== appliedTmbFiles(projectDir);
}
