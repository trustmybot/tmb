// The curator: it writes and removes areas and concepts and takes no other step, and a role the project created
// under its name before tmb shipped it is out of force until it is deleted.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, effectivePermissions, hostStartPlan, OPERATIONS, subagentRolesOf, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { changesInForce, runTool } from "../../../../src/engine/tools/handlers/index.ts";
import { indexProject } from "../../../../src/engine/workspace/fresh.ts";
import { gitRepo } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const CURATOR = { kind: "agent", role: "curator", host: "host-a" } as const;

let project: string;
let store: Store;
const call = (name: string, input: Record<string, unknown>, actor: Actor = CURATOR) => runTool(name, store, actor, input, { projectDir: project });

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-curator-")));
  gitRepo(project, { ".gitignore": ".tmb/\n", "src/price.ts": "export function price(): number {\n  return 1;\n}\n" });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});
afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("what the curator may do", () => {
  test("it holds what every role holds and code_graph.write, and nothing else", () => {
    expect([...effectivePermissions("curator", [])].sort()).toEqual(["code_graph.read", "code_graph.write", "record.read"]);
  });

  test("it writes and removes an area and a concept", async () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    await indexProject(project, store, { rebuild: false });
    await call("code_graph_area_set", { name: "pricing", purpose: "Prices.", include: ["src/**"] });
    await call("code_graph_concept_set", { name: "Price rule", kind: "rule", body: "A price is one.", anchors: ["src/price.ts#price"] });
    expect(JSON.stringify(await call("code_graph_area_list", {}))).toContain("pricing");
    expect(JSON.stringify(await call("code_graph_concept_list", {}))).toContain("Price rule");
    await call("code_graph_concept_remove", { name: "Price rule" });
    await call("code_graph_area_remove", { name: "pricing" });
    expect(JSON.stringify(await call("code_graph_area_list", {}))).not.toContain("pricing");
    expect(JSON.stringify(await call("code_graph_concept_list", {}))).not.toContain("Price rule");
  });

  for (const [what, tool, permission, input] of [
    ["starting a task", "task_start", "task.start", {}],
    ["closing a task", "task_close", "task.close", { id: "01MAB0000000000000000000AB" }],
    ["changing a setting", "settings_set", "settings.set", {}],
    ["recording an issue", "issue_create", "issue.create", { title: "x" }],
    ["editing an issue", "issue_update", "issue.update", {}],
    ["noting on an issue", "issue_note", "issue.note", {}],
    ["recording a verdict", "feature_review", "review.record", {}],
    ["asking the planner", "question_ask", "question.ask", {}],
  ] as const) {
    test(`it is refused ${what}`, async () => {
      const refusal = await (async () => call(tool, input))().then(() => "allowed", (error: Error) => error.message);
      expect(refusal).toContain("the curator may not");
      expect(refusal).toContain(`(${permission})`);
    });
  }
});

