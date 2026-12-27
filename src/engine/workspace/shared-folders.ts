// A task worktree is handed over ready: the folders the project shares, its dependency folders,
// are linked from the repo's main folder rather than installed again per task (trustmybot/tmb#286).
// A project in a subfolder of its repo has them in that same subfolder of the worktree.
// The links are kept out of git's view, so a worktree with them still reads as clean.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Git, readRepoPrefix, SYSTEM_GIT } from "../platform/index.ts";

/** The line in git's exclude file that hides one shared folder, file, folder or link alike, by its path from the repo's top. */
export function excludeLine(folder: string): string {
  return `/${folder.replace(/[\\*?[]/g, (char) => `\\${char}`)}`;
}

/** The lockfiles whose content decides whether the main folder's dependencies fit a worktree, in the project's folder. */
export const LOCKFILES = ["bun.lock", "bun.lockb", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "uv.lock", "poetry.lock", "Cargo.lock", "go.sum", "Gemfile.lock"] as const;

/** What `link` left undone: `missing` folders the main folder lacks, and `stale` folders it did not link because a lockfile differs. */
export type LinkOutcome = { missing: string[]; stale: StaleFolders | null };

/** The folders left unlinked, and the lockfiles that differ between the main folder and the worktree. */
export type StaleFolders = { folders: string[]; lockfiles: string[] };

/** The one actionable line for folders left unlinked because of a differing lockfile. */
export function staleFoldersLine(stale: StaleFolders): string {
  return `not linked: ${stale.folders.join(", ")}, because ${stale.lockfiles.join(", ")} differs between the main folder and this worktree; install the dependencies in the worktree with the project's own install command`;
}

export class SharedFolders {
  constructor(private readonly git: Git = SYSTEM_GIT) {}

  /**
   * Hides the shared folders of the project at `repoDir` from git status in every worktree of its repo: a link
   * named like a folder is not matched by an ignore rule that ends in a slash, so it would read as a
   * new file and keep the worktree from being clean. Adds a line to the repository's own exclude
   * file only for a folder it lacks. Returns whether it wrote.
   */
  hide(repoDir: string, folders: readonly string[]): boolean {
    if (folders.length === 0) return false;
    const common = this.git.run(repoDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!common.ok) return false;
    const file = path.join(common.stdout, "info", "exclude");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const present = new Set(text.split(/\r?\n/).map((line) => line.trim()));
    const prefix = this.prefixParts(repoDir);
    const missing = folders.map((folder) => excludeLine([...prefix, folder].join("/"))).filter((line) => !present.has(line));
    if (missing.length === 0) return false;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${missing.join("\n")}\n`);
    return true;
  }

  /**
   * Links each shared folder of the project's main folder `mainDir` into the project's folder of the
   * worktree whose top is `worktreeDir`, and hides the links from git status. A folder the main folder
   * lacks, or the worktree already has, is left alone. When a lockfile in the project's folder differs
   * between the two, by content or by existing on one side only, no folder is linked: the main
   * folder's dependencies were built for another lockfile.
   * Returns the folders the main folder lacks, and the folders left unlinked with the differing lockfiles.
   */
  link(mainDir: string, worktreeDir: string, folders: readonly string[]): LinkOutcome {
    this.hide(mainDir, folders);
    const missing: string[] = [];
    const prefix = this.prefixParts(mainDir);
    const projectDir = path.join(worktreeDir, ...prefix);
    const lockfiles = differingLockfiles(mainDir, projectDir);
    const stale: string[] = [];
    for (const folder of folders) {
      const source = path.join(mainDir, ...folder.split("/"));
      const target = path.join(projectDir, ...folder.split("/"));
      if (!existsSync(source)) {
        missing.push(folder);
        continue;
      }
      if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) continue;
      if (lockfiles.length > 0) {
        stale.push(folder);
        continue;
      }
      mkdirSync(path.dirname(target), { recursive: true });
      if (path.basename(source) === "node_modules") this.linkNodeModules(path.resolve(realpathSync(mainDir), ...prefix.map(() => "..")), worktreeDir, source, target);
      else symlinkDir(source, target);
    }
    return { missing, stale: stale.length === 0 ? null : { folders: stale, lockfiles } };
  }

  /** The line for the shared folders a worktree would not get because a lockfile differs, or null when none would be withheld. */
  staleLine(mainDir: string, worktreeDir: string, folders: readonly string[]): string | null {
    const projectDir = path.join(worktreeDir, ...this.prefixParts(mainDir));
    const lockfiles = differingLockfiles(mainDir, projectDir);
    const stale = folders.filter((folder) => existsSync(path.join(mainDir, ...folder.split("/"))) && lstatSync(path.join(projectDir, ...folder.split("/")), { throwIfNoEntry: false }) === undefined);
    return lockfiles.length === 0 || stale.length === 0 ? null : staleFoldersLine({ folders: stale, lockfiles });
  }

  /** The folders from the repo's top down to the project at `projectDir`; none at the top, or when git names no prefix. */
  private prefixParts(projectDir: string): string[] {
    const prefix = readRepoPrefix(projectDir, this.git);
    return prefix.ok ? prefix.stdout.split("/").filter((part) => part !== "") : [];
  }

  /**
   * Gives the worktree a real node_modules whose entries link to the main folder's, so a workspace
   * package imported by name resolves to the worktree's own copy and not the main folder's
   * (trustmybot/tmb#548). A workspace package is an entry that is a link resolving inside the main
   * checkout, whose real top is `mainTop`, outside any node_modules; scoped entries are read one level down.
   */
  private linkNodeModules(mainTop: string, worktreeDir: string, source: string, target: string): void {
    const linkEntry = (from: string, to: string): void => {
      const own = this.workspacePackageIn(mainTop, from);
      const inWorktree = own === undefined ? undefined : path.join(worktreeDir, own);
      symlinkDir(inWorktree !== undefined && existsSync(inWorktree) ? inWorktree : from, to);
    };
    mkdirSync(target);
    for (const entry of readdirSync(source)) {
      const from = path.join(source, entry);
      const to = path.join(target, entry);
      if (entry.startsWith("@") && lstatSync(from).isDirectory()) {
        mkdirSync(to);
        for (const inner of readdirSync(from)) linkEntry(path.join(from, inner), path.join(to, inner));
      } else linkEntry(from, to);
    }
  }

  /** The path relative to the repo's top that the link at `entry` resolves to when it is a workspace package, else undefined. */
  private workspacePackageIn(mainTop: string, entry: string): string | undefined {
    if (!lstatSync(entry).isSymbolicLink()) return undefined;
    let resolved: string;
    try {
      resolved = realpathSync(entry);
    } catch {
      return undefined;
    }
    const relative = path.relative(mainTop, resolved);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
    return relative.split(path.sep).includes("node_modules") ? undefined : relative;
  }
}

/** The lockfiles directly in both folders whose content differs, or that only one has. */
function differingLockfiles(mainDir: string, projectDir: string): string[] {
  const read = (dir: string, name: string): Buffer | null => {
    const file = path.join(dir, name);
    return existsSync(file) ? readFileSync(file) : null;
  };
  return LOCKFILES.filter((name) => {
    const main = read(mainDir, name);
    const worktree = read(projectDir, name);
    return main === null || worktree === null ? main !== worktree : !main.equals(worktree);
  });
}

function symlinkDir(source: string, target: string): void {
  symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
}
