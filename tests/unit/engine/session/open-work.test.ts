// A new session is told the open work in the record, and each extension whose wiring failed, so a
// broken install is never silent (trustmybot/tmb#468, TRAJECTORY.md `extensions` Edge case 1).
// Each open task's line names the host session that started the task (trustmybot/tmb#63).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { memoisedTipOf, missingRequiredSection, OPEN_WORK_MAX, openWork } from "../../../../src/engine/session/index.ts";
import { writeSetting } from "../../../../src/engine/workspace/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const HUMAN: Actor = { kind: "human" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-open-work-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const taskLine = (taskId: string) => openWork(store, OPEN_WORK_MAX).split("\n").find((line) => line.startsWith(`- ${taskId} `));

describe("the open tasks at session start", () => {
  test("a task started in a session names that session's host id", () => {
    const session = store.openSession({ host: "claude-code", hostSessionId: "host-session-7", role: "planner" });
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask({ kind: "agent", role: "planner", host: "claude-code", session }, { issueId: issue, title: "Work", state: "in_progress" });
    expect(taskLine(task)).toBe(`- ${task} Work (issue ${issue}, worktree none) (session host-session-7)`);
  });

  test("a task with no session keeps its line unchanged", () => {
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask(PLANNER, { issueId: issue, title: "Work", state: "in_progress" });
    expect(taskLine(task)).toBe(`- ${task} Work (issue ${issue}, worktree none)`);
  });
});

describe("issues assigned to someone else at session start (trustmybot/tmb#411)", () => {
  const issueLine = (issueId: string) => openWork(store, OPEN_WORK_MAX).split("\n").find((line) => line.startsWith(`- ${issueId} `));

  test("with the account set, an issue assigned only to others is marked with its assignees", () => {
    writeSetting(store, HUMAN, "account", "carol");
    const issue = store.createIssue(PLANNER, { title: "Theirs", assignees: ["alice", "bob"] });
    expect(issueLine(issue)).toBe(`- ${issue} Theirs (assigned to alice, bob)`);
  });

  test("an issue assigned to the account, in another case, or to no one is not marked", () => {
    writeSetting(store, HUMAN, "account", "carol");
    const mine = store.createIssue(PLANNER, { title: "Mine", assignees: ["alice", "Carol"] });
    const nobody = store.createIssue(PLANNER, { title: "Nobody's" });
    expect(issueLine(mine)).toBe(`- ${mine} Mine`);
    expect(issueLine(nobody)).toBe(`- ${nobody} Nobody's`);
  });

  test("an issue assigned to any login of the account is not marked", () => {
    writeSetting(store, HUMAN, "account", ["dave", "carol"]);
    const mine = store.createIssue(PLANNER, { title: "Mine", assignees: ["alice", "Carol"] });
    expect(issueLine(mine)).toBe(`- ${mine} Mine`);
  });

  test("with the account unset, an assigned issue's line is unchanged", () => {
    const issue = store.createIssue(PLANNER, { title: "Theirs", assignees: ["alice"] });
    expect(issueLine(issue)).toBe(`- ${issue} Theirs`);
  });
});

describe("broken extensions at session start (trustmybot/tmb#468)", () => {
  test("lists each broken extension on its own line with its kind, name and source", () => {
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null, broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "tool_server", name: "db", source: "npm:db-mcp@2.1.0", broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null }, HUMAN);
    const removed = store.recordExtensionInstall({ kind: "host_plugin", name: "theme", source: null, broken: true }, HUMAN);
    store.markExtensionRemoved(removed.id, HUMAN);

    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toContain("Broken extensions");
    const lines = told.split("\n").filter((line) => /^- (agent|skill|tool_server|host_plugin) /.test(line));
    expect(lines).toEqual(["- agent designer (source written in the project)", "- tool_server db (source npm:db-mcp@2.1.0)"]);
  });

  test("says nothing of extensions when none is broken", () => {
    const none = openWork(store, OPEN_WORK_MAX);
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN);
    const fixed = store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null, broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null }, HUMAN);
    expect(store.getExtension(fixed.id)!.state).toBe("installed");
    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toBe(none);
    expect(told).not.toContain("xtension");
  });
});

