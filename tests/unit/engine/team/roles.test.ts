// The engine's subagent roles: what each may do, in host-neutral terms, and the prompt it is written with.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { changesInForce, roleCreate, roleDelete, roleList } from "../../../../src/engine/tools/handlers/roles.ts";
import { CAPABILITIES, createdSubagentRole, decide, effectivePermissions, parseRoleFolder, readSettings, RULES_HEADING, SUBAGENT_ROLES, subagentRolesOf, withRoleModels, withRules, writeSetting } from "../../../../src/engine/index.ts";
import { type Actor, openStore, ROLES, type Store } from "../../../../src/engine/record/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { copyEmptyRecord, openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const ROOT = REPO_ROOT;

function role(name: string) {
  const found = SUBAGENT_ROLES.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no ${name} role in the engine's list`);
  return found;
}

describe("subagent roles", () => {
  test("the list holds the worker and the reviewer, named as the record and the gate name them", () => {
    expect(SUBAGENT_ROLES.map((entry) => entry.name)).toEqual(["worker", "reviewer"]);
    for (const entry of SUBAGENT_ROLES) expect(ROLES as readonly string[]).toContain(entry.name);
  });

  test("the worker can read and edit files and run commands", () => {
    expect([...role("worker").capabilities].sort()).toEqual(["edit-files", "read-files", "run-commands"]);
  });

  test("the reviewer can read files and run commands but cannot edit files", () => {
    expect([...role("reviewer").capabilities].sort()).toEqual(["read-files", "run-commands"]);
    expect(role("reviewer").capabilities).not.toContain("edit-files");
  });

  test("each role uses only known capabilities, and has its one-line description and its prompt from its folder in prompts/roles/, then the rules", () => {
    for (const entry of SUBAGENT_ROLES) {
      for (const capability of entry.capabilities) expect(CAPABILITIES as readonly string[]).toContain(capability);
      expect(entry.description).not.toContain("\n");
      const file = parseRoleFolder(entry.name, readFileSync(path.join(ROOT, "prompts", "roles", entry.name, "ROLE.md"), "utf8"), { subagent: true });
      expect(entry.description).toBe(file.description!);
      expect(entry.prompt).toBe(withRules(file.body, entry.name));
      expect(entry.prompt).toStartWith(file.body.trimEnd());
      expect(entry.prompt).toContain(`\n\n${RULES_HEADING}\n\n`);
    }
  });

  test("a role the project created ends with the rules too", () => {
    const created = createdSubagentRole({ name: "designer", purpose: "Draws screens.", prompt: "You draw screens." } as Parameters<typeof createdSubagentRole>[0]);
    expect(created.prompt).toBe(withRules('You draw screens.\n\nPass `role: "designer"` on every call to tmb\'s tools.\n\nMidway, ask with `question_ask` only what your instructions, the record and the code do not settle, and only when a wrong guess would waste the work.\n', "designer"));
  });

  test("a created role's prompt rewrites former skill and tool names as whole names only, leaving the stored prompt unchanged", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-renames-"));
    copyEmptyRecord(path.join(dir, "tmb.db"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      const storedPrompt = [
        "Load `tmb-codebase-upkeep` (or tmb-codebase-upkeep/SKILL.md), `tmb-truest`, `tmb-spec`, `tmb-planning`, and call `team_role_change` or team_role_change.",
        "Leave my-tmb-codebase-upkeep, tmb-codebase-upkeep-extra, tmb-codebase-upkeep2, my-tmb-truest, tmb-spec-v2, my_team_role_change, team_role_change_log, team_role_changes and team_role_change-v2 alone.",
      ].join("\n");
      opened.store.createRole({ kind: "human" }, { name: "janitor", purpose: "Tidies code.", prompt: storedPrompt });
      const written = subagentRolesOf(opened.store, "host-a").find((entry) => entry.name === "janitor")!;
      expect(written.prompt).toContain("Load `tmb-code-cleanup` (or tmb-code-cleanup/SKILL.md), `tmb-software-planning`, `tmb-software-planning`, `tmb-software-planning`, and call `team_role_permission_set` or team_role_permission_set.");
      expect(written.prompt).toContain("Leave my-tmb-codebase-upkeep, tmb-codebase-upkeep-extra, tmb-codebase-upkeep2, my-tmb-truest, tmb-spec-v2, my_team_role_change, team_role_change_log, team_role_changes and team_role_change-v2 alone.");
      expect(opened.store.listRoles().find((entry) => entry.name === "janitor")!.prompt).toBe(storedPrompt);
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("what each role may do, its skills, model, effort, turns and cache time come from its header", () => {
    for (const entry of SUBAGENT_ROLES) {
      const header = parseRoleFolder(entry.name, readFileSync(path.join(ROOT, "prompts", "roles", entry.name, "ROLE.md"), "utf8"), { subagent: true }).header!;
      expect(entry.capabilities).toEqual(header.tools);
      expect({ model: entry.model, effort: entry.effort, skills: entry.skills, maxTurns: entry.maxTurns, cacheTtl: entry.cacheTtl }).toEqual({
        model: header.model,
        effort: header.effort,
        skills: header.skills,
        maxTurns: header.maxTurns,
        cacheTtl: header.cacheTtl,
      });
    }
    expect({ model: role("worker").model, effort: role("worker").effort }).toEqual({ model: "opus", effort: "medium" });
  });
});

describe("each role's own model", () => {
  const HUMAN: Actor = { kind: "human" };

  test("the project's model and effort win over the role header's, the session's too, and a role left out keeps its header's", () => {
    const roles = withRoleModels(SUBAGENT_ROLES, { "host-a": { worker: { model: "model-a", effort: "mid" } } }, "host-a");
    expect(roles.map((entry) => [entry.name, entry.model, entry.effort])).toEqual([
      ["worker", "model-a", "mid"],
      ["reviewer", role("reviewer").model, role("reviewer").effort],
    ]);
    expect(roles[0]!.prompt).toBe(role("worker").prompt);
    expect(roles[0]!.maxTurns).toBe(role("worker").maxTurns);
    const modelOnly = withRoleModels(SUBAGENT_ROLES, { "host-a": { reviewer: { model: "model-b" } } }, "host-a")[1]!;
    // A model with no effort takes no effort, not the header's, which may not suit that model.
    expect([modelOnly.model, modelOnly.effort]).toEqual(["model-b", undefined]);
    const onSession = withRoleModels(SUBAGENT_ROLES, { "host-a": { reviewer: { model: "session" } } }, "host-a")[1]!;
    expect([onSession.model, onSession.effort]).toEqual(["session", undefined]);
    expect(withRoleModels(SUBAGENT_ROLES, null, "host-a").map((entry) => [entry.model, entry.effort])).toEqual(SUBAGENT_ROLES.map((entry) => [entry.model, entry.effort]));
    const created = createdSubagentRole({ name: "designer", purpose: "Draws screens.", prompt: "You draw screens." } as Parameters<typeof createdSubagentRole>[0]);
    expect(withRoleModels([created], null, "host-a")[0]).not.toHaveProperty("model");
  });

  test("each host's roles take that host's own pairs alone", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-models-"));
    copyEmptyRecord(path.join(dir, "tmb.db"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, HUMAN, "role_models", { "host-a": { worker: { model: "model-a", effort: "low" } }, "host-b": { worker: { model: "model-b" }, reviewer: { model: "model-c" } } });
      const pairs = (host: string) => subagentRolesOf(opened.store, host).map((entry) => [entry.name, entry.model, entry.effort]);
      expect(pairs("host-a")).toEqual([["worker", "model-a", "low"], ["reviewer", role("reviewer").model, role("reviewer").effort]]);
      expect(pairs("host-b")).toEqual([["worker", "model-b", undefined], ["reviewer", "model-c", undefined]]);
      // A host the setting does not name keeps every role's header pair.
      expect(pairs("host-c")).toEqual(SUBAGENT_ROLES.map((entry) => [entry.name, entry.model, entry.effort]));
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the project's roles carry the stored setting, a created role's too", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-models-"));
    copyEmptyRecord(path.join(dir, "tmb.db"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      opened.store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
      expect(subagentRolesOf(opened.store, "host-a").map((entry) => entry.model)).toEqual([role("worker").model, role("reviewer").model, undefined]);
      writeSetting(opened.store, HUMAN, "role_models", { "host-a": { reviewer: { model: "model-b", effort: "low" }, designer: { model: "model-c" } } });
      expect(subagentRolesOf(opened.store, "host-a").map((entry) => [entry.name, entry.model, entry.effort])).toEqual([
        ["worker", role("worker").model, role("worker").effort],
        ["reviewer", "model-b", "low"],
          ["designer", "model-c", undefined],
      ]);
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the project's roles carry their actions as the call-time gate reads them: defaults with the recorded grants and revokes", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-actions-"));
    copyEmptyRecord(path.join(dir, "tmb.db"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      roleCreate(opened.store, HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: ["issue.note"] });
      opened.store.recordRoleChange(HUMAN, { role: "worker", permission: "task.start", change: "grant" });
      opened.store.recordRoleChange(HUMAN, { role: "reviewer", permission: "review.record", change: "revoke" });
      const changes = opened.store.listRoleChanges();
      const permissionsOf = (name: string) => [...(subagentRolesOf(opened.store, "host-a").find((entry) => entry.name === name)!.permissions ?? [])].sort();
      for (const name of ["worker", "reviewer", "designer"]) expect(permissionsOf(name)).toEqual([...effectivePermissions(name, changes)].sort());
      expect(permissionsOf("worker")).toContain("task.start");
      expect(permissionsOf("reviewer")).not.toContain("review.record");
      expect(permissionsOf("designer")).toContain("issue.note");
      expect(permissionsOf("designer")).toContain("code_graph.read");
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("team_role_delete takes the deleted role's host out of role_hosts, and leaves the others", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-hosts-"));
    copyEmptyRecord(path.join(dir, "tmb.db"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      roleCreate(opened.store, HUMAN, { name: "docs-writer", purpose: "Writes docs.", prompt: "You write docs.", permissions: [] });
      writeSetting(opened.store, HUMAN, "host_roles", { "host-b": "planner" });
      writeSetting(opened.store, HUMAN, "role_hosts", { "docs-writer": "host-b", worker: "host-b" });
      roleDelete(opened.store, HUMAN, { name: "docs-writer" });
      expect(readSettings(opened.store).role_hosts).toEqual({ worker: "host-b" });
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("team_role_delete takes the deleted role's pair out of the setting, and leaves the others", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-models-"));
    copyEmptyRecord(path.join(dir, "tmb.db"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      roleCreate(opened.store, HUMAN, { name: "docs-writer", purpose: "Writes docs.", prompt: "You write docs.", permissions: [] });
      writeSetting(opened.store, HUMAN, "role_models", { "host-a": { "docs-writer": { model: "m1" }, reviewer: { model: "m3", effort: "low" } }, "host-b": { "docs-writer": { model: "m4" } } });
      roleDelete(opened.store, HUMAN, { name: "docs-writer" });
      // The pair goes from every host's map, and the other roles' pairs stay.
      expect(readSettings(opened.store).role_models).toEqual({ "host-a": { reviewer: { model: "m3", effort: "low" } }, "host-b": {} });
      // The setting names no deleted role, so the next write of another role's pair stores.
      expect(writeSetting(opened.store, HUMAN, "role_models", { "host-a": { worker: { model: "m2" } } })).toBe(true);
      expect(readSettings(opened.store).role_models).toEqual({ "host-a": { worker: { model: "m2" } } });
      // A role with no pair is deleted without a setting change.
      roleCreate(opened.store, HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
      const changes = opened.store.listSettingChanges().length;
      roleDelete(opened.store, HUMAN, { name: "designer" });
      expect(opened.store.listSettingChanges()).toHaveLength(changes);
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a project's role named curator, as tmb once shipped one", () => {
  const HUMAN: Actor = { kind: "human" };
  const OWN = { name: "curator", purpose: "Hangs paintings.", prompt: "You hang paintings." };
  let project: string;
  let store: Store;

  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-role-curator-"));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
  });
  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

  const start = () => decide({ type: "before-agent-start", projectDir: project, host: "host-a", role: "curator", action: "agent=curator" });
  const held = () => [...effectivePermissions("curator", changesInForce(store))].sort();

  test("made before tmb shipped its own, is the project's again: it starts on its own prompt with its own grants, and is deleted as any other", () => {
    store.createRole(HUMAN, OWN);
    store.recordRoleChange(HUMAN, { role: "curator", permission: "task.start", change: "grant" });

    const [written, ...others] = subagentRolesOf(store, "host-a").filter(({ name }) => name === "curator");
    expect(others).toEqual([]);
    expect(written!.prompt).toContain("You hang paintings.");
    expect(written!.permissions).toContain("task.start");
    expect(roleList(store, HUMAN, {}).filter(({ role }) => role === "curator")).toMatchObject([{ purpose: "Hangs paintings.", granted: ["task.start"] }]);
    expect(start()).toMatchObject({ decision: "allow", reason: expect.stringContaining("started") });
    expect(store.openRuns("curator")).toHaveLength(1);
    expect(roleDelete(store, HUMAN, { name: "curator" })).toMatchObject({ revoked: ["task.start"] });
    expect(store.listRoles()).toEqual([]);
  });

  test("made now, holds none of the grants the user gave to tmb's", () => {
    store.recordRoleChange(HUMAN, { role: "curator", permission: "issue.create", change: "grant" });
    store.recordRoleChange(HUMAN, { role: "curator", permission: "issue.note", change: "grant" });
    expect(roleCreate(store, HUMAN, { ...OWN, permissions: ["issue.note"] }).role.granted).toEqual(["issue.note"]);
    expect(held()).toContain("issue.note");
    expect(held()).not.toContain("issue.create");
  });

  test("without one, tmb's old runs and sessions of the role are still listed, one left open included, and a start opens no run", () => {
    const actor: Actor = { kind: "agent", role: "curator", host: "host-a" };
    store.createRole(HUMAN, OWN);
    const ended = store.appendRun(actor, { role: "curator" });
    store.endRun(actor, ended, { outcome: "finished", cost: null });
    const open = store.appendRun(actor, { role: "curator" });
    store.openSession({ host: "host-a", hostSessionId: "s1", role: "curator" });
    store.deleteRole(HUMAN, store.listRoles()[0]!.id);

    expect(start()).toEqual({ decision: "allow" });
    expect(decide({ type: "after-agent-stop", projectDir: project, host: "host-a", role: "curator", action: "" })).toMatchObject({ decision: "allow" });
    expect(store.pageRuns({ role: "curator", limit: 10, offset: 0 }).runs.map(({ id }) => id).sort()).toEqual([ended, open].sort());
    expect(store.openRuns("curator").map(({ id }) => id)).toEqual([open]);
    expect(store.sessionOf("host-a", "s1")).toMatchObject({ role: "curator" });
  });
});
