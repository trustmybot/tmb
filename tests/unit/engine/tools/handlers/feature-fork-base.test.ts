// On a fork (issue_remote names the upstream) a branch's base is the upstream's base branch, the
// one its pull request opens on, never the fork's own.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { checkDryRun, featureStart, featureUpdate, FeatureReviewService, featureWaive, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import { taskDrift } from "../../../../../src/engine/session/task-drift.ts";
import { commitFile, context, FEATURE, HUMAN, issueId, PLANNER, project, refusal, asyncRefusal, scratch, startTask, store, tip, useFeatureProject } from "./feature-branch-fixtures.ts";
import { git } from "../../../../lib/git.ts";

setDefaultTimeout(30_000);
useFeatureProject();

const ADDRESS = { origin: "https://github.com/me/shop.git", upstream: "https://github.com/octo/shop.git" };
const bare = (name: keyof typeof ADDRESS) => path.join(scratch, `${name}.git`);

/** origin is the fork and upstream the target, read as GitHub repositories while git reaches bare folders. */
function fork(): void {
  for (const name of ["origin", "upstream"] as const) {
    mkdirSync(bare(name));
    git(bare(name), "init", "-q", "--bare", "-b", "main");
    git(project, "config", `url.${bare(name)}.insteadOf`, ADDRESS[name]);
    git(project, "remote", "add", name, ADDRESS[name]);
    git(project, "push", "-q", name, "main");
  }
  writeSetting(store, HUMAN, "issue_remote", "upstream");
}

/** Commits on `remote`'s main from a clone of it, so this project only sees it by fetching. */
function advance(remote: keyof typeof ADDRESS, file: string): string {
  const clone = path.join(scratch, `clone-${remote}-${file}`);
  git(scratch, "clone", "-q", bare(remote), clone);
  git(clone, "config", "user.name", "t");
  git(clone, "config", "user.email", "t@example.com");
  const commit = commitFile(clone, file);
  git(clone, "push", "-q", "origin", "main");
  return commit;
}

const start = () => featureStart(store, HUMAN, { name: FEATURE }, context());
const isAncestor = (of: string, commit: string) => git(project, "merge-base", of, commit) === of;

describe("on a fork behind its upstream", () => {
  test("a branch is cut at the upstream's base, without what only the fork's base holds", () => {
    fork();
    const upstream = advance("upstream", "up.txt");
    const own = advance("origin", "fork.txt");
    start();
    expect(tip()).toBe(upstream);
    expect(git(project, "log", "--format=%H", tip())).not.toContain(own);
  });

  test("an owner/name issue_remote is read through the remote that names it", () => {
    fork();
    writeSetting(store, HUMAN, "issue_remote", "octo/shop");
    const upstream = advance("upstream", "up.txt");
    start();
    expect(tip()).toBe(upstream);
  });

  test("once the upstream moves, the branch no longer holds its base until it is updated", async () => {
    fork();
    start();
    const upstream = advance("upstream", "up.txt");
    git(project, "fetch", "-q", "upstream");
    const service = new FeatureReviewService(store, PLANNER, context(), { open: () => ({ ok: false, why: "unused" }), existing: () => null });
    const error = await asyncRefusal(() => service.pr({ feature: FEATURE, title: "x" }));
    expect(error.message).toContain(`does not hold the tip of its base branch main (${upstream})`);
    expect(featureUpdate(store, PLANNER, { feature: FEATURE }, context()).base).toBe(upstream);
    expect(isAncestor(upstream, tip())).toBe(true);
    // A tip that only merges the upstream's base is one a waiver takes.
    expect(await featureWaive(store, HUMAN, { feature: FEATURE, reason: "r" }, context())).toMatchObject({ commit: tip() });
  });

  test("with no network the last fetched ref of the upstream serves", () => {
    fork();
    const upstream = advance("upstream", "up.txt");
    git(project, "fetch", "-q", "upstream");
    git(project, "config", "--unset", `url.${bare("upstream")}.insteadOf`);
    git(project, "config", `url.${path.join(scratch, "gone")}.insteadOf`, ADDRESS.upstream);
    start();
    expect(tip()).toBe(upstream);
  });

  test("a truest task is cut, and a dry run of the checks runs, at the upstream's base", async () => {
    writeSetting(store, HUMAN, "branching_strategy", "github-flow");
    fork();
    const upstream = advance("upstream", "up.txt");
    advance("origin", "fork.txt");
    const task = taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: "i", files: ["a.txt"], criteria: ["c"] }, context());
    expect(git(task.worktree, "rev-parse", "HEAD")).toBe(upstream);
    expect(taskDrift(store, project).flatMap((each) => each.changes).filter((change) => change.what.includes("base"))).toEqual([]);
    expect((await checkDryRun(store, PLANNER, {}, context())).tip.commit).toBe(upstream);
  });

  test("a feature task is cut from the feature branch, which holds the upstream's base", () => {
    fork();
    const upstream = advance("upstream", "up.txt");
    start();
    expect(git(startTask(["a.txt"]).worktree, "rev-parse", "HEAD")).toBe(upstream);
  });
});

describe("an upstream the clone cannot read is refused, never replaced by the fork's base", () => {
  test("no git remote of that name", () => {
    fork();
    git(project, "remote", "remove", "upstream");
    expect(refusal(start).message).toContain("there is no git remote named upstream");
  });

  test("no git remote names the owner/name", () => {
    fork();
    writeSetting(store, HUMAN, "issue_remote", "other/shop");
    expect(refusal(start).message).toContain("no git remote names github.com/other/shop");
  });

  test("no fetched base", () => {
    fork();
    git(project, "update-ref", "-d", "refs/remotes/upstream/main");
    git(project, "config", "--unset", `url.${bare("upstream")}.insteadOf`);
    git(project, "config", `url.${path.join(scratch, "gone")}.insteadOf`, ADDRESS.upstream);
    expect(refusal(start).message).toContain("no fetched upstream/main");
  });
});

test("an issue_remote that names origin's own repository is no fork", () => {
  fork();
  const own = advance("origin", "fork.txt");
  advance("upstream", "up.txt");
  writeSetting(store, HUMAN, "issue_remote", "me/shop");
  start();
  expect(tip()).toBe(own);
});
