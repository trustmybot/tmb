// A prepared record for the dashboard tests: one of each thing the pages show, written
// through the store the way the engine writes it.
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { usingStore } from "../../lib/record.ts";
import { writeGateDecision } from "../../lib/record-rows.ts";

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER = { kind: "agent", role: "worker", host: "claude-code" } as const satisfies Actor;

export const SEED = {
  issueTitle: "Add a dark mode toggle",
  issueBody: "The settings page needs a **dark mode** switch.",
  milestone: "v1",
  closedIssueTitle: "Fix the login typo",
  note: "Check the contrast in both themes.",
  oldDecision: "Store the mode in a cookie.",
  decision: "Store the mode in localStorage, not a cookie.",
  featureName: "dark-mode",
  taskTitle: "Wire the toggle into the header",
  taskSpec: "Add a `ThemeToggle` button to the header.",
  branch: "tmb/task-dark-toggle",
  commit: "0123456789abcdef0123456789abcdef01234567",
  checkCommand: "bun test",
  failedCommand: "bun run lint",
  checkOutput: "12 pass, 0 fail",
  failedOutput: "header.tsx: unused import",
  guardReason: "rm -rf outside the worktree",
  mirroredTitle: "Crash on an empty config",
  mirroredUrl: "https://github.com/o/r/issues/7",
  mirroredAuthor: "octocat",
  mirroredOpened: "2025-03-01T12:00:00Z",
  comment: "Seen on 1.2 as well.",
  commentAuthor: "hubot",
  // The run measures (schema v25 and v28): a worker's run with a v25 cost, a reviewer's with the
  // plugin migration's flat cost, and the planner's with none, the first two in one session.
  hostSessionId: "host-session-1",
  sessionCost: [{ model: "opus", inputTokens: 10, outputTokens: 1, cacheReadTokens: 100, cacheWriteTokens: 5 }],
  workerCost: [
    { model: "opus", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, cacheWriteTokens: 300 },
    { model: "haiku", inputTokens: 50, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
  ],
  workerModel: "opus",
  workerRunner: "tmb-worker",
  workerToolCalls: 7,
  // No cache_creation_tokens: a missing count reads as 0.
  flatCost: { tokens_in: 400, tokens_out: 40, cache_read_tokens: 4, model: "sonnet", tool_uses: 3, duration_ms: 600000 },
  // 23:30 UTC: the next day an hour or more east of UTC.
  reviewerStarted: "2026-01-01T23:30:00.000Z",
  reviewerEnded: "2026-01-01T23:40:00.000Z",
} as const;

export type SeededIds = { sessionId: string; issueId: string; closedIssueId: string; mirroredIssueId: string; taskId: string; featureId: string; decisionId: string; oldDecisionId: string };

/** Runs `work` on the record of the project at `projectDir` and closes it. */
export const onRecordAt = <T>(projectDir: string, work: (store: Store) => T, create: boolean): T => usingStore(openProjectStore(projectDir, { create }), work);

/** Writes the prepared record into `projectDir/.tmb/trajectory.db` and returns the ids made. */
export function seedRecord(projectDir: string): SeededIds {
  const opened = openProjectStore(projectDir, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(PLANNER, { title: SEED.issueTitle, body: SEED.issueBody, milestone: SEED.milestone, type: "feature", priority: "high", labels: ["ui", "dashboard"], assignees: ["zax"] });
    const closedIssueId = store.createIssue(HUMAN, { title: SEED.closedIssueTitle, body: "Typo on the login page." });
    store.updateIssue(HUMAN, closedIssueId, { state: "closed" });
    store.appendComment(HUMAN, { issueId, kind: "note", body: SEED.note });
    const oldDecisionId = store.appendComment(PLANNER, { issueId, kind: "decision", body: SEED.oldDecision });
    const decisionId = store.appendComment(HUMAN, { issueId, kind: "decision", body: SEED.decision });
    const featureId = store.createFeature(PLANNER, { name: SEED.featureName, baseBranch: "main", baseCommit: SEED.commit });
    const taskId = store.appendTask(PLANNER, {
      issueId,
      title: SEED.taskTitle,
      spec: SEED.taskSpec,
      state: "open",
      branch: SEED.branch,
      worktree: "/tmp/worktrees/dark-toggle",
      baseCommit: SEED.commit,
      featureId,
      kind: "code",
    });
    const sessionId = store.openSession({ host: "claude-code", hostSessionId: SEED.hostSessionId, role: "worker" });
    const inSession: Actor = { ...WORKER, session: sessionId };
    const runId = store.appendRun(inSession, { taskId, role: "worker", startedAt: "2026-01-01T10:00:00.000Z", runner: SEED.workerRunner });
    store.endRun(inSession, runId, {
      endedAt: "2026-01-01T10:05:00.000Z",
      outcome: "stopped",
      stopCause: "max_turns",
      model: SEED.workerModel,
      cost: SEED.workerCost.map((usage) => ({ ...usage })),
      usage: { usageSource: "transcript", toolCalls: SEED.workerToolCalls },
    });
    store.appendRun(PLANNER, { role: "planner", startedAt: "2026-01-01T09:00:00.000Z" });
    const reviewer: Actor = { kind: "agent", role: "reviewer", host: "claude-code", session: sessionId };
    const reviewerRunId = store.appendRun(reviewer, { role: "reviewer", startedAt: SEED.reviewerStarted, endedAt: SEED.reviewerEnded, outcome: "passed", cost: { ...SEED.flatCost } });
    // The reviewer's run names no feature branch itself: only the review it wrote does.
    store.appendReview(reviewer, { verdict: "pass", findings: [], featureId, commitSha: SEED.commit, runId: reviewerRunId });
    store.endSession("claude-code", SEED.hostSessionId, SEED.sessionCost.map((usage) => ({ ...usage })));
    const checkId = store.appendCheckRun(WORKER, { taskId, commitSha: SEED.commit, startedAt: "2026-01-01T10:04:00.000Z" });
    store.endCheckRun(WORKER, checkId, {
      endedAt: "2026-01-01T10:04:30.000Z",
      result: "failed",
      commands: [
        { command: SEED.checkCommand, status: "passed", exitCode: 0, startedAt: "2026-01-01T10:04:00.000Z", endedAt: "2026-01-01T10:04:20.000Z", outputTail: SEED.checkOutput },
        { command: SEED.failedCommand, status: "failed", exitCode: 1, startedAt: "2026-01-01T10:04:20.000Z", endedAt: "2026-01-01T10:04:30.000Z", outputTail: SEED.failedOutput },
      ],
    });
    writeGateDecision(store, WORKER, { event: "PreToolUse", decision: "deny", reason: SEED.guardReason });
    // An issue and a comment the syncer mirrored from the remote, opened there long before they came in.
    const remote = { remote: "github.com/o/r", remote_updated_at: SEED.mirroredOpened, remote_created_at: SEED.mirroredOpened };
    const mirroredIssueId = store.mirror.createMirrored({ kind: "tmb", source: "syncer", remote: SEED.mirroredAuthor }, "issue", {
      title: SEED.mirroredTitle,
      body: "",
      remote_id: "I7",
      remote_url: SEED.mirroredUrl,
      ...remote,
    });
    store.mirror.createMirrored({ kind: "tmb", source: "syncer", remote: SEED.commentAuthor }, "comment", {
      issue_id: mirroredIssueId,
      kind: "comment",
      body: SEED.comment,
      remote_author: SEED.commentAuthor,
      remote_id: "C1",
      ...remote,
    });
    return { sessionId, issueId, closedIssueId, mirroredIssueId, taskId, featureId, decisionId, oldDecisionId };
  } finally {
    store.close();
  }
}
