// The user's notice, sent through the dashboard's server, wakes each open session that can be woken; its end wakes none; and one
// thread's read says how each session that has not read it will hear. The host's command is a stand-in, so no real host runs.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TOKEN_HEADER } from "../../../src/dashboard/http/constants.ts";
import type { Dashboard } from "../../../src/dashboard/index.ts";
import { openProjectStore, registerNewsAtStartOnly, type Store } from "../../../src/engine/index.ts";
import { messageActs, openWakeFile } from "../../../src/engine/session/index.ts";
import { startDashboard } from "./start-dashboard.ts";

setDefaultTimeout(30_000);

const [FILE_HOST, COMMAND_HOST, TURN_HOST, START_HOST] = ["host-file", "host-command", "host-turns", "host-start"];
registerNewsAtStartOnly(START_HOST);

let project: string;
let store: Store;
let dashboard: Dashboard;
let wakeFile: string;
/** The sessions the command was started for, each with the active notices the record held by then. */
let started: [string, string[]][];
let sessionIds: Map<string, string>;
let connectionReads: number;
/** The sessions whose tool server is connected: the open ones. */
let connected: { host: string; hostSessionId: string }[];

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-wake-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  sessionIds = new Map();
  connectionReads = 0;
  const open = (host: string, hostSessionId: string) => {
    const id = store.openSession({ host, hostSessionId, role: "planner" });
    store.sessions.setHostName({ kind: "agent", role: "planner", host }, id, hostSessionId);
    sessionIds.set(hostSessionId, id);
    return store.getSession(id)!;
  };
  wakeFile = openWakeFile(store, project, open(FILE_HOST, "f-1"))!;
  for (const id of ["c-1", "c-2", "c-closed"]) open(COMMAND_HOST, id);
  open(TURN_HOST, "t-1");
  open(START_HOST, "s-1");
  started = [];
  connected = [[FILE_HOST, "f-1"], [COMMAND_HOST, "c-1"], [COMMAND_HOST, "c-2"], [TURN_HOST, "t-1"], [START_HOST, "s-1"]].map(([host, hostSessionId]) => ({ host: host!, hostSessionId: hostSessionId! }));
  dashboard = startDashboard({
    projectDir: project,
    port: 0,
    connections: () => {
      connectionReads += 1;
      return { sessions: connected, unnamed: false, namingHosts: [FILE_HOST, COMMAND_HOST, TURN_HOST, START_HOST] };
    },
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

const as = (session: string) => {
  const id = sessionIds.get(session)!;
  return messageActs(store, { kind: "agent", role: "planner", host: store.getSession(id)!.host, session: id }, {});
};

/** The session's tool server ends, as when its host is closed. */
const close = (session: string) => {
  connected = connected.filter(({ hostSessionId }) => hostSessionId !== session);
};

/** How each session that has not read the thread's first message will hear of it, as the server answers. */
async function hears(id: string): Promise<Record<string, string | null>> {
  const { messages } = (await (await fetch(new URL(`api/messages/${id}`, dashboard.url))).json()) as { messages: { unread_by: { name: string; hears_at: string | null }[] }[] };
  return Object.fromEntries(messages[0]!.unread_by.map(({ name, hears_at }) => [name, hears_at]));
}

test("the user's notice says woken for each open session that can be woken, and turn or start for the others, until it ends", async () => {
  const { id } = (await send("broadcasts", { text: "Finish what you hold" })).answer;
  const all = { "f-1": "woken", "c-1": "woken", "c-2": "woken", "t-1": "turn", "s-1": "start" };
  expect(await hears(id)).toEqual(all);
  close("c-2");
  expect(await hears(id)).toEqual({ ...all, "c-2": "turn" });
  await send(`broadcasts/${id}/end`, {});
  expect(Object.values(await hears(id)).filter((way) => way !== null)).toEqual([]);
});

test("a named request says woken only for an open session that can be woken, and a request or a session's notice to all for none", async () => {
  const from = as("t-1");
  const named = async (to: string) => hears(from.request(`For ${to}`, to).id);
  expect([await named("f-1"), await named("c-1"), await named("s-1")]).toEqual([{ "f-1": "woken" }, { "c-1": "woken" }, { "s-1": "start" }]);
  const { id: toClosed } = from.request("For c-2", "c-2");
  expect(await hears(toClosed)).toEqual({ "c-2": "woken" });
  close("c-2");
  expect(await hears(toClosed)).toEqual({ "c-2": "turn" });
  for (const { id } of [from.request("Who can review this?"), from.notice("Hold merges")]) {
    expect(await hears(id)).toMatchObject({ "f-1": "turn", "c-1": "turn", "s-1": "start" });
  }
});

test("the list of threads looks at no open session", async () => {
  as("t-1").request("Review the draft", "c-1");
  await send("broadcasts", { text: "Finish what you hold" });
  connectionReads = 0;
  const { total } = (await (await fetch(new URL("api/messages", dashboard.url))).json()) as { total: number };
  expect([total, connectionReads]).toEqual([2, 0]);
});
