// The `code-graph` link beside a tmb program: whose it is, and writing it. A symlink; on Windows,
// where a symlink needs a right most users lack, a .cmd that runs the binary.
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CHANNELS, programName, programOf, programStateDir } from "../../engine/index.ts";
import { compareVersions } from "../updates/index.ts";

/** The program built on this machine, which leaves the link to the others. */
export const LOCAL_PROGRAM = programName("local");

const CODE_GRAPH_DIR = "code-graph";

/** Where one tmb program's code-graph goes. */
export type Site = {
  stateDir: string;
  /** The folder of the installed program, where the link goes. */
  programDir: string;
  /** The folder that holds each program's own state folder. */
  stateRoot: string;
  platform: NodeJS.Platform;
};

export type Link =
  | { kind: "none" }
  | { kind: "users"; leadsTo: string; version: string | null }
  /** `program` is null for a .cmd that tmb wrote and that leads to no state folder known here. */
  | { kind: "tmb"; program: string | null; own: boolean; version: string; broken: boolean };

export function siteOf(installed: string, stateDir: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): Site {
  // Without TMB_STATE_DIR, which would give every program the same folder.
  const stateRoot = path.dirname(programStateDir(programName("stable"), { ...env, TMB_STATE_DIR: undefined }, platform));
  return { stateDir: path.resolve(stateDir), programDir: path.dirname(path.resolve(installed)), stateRoot, platform };
}

/** The folder in a program's state folder that holds its code-graph, one folder per version. */
export function copiesDir(stateDir: string): string {
  return path.join(stateDir, CODE_GRAPH_DIR);
}

export function binaryName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "code-graph.exe" : "code-graph";
}

export function linkFile(site: Site): string {
  return path.join(site.programDir, site.platform === "win32" ? "code-graph.cmd" : "code-graph");
}

const CMD_MARK = "@rem Written by tmb, which replaces and removes this file.";

/**
 * The path is relative to the .cmd's own folder, so a user name cmd.exe cannot read in a file stays out of it.
 * That folder is read in a called label, as npm's cmd-shim does: outside one, `%~dp0` is the current folder
 * when the .cmd was found on the PATH by its name in quotes.
 */
function cmdText(site: Site, target: string): string {
  const relative = path.relative(site.programDir, target);
  const escaped = relative.replaceAll("%", "%%");
  return [
    CMD_MARK,
    "@goto start",
    ":find_folder",
    '@set "tmb_folder=%~dp0"',
    "@exit /b",
    ":start",
    "@setlocal",
    "@call :find_folder",
    `@"${path.isAbsolute(relative) ? "" : "%tmb_folder%"}${escaped}" %*`,
    "@exit /b %ERRORLEVEL%",
    "",
  ].join("\r\n");
}

/** The binary that tmb's .cmd with this text runs; null when tmb did not write it. */
function cmdTarget(site: Site, text: string): string | null {
  const command = text.startsWith(CMD_MARK) ? /^@"(?:%tmb_folder%)?(.+)" %\*\r?$/m.exec(text) : null;
  return command ? path.resolve(site.programDir, command[1]!.replaceAll("%%", "%")) : null;
}

/** `folder` with every symlink resolved, as far as it is on disk. */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    const parent = path.dirname(folder);
    return parent === folder ? folder : path.join(realFolder(parent), path.basename(folder));
  }
}

/** The names on the way from the folder `dir` to `file`, the symlinks of both folders resolved but not `file` itself; ".." first when `file` is elsewhere. */
export function partsBelow(dir: string, file: string): string[] {
  return path.relative(realFolder(dir), path.join(realFolder(path.dirname(file)), path.basename(file))).split(path.sep);
}

/** The version of the code-graph in the state folder `stateDir` that `target` is; null when it is none of those. */
function versionOfCopy(stateDir: string, target: string, platform: NodeJS.Platform): string | null {
  const [dir, version, binary, ...deeper] = partsBelow(stateDir, target);
  return dir === CODE_GRAPH_DIR && version && binary === binaryName(platform) && deeper.length === 0 ? version : null;
}

