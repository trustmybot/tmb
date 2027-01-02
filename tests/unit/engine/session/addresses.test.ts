// The one word each conversation with a planner is written by: where it comes from, who may change it, and who has none
// (docs/architecture/COMMUNICATION.md, section 3).
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { keepHostName, listSessions, renameSession, type SessionNames } from "../../../../src/engine/session/index.ts";
import { readHostNames } from "../../../../src/engine/session/addresses.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;

let project: string;
let store: Store;
/** The sessions whose tool server is connected: the open ones. */
let connected: string[];
let a: string;
let c: string;

const session = (name: string, host = "host-a"): string => store.openSession({ host, hostSessionId: name, role: "planner" });
const signs = {
  connections: () => ({ sessions: connected.map((id) => ({ host: id.startsWith("x") ? "host-b" : "host-a", hostSessionId: id })), unnamed: false, namingHosts: ["host-a", "host-b"] }),
};
const list = (asking: string | null = a) => listSessions(store, asking, signs);

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-addresses-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  const [first, second, third] = ["a", "b", "c"].map((name) => session(name)) as [string, string, string];
  for (const [id, name] of [[first, "Alpha"], [second, "Beta"], [third, "Gamma"]] as const) store.sessions.setHostName(PLANNER, id, name);
  [a, c] = [first, third];
  connected = ["a", "b", "c"];
});

afterEach(() => {
  setSystemTime();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("each planner session gets one of its own, from the host's name or the host's word, at most 32 characters", () => {
  const [d, e, x, y] = [session("d"), session("e"), session("x1", "host-b"), session("x2", "host-b")] as const;
  connected.push("d", "e", "x1", "x2");
  const long = "A very long name of a session that goes on";
  const names: SessionNames = (host) => new Map(host === "host-a" ? [["d", long], ["e", long]] : []);
  readHostNames(store, names, ["host-a", "host-b"]);
  const listed = new Map(list().map((each) => [each.address, each]));
  expect(listed.size).toBe(7);
  for (const address of listed.keys()) expect(address.length).toBeLessThanOrEqual(32);
  expect([d, e, x, y].map((id) => store.getSession(id)!.name)).toEqual(["a-very-long-name-of-a-session-th", "a-very-long-name-of-a-session-2", "host-b", "host-b-2"]);
  expect(listed.get("alpha")).toMatchObject({ shown_name: "Alpha", host: "host-a", you: true });
});

test("a worker's or a reviewer's session is not named", () => {
  const issue = store.createIssue(HUMAN, { title: "Work", labels: [] });
  const task = store.appendTask({ ...PLANNER, session: a }, { issueId: issue, title: "Work" });
  const worker = store.openSession({ host: "host-a", hostSessionId: "w", role: "worker", startedInTask: task });
  connected.push("w");
  expect(() => store.sessions.setHostName(PLANNER, worker, "Helper")).toThrow("has no conversation");
  keepHostName(store, store.getSession(worker), "Helper");
  expect(list(null).map(({ address }) => address)).toEqual(["alpha", "beta", "gamma"]);
});

test("the user renames one; a taken address is refused naming who has it, and one ever used is given to no other", () => {
  list();
  expect(renameSession(store, "alpha", "Release Desk")).toBe("release-desk");
  expect(store.getSession(a)).toMatchObject({ name: "release-desk", nameSource: "user" });
  expect(() => renameSession(store, "beta", "release-desk")).toThrow('another session, shown as "Alpha"');
  store.sessions.setName(PLANNER, c, "check-runner", "tmb");
  store.sessions.setRole(PLANNER, c, "worker");
  expect(() => renameSession(store, "beta", "Check Runner")).toThrow("check-runner is the address of another session");
  expect(() => renameSession(store, "nobody", "x")).toThrow("no session has the address");
  expect(() => renameSession(store, "beta", "!!")).toThrow("one word");
  const next = session("next");
  connected.push("next");
  store.sessions.setHostName(PLANNER, next, "Alpha");
  list(next);
  expect(store.getSession(next)!.name).toBe("alpha-2");
});

test("a chat that works in another project is not listed as open by its host's activity", () => {
  const later = new Date(Date.now() + 2 * 60 * 60_000);
  setSystemTime(later);
  const addresses = (elsewhere: string[]) =>
    listSessions(store, null, {
      activity: { projectDir: project, probe: (_host, { hostSessionId }) => (hostSessionId === "b" ? later : null) },
      connections: () => ({ sessions: [{ host: "host-a", hostSessionId: "a" }], unnamed: true, namingHosts: ["host-a"], elsewhere: elsewhere.map((hostSessionId) => ({ host: "host-a", hostSessionId })) }),
    }).map(({ address }) => address);
  expect(addresses([])).toEqual(["alpha", "beta"]);
  expect(addresses(["b"])).toEqual(["alpha"]);
});
