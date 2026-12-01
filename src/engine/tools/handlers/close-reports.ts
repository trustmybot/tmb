// Two of a close's reports, read from git alone: a changelog the commit left untouched, and the
// Markdown files that still name a path the commit deleted or renamed. Neither refuses a close.
import path from "node:path";
import { gitFailure, runGit } from "../../platform/index.ts";
import { isDocsFile } from "../../workspace/index.ts";
import { laneOf } from "../../graph/index.ts";
import type { Task } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { projectPrefix } from "./task-brief.ts";

/** The changelog a repo keeps, at its root; another name or place is not looked for. */
const CHANGELOG = "CHANGELOG.md";
/** How many doc-and-path pairs the stale-doc report lists; the rest are counted. */
export const STALE_DOCS_SHOWN = 20;
/** The Markdown files searched; files under node_modules never are. */
const MARKDOWN_PATHSPECS = ["*.md", "*.markdown", ":(exclude,glob)**/node_modules/**"];

/** A Markdown file at the task's commit that still names a path the commit deleted or renamed, both relative to the repo's top. */
export type StaleDoc = { doc: string; path: string };

function gitOut(worktree: string, args: readonly string[]): string {
  const result = runGit(worktree, args);
  if (!result.ok) throw new HandlerError("refused", `git could not read the worktree ${worktree}: ${gitFailure(result)}`);
  return result.stdout;
}

function nulSeparated(output: string): string[] {
  return output.split("\0").filter((entry) => entry !== "");
}

/** Every path the commit changed, relative to the repo's top, both sides of a rename included. */
function changedPaths(worktree: string, base: string, head: string): string[] {
  return nulSeparated(gitOut(worktree, ["diff", "--name-only", "--no-renames", "-z", base, head]));
}

/**
 * True when a code task's commit changes a file that is neither docs nor a test, in a repo with a
 * CHANGELOG.md at its root at that commit, and leaves that changelog untouched.
 */
export function changelogUntouched(task: Task, base: string, head: string, repoDir: string): boolean {
  if (task.kind !== "code") return false;
  const worktree = task.worktree!;
  if (!runGit(worktree, ["cat-file", "-e", `${head}:${CHANGELOG}`]).ok) return false;
  const touched = changedPaths(worktree, base, head);
  if (touched.includes(CHANGELOG)) return false;
  const prefix = projectPrefix(repoDir);
  // The test convention is the code graph's, on paths relative to the project as existingTestsChanged reads them.
  const isTest = (file: string) => laneOf(prefix === "" ? file : path.posix.relative(prefix, file)) === "test";
  return touched.some((file) => !isDocsFile(file) && !isTest(file));
}

/** The old side of each path the commit deleted or renamed. */
function deletedOrRenamed(worktree: string, base: string, head: string): string[] {
  // With -z, a record is "status\0path\0", and a rename or copy "status\0old\0new\0".
  const fields = nulSeparated(gitOut(worktree, ["diff", "--name-status", "-M", "-z", base, head]));
  const gone: string[] = [];
  for (let at = 0; at < fields.length; ) {
    const status = fields[at]!;
    const twoPaths = status.startsWith("R") || status.startsWith("C");
    if (status === "D" || status.startsWith("R")) gone.push(fields[at + 1]!);
    at += twoPaths ? 3 : 2;
  }
  return gone;
}

/** The Markdown files at `head` holding `text`, relative to the repo's top. */
function markdownNaming(worktree: string, head: string, text: string): string[] {
  const result = runGit(worktree, ["grep", "-F", "-l", "-z", "-e", text, head, "--", ...MARKDOWN_PATHSPECS]);
  // git grep exits 1 when nothing matches.
  if (!result.ok && result.status === 1) return [];
  if (!result.ok) throw new HandlerError("refused", `git could not search the worktree ${worktree}: ${gitFailure(result)}`);
  // Searching a commit names each file as "<commit>:<path>".
  return nulSeparated(result.stdout).map((hit) => hit.slice(head.length + 1));
}

/** Each Markdown file the commit did not change that still names a path the commit deleted or renamed. */
export function staleDocs(task: Task, base: string, head: string): StaleDoc[] {
  const worktree = task.worktree!;
  const gone = deletedOrRenamed(worktree, base, head);
  if (gone.length === 0) return [];
  const changed = new Set(changedPaths(worktree, base, head));
  return gone.flatMap((old) => markdownNaming(worktree, head, old).filter((doc) => !changed.has(doc)).map((doc) => ({ doc, path: old })));
}

/** The close's lines for the two reports above; none when there is nothing to say. */
export function closeReportNotes(changelog: boolean, stale: readonly StaleDoc[]): string[] {
  const notes: string[] = [];
  if (changelog) notes.push(`The commit changed code but not ${CHANGELOG} at the repo's root, so the changelog was not updated.`);
  if (stale.length > 0) {
    const shown = stale.slice(0, STALE_DOCS_SHOWN).map((pair) => `${pair.doc} names ${pair.path}`);
    const more = stale.length > STALE_DOCS_SHOWN ? `, and ${stale.length - STALE_DOCS_SHOWN} more` : "";
    notes.push(`Markdown files the commit did not change still name a path it deleted or renamed: ${shown.join("; ")}${more}.`);
  }
  return notes;
}
