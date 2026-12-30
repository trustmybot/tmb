// A worker on another host, from the settings to the host's own command: role_hosts and role_models set, task_start
// asked by a planner on one host, and the tmb command it answers with, which runs what the other host's real adapter builds.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { defaultRoleModel, readSettings, subagentRolesOf, writeSetting } from "../../../src/engine/index.ts";
import { hostStartPlan, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { context, HUMAN, project, spec, store, useTaskProject } from "../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const originalPath = process.env.PATH;
const originalClaudeHome = process.env.CLAUDE_CONFIG_DIR;
beforeEach(() => {
  process.env.CLAUDE_CONFIG_DIR = project;
  if (process.platform === "win32") return;
  const agy = path.join(project, ".tmb", "agy");
  writeFileSync(agy, '#!/bin/sh\n[ "$1" = models ] || exit 1\nprintf "%s\\n" gemini-4-neon-medium gemini-4-hydrogen-high gemini-helium-low\n');
  chmodSync(agy, 0o755);
  process.env.PATH = `${path.dirname(agy)}${path.delimiter}${originalPath ?? ""}`;
});
afterEach(() => {
  if (originalPath === undefined) delete process.env.PATH;
  else process.env.PATH = originalPath;
  if (originalClaudeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = originalClaudeHome;
});

const MODELS: Record<string, string> = { "claude-code": "claude-sonnet-5-5", codex: "gpt-6-luna", antigravity: "flash" };

/** Each host's own words for a pair named for one start, in place of the stored model at high effort. */
const NAMED: Record<string, { model: string; effort: string; words: string }> = {
  "claude-code": { model: "claude-opus-5-5", effort: "low", words: "--model claude-opus-5-5 --effort low" },
  codex: { model: "gpt-6.2-sol", effort: "low", words: "-m gpt-6.2-sol -c model_reasoning_effort=low" },
  antigravity: { model: "gemini-helium-low", effort: "low", words: "--model gemini-helium-low --effort low" },
};

test.each(HOST_ADAPTERS.map(({ id }) => id))("%s is given the model and the effort named for one start, and role_models' pair again on the next", (host) => {
  writeSetting(store, HUMAN, "host_roles", { [host]: "planner" });
  const stored = { [host]: { worker: { model: MODELS[host]!, effort: "high" } } };
  writeSetting(store, HUMAN, "role_models", stored);
  const { id } = taskStart(store, { kind: "agent", role: "planner", host }, spec(), context());
  const request = { role: "worker", prompt: `task_id=${id}`, host };
  const { words, ...pair } = NAMED[host]!;
  const before = hostStartPlan(store, project, request);
  const named = hostStartPlan(store, project, { ...request, ...pair });
  expect(named.argv.join(" ")).toContain(words);
  expect(named.asked).toEqual(pair);
  expect(readSettings(store).role_models).toEqual(stored);
  expect(hostStartPlan(store, project, request)).toEqual(before);
});

/** What `tmb role start` runs a worker on with the pair init writes for the host. */
const DEFAULT_WORDS: Record<string, string> = {
  "claude-code": "--model opus --effort medium",
  codex: "-m gpt-6.2-sol -c model_reasoning_effort=medium",
  antigravity: "--model gemini-4-neon-medium --effort medium",
};

test.each(HOST_ADAPTERS.filter(({ id }) => id !== "antigravity" || process.platform !== "win32"))("$id starts a worker on the first pair its adapter recommends", (host) => {
  writeSetting(store, HUMAN, "host_roles", { [host.id]: "planner" });
  writeSetting(store, HUMAN, "role_models", { [host.id]: { worker: defaultRoleModel(host.recommendModels, "worker")! } });
  const { id } = taskStart(store, { kind: "agent", role: "planner", host: host.id }, spec(), context());
  expect(hostStartPlan(store, project, { role: "worker", prompt: `task_id=${id}`, host: host.id }).argv.join(" ")).toContain(DEFAULT_WORDS[host.id]!);
});

for (const planner of HOST_ADAPTERS) {
  for (const other of HOST_ADAPTERS.filter(({ id }) => id !== planner.id)) {
    test(`a planner on ${planner.name} gets the ${other.name} worker's command, on that host's own pair`, () => {
      writeSetting(store, HUMAN, "host_roles", { [planner.id]: "planner", [other.id]: "planner" });
      writeSetting(store, HUMAN, "role_models", { [planner.id]: { worker: { model: MODELS[planner.id]!, effort: "low" } }, [other.id]: { worker: { model: MODELS[other.id]!, effort: "high" } } });
      writeSetting(store, HUMAN, "role_hosts", { worker: other.id });
      const { id, brief } = taskStart(store, { kind: "agent", role: "planner", host: planner.id }, spec(), { ...context(), tmbCommand: ["tmb"] });
      const worker = subagentRolesOf(store, other.id).find(({ name }) => name === "worker")!;
      expect(worker).toMatchObject({ model: MODELS[other.id]!, effort: "high" });
      const command = other.roleCommand(worker, `task_id=${id}`, brief.worktree!, project);
      const start = ["tmb", "role", "start", "worker", `task_id=${id}`];
      expect(brief.startOn).toEqual({ host: other.id, argv: start, command: start.join(" "), folder: brief.worktree! });
      expect(hostStartPlan(store, project, { role: "worker", prompt: start.at(-1)! })).toEqual({ host: other.id, ...command, folder: brief.worktree! });
    });
  }
}
