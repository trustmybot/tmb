// The third layer of the gate: git's own pre-push hook asks the engine about every push, an
// agent's or one the Human types. Review gates the merge, not the push: a push to the base branch
// is refused while it carries a commit no covered commit holds (a feature branch tip the reviewer
// passed or the Human waived, or a commit an old task's own review or waiver covers) and that is no
// squash of one, and the base branch is never deleted. A feature branch the record holds is never rewritten: a push that does not
// fast-forward it is refused, but for tmb's own lease push after a squash-merge reopen, and an open
// one is never deleted. Every other push, a feature branch's fast-forward or a task branch's backup
// among them, goes freely.
import type { Decision } from "./decide.ts";
import { type Git, githubRepoOf, SYSTEM_GIT } from "../platform/index.ts";
import { commitsWithUnsentMark, coveredCommits, lastTipTmbMade, replacedTip, type WaitingMarks } from "../tools/handlers/index.ts";
import { runningName, withoutCredentials } from "../platform/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { repoOf } from "../workspace/index.ts";
import { ABANDONED, type Actor, CLOSED, type Feature, MERGED, type Store, sessionOfActor } from "../record/index.ts";

/** One line git writes to the pre-push hook's stdin. */
export type PushRef = { localRef: string; localSha: string; remoteRef: string; remoteSha: string };

const ZERO_SHA = /^0+$/;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SHOWN_COMMITS = 10;
const BRANCH_REF = "refs/heads/";
/** A feature branch in one of these states has ended, so deleting its copy on the remote loses nothing tmb still needs. */
const ENDED: ReadonlySet<string> = new Set([MERGED, CLOSED, ABANDONED]);

/** git's stdin lines `<local-ref> <local-sha> <remote-ref> <remote-sha>`, or null when one is not that shape. */
export function parsePushRefs(stdin: string): PushRef[] | null {
  const refs: PushRef[] = [];
  for (const line of stdin.split("\n")) {
    if (line.trim() === "") continue;
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) return null;
    const [localRef, localSha, remoteRef, remoteSha] = fields as [string, string, string, string];
    if (!SHA.test(localSha) || !SHA.test(remoteSha)) return null;
    refs.push({ localRef, localSha, remoteRef, remoteSha });
  }
  return refs;
}

const short = (sha: string): string => sha.slice(0, 12);

/** How one repo's push is judged: its record, its name and folder, the remote and the base branch. */
class PushJudge {
  constructor(
    private readonly store: Store,
    private readonly repo: string | null,
    private readonly dir: string,
    private readonly remote: string,
    private readonly base: string,
    private readonly git: Git = SYSTEM_GIT,
  ) {}

  /** Why the push of `ref` is refused, or null when it may go: only a push to the base branch or to a recorded feature branch is judged. */
  judge(ref: PushRef): string | null {
    const { base, remote } = this;
    if (ref.remoteRef !== `${BRANCH_REF}${base}`) return this.judgeFeature(ref);
    if (ZERO_SHA.test(ref.localSha)) return `it deletes the base branch ${base} on ${remote}, and tmb never lets the base branch go`;
    const found = this.uncovered(ref);
    if (found.error !== null) return found.error;
    if (found.lines.length === 0) return null;
    const shown = found.lines.slice(0, SHOWN_COMMITS).map((line) => `  ${line}`);
    if (found.lines.length > SHOWN_COMMITS) shown.push(`  and ${found.lines.length - SHOWN_COMMITS} more`);
    return [
      `it brings ${found.lines.length} commit${found.lines.length === 1 ? "" : "s"} onto the base branch ${base} at ${short(ref.localSha)} that no feature branch tip the reviewer passed, or the user waived, holds:`,
      ...shown,
      `Work reaches the base branch through a feature branch: the reviewer passes it at its tip (or the user runs \`${runningName()} feature waive <name> --reason <text>\`), then its pull request can be opened.`,
    ].join("\n");
  }

