// One permission table, one check, default deny (docs/architecture/PERMISSIONS.md).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PERMISSIONS, DEFAULT_ROLES, effectivePermissions, FIXED_HUMAN_PERMISSIONS, HandlerError, isHumanStep, mayTake, OPERATIONS, openProjectStore, requirePermission, roleChangeRefusal } from "../../../../src/engine/index.ts";
import { settingsSetPermissions } from "../../../../src/engine/tools/handlers/settings.ts";
import { type Actor, isShippedRole, SHIPPED_ROLES, type Store } from "../../../../src/engine/record/index.ts";
import { isShippedRole as gatesIsShippedRole } from "../../../../src/engine/gates/index.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const agent = (role: string): Actor => ({ kind: "agent", role, host: "host-a" }) as Actor;

describe("the permission table", () => {
  test("the record's shipped roles are exactly the roles the table gives actions to", () => {
    expect([...SHIPPED_ROLES as readonly string[]].sort()).toEqual(Object.keys(DEFAULT_ROLES).sort());
  });

  test("isShippedRole is true for each role in the table and false for any other name", () => {
    for (const role of Object.keys(DEFAULT_ROLES)) expect(isShippedRole(role)).toBe(true);
    for (const name of ["designer", "bro", "main-agent", "", "Planner", "toString", "constructor", "__proto__"]) expect(isShippedRole(name)).toBe(false);
    expect(gatesIsShippedRole).toBe(isShippedRole);
  });

  test("every role may read the record and the code graph, a role tmb does not ship included", () => {
    for (const role of ["planner", "worker", "reviewer", "designer"]) {
      expect(mayTake(agent(role), "record.read")).toBe(true);
      expect(mayTake(agent(role), "code_graph.read")).toBe(true);
    }
    expect(mayTake(agent("designer"), "task.close")).toBe(false);
  });

  test("each shipped role takes its defaults and nothing more", () => {
    expect(mayTake(agent("worker"), "task.close")).toBe(true);
    expect(mayTake(agent("worker"), "task.start")).toBe(false);
    expect(mayTake(agent("reviewer"), "review.record")).toBe(true);
    expect(mayTake(agent("reviewer"), "task.waive")).toBe(false);
    expect(mayTake(agent("planner"), "task.waive")).toBe(false);
    expect(mayTake(agent("planner"), "settings.branching-strategy")).toBe(true);
    expect(mayTake(agent("planner"), "review.record")).toBe(false);
  });

  test("the fixed steps are the Human's alone; tmb itself and an unknown action are denied", () => {
    for (const action of FIXED_HUMAN_PERMISSIONS) {
      expect(mayTake(HUMAN, action)).toBe(true);
      for (const role of Object.keys(DEFAULT_ROLES).filter((role) => role !== "human")) expect(mayTake(agent(role), action)).toBe(false);
    }
    expect(mayTake({ kind: "tmb", source: "syncer" } as Actor, "record.read")).toBe(false);
    expect(mayTake(HUMAN, "task.anything")).toBe(false);
  });

  test("freezing the project and lifting the freeze is one fixed step, the Human's alone, asked for with a typed yes (trustmybot/tmb#64)", () => {
    expect(FIXED_HUMAN_PERMISSIONS).toContain("project.freeze");
    expect(PERMISSIONS["project.freeze"]).toBe("freeze all work in the project, and lift the freeze");
    expect(mayTake(HUMAN, "project.freeze")).toBe(true);
    for (const role of ["planner", "worker", "reviewer", "designer"]) expect(mayTake(agent(role), "project.freeze")).toBe(false);
    expect(isHumanStep("project.freeze")).toBe(true);
    expect(roleChangeRefusal("planner", "project.freeze", "grant")).toContain("is the Human's alone");
  });

  test("the Human and the planner share what they decide together: issues, feature branches, settings, roles, feedback and the paper review, not the waivers", () => {
    for (const action of ["feature.waive", "task.waive"] as const) {
      expect(mayTake(HUMAN, action)).toBe(true);
      expect(mayTake(agent("planner"), action)).toBe(false);
    }
    const shared = ["issue.create", "issue.update", "issue.note", "feature.start", "feature.update", "feature.abandon", "feature.pr", "settings.set", "settings.branching-strategy", "team.role_create", "team.role_delete", "permissions.manage", "feedback.send", "paper.review"] as const;
    for (const action of shared) {
      expect(mayTake(HUMAN, action)).toBe(true);
      expect(mayTake(agent("planner"), action)).toBe(true);
    }
  });

  test("the paper review is its own permission, which the Human and the planner hold and a project may grant another role", () => {
    expect(PERMISSIONS["paper.review"]).toBe("run the paper review's scan, evaluation and comparison: paper_scan, paper_evaluate and paper_compare");
    expect(PERMISSIONS["checks.dry-run"]).not.toContain("paper");
    for (const tool of ["paper_scan", "paper_evaluate", "paper_compare"] as const) expect(OPERATIONS[tool].permission).toBe("paper.review");
    expect(mayTake(HUMAN, "paper.review")).toBe(true);
    expect(mayTake(agent("planner"), "paper.review")).toBe(true);
    for (const role of ["worker", "reviewer"]) expect(mayTake(agent(role), "paper.review")).toBe(false);
    expect(roleChangeRefusal("worker", "paper.review", "grant")).toBeNull();
    expect(mayTake(agent("worker"), "paper.review", [{ role: "worker", permission: "paper.review", change: "grant" }])).toBe(true);
  });

  test("checks.dry-run stays the planner's, over check_dry_run, rules_scan and rules_merge", () => {
    for (const tool of ["check_dry_run", "rules_scan", "rules_merge"] as const) expect(OPERATIONS[tool].permission).toBe("checks.dry-run");
    expect(mayTake(HUMAN, "checks.dry-run")).toBe(false);
    expect(mayTake(agent("planner"), "checks.dry-run")).toBe(true);
    for (const role of ["worker", "reviewer"]) expect(mayTake(agent(role), "checks.dry-run")).toBe(false);
  });

  test("the Human holds nothing between the planner and its agents, and is granted none of it", () => {
    for (const action of ["task.start", "task.close", "task.abandon", "task.pr", "review.record", "code_graph.write"] as const) {
      expect(mayTake(HUMAN, action)).toBe(false);
      expect(roleChangeRefusal("human", action, "grant")).toContain("the Human's own permissions");
    }
    for (const action of ["task.start", "task.close", "task.abandon", "task.pr", "code_graph.write"] as const) expect(mayTake(agent("planner"), action)).toBe(true);
  });

  test("a grant or revoke under a former action name is refused with the name the action has now", () => {
    const renamed = { "graph.read": "code_graph.read", "graph.write": "code_graph.write", "role.create": "team.role_create", "role.delete": "team.role_delete", "settings.review-mode": "settings.branching-strategy" };
    for (const [old, now] of Object.entries(renamed)) {
      for (const change of ["grant", "revoke"] as const) expect(roleChangeRefusal("worker", old, change)).toContain(`${old} is now ${now}`);
    }
    expect(roleChangeRefusal("worker", "graph.nothing", "grant")).toContain("is no permission");
  });

  test("a grant or revoke stored under settings.review-mode still applies as settings.branching-strategy", () => {
    expect(PERMISSIONS).not.toHaveProperty("settings.review-mode");
    const granted = [{ role: "worker", permission: "settings.review-mode", change: "grant" }] as const;
    expect(mayTake(agent("worker"), "settings.branching-strategy")).toBe(false);
    expect(mayTake(agent("worker"), "settings.branching-strategy", granted)).toBe(true);
    expect(effectivePermissions("worker", granted).has("settings.branching-strategy")).toBe(true);
    const revoked = [{ role: "planner", permission: "settings.review-mode", change: "revoke" }] as const;
    expect(mayTake(agent("planner"), "settings.branching-strategy", revoked)).toBe(false);
    expect(mayTake(agent("planner"), "settings.review-mode")).toBe(false);
  });

  test("installing and removing a project skill are fixed Human steps: no role holds them, none is granted them, and no tool takes them", () => {
    for (const action of ["extension.install", "extension.remove"] as const) {
      expect(PERMISSIONS[action]).toBeString();
      expect(FIXED_HUMAN_PERMISSIONS).toContain(action);
      expect(isHumanStep(action)).toBe(true);
      expect(mayTake(HUMAN, action)).toBe(true);
      for (const role of ["planner", "worker", "reviewer", "designer"]) {
        expect(mayTake(agent(role), action)).toBe(false);
        expect(roleChangeRefusal(role, action, "grant")).toContain("is the Human's alone");
      }
      expect(Object.values(OPERATIONS).filter((operation) => (operation as { permission?: string }).permission === action)).toEqual([]);
    }
  });

  test("only the Human's own steps ask for a typed yes on the command line", () => {
    for (const action of [...FIXED_HUMAN_PERMISSIONS, "permissions.manage", "settings.branching-strategy", "feature.waive", "task.waive"] as const) expect(isHumanStep(action)).toBe(true);
    for (const action of ["issue.update", "issue.note", "feature.start", "settings.set", "team.role_create"] as const) expect(isHumanStep(action)).toBe(false);
  });

  test("abandoning is task.abandon and feature.abandon, which gate task_abandon and feature_abandon; the old drop names are gone", () => {
    expect(PERMISSIONS["task.abandon"]).toBe("abandon a task");
    expect(PERMISSIONS["feature.abandon"]).toBe("abandon a feature branch");
    expect(Object.keys(PERMISSIONS)).not.toContain("task.drop");
    expect(Object.keys(PERMISSIONS)).not.toContain("feature.drop");
    expect(OPERATIONS.task_abandon.permission).toBe("task.abandon");
    expect(OPERATIONS.feature_abandon.permission).toBe("feature.abandon");
  });

  test("publishing a local issue is the Human's alone, a step on a terminal, and granted to no role (trustmybot/tmb#409)", () => {
    expect(mayTake(HUMAN, "issue.publish")).toBe(true);
    expect(isHumanStep("issue.publish")).toBe(true);
    for (const role of ["planner", "worker", "reviewer", "designer"]) expect(mayTake(agent(role), "issue.publish")).toBe(false);
    expect(roleChangeRefusal("planner", "issue.publish", "grant")).toContain("is the Human's alone");
    expect(Object.keys(OPERATIONS).some((name) => (OPERATIONS as Record<string, { permission: unknown }>)[name]!.permission === "issue.publish")).toBe(false);
  });

  test("the planner creates, changes and deletes roles, and closes any task, by default", () => {
    for (const action of ["team.role_create", "team.role_delete", "permissions.manage", "task.close"] as const) expect(mayTake(agent("planner"), action)).toBe(true);
    expect(mayTake(agent("worker"), "team.role_create")).toBe(false);
  });

  test("a refusal names the role, what it may not do and the action", () => {
    try {
      requirePermission(agent("worker"), "task.abandon");
      throw new Error("expected a refusal");
    } catch (error) {
      expect(error).toBeInstanceOf(HandlerError);
      expect((error as HandlerError).message).toBe(`the worker may not ${PERMISSIONS["task.abandon"]} (task.abandon)`);
    }
  });

  test("settings_set asks for the review mode only when it sets one, in the project or a repo", () => {
    expect(settingsSetPermissions({ base_branch: "main" })).toEqual(["settings.set"]);
    expect(settingsSetPermissions({ branching_strategy: "feature-branch" })).toEqual(["settings.branching-strategy"]);
    expect(new Set(settingsSetPermissions({ repos: { a: { base_branch: "dev", branching_strategy: "github-flow" } } }))).toEqual(new Set(["settings.set", "settings.branching-strategy"]));
  });
});

