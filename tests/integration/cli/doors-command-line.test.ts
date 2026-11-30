// The command line reads the record an agent writes through the tool server, and keeps no
// command that writes an issue: one record, two doors. Run as separate processes.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { callJson, connect, newGitProject, openScratch, removeScratch, run, tmb, tmbJson } from "./doors-harness.ts";
import { runningName } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

beforeAll(openScratch);
afterAll(removeScratch);

describe("command line", () => {
  test("reads the record an agent writes, and keeps no command that writes an issue", async () => {
    const project = newGitProject();
    tmb(["init"], project);
    tmb(["onboard", "--yes"], project);

    const client = await connect(project);
    let id: string;
    try {
      id = (await callJson(client, "issue_create", { title: "Command line issue", body: "Written by the planner", milestone: "Level 1" })).id;
      await callJson(client, "discussion_append", { issue_id: id, kind: "decision", body: "Pick the plain way" });
    } finally {
      await client.close();
    }
    expect(tmb(["issue", "list"], project)).toContain(`${id}  open    Command line issue  [Level 1]`);
    expect(tmbJson(["issue", "list", "--state", "closed"], project)).toEqual({ issues: [], total: 0 });
    const shown = tmbJson(["issue", "show", id], project);
    expect(shown.issue.createdBy).toEqual({ kind: "agent", role: "planner", host: "test" });
    expect(shown.newestDecision.body).toBe("Pick the plain way");
    expect(tmb(["issue", "show", id], project)).toContain("Decision in force: Pick the plain way");

    expect(tmb(["search", "plain"], project)).toContain(id);
    expect(tmbJson<any[]>(["search", "plain"], project)[0].issueId).toBe(id);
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
    tmb(["onboard", "--yes"], project);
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

describe("one record, two doors", () => {
  test("a record written through one door reads back through the other", async () => {
    const project = newGitProject();
    tmb(["init"], project);
    tmb(["onboard", "--yes"], project);
    const client = await connect(project);
    let created: any;
    let agentNote: any;
    try {
      created = await callJson(client, "issue_create", { title: "Written by an agent" });
      const detail = await callJson(client, "issue_get", { id: created.id });
      expect(detail.issue).toMatchObject({ title: "Written by an agent", createdBy: { kind: "agent", role: "planner" } });
      agentNote = await callJson(client, "discussion_append", { issue_id: created.id, kind: "note", body: "Written by an agent", role: "planner" });
    } finally {
      await client.close();
    }

    const shown = tmbJson(["issue", "show", created.id], project);
    expect(shown.discussions).toEqual([agentNote]);
    expect(shown.discussions[0].createdBy).toEqual({ kind: "agent", role: "planner", host: "test" });
  });
});
