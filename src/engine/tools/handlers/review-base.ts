// Whether a review of a feature branch holds at a tip once its base branch moved on
// (docs/flows/3_WORKFLOW.md, "When the base moved"). Every opening, verdict, waiver and brief asks here.
import { ghApi, type GithubGuardReader, gitFailure, issueRepoOf, mergeQueueOf, type MergeQueueRead, runGit } from "../../platform/index.ts";
import type { Feature, Store } from "../../record/index.ts";
import { issueRemoteOf, readSettings } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { hasOrigin, holdsPush, isAncestor } from "./fold.ts";
import { baseOf, changesBetween, commitSharedWith } from "./review-brief.ts";

/** The most shared files a refusal names. */
const NAMED_SHARED_FILES = 5;

/**
 * How a tip stands to its base branch, whose tip is `base`: it holds it; it lacks it and the review `holds` all
 * the same, against `heldBase`, the commit of the base that the tip holds; or the base must be merged in first.
 * `why` gives the reason, empty where there is no queue. `known` is false when GitHub could not say whether there is a queue.
 */
export type BaseStanding =
  | { base: string; lacks: false }
  | { base: string; lacks: true; holds: true; heldBase: string; why: string }
  | { base: string; lacks: true; holds: false; known: boolean; why: string };

/** The rule for one call of a tool, which asks GitHub at most once about a branch, and only when a tip lacks its base's. */
export class ReviewBaseRule {
  private readonly queues = new Map<string, MergeQueueRead>();

  constructor(
    private readonly store: Store,
    private readonly readGithub: GithubGuardReader = (dir, repo, endpoint) => ghApi(dir, repo, "GET", endpoint),
  ) {}

  /** How `tip` stands to its base. A base git cannot read refuses with why. */
  standingOf(dir: string, feature: Feature, tip: string): BaseStanding {
    const base = baseOf(this.store, dir, feature);
    if (isAncestor(dir, base, tip)) return { base, lacks: false };
    const name = feature.baseBranch;
    const queue = this.queueOn(dir, feature);
    if ("unknown" in queue) return { base, lacks: true, holds: false, known: false, why: `GitHub could not be asked whether ${name} has a merge queue, with which a review can hold although the base moved: ${queue.unknown}` };
    if (!queue.queue) return { base, lacks: true, holds: false, known: true, why: "" };
    const refused = (why: string): BaseStanding => ({ base, lacks: true, holds: false, known: true, why: `${name} has a merge queue, but the review does not hold without its new commits: ${why}` });
    const merged = runGit(dir, ["merge-tree", "--write-tree", "--no-messages", base, tip]);
    // git exits 1 on a conflict; any other failure is its own, as from a git before 2.38.
    if (!merged.ok) return refused(merged.status === 1 ? "the two merge with a conflict" : `git could not try to merge the two: ${gitFailure(merged)}`);
    const heldBase = commitSharedWith(dir, feature, base, tip, "the two cannot be compared");
    const [ofBase, ofBranch] = [base, tip].map((commit) => changesBetween(dir, heldBase, commit));
    if (ofBase == null || ofBranch == null) return refused(`git could not list the files each changed since ${heldBase}`);
    const branchFiles = new Set(ofBranch.map(({ file }) => file));
    const shared = ofBase.map(({ file }) => file).filter((file) => branchFiles.has(file)).sort();
    if (shared.length > 0) {
      const more = shared.length - NAMED_SHARED_FILES;
      return refused(`both changed ${shared.slice(0, NAMED_SHARED_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`);
    }
    return { base, lacks: true, holds: true, heldBase, why: `${name} has a merge queue on GitHub, which tests the two together before it merges them; they merge without a conflict, and no file changed on both since ${heldBase}, the commit of ${name} the branch holds and is reviewed against` };
  }

  /** The commit of the base branch a review of `tip` goes by; refuses when the base must be merged in first. `doing` names what was refused. */
  require(dir: string, feature: Feature, tip: string, doing: string): string {
    const standing = this.standingOf(dir, feature, tip);
    if (!standing.lacks) return standing.base;
    if (standing.holds) return standing.heldBase;
    const { name, baseBranch } = feature;
    throw new HandlerError(
      "refused",
      `the feature branch ${name} at ${tip} does not hold the tip of its base branch ${baseBranch} (${standing.base}), so ${doing}. Merge ${baseBranch} into ${name}${holdsPush(this.store, feature) ? ", and push it only once a pass or a waiver covers the new tip" : " and push it"}, then the branch is reviewed at its new tip${standing.why === "" ? "" : `. ${standing.why}`}`,
    );
  }

  /** That the base must be merged into the branch before the pull request, and why, or, with `moved` false, why git cannot say; null when a review of `tip` holds. */
  behind(dir: string, feature: Feature, tip: string): { moved: boolean; why: string } | null {
    try {
      const standing = this.standingOf(dir, feature, tip);
      if (!standing.lacks || standing.holds) return null;
      const { name, baseBranch } = feature;
      return { moved: true, why: `${tip} does not hold the tip of the base branch ${baseBranch} (${standing.base})${standing.known && standing.why !== "" ? `, and ${standing.why}` : ""}: fetch ${baseBranch}, merge it into ${name}, and open the pull request only once the new tip is reviewed` };
    } catch (error) {
      if (error instanceof HandlerError) return { moved: false, why: error.message };
      throw error;
    }
  }

  /** Whether GitHub has a merge queue on the feature's base branch, in the repository its pull request opens on. With no origin no pull request opens, so no queue tests the merge, whatever another remote has. */
  private queueOn(dir: string, feature: Feature): MergeQueueRead {
    if (!hasOrigin(dir)) return { queue: false };
    const key = `${dir}\0${feature.baseBranch}`;
    const known = this.queues.get(key);
    if (known !== undefined) return known;
    const repo = issueRepoOf(dir, issueRemoteOf(readSettings(this.store), feature.repo));
    const read = repo === null ? { unknown: "no remote names the GitHub repository its pull request opens on" } : mergeQueueOf(this.readGithub, dir, repo, feature.baseBranch);
    this.queues.set(key, read);
    return read;
  }
}
