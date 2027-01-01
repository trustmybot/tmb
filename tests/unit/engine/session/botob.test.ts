import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { botobNameOf, isOpenMainPlanner, listSessions, signsOf, withBotob } from "../../../../src/engine/session/index.ts";
import { botobNames } from "../../../../src/engine/session/botob.ts";
import { configFilePath } from "../../../../src/engine/workspace/index.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let record: TestRecord;
let sessionId: string;
const HOST = "host-a";
const HOST_SESSION = "chat-1";
const VERIFIED_AT = "2026-01-02T03:05:00.000Z";

beforeEach(() => {
  record = openRecord({ botob: { enabled: true } });
  sessionId = record.store.openSession({ host: HOST, hostSessionId: HOST_SESSION, role: "planner" });
});

afterEach(() => record.close());

const listed = () => listSessions(record.store, null, signsOf(record.dir, {}));
const withStanding = (scope = record.dir) => withBotob(record.store, scope, listed());
const save = () => record.store.botobDelivery.saveBinding({
  sessionId, hostSessionId: HOST_SESSION, name: "example", bindingRef: "private-reference",
  scope: record.dir, verifiedAt: VERIFIED_AT,
});

test("exposes only the name, snapshot state and timestamp for the current planner", () => {
  expect(save()).toBe(true);
  expect(withStanding()).toEqual([{ ...listed()[0]!, botob: { state: "verified", name: "example", verified_at: VERIFIED_AT } }]);
});

test("shows the snapshot when enabled is left out, and hides it once disabled", () => {
  expect(save()).toBe(true);
  record.set("botob", {});
  expect(withStanding()[0]).toHaveProperty("botob");
  record.set("botob", { enabled: false });
  expect(withStanding()).toEqual(listed());
});

test("hides a stale snapshot while the config file is missing, and shows it again once a valid file leaves the setting unset", () => {
  expect(save()).toBe(true);
  const file = configFilePath(record.store.folder);
  rmSync(file);
  expect(withStanding()).toEqual(listed());
  writeFileSync(file, `[host_roles]\n${HOST} = "planner"\n`);
  expect(withStanding()[0]).toHaveProperty("botob");
});

test("does not show a binding when the canonical project differs", () => {
  expect(save()).toBe(true);
  const differentProject = path.join(record.dir, "other");
  mkdirSync(path.join(differentProject, ".tmb"), { recursive: true });
  expect(withStanding(differentProject)).toEqual(listed());
});

test("a current host role change hides the snapshot", () => {
  expect(save()).toBe(true);
  record.set("host_roles", { [HOST]: "reviewer" });
  const session = record.store.getSession(sessionId)!;
  expect(isOpenMainPlanner(record.store, session)).toBe(false);
  expect(withStanding()).toEqual(listed());
});

test("a session's own name needs its binding of this project with BoToB on, and delivery off does not hide it", () => {
  const own = (dir = record.dir) => botobNameOf(record.store, dir, record.store.getSession(sessionId)!);
  expect(own()).toBeNull();
  expect(save()).toBe(true);
  record.set("botob", { deliver_requests: false });
  expect(own()).toBe("example");
  record.set("botob", { enabled: false });
  expect(own()).toBeNull();
});

test("of the names to write to, one that two open sessions share is left out", () => {
  expect(save()).toBe(true);
  const other = record.store.openSession({ host: HOST, hostSessionId: "chat-2", role: "planner" });
  const open = () => [sessionId, other].map((id) => record.store.getSession(id)!);
  expect([...botobNames(record.store, open())]).toEqual([[sessionId, "example"]]);
  const binding = { sessionId: other, hostSessionId: "chat-2", name: "example", bindingRef: "other-reference", scope: record.dir, verifiedAt: VERIFIED_AT };
  expect(record.store.botobDelivery.saveBinding(binding)).toBe(true);
  expect([...botobNames(record.store, open())]).toEqual([]);
});
