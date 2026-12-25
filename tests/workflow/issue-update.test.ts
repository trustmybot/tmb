// Workflow simulation of an issue update: the planner moves an
// issue to another milestone and rewrites its title and body through issue_update; issue_get
// shows the new values and history shows each change with who made it. An update naming no field
// is refused, and one that changes nothing records nothing. Scripted as tool calls through the
// tool server, with no model.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" };

const { setUpProject, connect, cleanup } = tmbProcesses("tmb-issue-update-");
afterAll(cleanup);

describe("an issue update: each change is recorded with who made it", () => {
  test("a milestone move and a new title and body show in issue_get and in history", async () => {
    const project = setUpProject("true");
    const client = await connect(project);
    try {
      const created = await callJson(client, "issue_create", { title: "Original title", body: "Original body.", milestone: "4. Agile mode" });
      const id = created.id;

      const moved = await callJson(client, "issue_update", { id, milestone: "5. Code graph" });
      expect(moved.changed).toEqual(["milestone"]);
      const rewritten = await callJson(client, "issue_update", { id, title: "Rewritten title", body: "Rewritten body.", milestone: "5. Code graph" });
      expect(rewritten.changed).toEqual(["title", "body"]);

      const read = await callJson(client, "issue_get", { id });
      expect(read.issue).toMatchObject({ id, title: "Rewritten title", body: "Rewritten body.", milestone: "5. Code graph", state: "open" });
      expect(await callJson(client, "issue_list", {})).toMatchObject({ issues: [{ id, title: "Rewritten title", milestone: "5. Code graph" }], total: 1 });

      // Refused: an update naming no field. Recorded as nothing: one that changes nothing.
      expect(await callRefused(client, "issue_update", { id })).toContain("issue_update needs at least one of state, status, title, body, milestone, priority, type, labels, assignees, link, unlink, repo");
      expect((await callJson(client, "issue_update", { id, title: "Rewritten title" })).changed).toEqual([]);

      const events = await callJson<any[]>(client, "issue_history", { id });
      expect(events.map((event) => [event.type, event.data, event.actor])).toEqual([
        // No type, priority or area: the issue is created with the triage mark (docs/architecture/ISSUES.md).
        // The milestone is named by title and recorded as the milestones row of the issue's repo (decision 01M902CCS99MF4A471FYVSQSQA).
        // The body has no attribution line, so it is the planner's own; the host "test" has no model family.
        ["created", { title: "Original title", body: "Original body.", milestone_id: expect.any(String), labels: ["status/triage"], repo_id: expect.any(String), status: "backlog", status_category: "backlog", decided_by: "planner", agent_family: null }, PLANNER],
        ["updated", { milestone_id: expect.any(String) }, PLANNER],
        ["updated", { title: "Rewritten title", body: "Rewritten body." }, PLANNER],
      ]);
    } finally {
      await client.close();
    }
  });
});
