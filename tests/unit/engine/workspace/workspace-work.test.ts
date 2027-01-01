// Work in a workspace (trustmybot/tmb#163): a feature or task is cut in the repo it names, from
// that repo's base branch; a close runs that repo's checks and folds and pushes there; the push
// gate judges each repo against its own base branch.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { featureList, featureStart, issueCreate, taskBrief, taskClose, taskDrop, taskStart } from "../../../../src/engine/tools/handlers/index.ts";
import { judgePush, openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import { sessionStartContext } from "../../../../src/engine/hooks/session-start.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";
import { a, b, HUMAN, makeRepo, PLANNER, refusal, scratch, setUpEachTest, withStore, WORKER, workspace, ZERO } from "../../../lib/workspace-fixtures.ts";
import { allDone } from "../../../lib/checklist.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { allowedGateCallsOf, gateDecisionsOf } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);
setUpEachTest();

describe("features and tasks in a workspace", () => {
  let store: Store;
  let issueId: string;
  const context = () => ({ projectDir: workspace });

  beforeEach(() => {
    const opened = openProjectStore(workspace, { create: false });
    if (!opened.ok) throw opened.error;
    store = opened.store;
    // In a workspace of several repos an issue names its repo (trustmybot/tmb#466).
    issueId = issueCreate(store, HUMAN, { title: "The goal", repo: "a" }, context()).id;
  });

  afterEach(() => {
    store.close();
  });

  test("feature_start refuses a call that names no repo, listing both, and cuts in the named repo from its base", () => {
    const refused = refusal(() => featureStart(store, PLANNER, { name: "feat/x" }, context()));
    expect(refused.message).toContain("this workspace has 2 repos (a, b); name the one this works in with repo");
    expect(refusal(() => featureStart(store, PLANNER, { name: "feat/x", repo: "zz" }, context())).code).toBe("not_found");
    expect(refusal(() => featureStart(store, PLANNER, { name: "feat/x", repo: "notes" }, context())).message).toContain("the folder notes is not a repo, so tmb does no work in it");

    git(a, "commit", "-q", "--allow-empty", "-m", "latest on dev");
    const started = featureStart(store, PLANNER, { name: "feat/x", repo: "a" }, context());
    // The branch is cut from origin's base; the commit only the local dev holds is left out and named.
    expect(started).toMatchObject({ name: "feat/x", repo: "a", baseBranch: "dev", baseCommit: git(a, "rev-parse", "origin/dev") });
    expect(started.warning).toContain("latest on dev");
    expect(git(a, "rev-parse", "feat/x")).toBe(git(a, "rev-parse", "origin/dev"));
    expect(git(b, "branch", "--list", "feat/x")).toBe("");
    // The record keeps the repo by its repos row; the tools still name it by its workspace name.
    expect(featureList(store, PLANNER, {})).toMatchObject([{ name: "feat/x", repo: "a" }]);
    // A feature name is unique in the whole record, whichever repo it is in.
    expect(refusal(() => featureStart(store, PLANNER, { name: "feat/x", repo: "b" }, context())).message).toContain("already holds a feature branch");
  });

  test("once a repo is exempt, a drop of its task only ends it in the record, and no session start cleans up there", () => {
    featureStart(store, PLANNER, { name: "feat/x", repo: "a" }, context());
    const started = taskStart(store, PLANNER, { issue_id: issueId, kind: "code", feature: "feat/x", intent: "Change a", files: ["src"], criteria: ["SC1"] }, context());
    writeSetting(store, HUMAN, "repos", { a: { exempt: true }, b: { base_branch: "main" }, notes: { git: false } });

    const dropped = taskDrop(store, PLANNER, { id: started.id, reason: "the repo is exempt now" }, context());
    expect(dropped).toMatchObject({ leftAlone: "the repo a is exempt, so tmb does no work in it", cleanupProblems: [], cleanedUp: [], keptBranch: null });
    expect(dropped.brief).toMatchObject({ state: "abandoned", branch: started.brief.branch, worktree: started.worktree });

    sessionStartContext(workspace, false);
    expect(existsSync(started.worktree)).toBe(true);
    expect(git(a, "branch", "--list", started.brief.branch!)).not.toBe("");
  });

  test("an agile task inherits its feature's repo, runs that repo's checks, folds and pushes there", async () => {
    featureStart(store, PLANNER, { name: "feat/x", repo: "a" }, context());
    const spec = { issue_id: issueId, kind: "code", feature: "feat/x", intent: "Change a", files: ["src"], criteria: ["SC1"] };
    expect(refusal(() => taskStart(store, PLANNER, { ...spec, repo: "b" }, context())).message).toContain("is in the repo a, not b");
    const started = taskStart(store, PLANNER, spec, context());
    expect(started.brief.repo).toBe("a");
    expect(taskBrief(store, PLANNER, { id: started.id }, context()).repo).toBe("a");
    expect(started.worktree.startsWith(path.join(workspace, ".tmb", "worktrees"))).toBe(true);
    expect(git(started.worktree, "rev-parse", "--path-format=absolute", "--git-common-dir")).toBe(path.join(a, ".git"));

    mkdirSync(path.join(started.worktree, "src"));
    writeFileSync(path.join(started.worktree, "src", "one.ts"), "one\n");
    git(started.worktree, "add", "src");
    git(started.worktree, "commit", "-q", "-m", "one");
    const head = git(started.worktree, "rev-parse", "HEAD");

    const closed = await taskClose(store, WORKER, allDone(store, started.id), context());
    expect(closed.checks.map((check) => [check.command, check.status])).toEqual([["touch checked-in-a", "passed"]]);
    expect(closed.fold).toMatchObject({ feature: "feat/x", to: head });
    expect(git(a, "rev-parse", "feat/x")).toBe(head);
    // The hook lets the backup push through here; tmb's own gate judges it in the integration tests.
    expect(closed.push).toMatchObject({ result: "pushed" });
    expect(git(a, "ls-remote", "origin", "refs/heads/feat/x")).toStartWith(head);
  });

  test("each feature branch is cut from its own repo's base on its own origin (#169)", () => {
    /** Someone else lands a file on `base` on the repo's origin; returns the commit. */
    const landOnOrigin = (repo: string, base: string, file: string): string => {
      const clone = path.join(scratch, `${repo}-clone-${file}`);
      git(scratch, "clone", "-q", "-b", base, path.join(scratch, `${repo}-origin.git`), clone);
      git(clone, "config", "user.name", "o");
      git(clone, "config", "user.email", "o@example.com");
      writeFileSync(path.join(clone, file), `${file}\n`);
      git(clone, "add", ".");
      git(clone, "commit", "-q", "-m", file);
      git(clone, "push", "-q", "origin", base);
      return git(clone, "rev-parse", "HEAD");
    };
    const aStart = landOnOrigin("a", "dev", "a1.ts");
    const bStart = landOnOrigin("b", "main", "b1.ts");
    expect(featureStart(store, PLANNER, { name: "feat/a", repo: "a" }, context()).baseCommit).toBe(aStart);
    expect(featureStart(store, PLANNER, { name: "feat/b", repo: "b" }, context()).baseCommit).toBe(bStart);

    expect(git(a, "branch", "--list", "feat/b")).toBe("");
  }, 30_000);

});

describe("the push gate in a workspace", () => {
  /** The ref line git passes the hook for a push of HEAD to `branch`, with the remote's sha. */
  function pushLine(dir: string, branch: string): string {
    const remote = git(dir, "ls-remote", "origin", `refs/heads/${branch}`).split(/\s/)[0] || ZERO;
    return `refs/heads/${branch} ${git(dir, "rev-parse", "HEAD")} refs/heads/${branch} ${remote}\n`;
  }

  function judge(dir: string, branch: string) {
    return judgePush(workspace, "origin", pushLine(dir, branch), dir);
  }

  beforeEach(() => {
    for (const [dir, base] of [[a, "dev"], [b, "main"]] as const) {
      mkdirSync(path.join(dir, "nested", "deeper"), { recursive: true });
      writeFileSync(path.join(dir, "nested", "deeper", "hotfix.txt"), "fix\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", `a hotfix straight on ${base}`);
    }
  });

  test("refuses an unreviewed push to each repo's own base, from the repo and from a nested folder", () => {
    for (const [dir, base] of [[a, "dev"], [b, "main"]] as const) {
      for (const from of [dir, path.join(dir, "nested", "deeper")]) {
        const decision = judge(from, base);
        expect(decision.decision).toBe("deny");
        expect(decision.reason).toContain(`onto the base branch ${base}`);
      }
    }
  });

  test("does not judge another repo's base branch as this one's", () => {
    // b's base is main, so a push of b's work to a branch named dev is not a push to a base branch.
    expect(judge(b, "dev").decision).toBe("allow");
    // a's base is dev, so main in a is any other branch.
    expect(judge(a, "main").decision).toBe("allow");
  });

  /** The gate's decisions in the log, and how many kinds of allowed push the record holds. */
  const heldBy = (store: Store) => ({ decisions: gateDecisionsOf(store).map(({ event, decision, reason }) => [JSON.parse(event).type, decision, reason]), allowed: allowedGateCallsOf(store).map(({ type }) => type) });
  const held = () => withStore(heldBy);

  test("a push that the rules allow leaves no gate decision, only the newest allowed call", () => {
    expect(judge(a, "main").decision).toBe("allow");
    expect(held()).toEqual({ decisions: [], allowed: ["before-push"] });
  });

  test("a push in a project with no base branch set is allowed, and a gate decision says why", () => {
    const alone = makeRepo("alone", "main");
    const opened = openCopiedProjectStore(alone);
    if (!opened.ok) throw opened.error;
    try {
      const { decision, reason } = judgePush(alone, "origin", pushLine(alone, "main"), alone);
      expect(decision).toBe("allow");
      expect(reason).toContain("no base branch is set");
      expect(heldBy(opened.store)).toEqual({ decisions: [["before-push", "allow", reason]], allowed: ["before-push"] });
    } finally {
      opened.store.close();
    }
  });

  test("a push from an unregistered or exempt repo is allowed, and the reason says why, in a gate decision too", () => {
    const stray = makeRepo("stray", "main");
    const decision = judge(stray, "main");
    expect(decision).toMatchObject({ decision: "allow" });
    expect(decision.reason).toContain("does not register, or registers as exempt");

    withStore((store) => writeSetting(store, HUMAN, "repos", { a: { base_branch: "dev" }, b: { exempt: true } }));
    expect(judge(b, "main").decision).toBe("allow");
    expect(held()).toEqual({ decisions: [["before-push", "allow", decision.reason], ["before-push", "allow", decision.reason]], allowed: ["before-push"] });
    expect(judge(a, "dev").decision).toBe("deny");
  });

  test("a push from a task worktree is judged by the repo it was cut from", () => {
    const worktree = path.join(scratch, "wt");
    git(a, "worktree", "add", "-q", "-b", "wt-branch", worktree, "dev");
    expect(judgePush(workspace, "origin", pushLine(worktree, "dev"), worktree).decision).toBe("deny");
  });
});
