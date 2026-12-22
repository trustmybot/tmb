// A task's close pushes the feature branch to origin as a backup. Runs against real git repositories in a temporary folder.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import path from "node:path";
import { writeSetting } from "../../../../../src/engine/index.ts";
import {
  createArguments,
  FeatureReviewService,
  listArguments,
  listedPullRequest,
  type PullRequestTarget,
  featurePr,
  featureStart,
  featureWaive,
  type PullRequests,
  type TaskCloseResult,
  taskClose,
  taskDrop,
} from "../../../../../src/engine/tools/handlers/index.ts";
import { git } from "../../../../lib/git.ts";
import {
  HUMAN,
  PLANNER,
  WORKER,
  FEATURE,
  scratch,
  project,
  store,
  useFeatureProject,
  context,
  asyncRefusal,
  refusal,
  startTask,
  commitFile,
  tip,
} from "./feature-branch-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useFeatureProject();

describe("pushing the feature branch as a backup", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  function addOrigin(): string {
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    return origin;
  }

  async function closeOne(file: string): Promise<{ closed: TaskCloseResult; id: string; head: string }> {
    const started = startTask([path.dirname(file)]);
    const head = commitFile(started.worktree, file);
    return { closed: await taskClose(store, WORKER, { id: started.id }, context()), id: started.id, head };
  }

  test("pushes the folded feature branch to origin, never forced, and records it", async () => {
    const origin = addOrigin();
    const { closed, id, head } = await closeOne("src/a/one.ts");
    expect(closed.push).toEqual({ result: "pushed", detail: `pushed ${FEATURE} to origin` });
    expect(git(origin, "rev-parse", `refs/heads/${FEATURE}`)).toBe(head);
    expect(store.getTask(id)).toMatchObject({ pushResult: "pushed", pushDetail: `pushed ${FEATURE} to origin` });
    expect(closed.brief.push).toEqual(closed.push);
  });

  test("with no origin, the push is skipped and recorded so", async () => {
    const { closed, id } = await closeOne("src/a/one.ts");
    expect(closed.push).toEqual({ result: "skipped", detail: "the repository has no remote named origin" });
    expect(store.getTask(id)).toMatchObject({ state: "done", pushResult: "skipped" });
  });

  test("a rejected push is recorded as failed with git's message, and the task still closes", async () => {
    const origin = addOrigin();
    // origin holds an unrelated commit on the branch, so a push that is not forced is rejected.
    const unrelated = git(project, "commit-tree", "-m", "someone else's", `${tip()}^{tree}`);
    git(project, "push", "-q", "origin", `${unrelated}:refs/heads/${FEATURE}`);

    const { closed, id, head } = await closeOne("src/a/one.ts");
    expect(closed.push!.result).toBe("failed");
    expect(closed.push!.detail).toContain("rejected");
    expect(store.getTask(id)).toMatchObject({ state: "done", commitSha: head, pushResult: "failed", pushDetail: closed.push!.detail });
    expect(tip()).toBe(head);
    expect(git(origin, "rev-parse", `refs/heads/${FEATURE}`)).toBe(unrelated);
  });
});

