// The command line reads the record an agent writes through the tool server, and keeps no
// command that writes an issue: one record, two entry points. Run as separate processes.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { callJson, connect, human, newGitProject, openScratch, removeScratch, run, tmb, tmbJson, writeBaseBranch } from "./entry-points-harness.ts";
import { CHECKSUM_LINE_PREFIX } from "../../../src/adapters/claude-code/host.ts";
import { withTmbChecksum } from "../../../src/adapters/claude-code/role-files.ts";
import { type IssueList, runningName, type ShownHit } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);

beforeAll(openScratch);
afterAll(removeScratch);

describe("command line", () => {
  test("reads the record an agent writes, and keeps no command that writes an issue", async () => {
    const project = newGitProject();
    tmb(["init"], project);
    writeBaseBranch(project);

    const client = await connect(project);
    let id: string;
    try {
      id = (await callJson(client, "issue_create", { title: "Command line issue", body: "Written by the planner", milestone: "Level 1" })).id;
      await callJson(client, "issue_note", { issue_id: id, kind: "decision", body: "Pick the plain way" });
    } finally {
      await client.close();
    }
    const listed = tmb(["issue", "list"], project);
    expect(listed).toContain("Command line issue  backlog  [Level 1]");
    expect(listed).not.toContain(id);
    expect(tmbJson<IssueList>(["issue", "list"], project)).toMatchObject({
      issues: [{ id, title: "Command line issue", status: "backlog", milestone: "Level 1" }],
      total: 1,
    });
    expect(tmbJson(["issue", "list", "--state", "closed"], project)).toEqual({ issues: [], total: 0 });
    const shown = tmbJson(["issue", "show", id], project);
    expect(shown.issue.createdBy).toEqual({ kind: "agent", role: "planner", host: "test" });
    expect(shown.newestDecision.body).toBe("Pick the plain way");
    expect(tmb(["issue", "show", id], project)).toContain("Newest decision by planner: Pick the plain way");

    const found = tmb(["search", "plain"], project);
    expect(found).toContain("Command line issue");
    expect(found).toContain("Pick the plain way");
    expect(found).not.toContain(id);
    expect(tmbJson<{ issues: ShownHit[] }>(["search", "plain"], project).issues[0]).toMatchObject({
      issueId: id,
      title: "Command line issue",
    });
    expect(tmbJson<any[]>(["history", id], project).map((event) => event.data.state ?? "created")).toEqual(["created"]);

    // The planner writes issues, notes, features and tasks with its tools; the Human reads them.
    for (const args of [["issue", "create", "x"], ["issue", "close", id], ["issue", "reopen", id], ["note", id, "x"], ["feature", "start", "feat/x"], ["task", "close", "T-1"]]) {
      expect(run(args, project).status).toBe(2);
    }
  });

  test("refuses bad input with what is allowed, and a project with no record", () => {
    const project = newGitProject();
    const missing = run(["issue", "list"], project);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain(`${runningName()} init`);

    tmb(["init"], project);
    writeBaseBranch(project);
    const badState = run(["issue", "list", "--state", "done"], project);
    expect(badState.status).toBe(1);
    expect(badState.stderr).toContain("state must be one of open, closed, all");
    const badOffset = run(["issue", "list", "--offset", "two"], project);
    expect(badOffset.status).toBe(2);
    expect(badOffset.stderr).toContain("--offset takes a whole number, got two");
    const badFlag = run(["issue", "list", "--colour", "red"], project);
    expect(badFlag.status).toBe(2);
    expect(badFlag.stderr).toContain("--colour");
  });
});

describe("tmb role grant and revoke", () => {
  test("rewrite the agent files at once, leave them as they are when nothing changed, and name a former permission's new name", () => {
    const project = newGitProject();
    tmb(["init"], project);
    writeBaseBranch(project);
    const workerFile = path.join(project, ".claude", "agents", "worker.md");
    const denied = () => readFileSync(workerFile, "utf8").split("\n").find((line) => line.startsWith("disallowedTools:")) ?? "";
    expect(denied()).toContain("mcp__tmb__task_abandon");

    expect(human(["role", "grant", "worker", "task.abandon"], project)).toContain("Granted task.abandon to worker.");
    expect(denied()).not.toContain("mcp__tmb__task_abandon");

    // tmb keeps an agent file the Human edited, so the file is made stale instead: text tmb no longer
    // writes, under a checksum that matches it, which any rewrite would replace.
    const unchecked = readFileSync(workerFile, "utf8").split("\n").filter((line) => !line.startsWith(CHECKSUM_LINE_PREFIX)).join("\n");
    const stale = withTmbChecksum(`${unchecked}\nText tmb no longer writes.\n`);
    writeFileSync(workerFile, stale);
    expect(human(["role", "grant", "worker", "task.abandon"], project)).toContain("worker already holds task.abandon; nothing was recorded.");
    expect(readFileSync(workerFile, "utf8")).toBe(stale);

    expect(human(["role", "revoke", "worker", "task.abandon"], project)).toContain("Revoked task.abandon from worker.");
    expect(denied()).toContain("mcp__tmb__task_abandon");

    expect(() => human(["role", "grant", "worker", "graph.write"], project)).toThrow("graph.write is now code_graph.write");
  }, 90_000);
});

describe("one record, two entry points", () => {
  test("a record written through one entry point reads back through the other", async () => {
    const project = newGitProject();
    tmb(["init"], project);
    writeBaseBranch(project);
    const client = await connect(project);
    let created: any;
    let agentNote: any;
    try {
      created = await callJson(client, "issue_create", { title: "Written by an agent" });
      const detail = await callJson(client, "issue_get", { id: created.id });
      expect(detail.issue).toMatchObject({ title: "Written by an agent", createdBy: { kind: "agent", role: "planner" } });
      agentNote = await callJson(client, "issue_note", { issue_id: created.id, kind: "note", body: "Written by an agent", role: "planner" });
    } finally {
      await client.close();
    }

    const shown = tmbJson(["issue", "show", created.id], project);
    expect(shown.comments).toEqual([agentNote]);
    expect(shown.comments[0].createdBy).toEqual({ kind: "agent", role: "planner", host: "test" });
  });
});
