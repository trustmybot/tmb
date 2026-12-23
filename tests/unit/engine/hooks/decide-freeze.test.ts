// The freeze at the gate (trustmybot/tmb#64): while the Human has frozen the project, no worker,
// reviewer or created role's agent starts; the denial is a recorded gate decision, and after the freeze is lifted they start again.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { type Decision, decide } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, createRecord, gateDecisions } from "./decide-fixtures.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const HUMAN = { kind: "human" } as const;

function withStore<T>(use: (store: Store) => T): T {
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

function openTask(): string {
  const worktree = mkdtempSync(path.join(project, "wt-"));
  return withStore((store) => {
    const issueId = store.createIssue(PLANNER, { title: "goal" });
    return store.appendTask(PLANNER, { issueId, title: "task", spec: "{}", state: "in_progress", worktree });
  });
}

function start(role: "worker" | "reviewer", prompt: string): Decision {
  return decide(event({ type: "before-agent-start", role, action: prompt }));
}

describe("the gate while the project is frozen", () => {
  test("denies a worker's and a reviewer's start, naming who froze it, when, why and unfreeze, records the denials and opens no run; after unfreeze both start", () => {
    createRecord();
    const taskId = openTask();
    const freezeId = withStore((store) => store.recordFreeze(HUMAN, { reason: "the release is out" }));
    const at = withStore((store) => store.activeFreeze()!.createdAt);

    const worker = start("worker", `task_id=${taskId}`);
    const reviewer = start("reviewer", "Review the branch.\nfeature=feat/goal");
    for (const [answer, who] of [[worker, "a worker's start"], [reviewer, "a reviewer's start"]] as const) {
      expect(answer.decision).toBe("deny");
      expect(answer.reason).toContain(`${who} is refused and nothing was done`);
      expect(answer.reason).toContain(`the Human froze it at ${at}`);
      expect(answer.reason).toContain("because: the release is out");
      expect(answer.reason).toContain("`tmb unfreeze`");
    }
    withStore((store) => {
      expect(store.openRuns("worker")).toEqual([]);
      expect(store.openRuns("reviewer")).toEqual([]);
    });
    const denied = gateDecisions();
    expect(denied.map((decision) => decision.decision)).toEqual(["deny", "deny"]);
    expect(denied.map((decision) => decision.reason)).toEqual([worker.reason!, reviewer.reason!]);

    withStore((store) => store.liftFreeze(HUMAN, freezeId, new Date().toISOString()));
    expect(start("worker", `task_id=${taskId}`).decision).toBe("allow");
    expect(start("reviewer", "Review the branch.").decision).toBe("allow");
  });

  test("denies a frozen worker start before the other checks, even for a prompt that names no task", () => {
    createRecord();
    withStore((store) => store.recordFreeze(HUMAN, { reason: "audit" }));
    const answer = start("worker", "just do it");
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("the project is frozen");
    expect(answer.reason).not.toContain("names no task");
  });

  test("denies a created role's start with the freeze reason, records the denial and opens no run; after unfreeze it starts", () => {
    createRecord();
    const taskId = openTask();
    withStore((store) => store.createRole(PLANNER, { name: "consultant", purpose: "advise", prompt: "You advise." }));
    const freezeId = withStore((store) => store.recordFreeze(HUMAN, { reason: "the release is out" }));
    const at = withStore((store) => store.activeFreeze()!.createdAt);

    const answer = decide(event({ type: "before-agent-start", role: "consultant", action: `task_id=${taskId}` }));
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("a consultant's start is refused and nothing was done");
    expect(answer.reason).toContain(`the Human froze it at ${at}`);
    expect(answer.reason).toContain("because: the release is out");
    expect(answer.reason).toContain("`tmb unfreeze`");
    withStore((store) => expect(store.openRuns("consultant")).toEqual([]));
    expect(gateDecisions().map((decision) => [decision.decision, decision.reason])).toEqual([["deny", answer.reason!]]);

    withStore((store) => store.liftFreeze(HUMAN, freezeId, new Date().toISOString()));
    expect(decide(event({ type: "before-agent-start", role: "consultant", action: `task_id=${taskId}` })).decision).toBe("allow");
    withStore((store) => expect(store.openRuns("consultant")).toHaveLength(1));
  });
});
