// `tmb role start` hands a panel review's start, its review and its host, to the engine, which answers from the record.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { FeatureCommand } from "../../../src/cli/commands/feature.ts";
import { RoleCommand } from "../../../src/cli/commands/role.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { git } from "../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../lib/project.ts";
import { openRecord, registerCommandPair, registerRoleCommand, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

let record: TestRecord;

beforeEach(() => {
  record = openRecord({ host_roles: { "host-a": "planner", "host-b": "planner" } });
  record.store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: "a".repeat(40) });
});

afterEach(() => record.close());

async function start(...flags: string[]): Promise<{ code: number; err: string }> {
  const err: string[] = [];
  const command = new RoleCommand({ output: { out: () => {}, err: (text) => err.push(text) }, cwd: () => record.dir });
  return { code: await command.run(["start", "reviewer", "feature=feat/x", ...flags]), err: err.join("\n") };
}

test("--host names a host set up in the project for any start, and --review panel requires it", async () => {
  expect(await start("--review", "panel", "--host", "host-gone")).toEqual({ code: 1, err: expect.stringMatching(/--host: .*host-a or host-b.*got "host-gone"/u) });
  expect(await start("--review", "panel")).toEqual({ code: 1, err: expect.stringContaining("--review panel needs --host <id>") });
  expect(await start("--review", "deep", "--host", "host-gone")).toEqual({ code: 1, err: expect.stringMatching(/--host: .*host-a or host-b.*got "host-gone"/u) });
  record.set("host_roles", { "panel-no-adapter": "planner" });
  expect(await start("--review", "deep", "--host", "panel-no-adapter")).toEqual({ code: 1, err: expect.stringContaining('--host: tmb has no adapter for "panel-no-adapter"') });
  const usage = new RoleCommand({ output: { out: () => {}, err: () => {} }, cwd: () => record.dir }).usage();
  expect(usage).toMatch(/--host <id>.*user's word/su);
  expect(usage).toMatch(/quota_balancer.*automatically/su);
});

test("a review of no such name is a usage error that names panel too", async () => {
  expect(start("--review", "light")).rejects.toThrow('--review takes standard or deep, or panel with --host, got "light"');
});

test("a start of a panel's reviewer ends the run its host left open, though no session of the new one claims a run", async () => {
  const { store, dir } = record;
  gitRepo(dir, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
  git(dir, "branch", "feat/x");
  const brief: string[] = [];
  await new FeatureCommand({ output: { out: (text) => brief.push(text), err: () => {} }, cwd: () => dir }).run(["brief", "feat/x", "--json"]);
  mkdirSync(`${(JSON.parse(brief.join("\n")) as { worktree: string }).worktree}-host-a`);
  const { id } = store.findFeature("feat/x")!;
  store.updateFeature(HUMAN, id, { panel: { commit: git(dir, "rev-parse", "feat/x"), hosts: ["host-a", "host-b"], approval: "yes", at: new Date().toISOString() } });
  const dead = store.appendRun({ kind: "agent", role: "reviewer", host: "host-a" }, { role: "reviewer", featureId: id });
  // The host is not logged in: it ends at once and raises no hook of tmb's.
  registerRoleCommand("host-a", () => ({ argv: ["false"] }));
  const reader = { read: () => true, end: () => ({ report: { hostSessionId: null, error: null }, answer: null }) };
  const host = { id: "host-a", name: "Host A", runReader: () => reader } as unknown as HostAdapter;
  const err: string[] = [];
  const command = new RoleCommand({ output: { out: () => {}, err: (text) => err.push(text) }, cwd: () => dir }, [host]);
  expect(await command.run(["start", "reviewer", "feature=feat/x", "--review", "panel", "--host", "host-a"])).toBe(1);
  expect(err.join("\n")).toContain("claimed the reviewer's run, so nothing was recorded of it");
  expect(store.getRun(dead)).toMatchObject({ outcome: "stopped", endedAt: expect.any(String) });
});

test("the printed brief says that the base moved under an open panel, and keeps the merge for after the ruling", async () => {
  const { store, dir } = record;
  gitRepo(dir, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
  git(dir, "branch", "feat/x");
  store.updateFeature(HUMAN, store.findFeature("feat/x")!.id, { panel: { commit: git(dir, "rev-parse", "feat/x"), hosts: ["host-a", "host-b"], approval: "yes", at: new Date().toISOString() } });
  const printed = async () => {
    const lines: string[] = [];
    await new FeatureCommand({ output: { out: (text) => lines.push(text), err: () => {} }, cwd: () => dir }).run(["brief", "feat/x"]);
    return lines.join("\n");
  };
  expect(await printed()).not.toContain("the base moved");
  git(dir, "commit", "-q", "--allow-empty", "-m", "moved");
  const brief = await printed();
  expect(brief).toContain("merge it into the branch once the panel is ruled on");
  expect(brief).toMatch(/the base moved: .*merge the local base branch main into feat\/x, and review the new tip\. Do so once you ruled/u);
});

test("a panel's start takes a model and an effort for itself alone", async () => {
  const { store, dir } = record;
  gitRepo(dir, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
  git(dir, "branch", "feat/x");
  const brief: string[] = [];
  await new FeatureCommand({ output: { out: (text) => brief.push(text), err: () => {} }, cwd: () => dir }).run(["brief", "feat/x", "--json"]);
  mkdirSync(`${(JSON.parse(brief.join("\n")) as { worktree: string }).worktree}-host-a`);
  store.updateFeature(HUMAN, store.findFeature("feat/x")!.id, { panel: { commit: git(dir, "rev-parse", "feat/x"), hosts: ["host-a", "host-b"], approval: "yes", at: new Date().toISOString() } });
  const started: { model?: string; effort?: string }[] = [];
  registerRoleCommand("host-a", ({ model, effort }) => {
    started.push({ model, effort });
    return { argv: ["true"] };
  });
  registerCommandPair("host-a", ({ model, effort }) => ({ model, effort }));
  const reader = { read: () => true, end: () => ({ report: { hostSessionId: null, error: null }, answer: null, model: null }) };
  const host = { id: "host-a", name: "Host A", runReader: () => reader } as unknown as HostAdapter;
  const command = new RoleCommand({ output: { out: () => {}, err: () => {} }, cwd: () => dir }, [host]);
  expect(await command.run(["start", "reviewer", "feature=feat/x", "--review", "panel", "--host", "host-a", "--model", "model-named", "--effort", "low"])).toBe(0);
  expect(new Set(started.map((pair) => JSON.stringify(pair)))).toEqual(new Set(['{"model":"model-named","effort":"low"}']));
});
