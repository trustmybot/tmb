// The code-graph tmb downloaded: `<state folder>/code-graph/<version>/`, one flat folder per version,
// and beside them in-use.json, which names the one in use. A folder holds the main package's
// package.json and dist/, and this machine's platform package's binary, addon, typescript-process.js
// and *.wasm. src/cli/code-graph-command puts them there; reading which one is in use reads one file.
import { existsSync, mkdirSync, readFileSync, renameSync, type Stats, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type * as CodeGraph from "@trustmybot/code-graph";
import type * as CodeGraphMcp from "@trustmybot/code-graph/mcp";
import { keepFromChildren, type Program, programName, programStateDir, runningName, version as tmbVersion } from "../platform/index.ts";

/**
 * The code-graph versions a tmb that is no dev build takes, checked with Bun.semver. As in npm, a
 * prerelease satisfies it only when the range names one of the same major, minor and patch.
 */
export const CODE_GRAPH_RANGE = ">=0.1.0-rc.2 <0.2.0";

/** The range `program` takes its code-graph from; null for tmb-dev and tmb-local, which take any version. */
export function codeGraphRangeOf(program: Program): string | null {
  return program.channel === "dev" || program.name === programName("local") ? null : CODE_GRAPH_RANGE;
}

/** A prerelease with the identifier `dev`, first or after a candidate's, as in `0.1.0-rc.2.dev.60.gh217`. */
const DEVELOPMENT_BUILD = /^[^-+]*-(?:[^+]*\.)?dev(?:[.+]|$)/;

/** Whether `program` takes the code-graph `version`: with a range, only one inside it that is no development build. */
export function takesCodeGraph(program: Program, version: string): boolean {
  const range = codeGraphRangeOf(program);
  return range === null || (Bun.semver.satisfies(version, range) && !DEVELOPMENT_BUILD.test(version));
}

/** The folder in a program's state folder that holds its code-graph, one folder per version. Absolute, since a link and a process in another folder name it. */
export function codeGraphDir(stateDir: string): string {
  return path.resolve(stateDir, "code-graph");
}

export type CodeGraphInUse = {
  version: string;
  /** Its folder. */
  dir: string;
  /** When each version used before it stopped being the one in use, for those still on disk. */
  left: Readonly<Record<string, string>>;
  /** The tmb version whose check it passed last. */
  checkedBy: string;
  /** Each of its files, by its path in the folder with forward slashes, with its size in bytes. */
  files: Readonly<Record<string, number>>;
  /** Only when `version` was chosen by name: the newest version the program takes that was released then. No look brings one that is not newer than it. */
  newestWhenChosen?: string;
  /** Only when `version` took the place of a newer one, whatever the reason: the newest one replaced so. It stays until that one or a newer one is in use. */
  replacedNewer?: string;
};

const inUseFile = (stateDir: string): string => path.join(codeGraphDir(stateDir), "in-use.json");

/** Which code-graph the program with this state folder (the running one's when omitted) uses; null when it has none. Says nothing of whether its files are whole. */
export function codeGraphInUse(stateDir: string = programStateDir(runningName())): CodeGraphInUse | null {
  try {
    const kept = JSON.parse(readFileSync(inUseFile(stateDir), "utf8")) as Omit<CodeGraphInUse, "dir">;
    if (typeof kept.version !== "string" || typeof kept.files !== "object" || kept.files === null) return null;
    const newestWhenChosen = typeof kept.newestWhenChosen === "string" ? kept.newestWhenChosen : undefined;
    const replacedNewer = typeof kept.replacedNewer === "string" ? kept.replacedNewer : undefined;
    return { ...kept, newestWhenChosen, replacedNewer, left: kept.left ?? {}, dir: path.join(codeGraphDir(stateDir), kept.version) };
  } catch {
    // Not there, or not readable: as none, so a download replaces it.
    return null;
  }
}

let loaded: string | null = null;

/** The version of the downloaded code-graph this process runs, whichever is in use by now; null for one that loaded none, as a run from source. */
export function loadedCodeGraph(): string | null {
  return loaded;
}

let notLoading: { dir: string; reason: string } | null = null;

/** Why this process could not load the code-graph in the folder `dir`, though it was whole and had passed the check; null otherwise. */
export function whyNotLoaded(dir: string): string | null {
  return notLoading?.dir === dir ? notLoading.reason : null;
}

/** Forgets that failure, once another process may have put the copy right. */
export function forgetLoadFailure(): void {
  notLoading = null;
}

/** Makes a code-graph that passed the check the one in use, in one rename. */
export function putCodeGraphInUse(stateDir: string, copy: Omit<CodeGraphInUse, "dir">): void {
  const file = inUseFile(stateDir);
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  const { version, newestWhenChosen, replacedNewer, left, checkedBy, files } = copy;
  writeFileSync(partial, `${JSON.stringify({ version, newestWhenChosen, replacedNewer, left, checkedBy, files }, null, 2)}\n`);
  renameSync(partial, file);
  forgetLoadFailure();
}

/**
 * Whether this Linux host's C library is musl rather than glibc, detected as code-graph detects it: the
 * process report's glibc version, else Alpine's release file, else ldd naming musl.
 */
export function isMusl(): boolean {
  const report = process.report?.getReport?.() as { header?: { glibcVersionRuntime?: string } } | undefined;
  if (report?.header !== undefined) return report.header.glibcVersionRuntime === undefined;
  if (existsSync("/etc/alpine-release")) return true;
  try {
    return readFileSync("/usr/bin/ldd", "utf8").includes("musl");
  } catch {
    return false;
  }
}

/**
 * This machine's target as code-graph's platform packages name it: `<platform>-<arch>[-<abi>]`, the
 * abi gnu or musl on Linux by the running C library and msvc on Windows.
 */
export function codeGraphTarget(platform: string = process.platform, arch: string = process.arch, musl: () => boolean = isMusl): string {
  const abi = platform === "linux" ? (musl() ? "-musl" : "-gnu") : platform === "win32" ? "-msvc" : "";
  return `${platform}-${arch}${abi}`;
}

/** The file name of a target's addon. */
export function codeGraphAddonFile(target: string = codeGraphTarget()): string {
  return `code-graph.${target}.node`;
}

/** The file name of the `code-graph` command. */
export function codeGraphBinaryFile(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "code-graph.exe" : "code-graph";
}

function statOf(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    // Nothing can be read there; writing then says why.
    return null;
  }
}

