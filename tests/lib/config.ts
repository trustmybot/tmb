// A test project's settings put in place as the Human would: `.tmb/config.toml` written by the
// engine's own writer, so the file is exactly what tmb writes and reads.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../../src/engine/platform/index.ts";
import { readConfigFile, writeConfigFile } from "../../src/engine/workspace/config-file.ts";
import type { Settings } from "../../src/engine/workspace/setting-types.ts";

/**
 * Sets the given settings in the config file of the project in `projectDir`, keeping the ones
 * already there (the host and its role, as `tmb init` writes them) and creating the file when it is
 * missing. A setting given as null is taken out.
 */
export function writeSettings(projectDir: string, settings: Partial<Settings>): void {
  const folder = path.join(projectDir, PROJECT_DIR_NAME);
  mkdirSync(folder, { recursive: true });
  writeConfigFile(folder, { ...readConfigFile(folder), ...settings });
}
