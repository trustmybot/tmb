// The code-graph tmb downloaded: `<state folder>/code-graph/<version>/`, one flat folder per version,
// and beside them in-use.json, which names the one in use. A folder holds the main package's
// package.json and dist/, and this machine's platform package's binary, addon, typescript-process.js
// and *.wasm. src/cli/code-graph-command puts them there; reading which one is in use reads one file.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Program, programName, programStateDir, runningName } from "../platform/index.ts";

/**
 * The code-graph versions a tmb that is no dev build takes, checked with Bun.semver. As in npm, a
 * prerelease satisfies it only when the range names one of the same major, minor and patch.
 */
export const CODE_GRAPH_RANGE = ">=0.1.0-dev.30.gh101 <0.2.0";

/** The range `program` takes its code-graph from; null for tmb-dev and tmb-local, which take any version. */
export function codeGraphRangeOf(program: Program): string | null {
  return program.channel === "dev" || program.name === programName("local") ? null : CODE_GRAPH_RANGE;
}

/** The folder in a program's state folder that holds its code-graph, one folder per version. Absolute, since a link and a process in another folder name it. */
export function codeGraphDir(stateDir: string): string {
  return path.resolve(stateDir, "code-graph");
}

export type CodeGraphInUse = {
  version: string;
  /** Its folder. */
  dir: string;
  /** The version in use before it, whose folder is kept; null when there was none. */
  previous: string | null;
  /** The tmb version whose check it passed last. */
  checkedBy: string;
  /** Each of its files, by its path in the folder with forward slashes, with its size in bytes. */
  files: Readonly<Record<string, number>>;
};

const inUseFile = (stateDir: string): string => path.join(codeGraphDir(stateDir), "in-use.json");

/** Which code-graph the program with this state folder (the running one's when omitted) uses; null when it has none. Says nothing of whether its files are whole. */
export function codeGraphInUse(stateDir: string = programStateDir(runningName())): CodeGraphInUse | null {
  try {
    const kept = JSON.parse(readFileSync(inUseFile(stateDir), "utf8")) as Omit<CodeGraphInUse, "dir">;
    if (typeof kept.version !== "string" || typeof kept.files !== "object" || kept.files === null) return null;
    return { ...kept, dir: path.join(codeGraphDir(stateDir), kept.version) };
  } catch {
    // Not there, or not readable: as none, so a download replaces it.
    return null;
  }
}

/** Makes a code-graph the one in use, in one rename. */
export function putCodeGraphInUse(stateDir: string, copy: Omit<CodeGraphInUse, "dir">): void {
  const file = inUseFile(stateDir);
  mkdirSync(path.dirname(file), { recursive: true });
  const partial = `${file}.${process.pid}.tmp`;
  const { version, previous, checkedBy, files } = copy;
  writeFileSync(partial, `${JSON.stringify({ version, previous, checkedBy, files }, null, 2)}\n`);
  renameSync(partial, file);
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
