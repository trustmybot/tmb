// A made-up project of deliveries in a row, each one task on a branch of its own that is checked, reviewed, opened as a pull
// request and merged, for the tests of Summary's signals.
import { Database } from "bun:sqlite";
import { type Actor, openProjectStore, projectDbPath } from "../../../src/engine/index.ts";
import { giveAmount } from "../../lib/priced-usage.ts";
import { gitRepo } from "../../lib/project.ts";

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HOUR_MS = 3_600_000;

/** What one delivery came to; `remote` is how the checks on its reviewed commit ended, null with none run. */
export type Delivery = { checked: boolean; reviewed: boolean; remote: "passed" | "failed" | null; reopened: boolean; mergeHours: number; amount: number | null };
export const GOOD_DELIVERY: Delivery = { checked: true, reviewed: true, remote: "passed", reopened: false, mergeHours: 1, amount: 2 };

/** Hours between one delivery's start and the next one's. */
export const DELIVERY_HOURS = 6;

/** Writes `deliveries` into a new project at `root`, oldest first, the last one started DELIVERY_HOURS before `now`. */
export function writeDeliveries(root: string, now: number, deliveries: readonly Delivery[]): void {
  gitRepo(root, { "README.md": "deliveries\n" });
  const opened = openProjectStore(root, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  const amounts: Array<[id: string, day: string, amount: number]> = [];
  try {
    for (const [i, delivery] of deliveries.entries()) {
      const at = (hours: number) => new Date(now - ((deliveries.length - i) * DELIVERY_HOURS - hours) * HOUR_MS).toISOString();
      const commitSha = i.toString(16).padStart(40, "0");
      const { issueId, featureId, taskId } = store.backdated(at(0), () => {
        const issueId = store.createIssue(PLANNER, { title: `Issue ${i}` });
        const featureId = store.createFeature(PLANNER, { name: `feat/${i}`, baseBranch: "main", baseCommit: commitSha });
        return { issueId, featureId, taskId: store.appendTask(PLANNER, { issueId, featureId, title: `Task ${i}`, state: "in_progress", kind: "code" }) };
      });
      const run = store.appendRun(WORKER, { role: "worker", taskId, startedAt: at(0.1) });
      store.endRun(WORKER, run, { endedAt: at(0.3), outcome: "finished", model: "opus", cost: [{ model: "opus", inputTokens: 1, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 }], usage: { usageSource: "transcript" } });
      if (delivery.amount !== null) amounts.push([run, at(0.1).slice(0, 10), delivery.amount]);
      const check = (hours: number, passed: boolean) => {
        const result = passed ? "passed" : "failed";
        const id = store.appendCheckRun(WORKER, { taskId, commitSha, startedAt: at(hours) });
        store.endCheckRun(WORKER, id, { result, commands: [{ command: "bun test", status: result, exitCode: passed ? 0 : 1, outputTail: "" }] });
      };
      check(0.3, delivery.checked);
      if (!delivery.checked) check(0.35, true);
      const move = (hours: number, state: string, cause: "folded" | "reopened") =>
        store.backdated(at(hours), () => store.updateTask(PLANNER, taskId, { state, ...(state === "done" ? { commitSha } : {}), move: { cause, causeRef: cause === "reopened" ? taskId : null, ...(cause === "reopened" ? { note: "more" } : {}) } }));
      move(0.4, "done", "folded");
      if (delivery.reopened) {
        move(0.5, "in_progress", "reopened");
        move(0.6, "done", "folded");
      }
      const review = (hours: number, verdict: string) => store.backdated(at(hours), () => store.appendReview(REVIEWER, { featureId, commitSha, verdict, carriedFrom: null }));
      review(1, delivery.reviewed ? "pass" : "fail");
      if (!delivery.reviewed) review(1.1, "pass");
      const prUrl = `https://github.com/acme/shop/pull/${i + 1}`;
      store.backdated(at(1.5), () => store.updateFeature(PLANNER, featureId, { state: "pr_open", prUrl, prHeadCommit: commitSha }));
      const pullRequest = String(store.mirror.pullRequestAt(prUrl)!.id);
      const ended = { remoteId: `check-${i}`, name: "test", headCommit: commitSha, endedAt: at(1.8), url: `${prUrl}/checks` };
      if (delivery.remote === "failed") store.recordFailedChecks(SYNCER, pullRequest, [{ ...ended, conclusion: "failure" }]);
      if (delivery.remote === "passed") store.passedChecks.recordPassedChecks(SYNCER, pullRequest, [{ ...ended, workflow: "CI", conclusion: "success", suiteAttempt: 1, startedAt: null }]);
      store.backdated(at(1.5 + delivery.mergeHours), () => {
        store.updateFeature(PLANNER, featureId, { state: "merged" });
        store.updateIssue(HUMAN, issueId, { state: "closed" });
      });
      store.mirror.updateMirrored(SYNCER, "pull_request", pullRequest, { state: "merged", remote_id: `PR_${i}`, title: `Pull request ${i}`, remote_created_at: at(1.5), remote_merged_at: at(1.5 + delivery.mergeHours) });
    }
  } finally {
    store.close();
  }
  const db = new Database(projectDbPath(root));
  db.transaction(() => {
    for (const [id, day, low] of amounts) giveAmount(db, { of: "run", id }, { lines: [{ model: "opus", day, currency: "USD", low, high: low, prices: [] }], missing: [] });
  })();
  db.close();
}
