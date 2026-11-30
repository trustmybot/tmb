// A grant or revoke through the tool server rewrites the host's agent files at once, so the
// role's agent file denies exactly the tmb tools its actions no longer allow; a change that
// changes nothing leaves them as they are.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { openProjectStore, type Store, subagentRolesOf } from "../../../../src/engine/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;
let store: Store;
let session: ToolSession;

const workerFile = () => path.join(project, ".claude", "agents", "worker.md");
/** The worker's disallowedTools line, or "" when it has none. */
const deniedLine = () => readFileSync(workerFile(), "utf8").split("\n").find((line) => line.startsWith("disallowedTools:")) ?? "";
const text = (result: Awaited<ReturnType<ToolSession["call"]>>) => (result.content[0] as { text: string }).text;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-agent-files-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  adapter.writeRoles(project, subagentRolesOf(store));
  // The same listener tmb mcp hands the server for the Claude Code host.
  session = new ToolSession(project, "claude-code", false, undefined, undefined, (dir, roles) => void adapter.writeRoles(dir, roles));
});

afterEach(() => {
  session.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("team_role_change and the agent files", () => {
  test("a grant stops the worker's agent file denying the tool, and a revoke denies it again", async () => {
    expect(deniedLine()).toContain("mcp__tmb__task_drop");

    const granted = await session.call("team_role_change", { for_role: "worker", action: "task.drop", change: "grant" });
    expect(granted.isError).toBeFalsy();
    expect(deniedLine()).not.toContain("mcp__tmb__task_drop");

    const revoked = await session.call("team_role_change", { for_role: "worker", action: "task.drop", change: "revoke" });
    expect(revoked.isError).toBeFalsy();
    expect(deniedLine()).toContain("mcp__tmb__task_drop");
  });

  test("a grant that changes nothing leaves the agent files as they are", async () => {
    await session.call("team_role_change", { for_role: "worker", action: "task.drop", change: "grant" });
    // An edit a rewrite would undo shows whether the files were written again.
    const edited = `${readFileSync(workerFile(), "utf8")}\nEdited after the grant.\n`;
    writeFileSync(workerFile(), edited);

    const again = await session.call("team_role_change", { for_role: "worker", action: "task.drop", change: "grant" });
    expect(JSON.parse(text(again)).changed).toBe(false);
    expect(readFileSync(workerFile(), "utf8")).toBe(edited);
  });

  test("a role the project created gets its agent file rewritten on a grant too", async () => {
    await session.call("team_role_create", { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", actions: [] });
    const designerDenied = () => readFileSync(path.join(project, ".claude", "agents", "designer.md"), "utf8").split("\n").find((line) => line.startsWith("disallowedTools:")) ?? "";
    expect(designerDenied()).toContain("mcp__tmb__issue_note");

    const granted = await session.call("team_role_change", { for_role: "designer", action: "issue.note", change: "grant" });
    expect(granted.isError).toBeFalsy();
    expect(designerDenied()).not.toContain("mcp__tmb__issue_note");
  });

  test("a former action name is refused with the name it has now", async () => {
    const refused = await session.call("team_role_change", { for_role: "worker", action: "graph.write", change: "grant" });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("graph.write is now code_graph.write");
  });
});
