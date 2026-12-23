// Workflow simulation: a feature branch after its pull request (trustmybot/tmb#131,
// trustmybot/tmb#152, trustmybot/tmb#168). While the pull request is open the branch takes fix
// tasks, and only the reviewed new tip is pushed to it. A pull request closed without a merge
// leaves the branch closed: it takes a new pull request, or a rework task that reopens it. A
// merged branch is final. Pull requests are opened and ended by any tool, and tmb's syncer brings
// them into the record, so the test writes them there as the syncer does. A fake `gh` on PATH keeps
// the review marks off the network.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { openProjectStore, type PullRequestEnd, type Store, settleFeatureByPullRequest } from "../../src/engine/index.ts";
import { syncerActor } from "../../src/syncer/index.ts";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";
import { pointGithubOrigin } from "../lib/github-stand-in.ts";
import { fakeGh } from "../lib/fake-gh.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { scratch, env, git, tmb, human, tmbJson, setUpProject, commitFile, connect, cleanup, tool } = tmbProcesses("tmb-workflow-after-pr-");
afterAll(cleanup);

const { bin: fakeBin } = fakeGh(scratch);
env.PATH = `${fakeBin}${path.delimiter}${env.PATH}`;

function record<T>(project: string, name: string, use: (store: Store, id: string) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    const feature = opened.store.listFeatures().find((one) => one.name === name);
    if (feature === undefined) throw new Error(`no feature ${name} in the record`);
    return use(opened.store, feature.id);
  } finally {
    opened.store.close();
  }
}

/** Records that a pull request of the feature `name` opened at `url`, as tmb's syncer does once it reads it from GitHub. */
function pullRequestOpened(project: string, name: string, url: string, head: string): void {
  record(project, name, (store, id) => store.updateFeature(syncerActor(null), id, { state: "pr_open", prUrl: url, prHeadCommit: head }));
}

/** Records that the pull request at `url` of the feature `name` ended, as tmb's syncer does once it reads the end from GitHub. */
function pullRequestEnded(project: string, name: string, url: string, end: PullRequestEnd): void {
  record(project, name, (store, id) => settleFeatureByPullRequest(store, syncerActor(null), id, url, end));
}

const PR_1 = "https://github.com/example/project/pull/1";
const PR_2 = "https://github.com/example/project/pull/2";
const PR_3 = "https://github.com/example/project/pull/3";

