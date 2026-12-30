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

test("list says where each session stands with BoToB while its setting is on", async () => {
  record.set("botob", { enabled: true });
  const { id } = record.store.sessionOf("host-a", "two")!;
  const put = (proven_at: string | null) => writeFileSync(path.join(record.store.folder, "botob", `${id}.json`), JSON.stringify({ asked_at: "2026-01-02T03:04:05.000Z", checks: 1, proven_at }));
  mkdirSync(path.join(record.store.folder, "botob"));
  put(null);
  expect((await run("list")).out).toBe('billing-work  host-a  at work  "Billing work"  BoToB: not asked\nhost-a  host-a  at work  BoToB: asked, not proven');
  put("2026-01-02T03:05:00.000Z");
  expect((await run("list")).out).toEndWith("BoToB: proven 2026-01-02T03:05:00.000Z");
  expect(JSON.parse((await run("list", "--json")).out).map(({ botob }: { botob: object }) => botob)).toEqual([{ state: "not_asked" }, { state: "proven", proven_at: "2026-01-02T03:05:00.000Z" }]);
});
