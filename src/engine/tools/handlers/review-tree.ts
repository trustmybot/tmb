// The tree check at a verdict (trustmybot/tmb#303): the reviewer edits nothing, so a verdict is
// taken only when the folder under review is clean, ignored files and tmb's own files aside, and its
// HEAD is the tip the verdict names. In agile mode the feature branch's tip must also be the last one tmb made,
// or one that only merges the base branch into it, so a commit the reviewer put on the branch itself is caught even where no folder holds it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { gitFailure, PROJECT_DIR_NAME, runGit } from "../../platform/index.ts";
import type { Feature, Store } from "../../record/index.ts";
import { DONE } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { knownBase } from "./feature-branches.ts";
import { issueRemoteOf, readSettings } from "../../workspace/index.ts";
import { branchRef, checkoutOf, isAncestor } from "./fold.ts";

/** One entry of `git status`: whether it is untracked, staged, or new to the index, and its path. */
type DirtyFile = { untracked: boolean; staged: boolean; added: boolean; path: string };

// Fields before the path in each kind of `git status --porcelain=v2` entry: changed, renamed or copied, unmerged.
const FIELDS_BEFORE_PATH: Record<string, number> = { "1": 8, "2": 9, u: 10 };

function dirtyFiles(folder: string): DirtyFile[] {
  // Untracked files count, each one by name; ignored files are left out, as git status leaves them by default.
  // Version 2 starts every entry with its kind, never a space, so the output reads the same however it is trimmed.
  const status = runGit(folder, ["status", "--porcelain=v2", "-z", "--untracked-files=all"]);
  if (!status.ok) throw new HandlerError("refused", `git could not read the folder under review at ${folder}: ${gitFailure(status)}; the verdict was not recorded`);
  const entries = status.stdout.split("\0").filter((entry) => entry !== "");
  const files: DirtyFile[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (entry.startsWith("? ")) {
      files.push({ untracked: true, staged: false, added: false, path: entry.slice(2) });
      continue;
    }
    const fields = FIELDS_BEFORE_PATH[entry[0]!];
    if (fields === undefined) continue;
    const parts = entry.split(" ");
    files.push({ untracked: false, staged: parts[1]![0] !== ".", added: parts[1]![0] === "A", path: parts.slice(fields).join(" ") });
    // A rename or copy is followed by the path it came from, which is not a file of its own.
    if (entry[0] === "2") index += 1;
  }
  return files;
}

// The .gitignore an older tmb appended its lines to, from the root of the folder under review. tmb
// writes none now (it uses .git/info/exclude); this serves a project whose lines are not committed yet.
const GITIGNORE = ".gitignore";
// What git diff writes after a line that ends the file without a newline.
const NO_NEWLINE_AT_END = "\\ No newline at end of file";

/** The lines an older tmb appended to .gitignore: its own folder, and each of the host's files it kept out of git. */
function tmbIgnoreLines(ownFiles: ReadonlySet<string>): Set<string> {
  return new Set([`${PROJECT_DIR_NAME}/`, ...ownFiles]);
}

/**
 * Whether a diff of .gitignore only adds tmb's lines (or blank ones). The one line it may take away
 * is a last line without a newline that it adds back unchanged, as an older tmb's append did.
 */
function diffAddsOnlyTmbLines(diff: string, tmbLines: ReadonlySet<string>): boolean {
  const lines = diff.split("\n");
  const added: string[] = [];
  let reAddable: string | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("-")) {
      if (reAddable !== null || lines[index + 1] !== NO_NEWLINE_AT_END) return false;
      reAddable = line.slice(1);
    } else if (line.startsWith("+")) added.push(line.slice(1));
  }
  if (reAddable !== null) {
    const at = added.indexOf(reAddable);
    if (at === -1) return false;
    added.splice(at, 1);
  }
  return added.every((line) => line.trim() === "" || tmbLines.has(line.trim()));
}

/** Whether .gitignore differs from HEAD, in the folder and in the index, only by the lines an older tmb appended. */
function gitignoreIsTmbs(folder: string, file: DirtyFile, ownFiles: ReadonlySet<string>): boolean {
  const tmbLines = tmbIgnoreLines(ownFiles);
  if (file.untracked) {
    let text: string;
    try {
      text = readFileSync(path.join(folder, GITIGNORE), "utf8");
    } catch {
      return false;
    }
    return text.split("\n").every((line) => line.trim() === "" || tmbLines.has(line.trim()));
  }
  const diffs = [["diff", "--no-color", "--no-ext-diff", "-U0", "HEAD", "--", GITIGNORE]];
  if (file.staged) diffs.push(["diff", "--no-color", "--no-ext-diff", "-U0", "--cached", "HEAD", "--", GITIGNORE]);
  return diffs.every((args) => {
    const diff = runGit(folder, args);
    return diff.ok && diffAddsOnlyTmbLines(diff.stdout, tmbLines);
  });
}

/** Whether a dirty file is tmb's own: under tmb's folder, one of the host's files tmb wrote, or a .gitignore that only gained an older tmb's lines. */
function isTmbs(folder: string, file: DirtyFile, ownFiles: ReadonlySet<string>): boolean {
  if (file.path === PROJECT_DIR_NAME || file.path.startsWith(`${PROJECT_DIR_NAME}/`)) return true;
  if (ownFiles.has(file.path)) return true;
  return file.path === GITIGNORE && gitignoreIsTmbs(folder, file, ownFiles);
}

