setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// The close gate: a worker closes only the task it was started for, so a task_close from inside
// another open task's worktree is denied; every other worker-in-folder event is allowed as before.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { decide, openProjectStore } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { project, useDecideProject, event, gateDecisions } from "./decide-fixtures.ts";

useDecideProject();

describe("the close gate", () => {
  const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;

  function withStore<T>(use: (store: Store) => T): T {
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      return use(opened.store);
    } finally {
      opened.store.close();
    }
  }

  /** A task in `state` whose worktree is the folder `name` in the project; the folder exists. */
  function task(name: string, state = "in_progress"): { id: string; worktree: string } {
    const worktree = path.join(project, ".tmb", "worktrees", name);
    mkdirSync(path.join(worktree, "src"), { recursive: true });
    const id = withStore((store) => {
      const issueId = store.createIssue(PLANNER, { title: "goal" });
      return store.appendTask(PLANNER, { issueId, title: name, spec: "{}", state, worktree });
    });
    return { id, worktree };
  }

  function close(taskId: string, folder: string) {
    return decide(event({ role: "worker", task: taskId, action: folder, closing: true }));
  }

  function worktreeOf(taskId: string): string | null {
    return withStore((store) => store.getTask(taskId)!.worktree);
  }

  test("denies a close of task A from inside open task B's worktree, naming B and its worktree, and adopts nothing", () => {
    const a = task("a");
    const b = task("b");
    for (const folder of [b.worktree, path.join(b.worktree, "src")]) {
      const answer = close(a.id, folder);
      expect(answer.decision).toBe("deny");
      expect(answer.reason).toContain(b.id);
      expect(answer.reason).toContain(b.worktree);
      expect(answer.reason).toContain("only the task it was started for");
    }
    expect(worktreeOf(a.id)).toBe(a.worktree);
    expect(worktreeOf(b.id)).toBe(b.worktree);
    expect(gateDecisions().map((decision) => decision.decision)).toEqual(["deny", "deny"]);
  });

  test("marks the ownership deny with the task whose worktree holds the folder, and no other answer", () => {
    const a = task("a");
    const b = task("b");
    expect(close(a.id, b.worktree)).toMatchObject({ decision: "deny", worktreeOwner: b.id });
    expect(close(a.id, a.worktree)).not.toHaveProperty("worktreeOwner");
  });

  test("of nested worktrees, the deepest holds the folder", () => {
    const outer = task("outer");
    const inner = task(path.join("outer", "inner"));
    const folder = path.join(inner.worktree, "src");
    expect(close(inner.id, folder).decision).toBe("allow");
    expect(close(outer.id, folder)).toMatchObject({ decision: "deny", worktreeOwner: inner.id });
    expect(close(inner.id, path.join(outer.worktree, "src"))).toMatchObject({ decision: "deny", worktreeOwner: outer.id });
  });

  test("denies through a symlink to another task's worktree, since paths are compared resolved", () => {
    const a = task("a");
    const b = task("b");
    const link = path.join(project, "link-to-b");
    symlinkSync(b.worktree, link);
    const answer = close(a.id, path.join(link, "src"));
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain(b.id);
  });

  test("allows a close from inside the task's own worktree", () => {
    const a = task("a");
    task("b");
    expect(close(a.id, a.worktree).decision).toBe("allow");
    expect(close(a.id, path.join(a.worktree, "src")).decision).toBe("allow");
  });

  test("allows a close from a folder in no open task's worktree: the main folder, a done task's, or a sibling sharing a prefix", () => {
    const a = task("a");
    const done = task("done", "done");
    task("b");
    const sibling = path.join(project, ".tmb", "worktrees", "b2");
    mkdirSync(sibling, { recursive: true });
    for (const folder of [project, done.worktree, sibling]) expect(close(a.id, folder).decision).toBe("allow");
  });

  test("never denies task_brief, from any folder, and records it as before", () => {
    const a = task("a");
    const b = task("b");
    const answer = decide(event({ role: "worker", task: a.id, action: b.worktree }));
    expect(answer.decision).toBe("allow");
    expect(worktreeOf(a.id)).toBe(a.worktree);
    const [recorded] = gateDecisions();
    expect(JSON.parse(recorded!.event)).toEqual({ type: "worker-in-folder", role: "worker", task: a.id, action: b.worktree });
  });

  test("records that the event was a close", () => {
    const a = task("a");
    close(a.id, a.worktree);
    const [recorded] = gateDecisions();
    expect(JSON.parse(recorded!.event)).toMatchObject({ type: "worker-in-folder", task: a.id, closing: true });
  });
});
