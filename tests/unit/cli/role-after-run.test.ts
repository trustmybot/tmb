// `tmb role grant/revoke` rewrites each host's agent files once the change is recorded; a failure
// there, whether reading the settings and roles or one host's rewrite, is reported on stderr and
// never fails the command, since the change is recorded either way.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { RoleCommand } from "../../../src/cli/commands/role.ts";
import type { RecordRequest } from "../../../src/cli/commands/record.ts";
import { HUMAN } from "../../../src/cli/program/index.ts";
import type { Store } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let record: TestRecord;
let project: string;

beforeEach(() => {
  record = openRecord({ host_roles: { ["fake-host"]: "planner" } });
  project = record.dir;
});

afterEach(() => record.close());

/** A host the project is set up for, whose writeRoles is the test's. */
const fakeHost = (writeRoles: () => string[]): HostAdapter => ({ id: "fake-host", name: "Fake Host", writeRoles }) as unknown as HostAdapter;

/**
 * A RoleCommand whose afterRun reads the record through a store whose role-change reads throw.
 * Settings come from the config file since #626, so the throw sits on a store read that
 * subagentRolesOf still takes.
 */
class UnreadableSettingsRoleCommand extends RoleCommand {
  protected override afterRun(store: Store, projectDir: string, request: RecordRequest, result: unknown): void {
    const unreadable = new Proxy(store, {
      get(target, key, receiver) {
        if (key === "listRoleChanges") {
          return () => {
            throw new Error("the role changes are unreadable");
          };
        }
        const value = Reflect.get(target, key, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    super.afterRun(unreadable, projectDir, request, result);
  }
}

/** Runs `tmb role <args>` in the test's project; returns its exit code and its stdout and stderr lines. */
async function role(command: new (context: ConstructorParameters<typeof RoleCommand>[0], adapters: readonly HostAdapter[]) => RoleCommand, adapters: readonly HostAdapter[], args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new command({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => project }, adapters).run(args);
  return { code, out: out.join("\n"), err };
}

describe("tmb role grant and revoke, after the change is recorded", () => {
  test("a throw reading the settings or roles exits 0, prints the change and says the agent files were not rewritten", async () => {
    let rewrites = 0;
    const host = fakeHost(() => (rewrites++, []));
    const granted = await role(UnreadableSettingsRoleCommand, [host], ["grant", "worker", "task.abandon"]);
    expect(granted.code).toBe(0);
    expect(granted.out).toContain("Granted task.abandon to worker.");
    expect(granted.err).toHaveLength(1);
    expect(granted.err[0]).toMatch(/^tmb role: the change is recorded, but the agent files were not rewritten: the role changes are unreadable\. Run `\S+ init` to write them again\.$/);
    expect(rewrites).toBe(0);

    const revoked = await role(UnreadableSettingsRoleCommand, [host], ["revoke", "worker", "task.abandon"]);
    expect(revoked.code).toBe(0);
    expect(revoked.out).toContain("Revoked task.abandon from worker.");
    expect(revoked.err[0]).toContain("the agent files were not rewritten");
  });

  test("a host's failed rewrite names the host on stderr and exits 0", async () => {
    const host = fakeHost(() => {
      throw new Error("disk full");
    });
    const result = await role(RoleCommand, [host], ["grant", "worker", "task.abandon"]);
    expect(result.code).toBe(0);
    expect(result.out).toContain("Granted task.abandon to worker.");
    expect(result.err).toHaveLength(1);
    expect(result.err[0]).toMatch(/^tmb role: the change is recorded, but Fake Host's agent files were not rewritten: disk full\. Run `\S+ init` to write them again\.$/);
  });

  test("a successful rewrite prints the files it rewrote, not the ones that already matched", async () => {
    const host = fakeHost(() => ["Wrote .fake/agents/worker.md.", ".fake/agents/planner.md: nothing to change."]);
    const result = await role(RoleCommand, [host], ["grant", "worker", "task.abandon"]);
    expect(result.code).toBe(0);
    expect(result.err).toEqual([]);
    expect(result.out).toContain("Wrote .fake/agents/worker.md.");
    expect(result.out).not.toContain("planner.md");
  });
});

describe("tmb role's help", () => {
  test("says a created role's instructions follow the start line as further arguments, and that a lone - reads standard input", () => {
    const usage = new RoleCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }, []).usage().replace(/\s+/gu, " ");
    expect(usage).toContain("tmb role start <role> <start line> [<instructions>...]");
    expect(usage).toContain("what it is to do comes after the start line, as further arguments; tmb puts it on the lines after the start line. A lone - among them stands for what standard input holds, which is read only then");
  });
});

describe("tmb role start and standard input", () => {
  /** Runs a start the record refuses, and says how often it read standard input. */
  async function readsOf(args: string[], readStdin: () => Promise<string> = async () => "Count them."): Promise<number> {
    let reads = 0;
    const err: string[] = [];
    const ports = { env: {}, stdin: { isTTY: false }, readStdin: () => ((reads += 1), readStdin()), once: () => {} };
    const code = await new RoleCommand({ output: { out: () => {}, err: (line) => void err.push(line) }, cwd: () => project }, [], ports).run(["start", ...args]);
    expect({ code, err }).toEqual({ code: 1, err: [expect.stringContaining("role_hosts names no host")] });
    return reads;
  }

  test("is read once for a lone - argument, wherever it stands", async () => {
    expect(await readsOf(["counter", "agent=counter", "-"])).toBe(1);
    expect(await readsOf(["counter", "agent=counter", "Count", "-", "twice."])).toBe(1);
  });

  test("is not read with no - argument, so a start returns while its standard input stays open", async () => {
    const neverEnds = () => new Promise<string>(() => {});
    expect(await readsOf(["counter", "agent=counter"], neverEnds)).toBe(0);
    expect(await readsOf(["counter", "agent=counter", "Count", "them."], neverEnds)).toBe(0);
  });

  test("is not read twice: a second - argument is a usage error", async () => {
    const ports = { env: {}, stdin: { isTTY: false }, readStdin: async () => "", once: () => {} };
    const start = new RoleCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }, [], ports).run(["start", "counter", "agent=counter", "-", "-"]);
    await expect(start).rejects.toThrow("role start reads standard input once, got more than one - argument");
  });

  test("is not read for a worker or a reviewer, whose start takes nothing after the start line, a - included", async () => {
    expect(await readsOf(["worker", "task_id=01MAB0000000000000000000AB"])).toBe(0);
    expect(await readsOf(["reviewer", "feature=x"])).toBe(0);
    const ports = { env: {}, stdin: { isTTY: false }, readStdin: async () => "", once: () => {} };
    const start = new RoleCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }, [], ports).run(["start", "worker", "task_id=01MAB0000000000000000000AB", "-"]);
    await expect(start).rejects.toThrow("the worker starts with its start line alone");
  });
});
