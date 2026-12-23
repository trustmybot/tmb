// trustmybot/tmb#458: the session start reports the pull requests that ended since the previous
// planner session from the record, never from GitHub, and names at every start a truest task in
// review whose pull request closed without a merge.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { handleEvent, PULL_REQUESTS_ENDED_HEADING, settleFeatureByPullRequest, settleTaskByPullRequest, writeSetting } from "../../../../src/engine/index.ts";
import { CLOSED_UNMERGED_TASKS_HEADING, MERGED_DURING_REWORK_HEADING, OLD_TASKS_IN_REVIEW_HEADING } from "../../../../src/engine/hooks/session-start.ts";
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

describe("an old task in review with no pull request", () => {
  test("is named in one line with the way out, and one with a pull request is not", () => {
    let ids = { bare: "", open: "" };
    withStore((store) => {
      const issueId = store.createIssue(PLANNER, { title: "old" });
      const bare = store.appendTask(PLANNER, { issueId, title: "left in review", state: "in_review" });
      store.updateTask(PLANNER, bare, { reviewMode: "truest" });
      ids = { bare, open: truestTask(store, "waits on its pull request", "https://github.com/o/r/pull/9") };
    });
    const lines = linesUnder(start("s1"), OLD_TASKS_IN_REVIEW_HEADING);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(ids.bare);
    expect(lines[0]).toContain("reopen it with task_start `reopen`");
    expect(lines[0]).not.toContain(ids.open);
  });
});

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
      // The syncer adopts the row tmb made when its pull request opened, then folds the close.
      const remote = store.mirror.remoteOf(SYNCER, "https://github.com/o/r");
      store.mirror.updateMirrored(SYNCER, "pull_request", row.id, { remote, remote_id: "8", state: "closed" });
    });
    for (const session of ["s1", "s2"]) {
      const told = start(session);
      const lines = linesUnder(told, CLOSED_UNMERGED_TASKS_HEADING);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`task ${closed}`);
      expect(lines[0]).toContain("https://github.com/o/r/pull/8");
      expect(lines[0]).toContain("open a new pull request");
      expect(lines[0]).toContain("task_start and `reopen`");
      expect(lines[0]).toContain("abandon it with task_abandon");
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

/** Folds an end of the pull request at `prUrl` into its record row, as the syncer does after adopting the row tmb made. */
function foldEnd(store: Store, prUrl: string, state: "merged" | "closed"): void {
  const row = store.mirror.pullRequestAt(prUrl)!;
  const remote = store.mirror.remoteOf(SYNCER, "https://github.com/o/r");
  store.mirror.updateMirrored(SYNCER, "pull_request", row.id, { remote, remote_id: prUrl.split("/").at(-1)!, state });
}

describe("a truest task whose pull request merged during rework", () => {
  test("is named at every start, open, in review or failed, with the way out; one whose pull request is open or closed is not", () => {
    const named: string[] = [];
    let open = "";
    let closed = "";
    let agile = "";
    withStore((store) => {
      for (const [n, state] of [[1, "in_progress"], [2, "in_review"], [3, "failed"]] as const) {
        const id = truestTask(store, `${state} one`, `https://github.com/o/r/pull/${n}`);
        foldEnd(store, `https://github.com/o/r/pull/${n}`, "merged");
        if (state !== "in_review") store.updateTask(PLANNER, id, { state, move: state === "in_progress" ? { cause: "pull_request_fix", causeRef: null, note: "a fix" } : { cause: "spec_contradictory", causeRef: null, note: "SC1 and SC2 disagree" } });
        named.push(id);
      }
      open = truestTask(store, "still open", "https://github.com/o/r/pull/4");
      closed = truestTask(store, "closed unmerged", "https://github.com/o/r/pull/5");
      foldEnd(store, "https://github.com/o/r/pull/5", "closed");
      const issueId = store.createIssue(PLANNER, { title: "agile" });
      agile = store.appendTask(PLANNER, { issueId, title: "agile one", state: "in_progress" });
      store.updateTask(PLANNER, agile, { prUrl: "https://github.com/o/r/pull/6" });
      foldEnd(store, "https://github.com/o/r/pull/6", "merged");
    });
    for (const session of ["s1", "s2"]) {
      const lines = linesUnder(start(session), MERGED_DURING_REWORK_HEADING);
      expect(lines).toHaveLength(3);
      for (const [i, id] of named.entries()) {
        expect(lines[i]).toContain(`task ${id}`);
        expect(lines[i]).toContain(`https://github.com/o/r/pull/${i + 1} merged`);
        expect(lines[i]).toContain("Carry its work into a new task, or abandon it with task_abandon.");
      }
      for (const other of [open, closed, agile]) expect(lines.join("\n")).not.toContain(other);
    }
  });

  test("a task the merge closed is not named", () => {
    withStore((store) => {
      const id = truestTask(store, "merged one", "https://github.com/o/r/pull/8");
      settleTaskByPullRequest(store, SYNCER, id, "https://github.com/o/r/pull/8", "merged");
      expect(store.getTask(id)!.state).toBe("done");
    });
    expect(start("s1")).not.toContain(MERGED_DURING_REWORK_HEADING);
  });
});

/** A teammate's pull request the syncer brought in, into `base` at `head`, in `state`. */
function teammatePull(store: Store, number: number, state: "open" | "merged", head: string, base = "main"): string {
  const repoId = store.mirror.repoId(SYNCER, ".");
  return store.mirror.createMirrored(SYNCER, "pull_request", {
    url: `https://github.com/o/r/pull/${number}`,
    repo_id: repoId,
    author: "teammate",
    state,
    head_commit: head,
    base_branch: base,
    remote: "github.com/o/r",
    remote_id: `PR${number}`,
  });
}

describe("a pull request merged with no review or waiver on its head (trustmybot/tmb#70)", () => {
  test("is named as a skipped review gate once, at the start after its merge; one waived or merged elsewhere is not", () => {
    let later = "";
    withStore((store) => {
      writeSetting(store, HUMAN, "base_branch", "main");
      teammatePull(store, 20, "merged", "a".repeat(40));
      teammatePull(store, 21, "merged", "b".repeat(40), "release");
      const issueId = store.createIssue(PLANNER, { title: "waived" });
      const taskId = store.appendTask(PLANNER, { issueId, title: "waived one" });
      teammatePull(store, 22, "merged", "c".repeat(40));
      store.recordWaiver(HUMAN, { taskId, commitSha: "c".repeat(40), reason: "hotfix" });
      later = teammatePull(store, 23, "open", "d".repeat(40));
    });
    tick();
    const first = linesUnder(start("s1"), PULL_REQUESTS_ENDED_HEADING);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("https://github.com/o/r/pull/20");
    expect(first[0]).toContain("a".repeat(40));
    expect(first[0]).toContain("a skipped review gate");
    tick();
    withStore((store) => store.mirror.updateMirrored(SYNCER, "pull_request", later, { state: "merged" }));
    tick();
    const second = linesUnder(start("s2"), PULL_REQUESTS_ENDED_HEADING);
    expect(second).toHaveLength(1);
    expect(second[0]).toContain("https://github.com/o/r/pull/23");
    tick();
    expect(start("s3")).not.toContain(PULL_REQUESTS_ENDED_HEADING);
  });
});
