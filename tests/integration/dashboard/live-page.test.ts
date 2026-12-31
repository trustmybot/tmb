// The Live page run as `tmb dashboard` over the prepared record: its route, and the page drawn from it.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { LiveWork } from "../../../src/dashboard/answers/index.ts";
import { openProjectStore } from "../../../src/engine/workspace/project.ts";
import { renderSteps } from "./api-fixtures.ts";
import { SEED } from "./record.ts";
import { api, base, ids, projectDir, startServer, stopServer } from "./server.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

beforeAll(startServer, 60_000);
afterAll(stopServer);

test("shows runs of two hosts under their conversations, and the seed's old run that names no session as silent", async () => {
  const opened = openProjectStore(projectDir(), { create: false });
  if (!opened.ok) throw opened.error;
  for (const host of ["claude-code", "codex"]) {
    const session = opened.store.openSession({ host, hostSessionId: `live-${host}`, role: "planner", launchFolder: host === "codex" ? "." : null });
    opened.store.appendRun({ kind: "agent", role: "worker", host, session }, { taskId: ids.taskId, role: "worker" });
  }
  opened.store.close();

  const read = await api<LiveWork>("live");
  expect(read.conversations.map((s) => s.host).sort()).toEqual(["claude-code", "codex"]);
  expect(read.conversations.map((s) => `${s.host} ${s.launch_folder}`).sort()).toEqual(["claude-code null", "codex ."]);
  expect(read.runs.map((r) => [r.role, r.stalled])).toEqual([["worker", false], ["worker", false], ["planner", true]]);

  const [shown] = renderSteps(base, [{ hash: "#/live", texts: ["Live Conversations", "Open Tasks", "Claude Code", "Codex", "started", "No repo · started", "No session recorded", "No event for", SEED.taskTitle], selectors: ['[data-run-state="running"]', '[data-run-state="no_event"]'] }]);
  expect(shown!.found['[data-run-state="running"]']).toHaveLength(2);
  expect(shown!.found['[data-run-state="no_event"]']).toHaveLength(1);
});

test("a conversation says how it is billed, a worker's own session what its own run ran on, and each open run and task the same of its run", async () => {
  const opened = openProjectStore(projectDir(), { create: false });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  const planner = store.openSession({ host: "codex", hostSessionId: "on-api", role: "planner", billing: "api" });
  const local = store.openSession({ host: "codex", hostSessionId: "on-local", role: "planner" });
  store.setSessionProvider("codex", "on-local", "local");
  const worker = store.openSession({ host: "codex", hostSessionId: "own-session", role: "worker" });
  const ran = { kind: "agent", role: "worker", host: "codex", session: worker } as const;
  const taskId = store.appendTask({ kind: "human" }, { issueId: ids.issueId, title: "On the API", state: "in_progress" });
  const run = store.appendRun(ran, { taskId, role: "worker", requestedModel: "gpt-oss:20b", billing: "api" });
  store.bindRunAgent(ran, run, "own-session");
  store.close();

  const { conversations, sessions, runs, tasks } = await api<LiveWork>("live");
  const ranOn = { maker: "OpenAI", billed_as: "api", api: "API" } as const;
  expect(conversations.find(({ session_ids }) => session_ids.includes(planner))).toMatchObject({ billed_as: "api", api: "API" });
  expect(conversations.find(({ session_ids }) => session_ids.includes(local))).toMatchObject({ billed_as: "local", api: null });
  expect(sessions.find(({ id }) => id === worker)).toMatchObject({ billed_as: "not_recorded", api: null, ran_on: ranOn });
  expect(runs.find(({ id }) => id === run)).toMatchObject(ranOn);
  expect(tasks.find(({ id }) => id === taskId)?.run_ran_on).toEqual(ranOn);
});

test("a conversation in use shows its name alone beside one of its name with no end that went quiet, which shows its address", async () => {
  const opened = openProjectStore(projectDir(), { create: false });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  const open = (address: string) => {
    const session = store.openSession({ host: "codex", hostSessionId: address, role: "planner" });
    store.sessions.setHostName({ kind: "human" }, session, "area/botob");
    store.sessions.setName({ kind: "human" }, session, address, "tmb");
    return session;
  };
  const quiet = store.backdated(new Date(Date.now() - 36 * 60 * 60_000).toISOString(), () => open("codex-15"));
  const used = open("codex-21");
  store.close();

  const { conversations } = await api<LiveWork>("live");
  const shown = (session: string) => conversations.find(({ session_ids }) => session_ids.includes(session));
  expect(shown(quiet)).toMatchObject({ live: false, address: "codex-15", told_by: "address" });
  expect(shown(used)).toMatchObject({ live: true, address: "codex-21", told_by: "name" });
});