function isProgramName(name: string): boolean {
  return CHANNELS.some((channel) => programName(channel) === name) || (name !== LOCAL_PROGRAM && programOf(name, "0.0.0").channel === null);
}

/** The last version a path's folder or file names; null when none does. */
function versionIn(file: string): string | null {
  const found = file.split(/[\\/]/).map((part) => /(?:^|[-_@v])(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?)$/.exec(part)?.[1]);
  return found.findLast((version) => version !== undefined) ?? null;
}

function usersLink(file: string): Link {
  return { kind: "users", ...whereItLeads(file) };
}

/** The file a `code-graph` on the PATH leads to, and the version its path names; null when it names none. */
export function whereItLeads(file: string): { leadsTo: string; version: string | null } {
  let leadsTo = file;
  try {
    leadsTo = realpathSync(file);
  } catch {
    // A broken link of the user's is still the user's.
  }
  return { leadsTo, version: versionIn(leadsTo) };
}

/** What is at the link's place, and whose it is. */
export function readLink(site: Site): Link {
  const file = linkFile(site);
  if (site.platform === "win32") {
    // Windows runs an .exe before a .cmd of the same name, and tmb writes no .exe here.
    const exe = path.join(site.programDir, binaryName(site.platform));
    if (existsSync(exe)) return usersLink(exe);
  }
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { kind: "none" };
  let target: string | null = null;
  if (site.platform !== "win32") target = stat.isSymbolicLink() ? path.resolve(site.programDir, readlinkSync(file)) : null;
  else if (stat.isFile()) target = cmdTarget(site, readFileSync(file, "utf8"));
  if (target === null) return usersLink(file);

  const broken = !existsSync(target);
  const ownVersion = versionOfCopy(site.stateDir, target, site.platform);
  if (ownVersion !== null) return { kind: "tmb", program: null, own: true, version: ownVersion, broken };
  // A program's state folder may be a symlink, so each one there is asked; one that is gone is known by its path alone.
  for (const program of new Set([...namesIn(site.stateRoot), partsBelow(site.stateRoot, target)[0]!])) {
    const version = isProgramName(program) ? versionOfCopy(path.join(site.stateRoot, program), target, site.platform) : null;
    if (version !== null) return { kind: "tmb", program, own: false, version, broken };
  }
  if (site.platform === "win32") return { kind: "tmb", program: null, own: false, version: versionIn(target) ?? "", broken };
  return usersLink(file);
}

/** Makes the link lead to `target`, in one step: a new link renamed over what is there. */
export function writeLink(site: Site, target: string): void {
  const file = linkFile(site);
  const next = `${file}.${process.pid}.tmp`;
  discard(next);
  try {
    if (site.platform === "win32") writeFileSync(next, cmdText(site, target));
    else symlinkSync(target, next);
    renameSync(next, file);
  } catch (error) {
    discard(next);
    throw new Error(`could not write ${file} (${(error as Error).message}); make its folder writable, then try again`);
  }
}

/** Deletes what may be gone, or in use on Windows, where it stays until a later call. */
export function discard(file: string): void {
  try {
    rmSync(file, { recursive: true, force: true });
  } catch {
    // In use, or not deletable: what follows works without it.
  }
}

/** The newest code-graph another tmb program has on disk; null when none has one. */
export function newestOther(site: Site): { program: string; version: string; binary: string } | null {
  const own = realFolder(copiesDir(site.stateDir));
  const copies = namesIn(site.stateRoot)
    .filter((program) => isProgramName(program) && realFolder(copiesDir(path.join(site.stateRoot, program))) !== own)
    .flatMap((program) =>
      namesIn(copiesDir(path.join(site.stateRoot, program))).map((version) => ({ program, version, binary: path.join(copiesDir(path.join(site.stateRoot, program)), version, binaryName(site.platform)) })),
    )
    .filter((copy) => existsSync(copy.binary));
  return copies.sort((a, b) => compareVersions(b.version, a.version))[0] ?? null;
}

/** The names in `dir`; none when it cannot be read. */
export function namesIn(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