  /**
   * Why a push to a feature branch this repo's record holds is refused, or null when it may go; a ref
   * naming no recorded feature branch is not judged. A delete is refused while the branch is open (open,
   * its pull request open, or approved); a merged, closed or dropped one's copy may go. An update that is
   * not a fast-forward is refused in every state, since a reopen carries the branch on, but for tmb's own
   * lease push after a squash-merge reopen (isLeasePush).
   */
  private judgeFeature(ref: PushRef): string | null {
    if (!ref.remoteRef.startsWith(BRANCH_REF)) return null;
    const feature = this.store.findFeature(ref.remoteRef.slice(BRANCH_REF.length));
    if (feature === null || feature.repo !== this.repo) return null;
    const { remote } = this;
    if (ZERO_SHA.test(ref.localSha)) {
      if (ENDED.has(feature.state)) return null;
      return `it deletes the feature branch ${feature.name} on ${remote}, which is still ${feature.state}, and tmb never lets an open feature branch go; finish it through its pull request, or drop it with feature_abandon, first`;
    }
    if (ZERO_SHA.test(ref.remoteSha) || this.isAncestor(ref.remoteSha, ref.localSha)) return null;
    if (isLeasePush(this.store, feature, ref.remoteSha, ref.localSha)) return null;
    return (
      `it force-pushes the feature branch ${feature.name} on ${remote}: ${short(ref.localSha)} does not hold ${short(ref.remoteSha)}, the tip ${remote} has, ` +
      `and tmb never rewrites a feature branch's history. Fetch ${feature.name} from ${remote}, merge it or put your commits on top of it, then push again without forcing.`
    );
  }

  private isAncestor(ancestor: string, descendant: string): boolean {
    return this.git.run(this.dir, ["merge-base", "--is-ancestor", ancestor, descendant]).ok;
  }

  /**
   * The commits a push to the base branch brings that no reviewed or waived commit holds: a
   * feature branch tip, or an old task's commit. Only what the remote says it holds, the sha git
   * read from it, counts as already there: a local ref, the remote-tracking one or the base a
   * feature was cut from, can hold commits that never reached the remote. Merge commits are left
   * out: they bring no change of their own.
   */
  private uncovered(ref: PushRef): { lines: string[]; error: string | null } {
    const covered = [...new Set(coveredCommits(this.store).map((commit) => this.commitOf(commit)))].filter((sha): sha is string => sha !== null);
    const remote = ZERO_SHA.test(ref.remoteSha) ? null : this.commitOf(ref.remoteSha);
    const known = new Set([...(remote === null ? [] : [remote]), ...covered]);
    const listed = this.git.run(this.dir, ["rev-list", "--no-merges", "--format=%H%x09%h %s", ref.localSha, "--not", ...known]);
    if (!listed.ok) return { lines: [], error: `git could not list the commits the push brings: ${listed.stderr || "no reason given"}` };
    const lines = listed.stdout
      .split("\n")
      .filter((line) => line !== "" && !line.startsWith("commit "))
      .map((line) => line.split("\t"))
      .filter(([sha]) => !this.isSquashOfCovered(sha!, covered))
      .map(([, ...shown]) => shown.join("\t"));
    return { lines, error: null };
  }

  /**
   * Whether `commit` is a squash of covered work: it changes something, and its tree is that of a
   * clean merge of a covered commit into its parent, so it holds nothing no review saw.
   */
  private isSquashOfCovered(commit: string, covered: readonly string[]): boolean {
    const parent = this.commitOf(`${commit}^`);
    if (parent === null) return false;
    const tree = this.treeOf(commit);
    if (tree === this.treeOf(parent)) return false;
    return covered.some((tip) => {
      // A conflict ends the merge non-zero; a git before 2.38 has no --write-tree, and passes nothing.
      const merged = this.git.run(this.dir, ["merge-tree", "--write-tree", parent, tip]);
      return merged.ok && merged.stdout.trim() === tree;
    });
  }

  private treeOf(commit: string): string {
    return this.git.run(this.dir, ["rev-parse", `${commit}^{tree}`]).stdout.trim();
  }

