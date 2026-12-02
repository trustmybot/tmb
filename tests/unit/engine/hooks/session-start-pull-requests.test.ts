// trustmybot/tmb#458: the session start reports the pull requests that ended since the previous
// planner session from the record, never from GitHub, and names at every start a truest task in
// review whose pull request closed without a merge.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { handleEvent, PULL_REQUESTS_ENDED_HEADING, settleFeatureByPullRequest, settleTaskByPullRequest } from "../../../../src/engine/index.ts";
import { CLOSED_UNMERGED_TASKS_HEADING } from "../../../../src/engine/hooks/session-start.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { HUMAN, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);
let project: string;
setUpEachTest({
  get project() {
    return project;
  },
  set project(value) {
    project = value;
  },
});

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer", remote: "the-merger" };

/** A planner session start on host-a, as the host session `hostSessionId`. */
function start(hostSessionId: string): string {
  return handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a", hostSessionId }).context;
}

/** The lines under `heading`; empty when the start has no such section. */
function linesUnder(told: string, heading: string): string[] {
  const after = told.split(heading)[1];
  return after === undefined ? [] : after.split("\n\n")[1]!.split("\n").filter((line) => line.startsWith("- "));
}

/** Lets the clock move, so an end and a session start never share a timestamp. */
function tick(): void {
  Bun.sleepSync(5);
}

function prOpenFeature(store: Store, name: string, prUrl: string): string {
  const id = store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: "0".repeat(40) });
  store.updateFeature(HUMAN, id, { state: "pr_open", prUrl });
  return id;
}

/** A truest task in review whose pull request is `prUrl`. */
function truestTask(store: Store, title: string, prUrl: string): string {
  const issueId = store.createIssue(PLANNER, { title: "truest" });
  const id = store.appendTask(PLANNER, { issueId, title, state: "in_review" });
  store.updateTask(PLANNER, id, { reviewMode: "truest" });
  store.updateTask(PLANNER, id, { prUrl });
  return id;
}

describe("pull request ends since the previous planner session", () => {
  test("an end the syncer recorded before the previous session is not listed again; one after it is", () => {
    withStore((store) => {
      const a = prOpenFeature(store, "feat/a", "https://github.com/o/r/pull/1");
      prOpenFeature(store, "feat/b", "https://github.com/o/r/pull/2");
      settleFeatureByPullRequest(store, SYNCER, a, "https://github.com/o/r/pull/1", "merged");
    });
    tick();
    // No earlier session: everything ended so far counts once.
    const first = linesUnder(start("s1"), PULL_REQUESTS_ENDED_HEADING);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("feat/a");
    expect(first[0]).toContain("https://github.com/o/r/pull/1");
    tick();
    withStore((store) => {
      settleFeatureByPullRequest(store, SYNCER, store.findFeature("feat/b")!.id, "https://github.com/o/r/pull/2", "closed");
    });
    tick();
    const second = linesUnder(start("s2"), PULL_REQUESTS_ENDED_HEADING);
    expect(second).toHaveLength(1);
    expect(second[0]).toContain("feat/b");
    expect(second[0]).toContain("was closed without a merge");
    tick();
    expect(start("s3")).not.toContain(PULL_REQUESTS_ENDED_HEADING);
  });

  test("a truest task whose pull request merged is listed once, at the next start", () => {
    let id = "";
    start("s1");
    tick();
    withStore((store) => {
      id = truestTask(store, "own pull request", "https://github.com/o/r/pull/7");
      settleTaskByPullRequest(store, SYNCER, id, "https://github.com/o/r/pull/7", "merged");
    });
    tick();
    const lines = linesUnder(start("s2"), PULL_REQUESTS_ENDED_HEADING);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(`task ${id}`);
    expect(lines[0]).toContain("https://github.com/o/r/pull/7");
    tick();
    expect(start("s3")).not.toContain(PULL_REQUESTS_ENDED_HEADING);
  });

  test("a local merge this start records is listed at this start and not again at the next", () => {
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    git(project, "checkout", "-q", "-b", "feat/local");
    commitFiles(project, { "b.txt": "b\n" }, "the feature's change");
    git(project, "checkout", "-q", "main");
    git(project, "merge", "-q", "--no-ff", "-m", "merge", "feat/local");
    withStore((store) => {
      const id = store.createFeature(HUMAN, { name: "feat/local", baseBranch: "main", baseCommit: base });
      store.updateFeature(HUMAN, id, { state: "approved" });
    });
    const first = linesUnder(start("s1"), PULL_REQUESTS_ENDED_HEADING);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("feat/local");
    tick();
    expect(start("s2")).not.toContain(PULL_REQUESTS_ENDED_HEADING);
  });

  test("a reviewer's session does not count as the previous planner session", () => {
    withStore((store) => {
      const a = prOpenFeature(store, "feat/a", "https://github.com/o/r/pull/1");
      settleFeatureByPullRequest(store, SYNCER, a, "https://github.com/o/r/pull/1", "merged");
      tick();
      store.openSession({ host: "host-r", hostSessionId: "r1", role: "reviewer" });
    });
    tick();
    expect(linesUnder(start("s1"), PULL_REQUESTS_ENDED_HEADING).join("\n")).toContain("feat/a");
  });
});

describe("a truest task whose pull request closed without a merge", () => {
  test("is named at every start with its URL and the three ways to take it up; one whose pull request is open is not", () => {
    let closed = "";
    let open = "";
    withStore((store) => {
      closed = truestTask(store, "closed one", "https://github.com/o/r/pull/8");
      open = truestTask(store, "open one", "https://github.com/o/r/pull/9");
      const row = store.mirror.pullRequestAt("https://github.com/o/r/pull/8")!;
      // The syncer adopts the row tmb made when task_pr opened it, then folds the close.
      const remote = store.mirror.remoteOf(SYNCER, "https://github.com/o/r");
      store.mirror.updateMirrored(SYNCER, "pull_request", row.id, { remote, remote_id: "8", state: "closed" });
    });
    for (const session of ["s1", "s2"]) {
      const told = start(session);
      const lines = linesUnder(told, CLOSED_UNMERGED_TASKS_HEADING);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`task ${closed}`);
      expect(lines[0]).toContain("https://github.com/o/r/pull/8");
      expect(lines[0]).toContain("task_pr");
      expect(lines[0]).toContain("task_start and `reopen`");
      expect(lines[0]).toContain("abandon it with task_drop");
      expect(lines.join("\n")).not.toContain(open);
      // A close without a merge is not an end the ended section lists.
      expect(linesUnder(told, PULL_REQUESTS_ENDED_HEADING).join("\n")).not.toContain(closed);
    }
  });

  test("is not named once its pull request merged", () => {
    withStore((store) => {
      const id = truestTask(store, "merged one", "https://github.com/o/r/pull/8");
      settleTaskByPullRequest(store, SYNCER, id, "https://github.com/o/r/pull/8", "merged");
    });
    expect(start("s1")).not.toContain(CLOSED_UNMERGED_TASKS_HEADING);
  });
});