describe("a feature branch after its pull request", () => {
  test("closed takes a new pull request or a rework task; merged is final", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    pointGithubOrigin(project, git);
    const issue = tool(project, "issue_create", { title: "Greet the user" });
    const client = await connect(project, "claude-code");
    const brief = () => callJson(client, "feature_brief", { feature: "feat/greet" });
    const list = async () => (await callJson(client, "feature_list", {})).find((f: { name: string }) => f.name === "feat/greet");
    try {
      await callJson(client, "feature_start", { name: "feat/greet" });
      const first = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add greet", files: ["src"], criteria: ["SC1: it greets"] });
      const tip = commitFile(first.worktree, "src/greet.ts", "export const greet = () => 'hi';\n", "add greet");
      await callJson(client, "task_close", { id: first.id, role: "worker" });
      human(["feature", "waive", "feat/greet", "--reason", "The Human read it"], project);

      // 1. The first pull request opens, then closes without a merge.
      pullRequestOpened(project, "feat/greet", PR_1, tip);
      pullRequestEnded(project, "feat/greet", PR_1, "closed");
      expect(await list()).toMatchObject({ state: "closed" });

      // 2. A new pull request opens on the closed branch; its tip is still covered by the waiver.
      pullRequestOpened(project, "feat/greet", PR_2, tip);
      expect(await brief()).toMatchObject({ tip, covered: true });
      expect(await brief()).toMatchObject({ state: "pr_open", prUrl: PR_2 });

      // 3. Closed again: a rework task reopens the branch, as the planner.
      pullRequestEnded(project, "feat/greet", PR_2, "closed");
      expect(await list()).toMatchObject({ state: "closed" });
      const rework = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", feature: "feat/greet", intent: "Rework", files: ["src"], criteria: ["SC1: it greets by name"] });
      expect(await brief()).toMatchObject({ state: "open" });
      const reworked = commitFile(rework.worktree, "src/greet.ts", "export const greet = (name) => 'hi ' + name;\n", "greet by name");
      await callJson(client, "task_close", { id: rework.id, role: "worker" });
      expect(await brief()).toMatchObject({ tip: reworked, covered: false });
      human(["feature", "waive", "feat/greet", "--reason", "The Human read the rework"], project);

      // 4. Its new pull request is linked.
      pullRequestOpened(project, "feat/greet", PR_3, reworked);
      expect(await brief()).toMatchObject({ state: "pr_open", prUrl: PR_3 });

      // 5. Merged is final: no task. The merge closed the issue, so the refused task names another.
      pullRequestEnded(project, "feat/greet", PR_3, "merged");
      expect(await list()).toMatchObject({ state: "merged" });
      const other = await callJson(client, "issue_create", { title: "Greet in French" });
      expect(await callRefused(client, "task_start", { issue_id: other.id, kind: "code", feature: "feat/greet", intent: "More", files: ["src"], criteria: ["SC1: x"] })).toContain(
        "is merged",
      );
    } finally {
      await client.close();
    }
  }, 60_000);

  test("a branch whose pull request is open takes a fix task; the reviewed new tip updates the same pull request", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    pointGithubOrigin(project, git);
    const issue = tool(project, "issue_create", { title: "Wave" });
    const client = await connect(project, "claude-code");
    const brief = () => callJson(client, "feature_brief", { feature: "feat/wave" });
    const onOrigin = () => git(project, "ls-remote", "origin", "refs/heads/feat/wave").split(/\s/)[0];
    try {
      await callJson(client, "feature_start", { name: "feat/wave" });
      const first = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add wave", files: ["src"], criteria: ["SC1: it waves"] });
      const opened = commitFile(first.worktree, "src/wave.ts", "export const wave = () => 'o/';\n", "add wave");
      await callJson(client, "task_close", { id: first.id, role: "worker" });
      human(["feature", "waive", "feat/wave", "--reason", "The Human read it"], project);
      pullRequestOpened(project, "feat/wave", PR_1, opened);
      expect(onOrigin()).toBe(opened);

      // 1. A fix task starts on the branch, which stays pr_open; the unnamed default still picks only open branches.
      expect(await callRefused(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Fix", files: ["src"], criteria: ["SC1: x"] })).toContain("no feature branch is open");
      const fix = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", feature: "feat/wave", intent: "Fix the wave", files: ["src"], criteria: ["SC1: it waves both hands"] });
      expect(await brief()).toMatchObject({ state: "pr_open", prUrl: PR_1 });

      // 2. It folds as any task does, but the unreviewed tip is not pushed to the pull request.
      const fixed = commitFile(fix.worktree, "src/wave.ts", "export const wave = () => '\\o/';\n", "wave both hands");
      const closed = await callJson(client, "task_close", { id: fix.id, role: "worker" });
      expect(closed.push).toMatchObject({ result: "skipped" });
      expect(closed.push.detail).toContain("pull request of feat/wave is open");
      expect(await brief()).toMatchObject({ state: "pr_open", tip: fixed, covered: false });
      expect(onOrigin()).toBe(opened);

      // 3. The new tip needs a review or a waiver; then plain git pushes it to the same pull request.
      human(["feature", "waive", "feat/wave", "--reason", "The Human read the fix"], project);
      git(project, "push", "-q", "origin", "feat/wave");
      expect(onOrigin()).toBe(fixed);
      expect(await brief()).toMatchObject({ state: "pr_open", prUrl: PR_1, covered: true });
    } finally {
      await client.close();
    }
  }, 60_000);

  test("a task open when the pull request opened folds without a push; its tip waits for a review (trustmybot/tmb#181)", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    pointGithubOrigin(project, git);
    const issue = tool(project, "issue_create", { title: "Nod" });
    const client = await connect(project, "claude-code");
    const onOrigin = () => git(project, "ls-remote", "origin", "refs/heads/feat/nod").split(/\s/)[0];
    try {
      await callJson(client, "feature_start", { name: "feat/nod" });
      const first = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add nod", files: ["src/nod.ts"], criteria: ["SC1: it nods"] });
      const opened = commitFile(first.worktree, "src/nod.ts", "export const nod = () => 'yes';\n", "add nod");
      await callJson(client, "task_close", { id: first.id, role: "worker" });
      const late = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add shake", files: ["src/shake.ts"], criteria: ["SC1: it shakes"] });
      human(["feature", "waive", "feat/nod", "--reason", "The Human read it"], project);
      // A pull request opened early, with a task still open.
      pullRequestOpened(project, "feat/nod", PR_1, opened);
      expect(onOrigin()).toBe(opened);

      commitFile(late.worktree, "src/shake.ts", "export const shake = () => 'no';\n", "add shake");
      const closed = await callJson(client, "task_close", { id: late.id, role: "worker" });
      expect(closed.push).toMatchObject({ result: "skipped" });
      expect(onOrigin()).toBe(opened);
      expect(await callJson(client, "feature_brief", { feature: "feat/nod" })).toMatchObject({ state: "pr_open", covered: false });
    } finally {
      await client.close();
    }
  }, 60_000);
});
