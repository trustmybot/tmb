// The user's notice, sent through the dashboard's server, wakes each open session that can be woken; its end wakes none. The host's
// command is a stand-in, so no real host runs.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TOKEN_HEADER } from "../../../src/dashboard/http/constants.ts";
import { type Dashboard, startDashboard } from "../../../src/dashboard/index.ts";
import { openProjectStore, type Store } from "../../../src/engine/index.ts";
import { openWakeFile } from "../../../src/engine/session/index.ts";

setDefaultTimeout(30_000);

const [FILE_HOST, COMMAND_HOST, TURN_HOST] = ["host-file", "host-command", "host-turns"];

let project: string;
let store: Store;
let dashboard: Dashboard;
let wakeFile: string;
/** The sessions the command was started for, each with the active notices the record held by then. */
let started: [string, string[]][];

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-wake-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  const open = (host: string, hostSessionId: string) => store.getSession(store.openSession({ host, hostSessionId, role: "planner" }))!;
  wakeFile = openWakeFile(store, project, open(FILE_HOST, "f-1"))!;
  for (const id of ["c-1", "c-2", "c-closed"]) open(COMMAND_HOST, id);
  open(TURN_HOST, "t-1");
  started = [];
  const sessions = [[FILE_HOST, "f-1"], [COMMAND_HOST, "c-1"], [COMMAND_HOST, "c-2"], [TURN_HOST, "t-1"]].map(([host, hostSessionId]) => ({ host: host!, hostSessionId: hostSessionId! }));
  dashboard = startDashboard({
    projectDir: project,
    port: 0,
    connections: () => ({ sessions, unnamed: false, namingHosts: [FILE_HOST, COMMAND_HOST, TURN_HOST] }),
    sessionWakers: (host) =>
      host !== COMMAND_HOST
        ? undefined
        : (hostSessionId) => {
            started.push([hostSessionId, store.messages.activeNotices().map(({ id }) => id)]);
            if (hostSessionId === "c-1") throw new Error("the command failed");
          },
  });
});

afterEach(async () => {
  await dashboard.stop();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** Changes something through the server, and answers its status and answer with the sessions it woke. */
async function send(route: string, body: unknown) {
  const { token } = (await (await fetch(new URL("api/token", dashboard.url))).json()) as { token: string };
  const res = await fetch(new URL(`api/${route}`, dashboard.url), { method: "POST", headers: { "content-type": "application/json", [TOKEN_HEADER]: token }, body: JSON.stringify(body) });
  const byFile = existsSync(wakeFile);
  rmSync(wakeFile, { force: true });
  return { status: res.status, answer: (await res.json()) as { id: string; state: string }, byFile, byCommand: started.splice(0).sort() };
}

test("the user's notice wakes each open session that can be woken once it is saved, a failure to wake one changes nothing, and its end wakes none", async () => {
  const sent = await send("broadcasts", { text: "Finish what you hold" });
  const { id } = sent.answer;
  expect(sent).toEqual({ status: 200, answer: { id, state: "active" }, byFile: true, byCommand: [["c-1", [id]], ["c-2", [id]]] });

  const replaced = await send("broadcasts", { text: "Merge again", replaces: id });
  const next = replaced.answer.id;
  expect(replaced).toEqual({ status: 200, answer: { id: next, state: "active" }, byFile: true, byCommand: [["c-1", [next]], ["c-2", [next]]] });

  expect(await send(`broadcasts/${next}/end`, {})).toEqual({ status: 200, answer: { id: next, state: "lifted" }, byFile: false, byCommand: [] });
  expect(await send("broadcasts", { text: " " })).toMatchObject({ status: 400, byFile: false, byCommand: [] });
});
