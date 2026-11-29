// The engine's subagent roles: what each may do, in host-neutral terms, and the prompt it is written with.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { roleCreate, roleDelete } from "../../../src/engine/tools/handlers/roles.ts";
import { CAPABILITIES, createdSubagentRole, parsePromptFile, readSettings, RULES_HEADING, SUBAGENT_ROLES, subagentRolesOf, withRoleModels, withRules, writeSetting } from "../../../src/engine/index.ts";
import { type Actor, openStore, ROLES } from "../../../src/engine/record/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
      const file = parsePromptFile(entry.name, readFileSync(path.join(ROOT, "prompts", "roles", entry.name, "ROLE.md"), "utf8"), { name: entry.name, description: true });
      expect(entry.description).toBe(file.description!);
      expect(entry.prompt).toBe(withRules(file.body));
      expect(entry.prompt).toStartWith(file.body.trimEnd());
      expect(entry.prompt).toContain(`\n\n${RULES_HEADING}\n\n`);
    }
  });

  test("a role the project created ends with the rules too", () => {
    const created = createdSubagentRole({ name: "designer", purpose: "Draws screens.", prompt: "You draw screens." } as Parameters<typeof createdSubagentRole>[0]);
    expect(created.prompt).toBe(withRules('You draw screens.\n\nPass `role: "designer"` on every call to tmb\'s tools.\n'));
  });

  test("model and effort are left to the host", () => {
    for (const entry of SUBAGENT_ROLES) {
      expect(entry.model).toBeUndefined();
      expect(entry.effort).toBeUndefined();
    }
  });
});

describe("each role's own model", () => {
  const HUMAN: Actor = { kind: "human" };

  test("a role carries the model and effort the project set for it, and one left out carries neither", () => {
    const roles = withRoleModels(SUBAGENT_ROLES, { worker: { model: "model-a", effort: "mid" } });
    expect(roles.map((entry) => [entry.name, entry.model, entry.effort])).toEqual([
      ["worker", "model-a", "mid"],
      ["reviewer", undefined, undefined],
    ]);
    expect(roles[0]!.prompt).toBe(role("worker").prompt);
    expect(withRoleModels(SUBAGENT_ROLES, { reviewer: { model: "model-b" } })[1]).not.toHaveProperty("effort");
    expect(withRoleModels(SUBAGENT_ROLES, null).every((entry) => entry.model === undefined && entry.effort === undefined)).toBe(true);
  });

  test("the project's roles carry the stored setting, a created role's too", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-models-"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      opened.store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
      expect(subagentRolesOf(opened.store).every((entry) => entry.model === undefined)).toBe(true);
      writeSetting(opened.store, HUMAN, "role_models", { reviewer: { model: "model-b", effort: "low" }, designer: { model: "model-c" } });
      expect(subagentRolesOf(opened.store).map((entry) => [entry.name, entry.model, entry.effort])).toEqual([
        ["worker", undefined, undefined],
        ["reviewer", "model-b", "low"],
        ["designer", "model-c", undefined],
      ]);
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("role_delete takes the deleted role's pair out of the setting, and leaves the others", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-role-models-"));
    const opened = openStore(path.join(dir, "tmb.db"), { create: true });
    if (!opened.ok) throw opened.error;
    try {
      roleCreate(opened.store, HUMAN, { name: "docs-writer", purpose: "Writes docs.", prompt: "You write docs.", actions: [] });
      writeSetting(opened.store, HUMAN, "role_models", { "docs-writer": { model: "m1" }, reviewer: { model: "m3", effort: "low" } });
      roleDelete(opened.store, HUMAN, { name: "docs-writer" });
      expect(readSettings(opened.store).role_models).toEqual({ reviewer: { model: "m3", effort: "low" } });
      // The setting names no deleted role, so the next write of another role's pair stores.
      expect(writeSetting(opened.store, HUMAN, "role_models", { worker: { model: "m2" } })).toBe(true);
      expect(readSettings(opened.store).role_models).toEqual({ worker: { model: "m2" } });
      // A role with no pair is deleted without a setting change.
      roleCreate(opened.store, HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", actions: [] });
      const changes = opened.store.listSettingChanges().length;
      roleDelete(opened.store, HUMAN, { name: "designer" });
      expect(opened.store.listSettingChanges()).toHaveLength(changes);
    } finally {
      opened.store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
