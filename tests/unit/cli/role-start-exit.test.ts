// How `tmb role start` ends with its host's process: a host that ends at once, and one whose own child outlives it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { RoleCommand } from "../../../src/cli/commands/role.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { openRecord, registerRoleCommand, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

/** The stand-ins are shell scripts, which Windows does not run. */
const POSIX = process.platform !== "win32";

let record: TestRecord;

beforeEach(() => {
  record = openRecord({ host_roles: { "host-a": "planner" } });
  record.store.createRole(HUMAN, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
  record.set("role_hosts", { designer: "host-a" });
});

afterEach(() => record.close());

/** Runs the role on a stand-in host that is the shell script `body`; returns the start's exit code and what it printed. */
async function startOn(body: string): Promise<{ code: number; out: string[] }> {
  const program = path.join(record.dir, "host.sh");
  writeFileSync(program, `#!/bin/sh\n${body}`, { mode: 0o755 });
  registerRoleCommand("host-a", () => ({ argv: [program] }));
  const said: string[] = [];
  const reader = { read: (line: string) => said.push(line) > 0, end: () => ({ report: { hostSessionId: null, error: null }, answer: said.join("\n") || null, model: null }) };
  const host = { id: "host-a", name: "Host A", runReader: () => reader } as unknown as HostAdapter;
  const out: string[] = [];
  const command = new RoleCommand({ output: { out: (text) => out.push(text), err: () => {} }, cwd: () => record.dir }, [host]);
  return { code: await command.run(["start", "designer", "agent=designer"]), out };
}

describe.skipIf(!POSIX)("a start ends with its host", () => {
  test("that is an empty script, with exit code 0", async () => {
    expect(await startOn("")).toEqual({ code: 0, out: [] });
  });

  test("that fails at once, with the host's exit code", async () => {
    expect(await startOn("exit 7\n")).toEqual({ code: 7, out: [] });
  });

  test("that a signal ends at once, with the signal's exit code", async () => {
    expect(await startOn("kill -KILL $$\n")).toEqual({ code: 137, out: [] });
  });

  test("two seconds after it, when a child of the host keeps the output open", async () => {
    const childPid = path.join(record.dir, "child.pid");
    const startedAt = performance.now();
    try {
      expect(await startOn(`sleep 25 &\necho $! > '${childPid}'\necho drawn\nexit 3\n`)).toEqual({ code: 3, out: ["drawn"] });
      const tookMs = performance.now() - startedAt;
      expect(tookMs).toBeGreaterThanOrEqual(1_990);
      expect(tookMs).toBeLessThan(20_000);
    } finally {
      process.kill(Number(readFileSync(childPid, "utf8")), "SIGKILL");
    }
  });
});
