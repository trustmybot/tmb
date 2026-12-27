// Workflow simulation: a pull request merged outside tmb (trustmybot/tmb#71). A feature branch
// for an issue that came in from GitHub is pushed with plain git and its pull request opened on
// GitHub; then, there too, the pull request merges and the issue closes. The sync that follows the next
// session start, in a process of its own, brings it all in: the pull request is linked, the feature branch is merged, the issue is closed, and history credits the
// syncer with each. A stand-in for GitHub on PATH answers every `gh` call, so no network is reached.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { openProjectStore } from "../../src/engine/index.ts";
import { afterStartDone } from "../lib/after-start.ts";
import { githubStandIn, REMOTE } from "../lib/github-stand-in.ts";
import { callJson, tmbProcesses } from "../lib/tmb-processes.ts";
import { closing } from "../lib/checklist.ts";

setDefaultTimeout(30_000);

const { scratch, env, git, human, tmbJson, setUpProject, commitFile, sessionStart, connect, cleanup } = tmbProcesses("tmb-workflow-merged-outside-");
afterAll(cleanup);
const github = githubStandIn(scratch, env, git);

const SYNCER = { kind: "tmb", source: "syncer" };

/**
 * Lets the two-minute floor between polls pass, as it has by the time a new session starts: each
 * poll keeps the floor in the record, and so does each start of the process that polls.
 */
function floorPassed(project: string): void {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    for (const row of opened.store.mirror.syncRows(REMOTE)) opened.store.mirror.putSyncRow({ ...row, claimedBy: null, claimUntil: null });
    opened.store.startChecks.setState({ startedAt: null });
  } finally {
    opened.store.close();
  }
}

/** A session start, and the poll that follows it. */
async function startAndPoll(project: string): Promise<void> {
  sessionStart(project);
  await afterStartDone(project);
}

/** The `gh api` reads the stand-in has answered so far. */
const reads = (): number => github.log().split("\n").filter((line) => line.startsWith("api ") && line.includes("--method GET")).length;

describe("a pull request merged outside tmb", () => {
  test("the next session start's sync moves its feature branch to merged and closes its issue, credited to the syncer", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    github.point(project);
    const number = github.openIssue("Greet the user", "Say hello.");

    // 1. The poll that follows a session start brings the issue in from GitHub, and the next start says it.
    await startAndPoll(project);
    expect(sessionStart(project)).toContain("Greet the user");
    const issue = tmbJson<{ issues: { id: string; title: string }[] }>(["issue", "list"], project).issues.find((one) => one.title === "Greet the user")!;
    expect(issue).toBeDefined();

    // 2. The planner works the issue through tmb; the passed tip is on origin, and a pull request opens there.
    const client = await connect(project, "claude-code");
    try {
      await callJson(client, "feature_start", { name: "feat/greet" });
      const task = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add greet", files: ["src"], criteria: ["SC1: it greets"] });
      commitFile(task.worktree, "src/greet.ts", "export const greet = () => 'hi';\n", "add greet");
      await callJson(client, "task_close", { ...closing(task), role: "worker" });
      human(["feature", "waive", "feat/greet", "--reason", "The Human read it"], project);
      git(project, "push", "-q", "origin", "feat/greet");
    } finally {
      await client.close();
    }
    expect(github.openPullRequest("Greet the user", "feat/greet")).toBe(number + 1);
    floorPassed(project);
    await startAndPoll(project);
    const feature = () => tmbJson<{ id: string; name: string; state: string }[]>(["feature", "list"], project).find((one) => one.name === "feat/greet")!;
    expect(feature().state).toBe("pr_open");

    // 3. On GitHub, outside tmb, the pull request merges and the issue closes.
    github.mergePullRequest(number + 1);
    github.closeIssue(number);

    // 4. The sync that follows the next session start reads GitHub and brings both in.
    floorPassed(project);
    const before = reads();
    await startAndPoll(project);
    expect(reads()).toBeGreaterThan(before);

    expect(feature().state).toBe("merged");
    const featureEvents = tmbJson<{ type: string; data: Record<string, unknown>; actor: unknown }[]>(["history", feature().id], project);
    expect(featureEvents.at(-1)).toMatchObject({ type: "updated", data: { state: "merged" }, actor: SYNCER });

    const issueEvents = tmbJson<{ type: string; data: Record<string, unknown>; actor: unknown }[]>(["history", issue.id], project);
    expect(issueEvents.at(-1)).toMatchObject({ data: { state: "closed" }, actor: SYNCER });
    expect(tmbJson<{ issue: { state: string } }>(["issue", "show", issue.id], project).issue.state).toBe("closed");
  }, 90_000);
});
