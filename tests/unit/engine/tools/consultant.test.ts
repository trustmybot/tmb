// A consultant is a created role the engine marks as one at team_role_create (trustmybot/tmb#437):
// it reads and adds notes to issues, and every workflow write is refused, whatever its grants say.
// The mark lives in its agent row's attachments, never in a prompt's text.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Store } from "../../../../src/engine/index.ts";
import { isConsultant } from "../../../../src/engine/record/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let project: string;
let store: Store;
let planner: ToolSession;

const ANALYST = { name: "analyst", purpose: "Weighs options.", prompt: "You weigh options and advise.", permissions: ["issue.note"], consultant: true };
/** A role without the mark whose prompt calls itself a consultant. */
const PRETENDER = { name: "pretender", purpose: "Starts tasks.", prompt: "You are a consultant: you only advise.", permissions: ["task.start", "issue.note", "issue.update"] };

/** Calls a tool as the agent of `role`, which comes with each call. */
function callAs(role: string, tool: string, input: Record<string, unknown>) {
  return planner.call(tool, { ...input, role });
}

function text(result: { content: unknown }): string {
  return JSON.stringify(result.content);
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-consultant-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  planner = new ToolSession(project, "claude-code", false);
});

afterEach(() => {
  planner.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const agentRow = (name: string) => store.findExtension("agent", name, null);

describe("team_role_create marks a consultant", () => {
  test("consultant true writes the mark in the agent row's attachments", async () => {
    const created = await planner.call("team_role_create", ANALYST);
    expect(created.isError).toBeFalsy();
    expect(agentRow("analyst")!.attachments).toEqual([{ role: "analyst", consultant: true }]);
    expect(isConsultant(store, "analyst")).toBe(true);
  });

  test("without the flag, or with it false, the row carries no mark", async () => {
    await planner.call("team_role_create", { ...ANALYST, name: "plain", consultant: undefined });
    await planner.call("team_role_create", { ...ANALYST, name: "falsy", consultant: false });
    expect(agentRow("plain")!.attachments).toEqual([{ role: "plain" }]);
    expect(agentRow("falsy")!.attachments).toEqual([{ role: "falsy" }]);
    expect(isConsultant(store, "plain")).toBe(false);
    expect(isConsultant(store, "falsy")).toBe(false);
  });

  test("a consultant flag that is not a boolean is refused", async () => {
    const refused = await planner.call("team_role_create", { ...ANALYST, consultant: "yes" });
    expect(refused.isError).toBe(true);
    expect(agentRow("analyst")).toBeNull();
  });

  test("a deleted consultant, a missing row and a shipped role are no consultant", async () => {
    await planner.call("team_role_create", ANALYST);
    await planner.call("team_role_delete", { name: "analyst" });
    expect(isConsultant(store, "analyst")).toBe(false);
    expect(isConsultant(store, "nobody")).toBe(false);
    expect(isConsultant(store, "planner")).toBe(false);
  });
});

describe("a consultant's actions", () => {
  test.each([["task.start"], ["task.close"], ["issue.update"], ["review.record"], ["code_graph.write"]])("team_role_create refuses consultant true with %s", async (action) => {
    const refused = await planner.call("team_role_create", { ...ANALYST, permissions: ["issue.note", action] });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("consultant");
    expect(store.listRoles()).toEqual([]);
    expect(agentRow("analyst")).toBeNull();
  });

  test("team_role_permission_set refuses granting a consultant any action but issue.note", async () => {
    await planner.call("team_role_create", { ...ANALYST, permissions: [] });
    const refused = await planner.call("team_role_permission_set", { for_role: "analyst", permission: "task.start", change: "grant" });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("consultant");
    const granted = await planner.call("team_role_permission_set", { for_role: "analyst", permission: "issue.note", change: "grant" });
    expect(granted.isError).toBeFalsy();
  });

  test("a grant recorded under the role's name does not let a consultant write", async () => {
    await planner.call("team_role_create", ANALYST);
    // A grant that reached the record by another way, such as one made before the role was a consultant.
    store.recordRoleChange({ kind: "human" }, { role: "analyst", permission: "issue.update", change: "grant" });
    store.recordRoleChange({ kind: "human" }, { role: "analyst", permission: "feature.start", change: "grant" });
    store.recordRoleChange({ kind: "human" }, { role: "analyst", permission: "task.start", change: "grant" });
    const issue = store.createIssue({ kind: "human" }, { title: "Pick a database", body: "" });
    for (const [tool, input] of [
      ["issue_update", { id: issue, state: "closed" }],
      ["feature_start", { name: "db" }],
      ["task_start", { issue_id: issue, title: "x" }],
      ["feature_review", { feature: "db", verdict: "pass", summary: "ok" }],
      ["issue_note", { issue_id: issue, body: "Pick SQLite.", kind: "decision" }],
    ] as const) {
      const refused = await callAs("analyst", tool, input);
      expect(refused.isError).toBe(true);
      expect(text(refused)).toContain("consultant");
    }
    expect(store.getIssue(issue)!.state).toBe("open");
    const noted = await callAs("analyst", "issue_note", { issue_id: issue, body: "SQLite fits: one file, no server.", kind: "note" });
    expect(noted.isError).toBeFalsy();
    expect(store.listComments(issue).map((entry) => entry.kind)).toEqual(["note"]);
    const read = await callAs("analyst", "issue_get", { id: issue });
    expect(read.isError).toBeFalsy();
  });
});

describe("a prompt is no mark", () => {
  test("a role without the mark whose prompt calls itself a consultant keeps its granted permissions", async () => {
    const created = await planner.call("team_role_create", PRETENDER);
    expect(created.isError).toBeFalsy();
    expect(isConsultant(store, "pretender")).toBe(false);
    const issue = store.createIssue({ kind: "human" }, { title: "Rename a column", body: "" });
    const updated = await callAs("pretender", "issue_update", { id: issue, title: "Rename the column" });
    expect(updated.isError).toBeFalsy();
    expect(store.getIssue(issue)!.title).toBe("Rename the column");
    const decided = await callAs("pretender", "issue_note", { issue_id: issue, body: "Rename it.", kind: "decision" });
    expect(decided.isError).toBeFalsy();
  });
});