/** The files of the copy in `dir` that are not there, cut short, or a command that cannot be run. */
export function damagedCodeGraphFiles(dir: string, files: Readonly<Record<string, number>>, platform: NodeJS.Platform = process.platform): string[] {
  const runs = (name: string, stat: Stats) => name !== codeGraphBinaryFile(platform) || process.platform === "win32" || (stat.mode & 0o111) !== 0;
  return Object.entries(files).filter(([name, size]) => {
    const stat = statOf(path.join(dir, name));
    return stat === null || !stat.isFile() || stat.size !== size || !runs(name, stat);
  }).map(([name]) => name);
}

export type CodeGraphModules = { cg: typeof CodeGraph; mcp: typeof CodeGraphMcp };

/**
 * Loads the code-graph in the folder `dir`. CODE_GRAPH_ADDON names its addon, whatever it named
 * before: the addon and the code around it are of one version. The programs tmb starts do not inherit
 * it, so each loads its own.
 */
export async function loadCodeGraphIn(dir: string): Promise<CodeGraphModules> {
  const addon = path.join(dir, codeGraphAddonFile());
  process.env.CODE_GRAPH_ADDON = addon;
  keepFromChildren("CODE_GRAPH_ADDON", addon);
  const load = (...file: string[]): Promise<unknown> => import(pathToFileURL(path.join(dir, "dist", ...file)).href);
  return { cg: (await load("index.js")) as typeof CodeGraph, mcp: (await load("mcp", "index.js")) as typeof CodeGraphMcp };
}

/**
 * Loads the code-graph in use, when it is whole and passed this very tmb's check: another could end the
 * process as it loads. Throws, saying what is wrong, when there is none to load.
 */
export async function loadCodeGraphInUse(): Promise<CodeGraphModules> {
  const copy = codeGraphInUse();
  if (copy === null) throw new Error(`${codeGraphDir(programStateDir(runningName()))} holds none`);
  const damaged = damagedCodeGraphFiles(copy.dir, copy.files);
  if (damaged.length > 0) throw new Error(`in ${copy.dir}, ${damaged.join(", ")} is missing or damaged`);
  if (copy.checkedBy !== tmbVersion) throw new Error(`${runningName()} ${tmbVersion} has not checked code-graph ${copy.version} yet`);
  try {
    const modules = await loadCodeGraphIn(copy.dir);
    loaded = copy.version;
    return modules;
  } catch (error) {
    notLoading = { dir: copy.dir, reason: error instanceof Error ? error.message : String(error) };
    throw error;
  }
}
