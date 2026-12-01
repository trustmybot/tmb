// The tree check at a verdict (trustmybot/tmb#303): the reviewer edits nothing, so a verdict is
// taken only when the folder under review is clean, ignored files aside, and its HEAD is the tip
// the verdict names. In agile mode the feature branch's tip must also be the last one tmb made,
// so a commit the reviewer put on the branch itself is caught even where no folder holds it.
import { gitFailure, runGit } from "../../platform/index.ts";
import type { Feature, Store } from "../../record/index.ts";
import { CLOSED } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { branchRef, checkoutOf } from "./fold.ts";

/** One entry of `git status`: whether it is untracked or staged, and its path. */
type DirtyFile = { untracked: boolean; staged: boolean; path: string };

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
      files.push({ untracked: true, staged: false, path: entry.slice(2) });
      continue;
    }
    const fields = FIELDS_BEFORE_PATH[entry[0]!];
    if (fields === undefined) continue;
    const parts = entry.split(" ");
    files.push({ untracked: false, staged: parts[1]![0] !== ".", path: parts.slice(fields).join(" ") });
    // A rename or copy is followed by the path it came from, which is not a file of its own.
    if (entry[0] === "2") index += 1;
  }
  return files;
}

function putBack({ untracked, staged, path }: DirtyFile): string {
  if (untracked) return `${path} (untracked): remove it`;
  if (staged) return `${path} (staged): unstage it with \`git reset -- ${path}\`, then put it back with \`git checkout -- ${path}\`, or remove it if it is new`;
  return `${path}: put it back with \`git checkout -- ${path}\``;
}

/**
 * Refuses a verdict when `folder` holds a change, untracked files included and ignored files left
 * out, or when its HEAD is not `tip`. A null `tip` checks the folder is clean only: the folder does
 * not hold the branch reviewed, so its HEAD says nothing about it. Throws before anything is recorded.
 */
export function requireUntouchedReview(folder: string, tip: string | null): void {
  const dirty = dirtyFiles(folder);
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
 * its commit) or a feature_update (the event that names the commit it moved to). Null when the record
 * holds neither, as for a branch only feature_start made.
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
      if (event.type === "updated" && event.data.state === CLOSED) consider(event.id, event.data.commit_sha);
    }
  }
  return (newest as { commit: string } | null)?.commit ?? null;
}

/** Refuses a verdict on a tip tmb did not make: a commit put on the feature branch after its last fold or feature_update. */
export function requireTipTmbMade(store: Store, feature: Feature, tip: string): void {
  const made = lastTipTmbMade(store, feature);
  if (made === null || made === tip) return;
  throw new HandlerError(
    "refused",
    `the feature branch ${feature.name} is at ${tip}, but the last tip tmb made is ${made}: a commit reached the branch outside a task's fold or feature_update, so the verdict was not recorded. The reviewer commits nothing; tell the planner, who settles the commit, then review the branch again`,
  );
}
