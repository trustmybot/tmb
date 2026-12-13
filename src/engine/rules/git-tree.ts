// Reads a repo at one commit through git, never the working tree: the commit's id and time, every
// tracked path, and the text of the files asked for, in one `git cat-file --batch` call.
import { spawnSync } from "node:child_process";
import { HandlerError } from "../platform/index.ts";

const GIT_TIMEOUT_MS = 60_000;
/** Room for a large docs tree in one read; spawnSync's 1 MB default is too small for it. */
const MAX_OUTPUT_BYTES = 512 * 1024 * 1024;

/** A commit as the scan reads it: its full id, its committer time, and every path tracked at it, sorted. */
export type CommitTree = { commit: string; committedAt: string; files: string[] };

function git(dir: string, args: readonly string[], input?: string): Buffer | null {
  const result = spawnSync("git", args, { cwd: dir, input, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES });
  return result.error || result.status !== 0 ? null : result.stdout;
}

/** The commit `named` resolves to in `dir`, with its time and tracked paths; refused when git knows no such commit. */
export function readCommitTree(dir: string, named: string): CommitTree {
  const resolved = named.startsWith("-") ? null : git(dir, ["rev-parse", "--verify", "--quiet", `${named}^{commit}`]);
  if (resolved === null) throw new HandlerError("not_found", `no commit ${JSON.stringify(named)} in ${dir}: give a commit, branch or tag git knows`);
  const commit = resolved.toString("utf8").trim();
  const committedAt = git(dir, ["show", "-s", "--format=%cI", commit])?.toString("utf8").trim() ?? "";
  const listed = git(dir, ["ls-tree", "-r", "-z", "--name-only", commit]);
  if (listed === null || committedAt === "") throw new HandlerError("refused", `git could not read commit ${commit} in ${dir}`);
  const files = listed.toString("utf8").split("\0").filter((entry) => entry !== "").sort();
  return { commit, committedAt, files };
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
    const header = output.subarray(offset, headerEnd).toString("utf8").split(" ");
    offset = headerEnd + 1;
    if (header.length !== 3) continue; // "<name> missing"
    const size = Number(header[2]);
    if (header[1] === "blob") texts.set(file, output.subarray(offset, offset + size).toString("utf8"));
    offset += size + 1;
  }
  return texts;
}
