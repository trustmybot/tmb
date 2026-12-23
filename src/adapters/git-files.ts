// Brings the project's git view of tmb's files to what `tmb_files` in config.toml says, for every host
// the project is set up for: at init, at a session start after a hand edit, and at once after settings_set.
import path from "node:path";
import { appliedTmbFiles, configuredTmbFiles, type GitTarget, hostsSetUp, markTmbFilesApplied, openProjectStore, readSettings, tmbFilesChanged, trackedTargets } from "../engine/index.ts";
import { keepHostOutOfGit } from "./common/index.ts";
import type { HostAdapter } from "./host-adapter.ts";

/** The hosts the project is set up for, as its record names them; null when there is no record this tmb can read. */
function hostsOf(projectDir: string, adapters: readonly HostAdapter[]): HostAdapter[] | null {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return null;
  try {
    const ids = new Set(hostsSetUp(readSettings(opened.store)));
    return adapters.filter((adapter) => ids.has(adapter.id));
  } finally {
    opened.store.close();
  }
}

/** The one line on files git still tracks after tmb_files went back to private: which, and the command that stops tracking them, which tmb never runs. */
function stillTrackedLine(projectDir: string, tracked: readonly GitTarget[]): string {
  // Once each: two hosts may share a skills folder.
  const paths = [...new Set(tracked.map((target) => path.relative(projectDir, path.resolve(projectDir, target.path)).split(path.sep).join("/")))];
  return `tmb_files is private again, but git still tracks ${paths.length} of tmb's files and folders, so they stay tracked: ${paths.join(", ")}. To stop tracking them and keep them on disk, run: git rm -r --cached -- ${paths.join(" ")}`;
}

/**
 * Puts each set-up host's agent and skill files in git's view as `tmb_files` says, and returns the
 * lines to tell the Human. Going back from shared to private, the files git already tracks stay
 * tracked and are named once, in one line. Never adds, stages or commits a file.
 */
export function applyTmbFiles(projectDir: string, adapters: readonly HostAdapter[]): string[] {
  const hosts = hostsOf(projectDir, adapters);
  const mode = configuredTmbFiles(projectDir);
  if (hosts === null || mode === null) return [];
  const goingBack = mode === "private" && appliedTmbFiles(projectDir) === "shared";
  const lines: string[] = [];
  const tracked: GitTarget[] = [];
  for (const adapter of hosts) {
    const targets = adapter.gitTargets?.(projectDir);
    if (targets === undefined) continue;
    lines.push(...keepHostOutOfGit(projectDir, adapter.name, targets));
    if (goingBack) tracked.push(...trackedTargets(projectDir, targets.files));
  }
  if (tracked.length > 0) lines.push(stillTrackedLine(projectDir, tracked));
  markTmbFilesApplied(projectDir, mode);
  return lines;
}

/**
 * The session start's check: does nothing, with no git call and no record open, while the config
 * file's `tmb_files` is what tmb last applied; when a hand edit changed it, applies it, and returns the lines to tell.
 */
export function refreshTmbFiles(projectDir: string, adapters: readonly HostAdapter[]): string[] {
  return tmbFilesChanged(projectDir) ? applyTmbFiles(projectDir, adapters) : [];
}
