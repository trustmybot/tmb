// Workflow simulation: a pull request merged outside tmb (trustmybot/tmb#71). The planner opens a
// feature branch's pull request through tmb for an issue that came in from GitHub; then, on GitHub
// and not through tmb, the pull request merges and the issue closes. The next session start's
// sync brings both in: the feature branch is merged, the issue is closed, and history credits the
// syncer with each. A stand-in for GitHub on PATH answers every `gh` call, so no network is reached.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { openProjectStore } from "../../src/engine/index.ts";
import { githubStandIn, REMOTE } from "../lib/github-stand-in.ts";
import { callJson, tmbProcesses } from "../lib/tmb-processes.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { scratch, env, git, human, tmbJson, setUpProject, commitFile, sessionStart, connect, cleanup } = tmbProcesses("tmb-workflow-merged-outside-");
afterAll(cleanup);
const github = githubStandIn(scratch, env, git);

const SYNCER = { kind: "tmb", source: "syncer" };

/**
 * Lets the two-minute floor between polls pass, as it has by the time a new session starts: each
 * poll keeps the floor in the record, and the session start's own poll waits for it.
 */
function floorPassed(project: string): void {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    for (const row of opened.store.mirror.syncRows(REMOTE)) opened.store.mirror.putSyncRow({ ...row, claimedBy: null, claimUntil: null });
  } finally {
    opened.store.close();
  }
}

/** The `gh api` reads the stand-in has answered so far. */
const reads = (): number => github.log().split("\n").filter((line) => line.startsWith("api ") && line.includes("--method GET")).length;

describe("a pull request merged outside tmb", () => {
  test("the next session start's sync moves its feature branch to merged and closes its issue, credited to the syncer", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    github.point(project);
    github.holdPullRequests(true);
    const number = github.openIssue("Greet the user", "Say hello.");

    // 1. A session start brings the issue in from GitHub.
    expect(sessionStart(project)).toContain("Greet the user");
    const issue = tmbJson<{ issues: { id: string; title: string }[] }>(["issue", "list"], project).issues.find((one) => one.title === "Greet the user")!;
    expect(issue).toBeDefined();

    // 2. The planner works the issue through tmb and opens the feature branch's pull request.
    const client = await connect(project, "claude-code");
    let url: string;
    try {
      await callJson(client, "feature_start", { name: "feat/greet" });
      const task = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add greet", files: ["src"], criteria: ["SC1: it greets"] });
      commitFile(task.worktree, "src/greet.ts", "export const greet = () => 'hi';\n", "add greet");
      await callJson(client, "task_close", { id: task.id, role: "worker" });
      human(["feature", "waive", "feat/greet", "--reason", "The Human read it"], project);
      url = (await callJson(client, "feature_pr", { feature: "feat/greet", title: "Greet the user" })).url;
    } finally {
      await client.close();
    }
    expect(url).toBe(`https://github.com/example/project/pull/${number + 1}`);
    const feature = () => tmbJson<{ id: string; name: string; state: string }[]>(["feature", "list"], project).find((one) => one.name === "feat/greet")!;
    expect(feature().state).toBe("pr_open");

    // 3. On GitHub, outside tmb, the pull request merges and the issue closes.
    github.mergePullRequest(number + 1);
    github.closeIssue(number);

    // 4. The next session start's sync reads GitHub and brings both in.
    floorPassed(project);
    const before = reads();
    sessionStart(project);
    expect(reads()).toBeGreaterThan(before);

    expect(feature().state).toBe("merged");
    const featureEvents = tmbJson<{ type: string; data: Record<string, unknown>; actor: unknown }[]>(["history", feature().id], project);
    expect(featureEvents.at(-1)).toMatchObject({ type: "updated", data: { state: "merged" }, actor: SYNCER });

    const issueEvents = tmbJson<{ type: string; data: Record<string, unknown>; actor: unknown }[]>(["history", issue.id], project);
    expect(issueEvents.at(-1)).toMatchObject({ data: { state: "closed" }, actor: SYNCER });
    expect(tmbJson<{ issue: { state: string } }>(["issue", "show", issue.id], project).issue.state).toBe("closed");
  }, 90_000);
});
