// Which tmb program this is. Channels and versions live side by side on one machine under
// separate names (trustmybot/tmb#89): `tmb` follows stable, `tmb-rc` rc, `tmb-dev` dev, and
// `tmb-<version>` is one exact version that never updates itself. `tmb-local` is a branch built
// on this machine (trustmybot/tmb#447): a program, not a channel, that never updates itself. The
// name is the installed file's, so the same build installed under two names is two programs.
import { homedir } from "node:os";
import path from "node:path";
import { isTestRun } from "./project-dir.ts";
import { version } from "./version.ts";

export const CHANNELS = ["dev", "rc", "stable"] as const;
export type Channel = (typeof CHANNELS)[number];

export type Program = {
  /** The program's name: the installed file's name without `.exe`. */
  name: string;
  /** The channel it updates from; null for a program pinned to one version. */
  channel: Channel | null;
};

/** The name of the program built on this machine by `bun run build:local`. */
export const LOCAL_PROGRAM = "tmb-local";

/** Whether a version is a local build's: `X.Y.Z-local.<sha>`, with `.dirty` for uncommitted changes. */
export function isLocalVersion(version: string): boolean {
  return /-local\./.test(version);
}

/**
 * The channel a version follows: its stamp names it. A local build is no release, so it is never
 * stable; it is unreleased work like a dev build, and what falls back to a version's channel, such
 * as the feedback default, treats it as dev.
 */
export function channelOf(version: string): Channel {
  if (/-dev\./.test(version) || isLocalVersion(version)) return "dev";
  if (/-rc\./.test(version)) return "rc";
  return "stable";
}

const PINNED_NAME = /^tmb-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)$/;

/** The name a program is installed under: tmb for stable, tmb-rc, tmb-dev, tmb-local for a local build, or tmb-<version> when pinned. */
export function programName(channel: Channel | "local", pinnedVersion?: string): string {
  if (channel === "local") return LOCAL_PROGRAM;
  if (pinnedVersion !== undefined) return `tmb-${pinnedVersion}`;
  return channel === "stable" ? "tmb" : `tmb-${channel}`;
}

/**
 * The program an installed file is, from its name. `tmb-rc` and `tmb-dev` follow the channel
 * they name and `tmb-<version>` none. A file named tmb-local is tmb-local, which follows none.
 * Plain `tmb`, and a name tmb does not know, follow the channel their version names: a stable
 * build for `tmb` as installed, and the channel a build installed as `tmb` before the names were
 * split was on. With no file, run from source, a local build's version is tmb-local. The version
 * never renames a file: a file the wiring calls is the program its name says, whichever program
 * is running (`runningProgramOf` names the running one).
 */
export function programOf(file: string | null, version: string): Program {
  if (file === null) return isLocalVersion(version) ? { name: LOCAL_PROGRAM, channel: null } : { name: "tmb", channel: channelOf(version) };
  // win32 splits on both slashes, so a Windows path names its file wherever it is read.
  const name = path.win32.basename(file).replace(/\.exe$/i, "");
  if (name === LOCAL_PROGRAM) return { name, channel: null };
  if (name === "tmb-rc") return { name, channel: "rc" };
  if (name === "tmb-dev") return { name, channel: "dev" };
  if (PINNED_NAME.test(name)) return { name, channel: null };
  return { name, channel: channelOf(version) };
}

/** The name every tmb program's file starts with; another first word, such as `bun` from source, is plain tmb. */
const PROGRAM_PREFIX = "tmb";

/**
 * The program a wired command runs: its first word's program, named by its file name alone, or plain
 * tmb when that word is no tmb program. Never by the running tmb's version: under tmb-local, a
 * project wired to tmb is still tied to tmb.
 */
export function programOfCommand(command: readonly string[]): string {
  const file = command[0]!;
  return path.win32.basename(file).startsWith(PROGRAM_PREFIX) ? programOf(file, version).name : programName("stable");
}