describe("open tasks and broken extensions together", () => {
  test("a task's line names its session and each broken extension keeps its own line", () => {
    const session = store.openSession({ host: "claude-code", hostSessionId: "host-session-9", role: "planner" });
    const issue = store.createIssue(PLANNER, { title: "Goal" });
    const task = store.appendTask({ kind: "agent", role: "planner", host: "claude-code", session }, { issueId: issue, title: "Work", state: "in_progress" });
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null, broken: true }, HUMAN);

    const lines = openWork(store, OPEN_WORK_MAX).split("\n");
    expect(lines).toContain(`- ${task} Work (issue ${issue}, worktree none) (session host-session-9)`);
    expect(lines).toContain("- agent designer (source written in the project)");
  });
});

describe("open feature branches at session start (IP-3, IP-7, IP-8)", () => {
  const HEADING = "Open feature branches, oldest first:";
  const featureLine = (name: string, told = openWork(store, OPEN_WORK_MAX)) => told.split("\n").find((line) => line.startsWith(`- ${name} `));
  const feature = (name: string) => store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: "0".repeat(40) });
  const sha = (digit: number) => `${digit}`.repeat(40);
  /** Reads each branch at its newest done task's commit, as git would after that task's close. */
  const branchAtNewestTask = () => memoisedTipOf(store, (each) => store.listFeatureTasks(each.id).filter((task) => task.state === "done").at(-1)?.commitSha ?? null);

  test("the section is absent when no feature branch is open", () => {
    expect(openWork(store, OPEN_WORK_MAX)).not.toContain(HEADING);
  });

  test("a feature with two tasks serving an issue names the issue, the goal above it with its newest decision, and the task counts", () => {
    const goal = store.createIssue(HUMAN, { title: "Grow the audience" });
    const leaf = store.createIssue(HUMAN, { title: "Index titles" });
    store.linkIssues(leaf, "parent", goal, HUMAN);
    store.appendComment(HUMAN, { issueId: goal, kind: "decision", body: "Old goal" });
    store.appendComment(HUMAN, { issueId: goal, kind: "decision", body: "Reach 1,000 users" });
    const featureId = feature("feat/search");
    store.appendTask(HUMAN, { issueId: leaf, title: "first", state: "done", featureId, commitSha: sha(1) });
    store.appendTask(HUMAN, { issueId: leaf, title: "second", state: "in_progress", featureId });

    const told = openWork(store, OPEN_WORK_MAX, branchAtNewestTask());
    expect(told).toContain(HEADING);
    expect(told.indexOf(HEADING)).toBeGreaterThan(told.indexOf("Open tasks, oldest first"));
    expect(featureLine("feat/search", told)).toBe(
      `- feat/search (repo project folder): issues: issue ${leaf} Index titles (goal: ${goal} Grow the audience, decision: Reach 1,000 users); ` +
        `tasks: 1 done, 1 in progress, 0 failed, 0 in review; tip ${sha(1).slice(0, 12)} not yet reviewed; blocked: none; feature_brief shows its next step`,
    );
  });

  test("an issue with no parent has no goal, and a parent with no decision gives its title alone", () => {
    const alone = store.createIssue(HUMAN, { title: "Alone" });
    const parent = store.createIssue(HUMAN, { title: "Parent" });
    const child = store.createIssue(HUMAN, { title: "Child" });
    store.linkIssues(child, "parent", parent, HUMAN);
    const featureId = feature("feat/two");
    store.appendTask(HUMAN, { issueId: alone, title: "a", state: "in_progress", featureId });
    store.appendTask(HUMAN, { issueId: child, title: "b", state: "in_progress", featureId });
    expect(featureLine("feat/two")).toContain(`issues: issue ${alone} Alone (goal: none), issue ${child} Child (goal: ${parent} Parent);`);
  });

  test("a passing review or a Human waiver at the tip holds it; a review of an older commit does not", () => {
    const issueId = store.createIssue(HUMAN, { title: "Work" });
    const reviewed = feature("feat/reviewed");
    store.appendTask(HUMAN, { issueId, title: "t", state: "done", featureId: reviewed, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId: reviewed, commitSha: sha(1), verdict: "pass" });
    const waived = feature("feat/waived");
    store.appendTask(HUMAN, { issueId, title: "t", state: "done", featureId: waived, commitSha: sha(2) });
    store.recordWaiver(HUMAN, { featureId: waived, commitSha: sha(2), reason: "trivial" });
    const moved = feature("feat/moved");
    store.appendTask(HUMAN, { issueId, title: "t", state: "done", featureId: moved, commitSha: sha(3) });
    store.appendReview(HUMAN, { featureId: moved, commitSha: sha(3), verdict: "pass" });
    store.appendTask(HUMAN, { issueId, title: "t2", state: "done", featureId: moved, commitSha: sha(4) });

    const told = openWork(store, OPEN_WORK_MAX, branchAtNewestTask());
    expect(featureLine("feat/reviewed", told)).toContain(`tip ${sha(1).slice(0, 12)} passed review;`);
    expect(featureLine("feat/waived", told)).toContain(`tip ${sha(2).slice(0, 12)} waived by the Human;`);
    expect(featureLine("feat/moved", told)).toContain(`tip ${sha(4).slice(0, 12)} not yet reviewed;`);
  });

  test("the tip the session start reads from git decides the review state over the record's newest task commit", () => {
    const issueId = store.createIssue(HUMAN, { title: "Work" });
    const featureId = feature("feat/merged-base");
    store.appendTask(HUMAN, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(5), verdict: "pass" });
    expect(featureLine("feat/merged-base", openWork(store, OPEN_WORK_MAX, memoisedTipOf(store, () => sha(5))))).toContain(`tip ${sha(5).slice(0, 12)} passed review;`);
    expect(featureLine("feat/merged-base", openWork(store, OPEN_WORK_MAX, memoisedTipOf(store, () => null)))).toContain(
      `tip unread; its last recorded task commit ${sha(1).slice(0, 12)} not yet reviewed (historical, not current coverage);`,
    );
  });

  test("with the tip unread, the last recorded task commit's review is historical, never current coverage", () => {
    const issueId = store.createIssue(HUMAN, { title: "Work" });
    const featureId = feature("feat/unread");
    store.appendTask(HUMAN, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
    store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "pass" });
    const line = featureLine("feat/unread", openWork(store, OPEN_WORK_MAX, memoisedTipOf(store, () => null)))!;
    expect(line).toContain(`tip unread; its last recorded task commit ${sha(1).slice(0, 12)} passed review (historical, not current coverage);`);
    expect(line).not.toContain(`${sha(1).slice(0, 12)} passed review;`);
  });

  test("a reviewed tip that does not hold its base's head, or whose base cannot be read, says so", () => {
    const issueId = store.createIssue(HUMAN, { title: "Work" });
    for (const name of ["feat/moved", "feat/unread-base"]) {
      const featureId = feature(name);
      store.appendTask(HUMAN, { issueId, title: "t", state: "done", featureId, commitSha: sha(1) });
      store.appendReview(HUMAN, { featureId, commitSha: sha(1), verdict: "pass" });
    }
    const told = openWork(store, OPEN_WORK_MAX, memoisedTipOf(store, () => sha(1), (feature) => (feature.name === "feat/moved" ? false : null)));
    expect(featureLine("feat/moved", told)).toContain(`tip ${sha(1).slice(0, 12)} passed review, base moved since the review: merge it into the branch;`);
    expect(featureLine("feat/unread-base", told)).toContain(`tip ${sha(1).slice(0, 12)} passed review, its base could not be read;`);
  });

  test("an open issue blocked by an open issue is named; one whose blocker closed is not", () => {
    const blocker = store.createIssue(HUMAN, { title: "Blocker" });
    const blocked = store.createIssue(HUMAN, { title: "Waits" });
    store.linkIssues(blocked, "blocked_by", blocker, HUMAN);
    const featureId = feature("feat/blocked");
    store.appendTask(HUMAN, { issueId: blocked, title: "t", state: "in_progress", featureId });
    expect(featureLine("feat/blocked")).toContain(`blocked: ${blocked} Waits;`);

    store.updateIssue(HUMAN, blocker, { state: "closed" });
    expect(featureLine("feat/blocked")).toContain("blocked: none;");
  });

  test("a branch waiting on another through a blocked_by link names it with the stage and the link; an unset stage says uncertain (IP-13)", () => {
    const upstream = store.createIssue(HUMAN, { title: "Upstream" });
    const downstream = store.createIssue(HUMAN, { title: "Downstream" });
    const other = store.createIssue(HUMAN, { title: "Other" });
    store.linkIssues(downstream, "blocked_by", upstream, HUMAN, "integration");
    store.linkIssues(downstream, "blocked_by", other, HUMAN);
    const waiting = feature("feat/waiting");
    store.appendTask(HUMAN, { issueId: downstream, title: "t", state: "in_progress", featureId: waiting });
    const x = feature("feat/x");
    const y = feature("feat/y");
    store.appendTask(HUMAN, { issueId: upstream, title: "u", state: "in_progress", featureId: x });
    store.appendTask(HUMAN, { issueId: other, title: "o", state: "in_progress", featureId: y });
    expect(featureLine("feat/waiting")).toContain(
      `; waits on feat/x for integration (issue ${downstream} blocked by ${upstream}), waits on feat/y, uncertain stage (issue ${downstream} blocked by ${other}); feature_brief shows its next step`,
    );
    expect(featureLine("feat/x")).not.toContain("waits on");

    store.updateIssue(HUMAN, upstream, { state: "closed" });
    store.updateIssue(HUMAN, other, { state: "closed" });
    expect(featureLine("feat/waiting")).toContain("waits on feat/x for integration");
    store.updateFeature(HUMAN, x, { state: "merged" });
    store.updateFeature(HUMAN, y, { state: "merged" });
    expect(featureLine("feat/waiting")).not.toContain("waits on");
  });

  test("never names a merged, closed or abandoned feature branch, and lists approved and pr_open ones", () => {
    const issueId = store.createIssue(HUMAN, { title: "Work" });
    for (const state of ["open", "approved", "pr_open", "merged", "closed", "abandoned"]) {
      const featureId = feature(`feat/${state}`);
      if (state !== "open") store.updateFeature(HUMAN, featureId, { state });
      store.appendTask(HUMAN, { issueId, title: state, state: "done", featureId, commitSha: sha(1) });
    }
    const told = openWork(store, OPEN_WORK_MAX);
    for (const state of ["open", "approved", "pr_open"]) expect(featureLine(`feat/${state}`, told)).toBeDefined();
    for (const state of ["merged", "closed", "abandoned"]) expect(told).not.toContain(`feat/${state}`);
  });

  test("past the cap, the oldest are listed and the newer ones counted", () => {
    const names = [0, 1, 2].map((i) => `feat/f${i}`);
    for (const name of names) feature(name);
    const told = openWork(store, 2);
    expect(featureLine(names[0]!, told)).toBeDefined();
    expect(featureLine(names[1]!, told)).toBeDefined();
    expect(featureLine(names[2]!, told)).toBeUndefined();
    expect(told).toContain("- …and 1 newer open feature branches; feature_list shows them all.");
  });

  test("a feature with no task yet says so and has no commit to review", () => {
    feature("feat/empty");
    expect(featureLine("feat/empty")).toBe(
      "- feat/empty (repo project folder): issues: no issue yet; tasks: 0 done, 0 in progress, 0 failed, 0 in review; no commit to review yet; blocked: none; feature_brief shows its next step",
    );
  });
});