describe("a role named curator the project created before tmb shipped one", () => {
  beforeEach(() => {
    store.createRole(PLANNER, { name: "curator", purpose: "Hangs paintings.", prompt: "You hang paintings." });
    store.recordRoleChange(PLANNER, { role: "curator", permission: "task.start", change: "grant" });
    store.recordRoleChange(PLANNER, { role: "curator", permission: "code_graph.write", change: "grant" });
    store.recordRoleChange(PLANNER, { role: "curator", permission: "code_graph.write", change: "revoke" });
  });
  const clash = "this project created its own role curator before tmb shipped one of that name";

  test("lends tmb's curator none of its permissions, and the role is listed and written once", () => {
    expect([...effectivePermissions("curator", changesInForce(store))].sort()).toEqual(["code_graph.read", "code_graph.write", "record.read"]);
    const written = subagentRolesOf(store, "host-a").filter(({ name }) => name === "curator");
    expect(written).toHaveLength(1);
    expect(written[0]!.prompt).toContain("You are the curator");
    expect(written[0]!.permissions).not.toContain("task.start");
    expect(OPERATIONS.team_role_list.run(store, PLANNER, {}, { projectDir: project }).filter(({ role }) => role === "curator")).toHaveLength(1);
  });

  test("is named in one line by a start through tmb, by the host's start and by a grant, and no run opens", () => {
    let refusal = "";
    try {
      hostStartPlan(store, project, { role: "curator", prompt: "agent=curator" });
    } catch (error) {
      refusal = (error as Error).message;
    }
    expect(refusal).toContain(clash);
    expect(refusal).not.toContain("\n");
    const denied = decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "curator", action: "agent=curator" });
    expect(denied).toMatchObject({ decision: "deny", reason: expect.stringContaining(clash) });
    expect(store.openRuns("curator")).toEqual([]);
    expect(() => OPERATIONS.team_role_permission_set.run(store, HUMAN, { for_role: "curator", permission: "issue.note", change: "grant" }, { projectDir: project })).toThrow(clash);
  });

  test("is deleted with its grants, after which tmb's own starts with its defaults and is not deleted", () => {
    const remove = () => OPERATIONS.team_role_delete.run(store, PLANNER, { name: "curator" }, { projectDir: project });
    expect(remove()).toMatchObject({ name: "curator", revoked: ["task.start"] });
    expect([...effectivePermissions("curator", changesInForce(store))].sort()).toEqual(["code_graph.read", "code_graph.write", "record.read"]);
    expect(decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "curator", action: "agent=curator" })).toMatchObject({ decision: "allow" });
    expect(store.openRuns("curator")).toHaveLength(1);
    expect(remove).toThrow("is a role tmb ships");
  });

  /** The delete as a build before tmb's curator made it: it revoked what it had granted and gave no default back. */
  const deleteOnOlderBuild = () => {
    store.recordRoleChange(PLANNER, { role: "curator", permission: "task.start", change: "revoke" });
    store.deleteRole(PLANNER, store.namesakes()[0]!.id);
  };
  const DEFAULTS = ["code_graph.read", "code_graph.write", "record.read"];
  const held = (): string[] => [...effectivePermissions("curator", changesInForce(store))].sort();

  test("deleted by an older build, leaves tmb's curator its defaults, in its agent file too, also when it was created and deleted twice", () => {
    deleteOnOlderBuild();
    expect(held()).toEqual(DEFAULTS);
    store.createRole(PLANNER, { name: "curator", purpose: "Hangs paintings.", prompt: "You hang paintings." });
    store.recordRoleChange(PLANNER, { role: "curator", permission: "code_graph.write", change: "revoke" });
    deleteOnOlderBuild();
    expect(held()).toEqual(DEFAULTS);
    expect(subagentRolesOf(store, "host-a").find(({ name }) => name === "curator")!.permissions!.toSorted() as string[]).toEqual(DEFAULTS);
  });

  for (const [build, remove] of [
    ["an older build", deleteOnOlderBuild],
    ["this build", () => void OPERATIONS.team_role_delete.run(store, PLANNER, { name: "curator" }, { projectDir: project })],
  ] as const) {
    test(`deleted by ${build}, leaves the user's later changes to tmb's curator in force`, () => {
      remove();
      const change = (permission: string, change: "grant" | "revoke") => OPERATIONS.team_role_permission_set.run(store, HUMAN, { for_role: "curator", permission, change }, { projectDir: project });
      expect(change("code_graph.write", "revoke")).toMatchObject({ changed: true });
      expect(held()).toEqual(["code_graph.read", "record.read"]);
      expect(change("issue.note", "grant")).toMatchObject({ changed: true });
      expect(held()).toEqual(["code_graph.read", "issue.note", "record.read"]);
      expect(change("code_graph.write", "grant")).toMatchObject({ changed: true });
      expect(held()).toEqual([...DEFAULTS, "issue.note"].sort());
    });
  }
});
