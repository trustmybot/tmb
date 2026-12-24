// A worker on another host end to end: role_hosts and role_models in the settings, task_start asked by a
// planner on one host, and the command the other host's real adapter builds.
import { expect, setDefaultTimeout, test } from "bun:test";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { shellWord } from "../../../src/engine/team/index.ts";
import { taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { context, HUMAN, spec, store, useTaskProject } from "../../unit/engine/tools/handlers/tasks-fixtures.ts";

setDefaultTimeout(30_000);

useTaskProject();

const MODELS: Record<string, string> = { "claude-code": "claude-sonnet-5-5", codex: "gpt-6-luna", antigravity: "flash" };

for (const planner of HOST_ADAPTERS) {
  for (const other of HOST_ADAPTERS.filter(({ id }) => id !== planner.id)) {
    test(`a planner on ${planner.name} gets the ${other.name} worker's command, on that host's own pair`, () => {
      writeSetting(store, HUMAN, "host_roles", { [planner.id]: "planner", [other.id]: "planner" });
      writeSetting(store, HUMAN, "role_models", { [planner.id]: { worker: { model: MODELS[planner.id]!, effort: "low" } }, [other.id]: { worker: { model: MODELS[other.id]!, effort: "high" } } });
      writeSetting(store, HUMAN, "role_hosts", { worker: other.id });
      const { id, brief } = taskStart(store, { kind: "agent", role: "planner", host: planner.id }, spec(), context());
      const argv = other.roleCommand({ name: "worker", model: MODELS[other.id]!, effort: "high" }, `task_id=${id}`, brief.worktree!);
      expect(brief.startOn).toEqual({ host: other.id, argv, command: `${argv.map(shellWord).join(" ")} < /dev/null`, folder: brief.worktree! });
    });
  }
}
