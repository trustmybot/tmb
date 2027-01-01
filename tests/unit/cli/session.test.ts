// `tmb session list` and `tmb session rename` (trustmybot/tmb#1146). The typed yes a rename needs is human-only.test.ts's.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { SessionCommand } from "../../../src/cli/commands/session.ts";
import { UsageError } from "../../../src/cli/program/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = { id: "host-a", sessionNames: () => new Map([["one", "Billing work"]]) } as unknown as HostAdapter;
let record: TestRecord;

beforeEach(() => {
  record = openRecord();
  for (const hostSessionId of ["one", "two"]) record.store.openSession({ host: "host-a", hostSessionId, role: "planner" });
});

afterEach(() => record.close());

async function run(...args: string[]): Promise<{ code: number; out: string }> {
  const out: string[] = [];
  const command = new SessionCommand({ output: { out: (text) => out.push(text), err: (text) => out.push(text) }, cwd: () => record.dir }, undefined, [HOST]);
  return { code: await command.run(args), out: out.join("\n") };
}

test("list shows each open session's address, host, whether it is at work and its shown name", async () => {
  expect(await run("list")).toEqual({ code: 0, out: 'billing-work  host-a  at work  "Billing work"\nhost-a  host-a  at work' });
  expect(JSON.parse((await run("list", "--json")).out)[1]).toEqual({ address: "host-a", shown_name: null, host: "host-a", state: "at_work" });
});

test("rename gives a new address, and a taken one is refused naming who has it", async () => {
  await run("list");
  expect(await run("rename", "host-a", "Release Desk")).toEqual({ code: 0, out: "The session's address is now release-desk." });
  const taken = await run("rename", "release-desk", "billing-work");
  expect(taken.code).toBe(1);
  expect(taken.out).toContain('shown as "Billing work"');
  expect(run("rename", "release-desk")).rejects.toBeInstanceOf(UsageError);
});

test("list shows only a verified binding snapshot for the current project while enabled", async () => {
  record.set("botob", { enabled: true });
  const { id } = record.store.sessionOf("host-a", "two")!;
  const verifiedAt = "2026-01-02T03:05:00.000Z";
  const proofDir = path.join(record.store.folder, "botob");
  mkdirSync(proofDir);
  writeFileSync(path.join(proofDir, `${id}.json`), JSON.stringify({ asked_at: verifiedAt, checks: 1, proven_at: verifiedAt }));

  const listed = async () => JSON.parse((await run("list", "--json")).out) as { address: string; botob?: object }[];
  expect((await listed())[1]).not.toHaveProperty("botob");

  const binding = { sessionId: id, hostSessionId: "two", name: "example-binding", bindingRef: "private-reference" };
  expect(record.store.botobDelivery.saveBinding({ ...binding, scope: path.join(record.dir, "another-project"), verifiedAt: "2026-01-02T03:04:59.000Z" })).toBe(true);
  expect((await listed())[1]).not.toHaveProperty("botob");
  expect(record.store.botobDelivery.saveBinding({ ...binding, scope: record.dir, verifiedAt })).toBe(true);
  expect((await run("list")).out).toEndWith(`BoToB: example-binding, verified at ${verifiedAt}`);
  expect((await listed()).map(({ botob }) => botob)).toEqual([undefined, { state: "verified", name: "example-binding", verified_at: verifiedAt }]);

  record.set("botob", { enabled: false, deliver_requests: true });
  expect((await listed())[1]).not.toHaveProperty("botob");
  expect((await run("list")).out).not.toContain("BoToB");
});
