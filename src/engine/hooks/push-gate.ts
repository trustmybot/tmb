// The third layer of the gate: git's own pre-push hook asks the engine about every push, an
// agent's or one the Human types. Review gates the merge, not the push: a push to the base branch
// is refused while it carries a commit no covered commit holds (a feature branch tip the reviewer
// passed or the Human waived in agile mode, a task commit in truest mode), and the base branch is
// never deleted. Every other push, a feature or task branch's backup among them, goes freely.
import type { Decision } from "./decide.ts";
import { type Git, SYSTEM_GIT } from "../platform/index.ts";
import { coveredCommits } from "../tools/handlers/index.ts";
import { runningName } from "../platform/index.ts";
import { openProjectStore } from "../workspace/index.ts";
import { TRUEST } from "../tools/handlers/index.ts";
import { readSettings, repoOf, reviewModeOf } from "../workspace/index.ts";
import { type Actor, type Store, sessionOfActor } from "../record/index.ts";

/** One line git writes to the pre-push hook's stdin. */
export type PushRef = { localRef: string; localSha: string; remoteRef: string; remoteSha: string };

const ZERO_SHA = /^0+$/;
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SHOWN_COMMITS = 10;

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

/** How one repo's push is judged: its record, its folder, the remote and the base branch, and whether it follows truest mode. */
class PushJudge {
  constructor(
    private readonly store: Store,
    private readonly dir: string,
    private readonly remote: string,
    private readonly base: string,
    private readonly truest: boolean,
    private readonly git: Git = SYSTEM_GIT,
  ) {}

  /** Why the push of `ref` is refused, or null when it may go: only a push to the base branch is judged. */
  judge(ref: PushRef): string | null {
    const { base, remote } = this;
    if (ref.remoteRef !== `refs/heads/${base}`) return null;
    if (ZERO_SHA.test(ref.localSha)) return `it deletes the base branch ${base} on ${remote}, and tmb never lets the base branch go`;
    const found = this.uncovered(ref);
    if (found.error !== null) return found.error;
    if (found.lines.length === 0) return null;
    const shown = found.lines.slice(0, SHOWN_COMMITS).map((line) => `  ${line}`);
    if (found.lines.length > SHOWN_COMMITS) shown.push(`  and ${found.lines.length - SHOWN_COMMITS} more`);
    const holder = this.truest ? "task commit" : "feature branch tip";
    const how = this.truest
      ? `In truest mode work reaches the base branch through a task's own pull request: the reviewer passes the task at its commit (or the Human runs \`${runningName()} task waive <id> --reason <text>\`), then task_pr opens it.`
      : `In agile mode work reaches the base branch through a feature branch: the reviewer passes it at its tip (or the Human runs \`${runningName()} feature waive <name> --reason <text>\`), then its pull request opens with feature_pr.`;
    return [
      `it brings ${found.lines.length} commit${found.lines.length === 1 ? "" : "s"} onto the base branch ${base} at ${short(ref.localSha)} that no ${holder} the reviewer passed, or the Human waived, holds:`,
      ...shown,
      how,
    ].join("\n");
  }

  /**
   * The commits a push to the base branch brings that no reviewed or waived commit holds: a
   * feature branch tip, or a truest task's commit. Only what the remote says it holds, the sha git
   * read from it, counts as already there: a local ref, the remote-tracking one or the base a
   * feature was cut from, can hold commits that never reached the remote. Merge commits are left
   * out: they bring no change of their own.
   */
  private uncovered(ref: PushRef): { lines: string[]; error: string | null } {
    const known = [
      ZERO_SHA.test(ref.remoteSha) ? null : this.commitOf(ref.remoteSha),
      ...coveredCommits(this.store).map((commit) => this.commitOf(commit)),
    ].filter((sha): sha is string => sha !== null);
    const listed = this.git.run(this.dir, ["rev-list", "--no-merges", "--format=%h %s", ref.localSha, "--not", ...new Set(known)]);
    if (!listed.ok) return { lines: [], error: `git could not list the commits the push brings: ${listed.stderr || "no reason given"}` };
    return { lines: listed.stdout.split("\n").filter((line) => line !== "" && !line.startsWith("commit ")), error: null };
  }