  private commitOf(rev: string): string | null {
    const resolved = this.git.run(this.dir, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
    return resolved.ok ? resolved.stdout : null;
  }
}

/**
 * Whether a push that replaces `feature` on the remote is tmb's own lease push after a reopen moved the
 * branch to the base tip (pushFeature): the remote still at the old round's tip that reopen moved away
 * from (replacedTip), and the new tip the one tmb last made on the branch (lastTipTmbMade). Decided from
 * the record alone, so no caller can claim it; the same shas pushed by hand are the same safe move.
 */
function isLeasePush(store: Store, feature: Feature, remoteSha: string, localSha: string): boolean {
  const replaced = replacedTip(store, feature.name);
  return replaced !== undefined && replaced === remoteSha && lastTipTmbMade(store, feature) === localSha;
}

function denied(remote: string, why: string): Decision {
  return { decision: "deny", reason: `tmb refused the push to ${remote}: ${why}` };
}

/**
 * Judges a push from git's pre-push hook: `remote` is the remote's name (or address) and `stdin`
 * the ref lines git passed. With no record it allows; a record it cannot read denies. With a
 * readable record the push is a call of the gate made by `pusher`, and a refusal a gate decision: the agent a push
 * tmb ran names in its environment, or the Human, since git cannot say who typed a push. It names
 * the pusher's session and the one open run of the pusher's role that session started, when there
 * is one; a push typed by hand names neither (trustmybot/tmb#406). `pushDir`
 * is the folder git runs the hook in; in a workspace its repo's base branch is the one judged, and
 * a repo the record does not register, or registers as exempt, is not judged at all, nor is one with no
 * base branch set: such a push is allowed, and a gate decision keeps the reason. An allowed push
 * of a tip whose review mark is not sent yet names it in `marks`, for the hook to have it sent.
 */
export function judgePush(projectDir: string, remote: string, stdin: string, pushDir: string = projectDir, pusher: Actor = { kind: "human" }): Decision & { marks?: WaitingMarks } {
  // git passes an address as it was typed, and what follows records and prints it.
  remote = withoutCredentials(remote);
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    if (opened.error.failure === "missing") {
      return { decision: "allow", reason: `${NO_RECORD} in ${projectDir}, so the push gate judged nothing; run \`${runningName()} init\` there, or \`${runningName()} remove\` to take the hook away` };
    }
    return denied(remote, `tmb cannot ${opened.error.failure === "unwritable" ? "open" : "read"} the project's record, so it allows nothing: ${opened.error.message}`);
  }
  const store = opened.store;
  try {
    const refs = parsePushRefs(stdin);
    const repo = repoOf(store, projectDir, pushDir);
    // Kept as not answered before the push is judged, so a hook that hangs or crashes leaves a trace (trustmybot/tmb#445).
    const asked = store.askGateDecision(pusher, JSON.stringify({ type: "before-push", raisedBy: "git", remote, ...(repo?.name ? { repo: repo.name } : {}), refs: refs ?? stdin }));
    let decision: Decision;
    try {
      decision = judgeRefs(store, remote, refs, repo);
    } catch (error) {
      decision = denied(remote, `tmb could not judge or record the push: ${error instanceof Error ? error.message : String(error)}`);
    }
    store.answerGateDecision(pusher, asked, decision.decision, decision.reason ?? "no rule denies it", runOfPusher(store, pusher), undefined, decision.decision === "allow" && decision.keepReason);
    const marks = decision.decision === "allow" ? waitingMarks(store, refs, repo, pushDir) : null;
    return marks === null ? decision : { ...decision, marks };
  } catch (error) {
    return denied(remote, `tmb could not judge or record the push: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    store.close();
  }
}

/** The pushed tips whose newest review mark is not sent; null when there is none or origin is not on GitHub. Never throws: a mark never costs a push. */
function waitingMarks(store: Store, refs: readonly PushRef[] | null, repo: ReturnType<typeof repoOf>, pushDir: string): WaitingMarks | null {
  if (refs === null || repo === null) return null;
  try {
    const commits = commitsWithUnsentMark(store, refs.map((ref) => ref.localSha));
    // Asked in the folder git runs the hook in, as the GIT_DIR a hook is given may be relative to it.
    return commits.length === 0 || githubRepoOf(pushDir) === null ? null : { dir: repo.dir, commits };
  } catch {
    return null;
  }
}

/** The run a push an agent ran is about: the one open run of its role that its session started; null when that is not known. */
function runOfPusher(store: Store, pusher: Actor): string | null {
  const session = sessionOfActor(pusher);
  return pusher.kind === "agent" && session !== null ? store.openSessionRun(pusher.role, session) : null;
}

/** The push gate's answer to the ref lines git passed, by the repo's base branch. */
function judgeRefs(store: Store, remote: string, refs: ReturnType<typeof parsePushRefs>, repo: ReturnType<typeof repoOf>): Decision {
  const base = repo?.baseBranch ?? null;
  if (refs === null) return denied(remote, "git passed the hook a line that is not `<local-ref> <local-sha> <remote-ref> <remote-sha>`");
  if (repo === null) return { decision: "allow", reason: "the push is from a repo this workspace does not register, or registers as exempt, so tmb has no policy for it", keepReason: true };
  if (base === null) return { decision: "allow", reason: "no base branch is set, so no push is judged", keepReason: true };
  const judge = new PushJudge(store, repo.name, repo.dir, remote, base);
  const why = refs.map((ref) => judge.judge(ref)).find((reason) => reason !== null);
  return why === undefined ? { decision: "allow", reason: `no ref of the push brings unreviewed commits onto ${base}` } : denied(remote, why);
}

/** How a push the gate could not judge, for want of a record, begins: the hook says it, never passes in silence. */
export const NO_RECORD = "tmb found no project record";