describe("feature_pr while a task on the branch is open", () => {
  const NEEDER = "feat/needs-it";

  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  function addOrigin(): string {
    const origin = path.join(scratch, "origin.git");
    git(scratch, "init", "-q", "--bare", origin);
    git(project, "remote", "add", "origin", origin);
    return origin;
  }

  /** A fake GitHub that opens every pull request and keeps the arguments it was given. */
  function fakePullRequests(): PullRequests & { calls: (readonly string[])[] } {
    const calls: (readonly string[])[] = [];
    return { calls, open: (_dir, args) => (calls.push(args), { ok: true, url: "https://github.com/o/r/pull/1" }), existing: () => null };
  }

  const waive = () => featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());
  const featureEvents = () => store.history(store.findFeature(FEATURE)!.id);

  test("is refused naming each task not done, before any push or record write; done and abandoned tasks do not count", async () => {
    const origin = addOrigin();
    const closed = startTask(["src/a"]);
    commitFile(closed.worktree, "src/a/one.ts");
    await taskClose(store, WORKER, { id: closed.id }, context());
    const abandoned = startTask(["src/b"]);
    taskDrop(store, PLANNER, { id: abandoned.id, reason: "not needed" }, context());
    const open = startTask(["src/c"]);
    // A commit only on the feature branch, covered, so a push the refusal should not make would show on origin. It is
    // recorded as a waiver straight in the record: feature_waive refuses a tip tmb did not make, and this test is about the open task.
    git(project, "update-ref", `refs/heads/${FEATURE}`, git(project, "commit-tree", `${tip()}^{tree}`, "-p", tip(), "-m", "unpushed"));
    store.recordWaiver(HUMAN, { featureId: store.findFeature(FEATURE)!.id, commitSha: tip(), reason: "the Human waived it", detail: { feature: FEATURE } });
    const onOrigin = git(origin, "rev-parse", `refs/heads/${FEATURE}`);
    expect(onOrigin).not.toBe(tip());
    const events = featureEvents().length;
    const pullRequests = fakePullRequests();

    const error = await asyncRefusal(() => new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal" }));
    expect(error.code).toBe("refused");
    expect(error.message).toBe(
      `1 task(s) on ${FEATURE} are not done yet (${open.id}); a pull request opens when the topic is done. If another branch needs this code now, pass needed_by with its name`,
    );
    expect(git(origin, "rev-parse", `refs/heads/${FEATURE}`)).toBe(onOrigin);
    expect(pullRequests.calls).toEqual([]);
    expect(featureEvents().length).toBe(events);
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "open", prUrl: null });
  });

  test("with needed_by it passes that check, so only the review gate stands", async () => {
    startTask(["src/c"]);
    const error = await asyncRefusal(() => featurePr(store, PLANNER, { feature: FEATURE, title: "The goal", needed_by: NEEDER }, context()));
    expect(error.message).toContain(`the pull request of ${FEATURE} opens only after the reviewer passes the branch`);
    expect(error.message).not.toContain("still open");
  });

  test("with needed_by the early pull request opens, its body and the record naming the branch that needs it", async () => {
    addOrigin();
    startTask(["src/c"]);
    await waive();
    const pullRequests = fakePullRequests();
    const result = await new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal", needed_by: ` ${NEEDER} ` });
    expect(result.url).toBe("https://github.com/o/r/pull/1");
    expect(result).not.toHaveProperty("lacks");
    const args = pullRequests.calls[0]!;
    expect(args[args.indexOf("--body") + 1]).toContain(`Opened before the topic is done: ${NEEDER} needs this code now.`);
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "pr_open" });
    expect(featureEvents().at(-1)!.data).toMatchObject({ state: "pr_open", needed_by: NEEDER });
  });

  test("the body names the preset's merge style after the caller's body and the needed_by line, before tmb's review line", async () => {
    addOrigin();
    startTask(["src/c"]);
    await waive();
    const pullRequests = fakePullRequests();
    await new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal", body: "What it does.", needed_by: NEEDER });
    const args = pullRequests.calls[0]!;
    const parts = args[args.indexOf("--body") + 1]!.split("\n\n");
    expect(parts.slice(0, 3)).toEqual(["What it does.", `Opened before the topic is done: ${NEEDER} needs this code now.`, "Merge with: squash (Feature branch)."]);
    expect(parts).toHaveLength(4);
  });

  test("with no remote, needed_by makes the branch ready and stays in the record", async () => {
    startTask(["src/c"]);
    await waive();
    expect((await featurePr(store, PLANNER, { feature: FEATURE, title: "The goal", needed_by: NEEDER }, context())).url).toBeNull();
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "approved" });
    expect(featureEvents().at(-1)!.data).toMatchObject({ state: "approved", needed_by: NEEDER });
  });

  test("with `required` set, feature_pr names what the pull request it just opened lacks, and opens it anyway", async () => {
    addOrigin();
    startTask(["src/c"]);
    await waive();
    writeSetting(store, HUMAN, "required", { assignees: true, labels: ["area"], type: true, fields: true, projects: true, milestone: true, relationships: true, development: true });
    const result = await new FeatureReviewService(store, PLANNER, context(), fakePullRequests()).pr({ feature: FEATURE, title: "The goal", needed_by: NEEDER });
    expect(result).toMatchObject({ url: "https://github.com/o/r/pull/1", lacks: ["assignee", "area label", "milestone"] });
  });

  test("with every task done, the pull request opens without needed_by", async () => {
    const closed = startTask(["src/a"]);
    commitFile(closed.worktree, "src/a/one.ts");
    await taskClose(store, WORKER, { id: closed.id }, context());
    await waive();
    expect((await featurePr(store, PLANNER, { feature: FEATURE, title: "The goal" }, context())).url).toBeNull();
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "approved" });
    expect(featureEvents().at(-1)!.data).not.toHaveProperty("needed_by");
  });

  test("a bare record id in the title or body is refused, naming it and how to name it instead, before any push or record write", async () => {
    const origin = addOrigin();
    startTask(["src/c"]);
    await waive();
    const events = featureEvents().length;
    const pullRequests = fakePullRequests();
    const id = "01M9XVA5B5T2183QBHN0BNTTPJ";
    for (const given of [{ title: `Fixes ${id}` }, { title: "The goal", body: `Review ${id.toLowerCase()} passed.` }]) {
      const error = await asyncRefusal(() => new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, needed_by: NEEDER, ...given }));
      expect(error.code).toBe("refused");
      expect(error.message).toContain(id);
      expect(error.message).toContain("name it by its title, with its GitHub link once it is on GitHub, or its dashboard link marked local only");
    }
    expect(git(origin, "for-each-ref", "refs/heads")).toBe("");
    expect(pullRequests.calls).toEqual([]);
    expect(featureEvents().length).toBe(events);
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "open", prUrl: null });
  });

  test("an id inside a dashboard link is not bare: the pull request opens", async () => {
    addOrigin();
    startTask(["src/c"]);
    await waive();
    const pullRequests = fakePullRequests();
    const body = "Local only: http://localhost:7477/#/issues/01M9XVA5B5T2183QBHN0BNTTPJ";
    expect((await new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal", body, needed_by: NEEDER })).url).toBe("https://github.com/o/r/pull/1");
  });
});

