// Reads a repo at one commit through git, never the working tree: the commit's id and time, every
// tracked path, and the text of the files asked for, in one `git cat-file --batch` call.
import { spawnSync } from "node:child_process";
import { HandlerError, withoutHandOverVariables, GIT_TIMEOUT_MS } from "../platform/index.ts";

/** Room for a large docs tree in one read; spawnSync's 1 MB default is too small for it. */
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;
/** The header `git cat-file --batch` writes before an object's content: its id, type and size. */
const OBJECT_HEADER = /^[0-9a-f]+ (blob|tree|commit|tag) (\d+)$/;

/** A commit as the scan reads it: its full id, its committer time, and every path tracked at it, sorted. */
export type CommitTree = { commit: string; committedAt: string; files: string[] };

// Git's repository-local environment, plus variables that affect repository discovery.
const REPO_ENV = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CEILING_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_DIR",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_GRAFT_FILE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_OBJECT_DIRECTORY",
  "GIT_PREFIX",
  "GIT_REFERENCE_BACKEND",
  "GIT_REPLACE_REF_BASE",
  "GIT_SHALLOW_FILE",
  "GIT_WORK_TREE",
]);

function git(dir: string, args: readonly string[], input?: string): Buffer | null {
  const env = withoutHandOverVariables(process.env);
  for (const name of Object.keys(env)) {
    if (REPO_ENV.has(process.platform === "win32" ? name.toUpperCase() : name)) delete env[name];
  }
  const result = spawnSync("git", args, { cwd: dir, input, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, env });
  return result.error || result.status !== 0 ? null : result.stdout;
}

/**
 * The named commit's id, time and tracked paths. When reading a configured base branch, prefer
 * origin's last fetched copy if it exists.
 */
export function readCommitTree(dir: string, named: string, options?: { preferOrigin: boolean }): CommitTree {
  const resolve = (ref: string) => git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  const origin = options?.preferOrigin && !named.startsWith("-") ? resolve(`refs/remotes/origin/${named}`) : null;
  const resolved = origin ?? (named.startsWith("-") ? null : resolve(named));
  if (resolved === null) throw new HandlerError("not_found", `no commit ${JSON.stringify(named)} in ${dir}: give a commit, branch or tag git knows`);
  const commit = resolved.toString("utf8").trim();
  const committedAt = git(dir, ["show", "-s", "--format=%cI", commit])?.toString("utf8").trim() ?? "";
  const listed = git(dir, ["ls-tree", "-r", "-z", "--name-only", commit]);
  if (listed === null || committedAt === "") throw new HandlerError("refused", `git could not read commit ${commit} in ${dir}`);
  const files = listed.toString("utf8").split("\0").filter((entry) => entry !== "").sort();
  return { commit, committedAt, files };
}

/** The git folders of the repo at `dir`: its own git dir and, for a worktree, the common one it shares; empty when git cannot say. */
export function gitFoldersOf(dir: string): string[] {
  const output = git(dir, ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]);
  if (output === null) return [];
  return [...new Set(output.toString("utf8").split("\n").filter((line) => line !== ""))];
}

/** Which of `paths` git ignores in the repo at `dir`, asked in one `git check-ignore` call; none when git cannot say. */
export function ignoredPaths(dir: string, paths: readonly string[]): Set<string> {
  const asked = paths.filter((file) => file !== "" && !file.includes("\n"));
  if (asked.length === 0) return new Set();
  // check-ignore exits 1 when it ignores none of them, which the helper reads as no answer: none ignored.
  const output = git(dir, ["check-ignore", "--no-index", "--stdin"], `${asked.join("\n")}\n`);
  return new Set(output === null ? [] : output.toString("utf8").split("\n").filter((line) => line !== ""));
}

/** The text of each of `paths` at `commit`; a path that is not a file there is left out. */
export function readFilesAt(dir: string, commit: string, paths: readonly string[]): Map<string, string> {
  const texts = new Map<string, string>();
  const wanted = paths.filter((file) => !file.includes("\n"));
  if (wanted.length === 0) return texts;
  const output = git(dir, ["cat-file", "--batch"], wanted.map((file) => `${commit}:${file}\n`).join(""));
  if (output === null) throw new HandlerError("refused", `git could not read the files at ${commit} in ${dir}`);
  let offset = 0;
  for (const file of wanted) {
    const headerEnd = output.indexOf(0x0a, offset);
    if (headerEnd < 0) break;
    const header = OBJECT_HEADER.exec(output.subarray(offset, headerEnd).toString("utf8"));
    offset = headerEnd + 1;
    if (header === null) continue; // "<name> missing", with no content after it; the name may hold spaces
    const size = Number(header[2]);
    if (header[1] === "blob") texts.set(file, output.subarray(offset, offset + size).toString("utf8"));
    offset += size + 1;
  }
  return texts;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/** A path as git's patch header writes it: C-quoted when it holds a quote, a backslash or a control character. */
function patchPath(written: string): string {
  if (!written.startsWith('"')) return written;
  try {
    return JSON.parse(written) as string;
  } catch {
    return written.slice(1, -1);
  }
}

/**
 * The lines the change `base`..`head` added or changed, by path at `head` and 1-based line there, from
 * git's patch with no context lines; a renamed file holds only the lines the change added or changed
 * in it, and a deleted one holds none.
 */
export function changedLines(dir: string, base: string, head: string): Map<string, Set<number>> {
  const args = ["-c", "core.quotePath=false", "diff", "--unified=0", "--find-renames", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base, head, "--"];
  const output = base.startsWith("-") || head.startsWith("-") ? null : git(dir, args);
  if (output === null) throw new HandlerError("refused", `git could not diff ${base}..${head} in ${dir}`);
  const changed = new Map<string, Set<number>>();
  let lines: Set<number> | null = null;
  // A file's header runs from its "diff --git" line to its "+++" line; after it, a "+++" line is an added "++" line.
  let inHeader = false;
  for (const line of output.toString("utf8").split("\n")) {
    if (line.startsWith("diff --git ")) {
      lines = null;
      inHeader = true;
    } else if (inHeader && line.startsWith("+++ ")) {
      inHeader = false;
      const written = line.slice(4);
      const file = written === "/dev/null" ? null : patchPath(written).replace(/^b\//, "");
      lines = file === null ? null : (changed.get(file) ?? changed.set(file, new Set()).get(file)!);
    } else if (lines !== null) {
      const hunk = HUNK.exec(line);
      if (hunk === null) continue;
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let at = start; at < start + count; at++) lines.add(at);
    }
  }
  return changed;
}
