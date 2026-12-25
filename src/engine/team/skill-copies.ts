// The copies of an installed skill on disk: the folders the project's hosts read it from, the hash its
// files are compared by, and placing copies so that a failed step leaves nothing behind. The record's
// rows are project-skills.ts's; nothing here reads or writes them.
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, rmSync, type Stats, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addExcludeLine, ExcludeError, excludeFileOf, excludeLineOf, removeExcludeLine } from "../platform/index.ts";
import { ValueError } from "../record/index.ts";

/** What the host knows of its project skills: where each one's skill file is, and which carry tmb's mark. */
export type ProjectSkillHost = {
  /** The skill file of the skill `name` in the project, in the folder the host reads project skills from. */
  skillFile(projectDir: string, name: string): string;
  /** True when the file carries tmb's mark, so it is one of tmb's own skills. */
  isTmbSkill(file: string): boolean;
};

/** One folder a skill goes in, with every host that reads it. */
export type SkillTarget = {
  /** The folder from the project, with `/` separators, as the record's `copies` name it. */
  relative: string;
  folder: string;
  /** The skill file in it. */
  file: string;
  hosts: ProjectSkillHost[];
};

/** One file of a skill's folder: its path in the folder, with `/` separators, and its size in bytes. */
export type SkillFileEntry = { path: string; size: number };

/** The distinct folders `hosts` read the skill `name` from, each once, in the order of `hosts`. */
export function skillTargets(hosts: readonly ProjectSkillHost[], projectDir: string, name: string): SkillTarget[] {
  const targets = new Map<string, SkillTarget>();
  for (const host of hosts) {
    const file = host.skillFile(projectDir, name);
    const folder = path.dirname(file);
    const relative = path.relative(projectDir, folder).split(path.sep).join("/");
    const target = targets.get(relative);
    if (target === undefined) targets.set(relative, { relative, folder, file, hosts: [host] });
    else target.hosts.push(host);
  }
  return [...targets.values()];
}

/** The folder a `copies` entry names. */
export function copyFolder(projectDir: string, relative: string): string {
  return path.join(projectDir, ...relative.split("/"));
}