/**
 * A fork (trustmybot/tmb#411): origin is the Human's copy on GitHub, rewritten to a local bare repository
 * so the push needs no network, and the remote `upstream` is the repository issues come from.
 */
function useFork(): { origin: string } {
  const origin = path.join(scratch, "origin.git");
  git(scratch, "init", "-q", "--bare", origin);
  git(project, "remote", "add", "origin", "https://github.com/me/r.git");
  git(project, "config", `url.${origin}.insteadOf`, "https://github.com/me/r.git");
  git(project, "remote", "add", "upstream", "https://github.com/Up/R.git");
  // The upstream's base as the clone last fetched it.
  git(project, "update-ref", "refs/remotes/upstream/main", "main");
  return { origin };
}

/** A fake GitHub that keeps each call's arguments and target; `opens` false makes the create fail, as when one is open already. */
function targetedPullRequests(url: string, opens = true) {
  const opened: { args: readonly string[]; target: PullRequestTarget }[] = [];
  const listed: { branch: string; target: PullRequestTarget }[] = [];
  const pullRequests: PullRequests = {
    open: (_dir, args, target) => (opened.push({ args, target }), opens ? { ok: true, url } : { ok: false, why: "a pull request already exists" }),
    existing: (_dir, branch, target) => (listed.push({ branch, target }), url),
  };
  return { pullRequests, opened, listed };
}

const ORIGIN = { host: "github.com", owner: "me", name: "r" };
const UP = { host: "github.com", owner: "Up", name: "R" };

