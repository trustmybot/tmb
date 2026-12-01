// Which install the updater works on: its settings from the environment, the variables that tell
// a kept build it serves a handed-over call, and the version an installed file reports.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { type Program, programStateDir, runningProgramOf } from "../../engine/index.ts";

const DEFAULT_RELEASES_URL = "https://github.com/trustmybot/tmb-releases";
const DEFAULT_RELEASES_API = "https://api.github.com/repos/trustmybot/tmb-releases";

export type UpdaterOptions = {
  /** The version this tmb is. */
  version: string;
  /** The installed file an update replaces; null when tmb runs from source and never updates. */
  target: string | null;
  /** Where the updater keeps its state: the last check, the kept build and the session leases. */
  stateDir: string;
  releasesUrl: string;
  releasesApi: string;
  /** False when the Human turned updates off. */
  enabled: boolean;
  /** The program this tmb is, named by its installed file; worked out from `target` when not given. */
  program?: Program;
  /**
   * True in a kept build an installed one handed a call over to: it serves a pinned project and
   * never updates the installed file itself. `target` is then the installed file.
   */
  handedOver?: boolean;
};

/** Set on a call the installed tmb hands over to a kept build, so it is handed over only once. */
export const HANDED_OVER_VARIABLE = "TMB_HANDED_OVER";
/** The installed file, for a kept build serving a handed-over call. */
export const INSTALLED_FILE_VARIABLE = "TMB_INSTALLED_FILE";

/** The updater's settings from the environment, for the tmb that is running. */
export function updaterOptions(version: string, compiled: boolean, env: NodeJS.ProcessEnv = process.env): UpdaterOptions {
  // TMB_UPDATE_FILE names the file to update in place of the running executable, for a run from source.
  const handedOver = env[HANDED_OVER_VARIABLE] === "1" && Boolean(env[INSTALLED_FILE_VARIABLE]);
  const target = env.TMB_UPDATE_FILE || (handedOver ? env[INSTALLED_FILE_VARIABLE]! : compiled ? process.execPath : null);
  // `target` is this build's own file, or the installed one it serves, so a local build's version names it.
  const program = runningProgramOf(target, version);
  return {
    version,
    target,
    program,
    handedOver,
    // Each program keeps its own machine-wide state, so one never swaps another's build in.
    stateDir: programStateDir(program.name, env),
    releasesUrl: (env.TMB_RELEASES_URL || DEFAULT_RELEASES_URL).replace(/\/+$/, ""),
    releasesApi: (env.TMB_RELEASES_API || DEFAULT_RELEASES_API).replace(/\/+$/, ""),
    enabled: env.TMB_NO_UPDATE !== "1",
  };
}

/**
 * The version of the tmb installed at `file`, as it reports it; null when it cannot say. Asked
 * again only when the file changes.
 */
const installedVersions = new Map<string, { stamp: string; version: string | null }>();
export function installedVersionOf(file: string): string | null {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  const stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`;
  const known = installedVersions.get(file);
  if (known && known.stamp === stamp) return known.version;
  // Asked as a handed-over call, so the installed tmb answers for itself and hands nothing over.
  const result = spawnSync(file, ["--version"], { encoding: "utf8", timeout: 30_000, env: { ...process.env, [HANDED_OVER_VARIABLE]: "1", [INSTALLED_FILE_VARIABLE]: file } });
  const version = result.status === 0 ? (result.stdout.trim().split(/\s+/)[1] ?? null) : null;
  installedVersions.set(file, { stamp, version });
  return version;
}
