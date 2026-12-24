// `tmb role start` hands a panel review's start, its review and its host, to the engine, which answers from the record.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { RoleCommand } from "../../../src/cli/commands/role.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

let record: TestRecord;

beforeEach(() => {
  record = openRecord({ host_roles: { "host-a": "planner" } });
  record.store.createFeature(HUMAN, { name: "feat/x", baseBranch: "main", baseCommit: "a".repeat(40) });
});

afterEach(() => record.close());

async function start(...flags: string[]): Promise<{ code: number; err: string }> {
  const err: string[] = [];
  const command = new RoleCommand({ output: { out: () => {}, err: (text) => err.push(text) }, cwd: () => record.dir });
  return { code: await command.run(["start", "reviewer", "feature=feat/x", ...flags]), err: err.join("\n") };
}

test("--host is taken with --review panel only, and names a host set up in the project", async () => {
  expect(await start("--review", "panel", "--host", "host-gone")).toEqual({ code: 1, err: expect.stringMatching(/--host: .*got "host-gone"/u) });
  expect(await start("--review", "panel")).toEqual({ code: 1, err: expect.stringContaining("--review panel needs --host <id>") });
  expect(await start("--review", "deep", "--host", "host-a")).toEqual({ code: 1, err: expect.stringContaining("--host goes only with --review panel") });
});

test("a review of no such name is a usage error that names panel too", async () => {
  expect(start("--review", "light")).rejects.toThrow('--review takes standard or deep, or panel with --host, got "light"');
});