/**
 * Whether Bun's entry point is a compiled tmb's embedded file rather than a source file. Compiled,
 * it is /$bunfs/root/... on macOS and Linux and B:/~BUN/root/... on Windows (seen with either slash).
 */
export function isCompiledEntry(main: string): boolean {
  return /^(?:\/\$bunfs\/|[A-Z]:[\\/]~BUN[\\/])/i.test(main);
}

/**
 * The running program, from its own file: as `programOf`, except that a local build's version is
 * tmb-local under any file name, since that version is this very build's.
 */
export function runningProgramOf(file: string | null, version: string): Program {
  return isLocalVersion(version) ? { name: LOCAL_PROGRAM, channel: null } : programOf(file, version);
}

/** The program that is running: the installed file's, or plain tmb when run from source. */
export function runningProgram(version: string): Program {
  return runningProgramOf(isCompiledEntry(Bun.main) ? process.execPath : null, version);
}

let runningNameCache: string | null = null;

/**
 * The running program's name, for every command tmb prints for its reader to run: `tmb-dev init`
 * under tmb-dev, never plain `tmb init` (trustmybot/tmb#268). The product's name in a sentence, and
 * the markers tmb writes into host files, stay plain tmb.
 */
export function runningName(): string {
  runningNameCache ??= runningProgram(version).name;
  return runningNameCache;
}

/** Text written with `tmb <command>` in backticks, such as a role prompt, naming the running program instead. */
export function namingProgram(text: string, name: string = runningName()): string {
  return name === "tmb" ? text : text.replace(/`tmb (?=[a-z])/g, `\`${name} `);
}

/** How every text for an agent names BoToB's shared program: by its path, as the PATH may find another `btb` first. */
export const BOTOB_COMMAND = "~/.local/bin/btb";

const INSTALLER_BASE = "https://github.com/trustmybot/tmb-releases/releases/download/dev";

/**
 * How to move a program to a newer build, in words the person can act on: its own `update`
 * when it follows a channel, else the installer for the channel its version names. Never a
 * bare version: the build that needs it may be one no channel offers.
 */
export function upgradeAdvice(program: Program, version: string, platform: string = process.platform): string {
  if (program.channel !== null) return `update this program with \`${program.name} update\``;
  if (program.name === LOCAL_PROGRAM || isLocalVersion(version)) return `build and install a newer ${LOCAL_PROGRAM} with \`bun run install:local\` in a tmb checkout`;
  const channel = channelOf(version);
  const installer =
    platform === "win32"
      ? `$env:TMB_CHANNEL="${channel}"; irm ${INSTALLER_BASE}/install.ps1 | iex`
      : `curl -fsSL ${INSTALLER_BASE}/install.sh | TMB_CHANNEL=${channel} sh`;
  return `install a newer tmb with \`${installer}\``;
}

/**
 * Where a program keeps its machine-wide state: the updater's, and the person's feedback
 * setting. One folder per program, so each channel's program keeps its own. TMB_STATE_DIR
 * names it instead.
 */
export function programStateDir(name: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (env.TMB_STATE_DIR) return env.TMB_STATE_DIR;
  const home = env.HOME || env.USERPROFILE || homedir();
  const root = platform === "win32" ? env.LOCALAPPDATA || path.join(home, "AppData", "Local") : env.XDG_STATE_HOME || path.join(home, ".local", "state");
  return path.join(root, name);
}

/**
 * Where the review test runs of this machine wait for one another: one folder per user beside the programs' state folders,
 * which every channel shares, whatever TMB_STATE_DIR names for one. A test run keeps its own, in its state folder.
 */
export function testPlacesDir(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (isTestRun(env)) return path.join(programStateDir(programName("stable"), env, platform), "test-places");
  return path.join(path.dirname(programStateDir(programName("stable"), { ...env, TMB_STATE_DIR: undefined }, platform)), "tmb-test-places");
}