function statOf(file: string): Stats | null {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

/** True when `file` is a symbolic link, whether or not what it points at exists. */
export const isLink = (file: string): boolean => statOf(file)?.isSymbolicLink() === true;

/** True when anything is at `file`, a link to nothing included. */
export const isThere = (file: string): boolean => statOf(file) !== null;

/** True when `file` is a file, or a link to one. */
export function isFile(file: string): boolean {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Each file of `folder`, sorted by path, leaving out git's own folder. Refuses a link in it, which could point outside it. */
export function filesOf(folder: string): SkillFileEntry[] {
  const files: SkillFileEntry[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === ".git") continue;
      const full = path.join(dir, entry);
      const shown = prefix === "" ? entry : `${prefix}/${entry}`;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) throw new ValueError(`${shown} is a link; a skill's folder holds files only, so nothing outside it is copied`);
      if (stat.isDirectory()) walk(full, shown);
      else if (stat.isFile()) files.push({ path: shown, size: stat.size });
    }
  };
  walk(folder, "");
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The sha256 over the files of `folder`, sorted by path: each file's path, a NUL, its bytes, and a NUL. */
export function filesHash(folder: string, files: readonly SkillFileEntry[] = filesOf(folder)): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file.path}\0`);
    hash.update(readFileSync(path.join(folder, ...file.path.split("/"))));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** Runs `read`, which reads files of the project; one that cannot be read is refused by its name. */
export function refuseUnreadable<T>(projectDir: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    const { code, path: file } = error as { code?: unknown; path?: unknown };
    if (error instanceof ValueError || typeof code !== "string" || typeof file !== "string") throw error;
    throw new ValueError(`${path.relative(projectDir, file)} cannot be read (${code}); make it readable, or move it away, then try again`);
  }
}

/** `filesHash` of what is at `folder`; null when that is no folder, holds a link or cannot be read, so it equals no approved hash. */
export function hashOnDisk(folder: string): string | null {
  try {
    return statSync(folder).isDirectory() ? filesHash(folder) : null;
  } catch {
    return null;
  }
}

/** A hash of parts, each framed by its length so that no two lists of parts share one. */
function framedHash() {
  const hash = createHash("sha256");
  const add = (...parts: (string | Buffer)[]) => {
    for (const part of parts) hash.update(`${Buffer.byteLength(part)}\0`).update(part);
  };
  return { add, digest: () => hash.digest("hex") };
}

/** Whether a file may be run, as git keeps it: the one part of its mode a skill's use depends on. */
const executableMark = ({ mode }: Stats) => ((mode & 0o111) === 0 ? "" : "executable");

/**
 * The files of `folder` that an install copies, as one hash that also tells where each file ends and
 * whether it is executable, which the recorded `filesHash` does not. For a yes, never for the record.
 */
export function exactFilesHash(folder: string): string {
  const { add, digest } = framedHash();
  for (const file of filesOf(folder)) {
    const full = path.join(folder, ...file.path.split("/"));
    add(file.path, executableMark(lstatSync(full)), readFileSync(full));
  }
  return digest();
}

/** The path `folder` resolves to through the links among its parents, itself not followed; parents that are not there yet count as plain folders. */
export function resolvedPlace(folder: string): string {
  const parent = path.dirname(folder);
  if (parent === folder) return folder;
  return path.join(resolvedFolder(parent), path.basename(folder));
}

function resolvedFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch {
    const place = resolvedPlace(folder);
    return isLink(folder) ? path.resolve(path.dirname(place), readlinkSync(folder)) : place;
  }
}

/**
 * Everything at `folder` as one hash, links, git's own folder and empty folders included, so that any change
 * shows, a file made executable too; null when nothing is there. Unlike `filesHash` it is for a folder to delete, never for one to copy.
 */
export function contentsHash(folder: string): string | null {
  if (!isThere(folder)) return null;
  const { add, digest } = framedHash();
  const walk = (full: string, shown: string) => {
    const stat = lstatSync(full);
    try {
      if (stat.isSymbolicLink()) add("link", shown, readlinkSync(full));
      // The folder itself may be a link: what it points at is what its hosts read.
      if (stat.isDirectory() || (shown === "" && isFolder(full))) {
        add("folder", shown);
        for (const entry of readdirSync(full).sort()) walk(path.join(full, entry), `${shown}/${entry}`);
      } else if (stat.isFile()) add("file", shown, executableMark(stat), readFileSync(full));
      else if (!stat.isSymbolicLink()) add("other", shown);
    } catch (error) {
      // What cannot be read is told apart by when it last changed.
      add("unreadable", shown, String(stat.ctimeMs), error instanceof Error ? error.name : "");
    }
  };
  walk(folder, "");
  return digest();
}

const isFolder = (file: string) => statSync(file, { throwIfNoEntry: false })?.isDirectory() === true;

/** Runs a step of the shared exclude code, refusing when the project is in no git repository or the folder is outside it. */
function inExcludeFile<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    if (error instanceof ExcludeError) throw new ValueError(`${error.message}, so a published skill cannot be kept out of git`);
    throw error;
  }
}

const excludeEntry = (projectDir: string, folder: string) => inExcludeFile(() => ({ file: excludeFileOf(projectDir), line: excludeLineOf(projectDir, { path: folder, folder: true }) }));

/** Takes a published skill's copy at `folder` out of `.git/info/exclude`. */
export function dropExcludeLine(projectDir: string, folder: string): void {
  const { file, line } = excludeEntry(projectDir, folder);
  removeExcludeLine(file, line);
}

/** Copies `files` of `from` into `to`; refuses when what landed there does not have the hash `hash`, or `from` no longer the hash `exact`. */
function copyFiles(from: string, to: string, files: readonly SkillFileEntry[], { hash, exact }: Pick<Placing, "hash" | "exact">): void {
  for (const file of files) {
    const target = path.join(to, ...file.path.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(from, ...file.path.split("/")), target);
  }
  const changed = (hash !== undefined && filesHash(to) !== hash) || (exact !== undefined && exactFilesHash(from) !== exact);
  if (changed) throw new ValueError(`the files in ${from} changed while they were copied, so nothing was changed; run the command again`);
}

/** Deletes `folder` and each parent folder from `topmost` down that was made for it and is empty again. */
function takeBack(folder: string, topmost: string): void {
  rmSync(folder, { recursive: true, force: true });
  for (let dir = path.dirname(folder); dir.length >= topmost.length; dir = path.dirname(dir)) {
    if (readdirSync(dir).length > 0) return;
    rmdirSync(dir);
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export type Placing = {
  projectDir: string;
  /** The folder that holds the approved files. */
  from: string;
  /** The hash its files must have; each copy made is checked against it. Left out, any files are copied. */
  hash?: string;
  /** The `exactFilesHash` of `from` that the user's yes covers; it must still hold once each copy is made. */
  exact?: string;
  /** Folders to make; one that is there by then is refused. */
  add: readonly string[];
  /** Unedited copies whose files make way for those of `from`. */
  replace?: readonly string[];
  /** Folders that hold the files already, or are held already, and are held from now on. */
  joined?: readonly string[];
  /** Whether each folder made or joined gets its line in `.git/info/exclude`, as a published skill's does. */
  keepOutOfGit: boolean;
};

/**
 * Copies the files of `from` into each folder, then runs `record`. When any step fails, `record`
 * included, every folder and exclude line made here is taken back and every replaced copy is put
 * back, before the error is thrown.
 */
export function placeCopies<T>({ projectDir, from, hash, exact, add, replace = [], joined = [], keepOutOfGit }: Placing, record: () => T): T {
  const undo: (() => void)[] = [];
  let backups: string | null = null;
  try {
    const files = filesOf(from);
    const excludes = new Map(keepOutOfGit ? [...add, ...joined].map((folder) => [folder, excludeEntry(projectDir, folder)]) : []);
    const made = new Set<string>();
    for (const folder of add) {
      // Two hosts' skill folders may be one through a link: the copy just made is then this one too.
      if (isThere(folder) && !made.has(realpathSync(folder))) throw new ValueError(`${path.relative(projectDir, folder)} appeared meanwhile; move it away, then try again`);
      if (!isThere(folder)) {
        const topmost = mkdirSync(folder, { recursive: true }) ?? folder;
        undo.push(() => takeBack(folder, topmost));
        made.add(realpathSync(folder));
        copyFiles(from, folder, files, { hash, exact });
      }
    }
    for (const { file, line } of excludes.values()) {
      if (addExcludeLine(file, line)) undo.push(() => void removeExcludeLine(file, line));
    }
    for (const [index, folder] of replace.entries()) {
      backups ??= mkdtempSync(path.join(tmpdir(), "tmb-skill-backup-"));
      const backup = path.join(backups, String(index));
      cpSync(folder, backup, { recursive: true });
      undo.push(() => {
        rmSync(folder, { recursive: true, force: true });
        cpSync(backup, folder, { recursive: true });
      });
      rmSync(folder, { recursive: true, force: true });
      copyFiles(from, folder, files, { hash, exact });
    }
    const recorded = record();
    if (backups !== null) rmSync(backups, { recursive: true, force: true });
    return recorded;
  } catch (error) {
    const stuck: string[] = [];
    for (const step of undo.reverse()) {
      try {
        step();
      } catch (undoError) {
        stuck.push(messageOf(undoError));
      }
    }
    if (backups !== null && stuck.length === 0) rmSync(backups, { recursive: true, force: true });
    const left = stuck.length === 0 ? "" : `; taking back what was copied failed too: ${stuck.join("; ")}${backups === null ? "" : `; the replaced copies are in ${backups}`}`;
    throw new ValueError(`${error instanceof ValueError ? "" : "copying the skill failed: "}${messageOf(error)}${left}`);
  }
}
