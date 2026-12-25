// A grant or revoke through the tool server rewrites the host's agent files at once, so the
// role's agent file denies exactly the tmb tools its actions no longer allow; an agent file the
// Human edited is kept, and a change that changes nothing rewrites nothing. On agy, the files of the
// roles tmb ships that run commands end with the note on running them past the sandbox.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { SANDBOX_NOTE } from "../../../src/adapters/antigravity/host.ts";
import { adapter } from "../../../src/adapters/claude-code/index.ts";
import { withTmbChecksum } from "../../../src/adapters/claude-code/role-files.ts";
import { defaultPermissions, openProjectStore, type Permission, PERMISSIONS, type Store, subagentRolesOf, toolsOutOfReach } from "../../../src/engine/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";

setDefaultTimeout(30_000);

let project: string;
let store: Store;
let session: ToolSession;
/** How many times the server asked the host to rewrite its agent files. */
let rewrites: number;

const workerFile = () => path.join(project, ".claude", "agents", "worker.md");
/** The worker's disallowedTools line, or "" when it has none. */
const deniedLine = () => readFileSync(workerFile(), "utf8").split("\n").find((line) => line.startsWith("disallowedTools:")) ?? "";
const text = (result: Awaited<ReturnType<ToolSession["call"]>>) => (result.content[0] as { text: string }).text;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-agent-files-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  adapter.writeRoles(project, subagentRolesOf(store, "claude-code"));
  rewrites = 0;
  // The same listener tmb mcp hands the server for the Claude Code host, counting its calls.
  session = new ToolSession(project, "claude-code", false, undefined, undefined, (dir, record) => {
    rewrites += 1;
    void adapter.writeRoles(dir, subagentRolesOf(record, "claude-code"));
    return [];
  });
});

afterEach(() => {
  session.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("an agent file written before team_role_change became team_role_permission_set", () => {
  const FORMER = "team_role_change";
  const NOW = "team_role_permission_set";
  const GRANT = { for_role: "worker", permission: "task.abandon", change: "grant", role: "worker" };

  test("still denies it: the host by the former name, tmb by either name; a refresh denies the name now", async () => {
    const current = readFileSync(workerFile(), "utf8");
    expect(current).toContain(`mcp__tmb__${NOW}`);
    writeFileSync(workerFile(), withTmbChecksum(current.replace(/^# checksum: .*\n/m, "").replaceAll(NOW, FORMER)));
    expect(deniedLine()).toContain(`mcp__tmb__${FORMER}`);

    for (const name of [FORMER, NOW]) expect((await session.call(name, GRANT)).isError).toBe(true);
    expect(store.listRoleChanges()).toEqual([]);

    adapter.writeRoles(project, subagentRolesOf(store, "claude-code"));
    expect(readFileSync(workerFile(), "utf8")).toBe(current);
  });
});

describe("team_role_permission_set and the agent files", () => {
  test("a grant stops the worker's agent file denying the tool, and a revoke denies it again", async () => {
    expect(deniedLine()).toContain("mcp__tmb__task_abandon");

    const granted = await session.call("team_role_permission_set", { for_role: "worker", permission: "task.abandon", change: "grant" });
    expect(granted.isError).toBeFalsy();
    expect(deniedLine()).not.toContain("mcp__tmb__task_abandon");

    const revoked = await session.call("team_role_permission_set", { for_role: "worker", permission: "task.abandon", change: "revoke" });
    expect(revoked.isError).toBeFalsy();
    expect(deniedLine()).toContain("mcp__tmb__task_abandon");
  });

  test("a grant that changes nothing rewrites nothing", async () => {
    await session.call("team_role_permission_set", { for_role: "worker", permission: "task.abandon", change: "grant" });
    expect(rewrites).toBe(1);
    const before = readFileSync(workerFile(), "utf8");

    // An edited agent file is kept on any rewrite, so the listener's calls, not the file, show whether one ran.
    const again = await session.call("team_role_permission_set", { for_role: "worker", permission: "task.abandon", change: "grant" });
    expect(JSON.parse(text(again)).changed).toBe(false);
    expect(rewrites).toBe(1);
    expect(readFileSync(workerFile(), "utf8")).toBe(before);
  });

  test("a grant that changes the actions keeps an agent file the Human edited", async () => {
    const edited = `${readFileSync(workerFile(), "utf8")}\nEdited by hand.\n`;
    writeFileSync(workerFile(), edited);

    const granted = await session.call("team_role_permission_set", { for_role: "worker", permission: "task.abandon", change: "grant" });
    expect(granted.isError).toBeFalsy();
    expect(JSON.parse(text(granted)).changed).toBe(true);
    expect(rewrites).toBe(1);
    expect(readFileSync(workerFile(), "utf8")).toBe(edited);
  });

  test("a role the project created gets its agent file rewritten on a grant too", async () => {
    await session.call("team_role_create", { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    const designerDenied = () => readFileSync(path.join(project, ".claude", "agents", "designer.md"), "utf8").split("\n").find((line) => line.startsWith("disallowedTools:")) ?? "";
    expect(designerDenied()).toContain("mcp__tmb__issue_note");

    const granted = await session.call("team_role_permission_set", { for_role: "designer", permission: "issue.note", change: "grant" });
    expect(granted.isError).toBeFalsy();
    expect(designerDenied()).not.toContain("mcp__tmb__issue_note");
  });

  test("a former action name is refused with the name it has now", async () => {
    const refused = await session.call("team_role_permission_set", { for_role: "worker", permission: "graph.write", change: "grant" });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("graph.write is now code_graph.write");
  });
});

describe("Antigravity's agent files of the roles tmb ships", () => {
  test("the worker's and the reviewer's end with the note on running commands past the sandbox", () => {
    antigravity.writeRoles(project, subagentRolesOf(store, "antigravity"));
    for (const name of ["worker", "reviewer"]) {
      expect(readFileSync(path.join(project, ".agents", "agents", `${name}.md`), "utf8")).toEndWith(`\n${SANDBOX_NOTE}\n`);
    }
  });
});

describe("Claude Code's agent files of the roles tmb ships", () => {
  const denied = (text: string) => (JSON.parse(/^disallowedTools: (.*)$/m.exec(text)?.[1] ?? '""') as string).split(", ").filter((name) => name !== "");

  test("the worker's and the reviewer's deny exactly the tmb tools their actions do not allow", () => {
    for (const role of ["worker", "reviewer"]) {
      const file = readFileSync(path.join(project, ".claude", "agents", `${role}.md`), "utf8");
      expect(denied(file).filter((name) => name.startsWith("mcp__tmb__")).sort()).toEqual(toolsOutOfReach(defaultPermissions(role)).map((tool) => `mcp__tmb__${tool}`).sort());
    }
  });

  test("a role that holds every permission gets no deny list", () => {
    const [worker] = subagentRolesOf(store, "claude-code");
    adapter.writeRoles(project, [{ ...worker!, capabilities: ["read-files", "edit-files", "run-commands"], permissions: Object.keys(PERMISSIONS) as Permission[] }]);
    expect(readFileSync(workerFile(), "utf8")).not.toContain("disallowedTools");
  });
});
