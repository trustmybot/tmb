// The agent files of every host a project is set up for follow a change of its roles, whichever host's
// session made it: each host gets its own roles, a host that is not set up gets none, and a host whose
// files cannot be written is reported while the others are still written.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { HOST_ADAPTERS, type HostAdapter, roleFilesFailures, writeRoleFiles } from "../../../src/adapters/index.ts";
import { registerHostModels, type SubagentRole, withRoleModels } from "../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "codex" } as const;
const COUNTER = { name: "counter", purpose: "Counts lines.", prompt: "You count lines." };

let record: TestRecord;
afterEach(() => record.close());

/** A host whose writeRoles is the test's. */
const fakeHost = (id: string, writeRoles: (roles: readonly SubagentRole[]) => string[]): HostAdapter => ({ id, name: `Host ${id}`, writeRoles: (_dir: string, roles: readonly SubagentRole[]) => writeRoles(roles) }) as unknown as HostAdapter;

describe("writeRoleFiles with the hosts tmb ships", () => {
  beforeEach(() => {
    record = openRecord({ host_roles: { codex: "planner", "claude-code": "planner", antigravity: "planner" }, role_models: { "claude-code": { worker: { model: "claude-haiku-5-5" } } } });
  });

  test("a role created from a session on Codex gets its agent file on Claude Code and Antigravity, which their start commands name", () => {
    record.store.createRole(PLANNER, COUNTER);
    const writes = writeRoleFiles(record.store, record.dir, HOST_ADAPTERS);
    expect(writes.map(({ host }) => host.id).sort()).toEqual(["antigravity", "claude-code", "codex"]);
    expect(roleFilesFailures(writes)).toEqual([]);

    const file = path.join(record.dir, ".claude", "agents", "counter.md");
    expect(readFileSync(file, "utf8")).toContain("You count lines.");
    // Each host's file carries that host's own model for the role.
    expect(readFileSync(path.join(record.dir, ".claude", "agents", "worker.md"), "utf8")).toContain(`model: "claude-haiku-5-5"`);
    for (const id of ["claude-code", "antigravity"]) {
      const host = HOST_ADAPTERS.find((adapter) => adapter.id === id)!;
      expect(host.teamFiles!.agentFiles(record.dir).map(({ name }) => name)).toContain("counter");
      const { argv } = host.roleCommand({ name: "counter" }, "agent=counter\nCount them.", record.dir);
      expect(argv.slice(argv.indexOf("--agent"), argv.indexOf("--agent") + 2)).toEqual(["--agent", "counter"]);
    }
  });

  test("a deleted role's file goes from every host", () => {
    const id = record.store.createRole(PLANNER, COUNTER);
    writeRoleFiles(record.store, record.dir, HOST_ADAPTERS);
    record.store.deleteRole(PLANNER, id);
    writeRoleFiles(record.store, record.dir, HOST_ADAPTERS);
    expect(existsSync(path.join(record.dir, ".claude", "agents", "counter.md"))).toBe(false);
    expect(existsSync(path.join(record.dir, ".claude", "agents", "worker.md"))).toBe(true);
  });
});

describe("writeRoleFiles", () => {
  beforeEach(() => {
    record = openRecord({ host_roles: { "host-a": "planner", "host-b": "planner" } });
  });

  test("writes only the hosts the project is set up for", () => {
    const written: string[] = [];
    const hosts = ["host-a", "host-b", "host-c"].map((id) => fakeHost(id, () => (written.push(id), [`Wrote ${id}.`])));
    expect(writeRoleFiles(record.store, record.dir, hosts)).toEqual([
      { host: hosts[0]!, lines: ["Wrote host-a."] },
      { host: hosts[1]!, lines: ["Wrote host-b."] },
    ]);
    expect(written).toEqual(["host-a", "host-b"]);
  });

  test("a host whose files cannot be written is reported, and the next host is still written", () => {
    let written = 0;
    const failing = fakeHost("host-a", () => {
      throw new Error("disk full");
    });
    const writes = writeRoleFiles(record.store, record.dir, [failing, fakeHost("host-b", () => ((written += 1), []))]);
    expect(written).toBe(1);
    expect(roleFilesFailures(writes)).toHaveLength(1);
    expect(roleFilesFailures(writes)[0]).toMatch(/^the change is recorded, but Host host-a's agent files were not rewritten: disk full\. Run `\S+ init` to write them again\.$/);
  });

  test("a project set up for no host writes nothing", () => {
    record.close();
    record = openRecord();
    expect(writeRoleFiles(record.store, record.dir, [fakeHost("host-a", () => ["Wrote."])])).toEqual([]);
  });

  test("the agent files of a role whose pair has a server are those of the role with no pair set", () => {
    registerHostModels("host-local", { takesServer: true });
    try {
      const unsetRecord = openRecord({ host_roles: { "host-local": "planner" } });
      const localRecord = openRecord({
        host_roles: { "host-local": "planner" },
        role_models: { "host-local": { worker: { model: "qwen3:8b", effort: "low", server: "http://127.0.0.1:11434" } } },
      });
      try {
        let fromUnset: readonly SubagentRole[] = [];
        let fromLocal: readonly SubagentRole[] = [];
        writeRoleFiles(unsetRecord.store, unsetRecord.dir, [fakeHost("host-local", (roles) => ((fromUnset = roles), ["Wrote."]))]);
        writeRoleFiles(localRecord.store, localRecord.dir, [fakeHost("host-local", (roles) => ((fromLocal = roles), ["Wrote."]))]);
        expect(fromLocal).toEqual(fromUnset);
        expect(withRoleModels(fromUnset, { "host-local": { worker: { model: "qwen3:8b", server: "http://127.0.0.1:11434" } } }, "host-local")).toEqual([...fromUnset]);
      } finally {
        unsetRecord.close();
        localRecord.close();
      }
    } finally {
      registerHostModels("host-local", {});
    }
  });
});
