// The Live page run as `tmb dashboard` over the prepared record: its route, and the page drawn from it.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { LiveWork } from "../../../src/dashboard/record/index.ts";
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import { renderSteps } from "./api-fixtures.ts";
import { SEED } from "./record.ts";
import { api, base, ids, projectDir, startServer, stopServer } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

beforeAll(startServer, 60_000);
afterAll(stopServer);

test("shows runs of two hosts under their sessions, and the seed's old run that names no session as silent", async () => {
  const opened = openProjectStore(projectDir(), { create: false });
  if (!opened.ok) throw opened.error;
  for (const host of ["claude-code", "codex"]) {
    const session = opened.store.openSession({ host, hostSessionId: `live-${host}`, role: "planner", launchFolder: host === "codex" ? "." : null });
    opened.store.appendRun({ kind: "agent", role: "worker", host, session }, { taskId: ids.taskId, role: "worker" });
  }
  opened.store.close();

  const read = await api<LiveWork>("live");
  expect(read.sessions.map((s) => s.host).sort()).toEqual(["claude-code", "codex"]);
  expect(read.sessions.map((s) => `${s.host} ${s.launch_folder}`).sort()).toEqual(["claude-code null", "codex ."]);
  expect(read.runs.map((r) => [r.role, r.stalled])).toEqual([["worker", false], ["worker", false], ["planner", true]]);

  const [shown] = renderSteps(base, [{ hash: "#/live", texts: ["Live Sessions", "Open Tasks", "Claude Code · model not recorded", "Codex · model not recorded", "Planner · started", "Planner · No repo", "No session recorded", "No event for", SEED.taskTitle], selectors: ['[data-run-state="running"]', '[data-run-state="no_event"]'] }]);
  expect(shown!.found['[data-run-state="running"]']).toHaveLength(2);
  expect(shown!.found['[data-run-state="no_event"]']).toHaveLength(1);
});
