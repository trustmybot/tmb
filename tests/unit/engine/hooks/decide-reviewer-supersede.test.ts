// A reviewer's new start on a feature branch or task stops its host's earlier open reviewer runs there:
// their agents are gone, and while several are open no stop there could end any of them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { decide } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, createRecord } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const HOST = "claude-code";
const OTHER_HOST = "codex";
const PLANNER = { kind: "agent", role: "planner", host: HOST } as const;
const COST = [{ model: "claude-opus-5-5", inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 }];

function withStore<T>(use: (store: Store) => T): T {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** Two feature branches and a task in review in the record. */
function seed(): { featureId: string; otherFeatureId: string; taskId: string } {
  createRecord();
  return withStore((store) => {
    const featureId = store.createFeature(PLANNER, { name: "feat/goal", baseBranch: "main", baseCommit: "0".repeat(40) });
    const otherFeatureId = store.createFeature(PLANNER, { name: "feat/other", baseBranch: "main", baseCommit: "0".repeat(40) });
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_review" });
    return { featureId, otherFeatureId, taskId };
  });
}

/** An open reviewer run a host's earlier start left, as an older bug left them. */
function leftOpen(host: string, target: { featureId?: string; taskId?: string }): string {
  return withStore((store) => store.appendRun({ kind: "agent", role: "reviewer", host }, { role: "reviewer", ...target }));
}

function reviewerStart(prompt: string, host = HOST) {
  return decide(event({ type: "before-agent-start", role: "reviewer", host, action: prompt }));
}

describe("a reviewer's start stops its host's earlier open reviewer runs on its target", () => {
  test("two runs left open on a feature branch end stopped, and the new run's stop ends it with the stop's cost", () => {
    const { featureId } = seed();
    const first = leftOpen(HOST, { featureId });
    const second = leftOpen(HOST, { featureId });

    expect(reviewerStart("Review the branch.\nfeature=feat/goal").decision).toBe("allow");
    const [newRun] = withStore((store) => store.openRuns("reviewer"));
    expect(newRun).toMatchObject({ featureId });
    withStore((store) => {
      for (const id of [first, second]) {
        expect(store.getRun(id)).toMatchObject({ outcome: "stopped", cost: null, stopCause: null });
        expect(store.getRun(id)!.endedAt).not.toBeNull();
      }
    });

    const answer = decide(event({ type: "after-agent-stop", role: "reviewer", host: HOST, action: "reviewer", cost: COST, prompt: "Review the branch.\nfeature=feat/goal" }));
    expect(answer.reason).toBe(`reviewer run ${newRun!.id} ended, stopped`);
    withStore((store) => {
      expect(store.getRun(newRun!.id)).toMatchObject({ outcome: "stopped", cost: COST });
      expect(store.openRuns("reviewer")).toEqual([]);
    });
  });

  test("a start on a task stops the earlier open run on that task", () => {
    const { taskId } = seed();
    const earlier = leftOpen(HOST, { taskId });
    reviewerStart(`review_task=${taskId}`);
    withStore((store) => {
      expect(store.getRun(earlier)).toMatchObject({ outcome: "stopped" });
      expect(store.openRuns("reviewer").map((run) => run.taskId)).toEqual([taskId]);
    });
  });

  test("another host's runs on the branch, and the host's runs on another branch or a task, stay open", () => {
    const { featureId, otherFeatureId, taskId } = seed();
    const otherHost = leftOpen(OTHER_HOST, { featureId });
    const otherBranch = leftOpen(HOST, { featureId: otherFeatureId });
    const onTask = leftOpen(HOST, { taskId });
    const untargeted = leftOpen(HOST, {});

    reviewerStart("feature=feat/goal");
    const open = withStore((store) => store.openRuns("reviewer").map((run) => run.id));
    for (const id of [otherHost, otherBranch, onTask, untargeted]) expect(open).toContain(id);
    expect(open).toHaveLength(5);
  });

  test("a start that names nothing stops no run", () => {
    seed();
    const untargeted = leftOpen(HOST, {});
    reviewerStart("Review something.");
    const open = withStore((store) => store.openRuns("reviewer").map((run) => run.id));
    expect(open).toContain(untargeted);
    expect(open).toHaveLength(2);
  });
});