describe("a project's grants and revokes", () => {
  let scratch: string;
  let store: Store;
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "tmb-roles-"));
    const opened = openProjectStore(scratch, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
  });
  afterEach(() => {
    store.close();
    rmSync(scratch, { recursive: true, force: true });
  });
  const context = () => ({ projectDir: scratch });
  const refusal = (call: () => unknown): HandlerError => {
    try {
      call();
    } catch (error) {
      if (error instanceof HandlerError) return error;
      throw error;
    }
    throw new Error("expected a refusal");
  };

  test("the Human grants the worker task.abandon: the worker may drop, the record names the Human, and the list marks it", () => {
    const result = OPERATIONS.team_role_change.run(store, HUMAN, { for_role: "worker", permission: "task.abandon", change: "grant" }, context());
    expect(result).toMatchObject({ changed: true, role: { role: "worker", granted: ["task.abandon"], revoked: [] } });
    expect(store.listRoleChanges()).toMatchObject([{ role: "worker", permission: "task.abandon", change: "grant", createdBy: HUMAN }]);
    expect(mayTake(agent("worker"), "task.abandon", store.listRoleChanges())).toBe(true);
    // A grant that changes nothing records nothing.
    expect(OPERATIONS.team_role_change.run(store, HUMAN, { for_role: "worker", permission: "task.abandon", change: "grant" }, context()).changed).toBe(false);
    expect(store.listRoleChanges()).toHaveLength(1);
  });

  test("revoking the planner's task abandon refuses its abandon through the tool; granting it back restores the default", () => {
    OPERATIONS.team_role_change.run(store, HUMAN, { for_role: "planner", permission: "task.abandon", change: "revoke" }, context());
    const refused = refusal(() => OPERATIONS.task_abandon.run(store, agent("planner"), { id: "01KA0000000000000000000000", reason: "x" }, context()));
    expect(refused.message).toBe(`the planner may not ${PERMISSIONS["task.abandon"]} (task.abandon)`);
    expect(OPERATIONS.team_role_list.run(store, HUMAN, {}, context()).find((view) => view.role === "planner")?.revoked).toEqual(["task.abandon"]);
    OPERATIONS.team_role_change.run(store, HUMAN, { for_role: "planner", permission: "task.abandon", change: "grant" }, context());
    expect(OPERATIONS.team_role_list.run(store, HUMAN, {}, context()).find((view) => view.role === "planner")).toMatchObject({ granted: [], revoked: [] });
  });

  test("a role is granted permissions only once it is created", () => {
    expect(refusal(() => OPERATIONS.team_role_change.run(store, HUMAN, { for_role: "designer", permission: "task.close", change: "grant" }, context())).message).toContain(
      "there is no role designer; create it first with team_role_create",
    );
    expect(store.listRoleChanges()).toEqual([]);
  });

  test("the fixed steps, what every role may do, the Human's own permissions and an unknown permission are refused, writing nothing", () => {
    const change = (for_role: string, action: string, kind = "grant") => refusal(() => OPERATIONS.team_role_change.run(store, HUMAN, { for_role, permission: action, change: kind }, context())).message;
    expect(change("planner", "project.purge")).toContain("is the Human's alone");
    expect(change("planner", "tmb.uninstall")).toContain("is the Human's alone");
    expect(change("planner", "project.freeze")).toContain("is the Human's alone");
    expect(change("worker", "project.freeze")).toContain("is the Human's alone");
    expect(change("worker", "record.read", "revoke")).toContain("every role may do");
    expect(change("human", "task.waive", "revoke")).toContain("the Human's own permissions");
    expect(change("worker", "task.anything")).toContain("is no permission");
    for (const old of ["task.drop", "feature.drop"]) {
      const refused = change("worker", old);
      expect(refused).toContain(`"${old}" is no permission; the permissions are `);
      expect(refused).toContain("task.abandon");
      expect(refused).toContain("feature.abandon");
    }
    expect(change("Worker", "task.abandon")).toContain("lowercase");
    expect(store.listRoleChanges()).toEqual([]);
  });

  test("only a role holding permissions.manage changes one; the Human may take it from the planner", () => {
    const planner = agent("planner");
    OPERATIONS.team_role_change.run(store, planner, { for_role: "worker", permission: "task.abandon", change: "grant" }, context());
    expect(store.listRoleChanges().at(-1)).toMatchObject({ role: "worker", createdBy: planner });
    expect(refusal(() => OPERATIONS.team_role_change.run(store, agent("worker"), { for_role: "worker", permission: "task.pr", change: "grant" }, context())).message).toContain("(permissions.manage)");
    OPERATIONS.team_role_change.run(store, HUMAN, { for_role: "planner", permission: "permissions.manage", change: "revoke" }, context());
    expect(refusal(() => OPERATIONS.team_role_change.run(store, planner, { for_role: "worker", permission: "task.pr", change: "grant" }, context())).message).toContain("(permissions.manage)");
  });

  test("the planner does not grant to its own role, nor a permission it does not hold; the Human grants either", () => {
    const planner = agent("planner");
    expect(refusal(() => OPERATIONS.team_role_change.run(store, planner, { for_role: "planner", permission: "review.record", change: "grant" }, context())).message).toContain(
      "an agent does not grant permissions to its own role",
    );
    expect(refusal(() => OPERATIONS.team_role_change.run(store, planner, { for_role: "worker", permission: "review.record", change: "grant" }, context())).message).toContain("review.record");
    expect(store.listRoleChanges()).toEqual([]);
    OPERATIONS.team_role_change.run(store, HUMAN, { for_role: "planner", permission: "review.record", change: "grant" }, context());
    expect(mayTake(planner, "review.record", store.listRoleChanges())).toBe(true);
  });
});