// A refusal never tells the reviewer to delete a file: an untracked one may be the Human's, or tmb's record.
function putBack({ untracked, staged, added, path }: DirtyFile): string {
  const keepAside = "commit it, move it out of the folder, or add it to .gitignore";
  if (untracked) return `${path} (untracked): ${keepAside}`;
  if (added) return `${path} (staged): unstage it with \`git reset -- ${path}\`, then, as it is new, ${keepAside}`;
  if (staged) return `${path} (staged): unstage it with \`git reset -- ${path}\`, then put it back with \`git checkout -- ${path}\``;
  return `${path}: put it back with \`git checkout -- ${path}\``;
}

/**
 * Refuses a verdict when `folder` holds a change, untracked files included and ignored files left
 * out, or when its HEAD is not `tip`. A null `tip` checks the folder is clean only: the folder does
 * not hold the branch reviewed, so its HEAD says nothing about it. tmb's own files never count:
 * its folder, `ownFiles` (the host's files tmb's wiring wrote, from the folder's root, as the host's
 * adapter names them) and a .gitignore that only gained an older tmb's lines. Throws before anything is recorded.
 */
export function requireUntouchedReview(folder: string, tip: string | null, ownFiles: readonly string[] = []): void {
  const own = new Set(ownFiles.map((file) => file.split(path.sep).join("/")));
  const dirty = dirtyFiles(folder).filter((file) => !isTmbs(folder, file, own));
  if (dirty.length > 0) {
    throw new HandlerError(
      "refused",
      `the folder under review at ${folder} has changes, and the reviewer edits nothing, so the verdict was not recorded:\n${dirty.map(putBack).join("\n")}\nThen record the verdict again.`,
    );
  }
  if (tip === null) return;
  const head = runGit(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (!head.ok || head.stdout !== tip) {
    throw new HandlerError(
      "refused",
      `the folder under review at ${folder} has its HEAD at ${head.ok ? head.stdout : "no commit"}, not at the tip the verdict names (${tip}), so the verdict was not recorded; the reviewer commits and checks out nothing: put the folder back at ${tip}, then record the verdict again`,
    );
  }
}

/**
 * The folder under review for a feature branch: the checkout that holds the branch, whose HEAD must be
 * the tip, or else the repo's own folder, where the reviewer runs, which must be clean but holds another branch.
 */
export function featureReviewFolder(dir: string, feature: Feature, tip: string): { folder: string; tip: string | null } {
  const holder = checkoutOf(dir, branchRef(feature.name));
  return holder === null ? { folder: dir, tip: null } : { folder: holder, tip };
}

/**
 * The newest tip tmb moved the feature branch to: a task's fold (the close that recorded it closed at
 * its commit), or a feature_update or a feature_start reopen (the event that names the commit it moved
 * to as `to`). Null when the record holds none, as for a branch only feature_start made.
 */
export function lastTipTmbMade(store: Store, feature: Feature): string | null {
  let newest: { eventId: string; commit: string } | null = null;
  const consider = (eventId: string, commit: unknown) => {
    if (typeof commit === "string" && (newest === null || eventId > newest.eventId)) newest = { eventId, commit };
  };
  for (const event of store.history(feature.id)) {
    if (event.type === "updated") consider(event.id, event.data.to);
  }
  for (const task of store.listFeatureTasks(feature.id)) {
    for (const event of store.history(task.id)) {
      if (event.type === "updated" && event.data.state === DONE) consider(event.id, event.data.commit_sha);
    }
  }
  return (newest as { commit: string } | null)?.commit ?? null;
}

/** What a refusal of a tip tmb did not make says was not done, and what to do instead. */
export type TipRefusal = { notDone: string; remedy: string };

/** The verdict's refusal: the reviewer commits nothing, so the planner settles the commit. */
export const VERDICT_NOT_RECORDED: TipRefusal = {
  notDone: "the verdict was not recorded",
  remedy: "The reviewer commits nothing; tell the planner, who settles the commit, then review the branch again",
};

/**
 * Whether `tip` is reached from `from` by merges of the base branch alone: every commit on its
 * first-parent line past `from` is a merge whose other parents `base` holds. Who ran the merge does
 * not matter; what a merge changed itself is in the review range for the reviewer to judge.
 */
function onlyMergesBase(dir: string, from: string, tip: string, base: string): boolean {
  const listed = runGit(dir, ["rev-list", "--first-parent", "--parents", `${from}..${tip}`]);
  if (!listed.ok || listed.stdout === "") return false;
  const line = listed.stdout.split("\n").map((each) => each.split(" "));
  return line.at(-1)![1] === from && line.every(([, , ...others]) => others.length > 0 && others.every((other) => isAncestor(dir, other, base)));
}

/**
 * Refuses a tip tmb does not take: the last tip it made (the commit the branch was cut at, before
 * any fold or update), or one reached from it by merges of the base branch alone.
 * The review, the Human's waiver and the pull request each take only such a tip.
 */
export function requireTipTmbMade(store: Store, dir: string, feature: Feature, tip: string, refusal: TipRefusal = VERDICT_NOT_RECORDED): void {
  const made = lastTipTmbMade(store, feature);
  const from = made ?? feature.baseCommit;
  if (from === tip) return;
  if (onlyMergesBase(dir, from, tip, knownBase(dir, issueRemoteOf(readSettings(store), feature.repo), feature.baseBranch, `the feature branch ${feature.name}`))) return;
  const what = made === null ? `tmb made no tip on it yet and it was cut at ${feature.baseCommit}` : `the last tip tmb made is ${made}`;
  throw new HandlerError(
    "refused",
    `the feature branch ${feature.name} is at ${tip}, but ${what}: a commit reached the branch that is neither a task's fold nor a merge of the base branch ${feature.baseBranch}, so ${refusal.notDone}. ${refusal.remedy}`,
  );
}