describe("feature_pr on a fork (trustmybot/tmb#411)", () => {
  beforeEach(() => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
  });

  const openIt = async (pullRequests: PullRequests) => {
    startTask(["src/c"]);
    await featureWaive(store, HUMAN, { feature: FEATURE, reason: "the Human waived it" }, context());
    return new FeatureReviewService(store, PLANNER, context(), pullRequests).pr({ feature: FEATURE, title: "The goal", needed_by: "feat/other" });
  };
  const pullRequestRows = () => {
    const db = new Database(path.join(project, ".tmb", "trajectory.db"), { readonly: true });
    try {
      return db.query("SELECT url, remote, head_remote FROM pull_requests").all();
    } finally {
      db.close();
    }
  };

  test("with issue_remote naming another repository, it opens there with the head on origin's owner, and records both sides", async () => {
    const { origin } = useFork();
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    const upstream = store.mirror.remoteOf({ kind: "tmb", source: "syncer" }, "github.com/up/r");
    const fake = targetedPullRequests("https://github.com/Up/R/pull/5");

    expect((await openIt(fake.pullRequests)).url).toBe("https://github.com/Up/R/pull/5");
    const [call] = fake.opened;
    expect(call!.target).toEqual({ repo: UP, headOwner: "me" });
    expect(call!.args.slice(0, 4)).toEqual(["--base", "main", "--head", `me:${FEATURE}`]);
    expect(createArguments(call!.args, call!.target.repo!).slice(0, 4)).toEqual(["pr", "create", "--repo", "Up/R"]);
    // The push still goes to origin.
    expect(git(origin, "rev-parse", `refs/heads/${FEATURE}`)).toBe(tip());
    expect(pullRequestRows()).toEqual([{ url: "https://github.com/Up/R/pull/5", remote: upstream, head_remote: "github.com/me/r" }]);
  });

  test("on a fork, a pull request already open is found on the upstream, by origin's owner", async () => {
    useFork();
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    const fake = targetedPullRequests("https://github.com/Up/R/pull/6", false);
    expect((await openIt(fake.pullRequests)).url).toBe("https://github.com/Up/R/pull/6");
    expect(fake.listed).toEqual([{ branch: FEATURE, target: { repo: UP, headOwner: "me" } }]);
    expect(store.findFeature(FEATURE)).toMatchObject({ state: "pr_open", prUrl: "https://github.com/Up/R/pull/6" });
  });

  test("with issue_remote unset, or naming origin's own repository in another case, it opens and finds the pull request on origin", async () => {
    useFork();
    for (const issueRemote of [null, "ME/r"]) {
      if (issueRemote !== null) writeSetting(store, HUMAN, "issue_remote", issueRemote);
      const fake = targetedPullRequests("https://github.com/me/r/pull/1", false);
      store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "open" });
      await openIt(fake.pullRequests);
      expect(fake.opened[0]!.target).toEqual({ repo: ORIGIN });
      expect(fake.opened[0]!.args.slice(0, 4)).toEqual(["--base", "main", "--head", FEATURE]);
      expect(fake.listed).toEqual([{ branch: FEATURE, target: { repo: ORIGIN } }]);
    }
  });
});

describe("gh's arguments for a pull request's target", () => {
  test("names the destination explicitly, including the host for GitHub Enterprise", () => {
    expect(createArguments(["--head", "me:b"], UP)).toEqual(["pr", "create", "--repo", "Up/R", "--head", "me:b"]);
    expect(listArguments("b", ORIGIN, "main")).toEqual(["pr", "list", "--repo", "me/r", "--base", "main", "--head", "b", "--state", "open", "--json", "url,baseRefName,headRefName,headRepository"]);
    expect(listArguments("b", { ...UP, host: "ghe.example.com" }, "main")).toContain("ghe.example.com/Up/R");
  });

  test.each([ORIGIN, UP])("only adopts a PR for the named repository, base and full head identity ($owner)", (repo) => {
    const url = `https://github.com/${repo.owner}/${repo.name}/pull/`;
    const identity = { baseRefName: "main", headRefName: "b", headRepository: { nameWithOwner: "ME/R" } };
    const mismatches = [
      { ...identity, url: url + "1", baseRefName: "release" },
      { ...identity, url: url + "2", headRefName: "other" },
      { ...identity, url: url + "3", headRepository: { nameWithOwner: "me/other" } },
      { ...identity, url: url + "4", headRepository: { nameWithOwner: "other/r" } },
      { ...identity, url: url + "5", headRepository: null },
      { ...identity, url: "https://github.com/other/r/pull/6" },
    ];
    const find = (body: string) => listedPullRequest(body, repo, "main", ORIGIN, "b");
    expect(find(JSON.stringify(mismatches))).toBeNull();
    expect(find(JSON.stringify([...mismatches, { ...identity, url: url + "7" }]))).toBe(url + "7");
    expect(find("[]")).toBeNull();
    expect(find("not json")).toBeNull();
  });
});