  private commitOf(rev: string): string | null {
    const resolved = this.git.run(this.dir, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
    return resolved.ok ? resolved.stdout : null;
  }
}

function denied(remote: string, why: string): Decision {
  return { decision: "deny", reason: `tmb refused the push to ${remote}: ${why}` };
}

/**
 * Judges a push from git's pre-push hook: `remote` is the remote's name (or address) and `stdin`
 * the ref lines git passed. With no record it allows; a record it cannot read denies. With a
 * readable record the decision is recorded as a guard decision made by `pusher`: the agent a push
 * tmb ran names in its environment, or the Human, since git cannot say who typed a push. It names
 * the pusher's session and the one open run of the pusher's role that session started, when there
 * is one; a push typed by hand names neither (trustmybot/tmb#406). `pushDir`
 * is the folder git runs the hook in; in a workspace its repo's base branch is the one judged, and
 * a repo the record does not register, or registers as exempt, is not judged at all.
 */
export function judgePush(projectDir: string, remote: string, stdin: string, pushDir: string = projectDir, pusher: Actor = { kind: "human" }): Decision {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) {
    if (opened.error.failure === "missing") {
      return { decision: "allow", reason: `${NO_RECORD} in ${projectDir}, so the push gate judged nothing; run \`${runningName()} init\` there, or \`${runningName()} remove\` to take the hook away` };
    }
    return denied(remote, `tmb cannot read the project's record, so it allows nothing: ${opened.error.message}`);
  }
  const store = opened.store;
  try {
    const refs = parsePushRefs(stdin);
    const repo = repoOf(store, projectDir, pushDir);
    // Written `asked` before the push is judged, so a hook that hangs or crashes leaves a record (trustmybot/tmb#445).
    const asked = store.askGuardDecision(pusher, JSON.stringify({ type: "before-push", raisedBy: "git", remote, ...(repo?.name ? { repo: repo.name } : {}), refs: refs ?? stdin }));
    let decision: Decision;
    try {
      decision = judgeRefs(store, remote, refs, repo);
    } catch (error) {
      decision = denied(remote, `tmb could not judge or record the push: ${error instanceof Error ? error.message : String(error)}`);
    }
    store.answerGuardDecision(pusher, asked, decision.decision, decision.reason ?? "no rule denies it", runOfPusher(store, pusher));
    return decision;
  } catch (error) {
    return denied(remote, `tmb could not judge or record the push: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    store.close();
  }
}

/** The run a push an agent ran is about: the one open run of its role that its session started; null when that is not known. */
function runOfPusher(store: Store, pusher: Actor): string | null {
  const session = sessionOfActor(pusher);
  return pusher.kind === "agent" && session !== null ? store.openSessionRun(pusher.role, session) : null;
}

/** The push gate's answer to the ref lines git passed, by the repo's base branch and branching strategy. */
function judgeRefs(store: Store, remote: string, refs: ReturnType<typeof parsePushRefs>, repo: ReturnType<typeof repoOf>): Decision {
  const base = repo?.baseBranch ?? null;
  // Each repo's push asks for what its own branching strategy requires (trustmybot/tmb#216).
  const truest = repo !== null && reviewModeOf(readSettings(store), repo.name) === TRUEST;
  if (refs === null) return denied(remote, "git passed the hook a line that is not `<local-ref> <local-sha> <remote-ref> <remote-sha>`");
  if (repo === null) return { decision: "allow", reason: "the push is from a repo this workspace does not register, or registers as exempt, so tmb has no policy for it" };
  if (base === null) return { decision: "allow", reason: "no base branch is set, so no push is judged" };
  const judge = new PushJudge(store, repo.dir, remote, base, truest);
  const why = refs.map((ref) => judge.judge(ref)).find((reason) => reason !== null);
  return why === undefined ? { decision: "allow", reason: `no ref of the push brings unreviewed commits onto ${base}` } : denied(remote, why);
}

/** How a push the gate could not judge, for want of a record, begins: the hook says it, never passes in silence. */
export const NO_RECORD = "tmb found no project record";