describe("openWork reads each feature branch's tip once", () => {
  test("a counting tipOf is called at most once per feature across builds that share one memoised reader", () => {
    store.createFeature(HUMAN, { name: "feat/one", baseBranch: "main", baseCommit: "0".repeat(40) });
    const calls = new Map<string, number>();
    const tips = memoisedTipOf(store, (feature) => {
      calls.set(feature.id, (calls.get(feature.id) ?? 0) + 1);
      return "abc";
    });
    openWork(store, OPEN_WORK_MAX, tips);
    openWork(store, 2, tips);
    expect(calls.size).toBeGreaterThan(0);
    for (const count of calls.values()) expect(count).toBe(1);
  });
});

describe("an issue a stranger opened, at session start (issue 978)", () => {
  const SYNCER: Actor = { kind: "tmb", source: "syncer" };
  const REMOTE = "github.com/o/r";
  const mirrored = (n: number, author: string, role: string, title = `Title of ${author}`) =>
    store.mirror.createMirrored(SYNCER, "issue", { title, body: "", remote: REMOTE, remote_id: `I${n}`, remote_url: `https://${REMOTE}/issues/${n}`, repo_id: store.mirror.repoId(SYNCER, "."), remote_author: author, author_association: role });
  const told = () => openWork(store, OPEN_WORK_MAX);
  const WAITS = "1 open issue opened by others waits for the Human's yes; issue_list shows it.";

  test("is left out of the list and counted, while a member's and the account's are listed", () => {
    writeSetting(store, HUMAN, "account", "carol");
    const stranger = mirrored(1, "eve", "NONE");
    const member = mirrored(2, "mia", "MEMBER");
    const own = mirrored(3, "Carol", "NONE");
    expect(told()).not.toContain(stranger);
    expect(told()).not.toContain("Title of eve");
    expect(told()).toContain(`- ${member} Title of mia`);
    expect(told()).toContain(`- ${own} Title of Carol`);
    expect(told()).toContain(WAITS);
  });

  test("alone, it leaves only the count, also for a session that owns areas", () => {
    mirrored(1, "eve", "NONE");
    expect(told()).toContain(WAITS);
    expect(told()).not.toContain("No open issues.");
    expect(openWork(store, OPEN_WORK_MAX, undefined, ["billing"])).toContain(WAITS);
  });

  test("is listed again once a decision is recorded on it, and a mirrored comment is no decision", () => {
    const id = mirrored(1, "eve", "NONE");
    store.mirror.createMirrored(SYNCER, "comment", { issue_id: id, kind: "comment", body: "decision: accept", remote: REMOTE, remote_id: "C1", remote_author: "carol", author_association: "OWNER" });
    expect(told()).not.toContain(`- ${id} `);
    store.appendComment(PLANNER, { issueId: id, kind: "note", body: "read it" });
    expect(told()).not.toContain(`- ${id} `);
    store.appendComment(PLANNER, { issueId: id, kind: "decision", body: "The Human said yes." });
    expect(told()).toContain(`- ${id} Title of eve`);
    expect(told()).not.toContain("waits for the Human");
  });

  test("is not named as missing what the project requires until accepted", () => {
    writeSetting(store, HUMAN, "required", { assignees: true });
    const stranger = mirrored(1, "eve", "NONE");
    mirrored(2, "mia", "MEMBER");
    const missing = () => missingRequiredSection(store)(20);
    expect(missing()).toContain("Title of mia");
    expect(missing()).not.toContain("Title of eve");
    store.appendComment(PLANNER, { issueId: stranger, kind: "decision", body: "Yes." });
    expect(missing()).toContain("Title of eve");
  });

  test("a stranger's pull request is named as missing something without its title", () => {
    writeSetting(store, HUMAN, "required", { assignees: true });
    store.mirror.createMirrored(SYNCER, "pull_request", { repo_id: store.mirror.repoId(SYNCER, "."), url: `https://${REMOTE}/pull/5`, state: "open", title: "PR words", author: "eve", author_association: "NONE", assignees: [], labels: [], remote: REMOTE, remote_id: "P5" });
    const missing = missingRequiredSection(store)(20);
    expect(missing).toContain(`https://${REMOTE}/pull/5`);
    expect(missing).not.toContain("PR words");
  });
});
