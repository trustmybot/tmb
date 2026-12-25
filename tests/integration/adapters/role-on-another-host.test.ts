// A worker on another host, from the settings to the host's own command: role_hosts and role_models set, task_start
// asked by a planner on one host, and the tmb command it answers with, which runs what the other host's real adapter builds.
import { expect, setDefaultTimeout, test } from "bun:test";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { subagentRolesOf, writeSetting } from "../../../src/engine/index.ts";
import { hostStartPlan, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { context, HUMAN, project, spec, store, useTaskProject } from "../../unit/engine/tools/handlers/tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const MODELS: Record<string, string> = { "claude-code": "claude-sonnet-5-5", codex: "gpt-6-luna", antigravity: "flash" };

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