describe("roles a project creates", () => {
  let scratch: string;
  let store: Store;
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "tmb-created-roles-"));
    const opened = openProjectStore(scratch, { create: true });
    if (!opened.ok) throw opened.error;
    store = opened.store;
  });
  afterEach(() => {
    store.close();
    rmSync(scratch, { recursive: true, force: true });
  });
  const context = () => ({ projectDir: scratch });
  const planner = agent("planner");
  const designer = { name: "designer", purpose: "Draws the screens a task needs", prompt: "You are the designer.", permissions: ["task.close"] };
  const refused = (name: "team_role_create" | "team_role_delete" | "team_role_change", input: unknown, actor: Actor = planner): string => {
    try {
      OPERATIONS[name].run(store, actor, input, context());
    } catch (error) {
      if (error instanceof HandlerError) return error.message;
      throw error;
    }
    throw new Error("expected a refusal");
  };

  test("the planner creates a role with its prompt and actions; its agent's calls are judged by them; the record names the planner", () => {
    const created = OPERATIONS.team_role_create.run(store, planner, designer, context());
    expect(created.role).toMatchObject({ role: "designer", purpose: designer.purpose, permissions: ["task.close", "record.read", "code_graph.read"], granted: ["task.close"] });
    expect(store.listRoles()).toMatchObject([{ name: "designer", prompt: "You are the designer.", createdBy: planner }]);
    expect(store.listRoleChanges()).toMatchObject([{ role: "designer", permission: "task.close", change: "grant", createdBy: planner }]);
    expect(OPERATIONS.team_role_list.run(store, HUMAN, {}, context()).map((view) => view.role)).toEqual(["human", "planner", "worker", "reviewer", "designer"]);
    // The one check: granted task.close is taken, task.start is refused.
    expect(() => requirePermission(agent("designer"), "task.close", store.listRoleChanges())).not.toThrow();
    expect(() => requirePermission(agent("designer"), "task.start", store.listRoleChanges())).toThrow("the designer may not");
  });

  test("a role with no row reads only", () => {
    expect(mayTake(agent("stranger"), "record.read", store.listRoleChanges())).toBe(true);
    expect(mayTake(agent("stranger"), "task.close", store.listRoleChanges())).toBe(false);
  });

  test("a bad name, a name tmb keeps, a name in use, a fixed step or a permission the planner lacks is refused, writing nothing", () => {
    expect(refused("team_role_create", { ...designer, name: "Designer" })).toContain("lowercase");
    for (const name of ["planner", "worker", "reviewer", "human", "bro", "main-agent", "unnamed-agent"]) expect(refused("team_role_create", { ...designer, name })).toContain("is a name tmb keeps");
    expect(refused("team_role_create", { ...designer, purpose: " " })).toContain("purpose");
    expect(refused("team_role_create", { ...designer, permissions: ["project.purge"] })).toContain("is the Human's alone");
    expect(refused("team_role_create", { ...designer, permissions: ["review.record"] })).toContain("review.record");
    expect(refused("team_role_create", designer, agent("worker"))).toContain("(team.role_create)");
    expect(store.listRoles()).toEqual([]);
    expect(store.listRoleChanges()).toEqual([]);
    OPERATIONS.team_role_create.run(store, planner, designer, context());
    expect(refused("team_role_create", designer)).toContain("already exists");
  });

  test("the planner changes a created role's permissions later, and deletes it; a role made again under its name starts with none", () => {
    OPERATIONS.team_role_create.run(store, planner, designer, context());
    OPERATIONS.team_role_change.run(store, planner, { for_role: "designer", permission: "issue.note", change: "grant" }, context());
    expect(OPERATIONS.team_role_delete.run(store, planner, { name: "designer" }, context())).toMatchObject({ name: "designer", revoked: ["task.close", "issue.note"] });
    expect(store.listRoles()).toEqual([]);
    expect(mayTake(agent("designer"), "task.close", store.listRoleChanges())).toBe(false);
    expect(refused("team_role_delete", { name: "designer" })).toContain("there is no role designer");
    const again = OPERATIONS.team_role_create.run(store, planner, { ...designer, permissions: [] }, context());
    expect(again.role).toMatchObject({ permissions: ["record.read", "code_graph.read"], granted: [] });
  });

  test("a grant or revoke stored under a permission's old name applies under its new name", () => {
    OPERATIONS.team_role_create.run(store, planner, { ...designer, permissions: [] }, context());
    // Rows as a project recorded them before the actions were renamed.
    store.recordRoleChange(HUMAN, { role: "worker", permission: "graph.write", change: "grant" });
    store.recordRoleChange(HUMAN, { role: "designer", permission: "role.create", change: "grant" });
    store.recordRoleChange(HUMAN, { role: "designer", permission: "role.delete", change: "grant" });
    store.recordRoleChange(HUMAN, { role: "planner", permission: "role.delete", change: "revoke" });
    store.recordRoleChange(HUMAN, { role: "planner", permission: "graph.write", change: "revoke" });
    const changes = store.listRoleChanges();
    expect(mayTake(agent("worker"), "code_graph.write", changes)).toBe(true);
    expect(mayTake(agent("designer"), "team.role_create", changes)).toBe(true);
    expect(mayTake(agent("designer"), "team.role_delete", changes)).toBe(true);
    expect(mayTake(agent("planner"), "team.role_delete", changes)).toBe(false);
    expect(mayTake(agent("planner"), "code_graph.write", changes)).toBe(false);
    const views = OPERATIONS.team_role_list.run(store, HUMAN, {}, context());
    expect(views.find((view) => view.role === "worker")?.granted).toEqual(["code_graph.write"]);
    expect(views.find((view) => view.role === "designer")?.granted).toEqual(["team.role_create", "team.role_delete"]);
    expect(views.find((view) => view.role === "planner")?.revoked).toEqual(["team.role_delete", "code_graph.write"]);
    // The tools are gated under the new names, so the stored revoke refuses the planner's delete.
    expect(refused("team_role_delete", { name: "designer" })).toContain("(team.role_delete)");
    // A later change under the new name wins over the stored one.
    store.recordRoleChange(HUMAN, { role: "worker", permission: "code_graph.write", change: "revoke" });
    expect(mayTake(agent("worker"), "code_graph.write", store.listRoleChanges())).toBe(false);
  });

  test("a role tmb ships is not deleted", () => {
    for (const name of ["planner", "worker", "reviewer"]) expect(refused("team_role_delete", { name })).toContain("is a role tmb ships");
    expect(refused("team_role_delete", { name: "human" })).toContain("tmb ships");
  });

});
