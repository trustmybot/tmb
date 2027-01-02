// The sessions a project's running tool servers name in their leases, which the dashboard's Live page reads:
// only a lease of a running process and of that project counts, and a lease from an older build names none. The sessions
// that only other projects' leases name are told apart.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { connectionsOf, namingHostsOf, rememberedProjectsOf } from "../../../src/cli/commands/connections.ts";
import { SESSIONS_DIR } from "../../../src/cli/updates/builds.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let scratch: string;
let project: string;
const alive: ReturnType<typeof spawn>[] = [];

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-connections-")));
  project = path.join(scratch, "shop");
});

afterEach(() => {
  for (const child of alive.splice(0)) child.kill();
  rmSync(scratch, { recursive: true, force: true });
});

function updater(target: string | null = path.join(scratch, "bin", "tmb-dev")): Updater {
  if (target !== null) {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "build");
  }
  return new Updater({ version: "0.1.0-dev.2", target, stateDir: path.join(scratch, "state"), releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true });
}

/** A process that stays alive, standing in for a session's tool server; it ends when its input closes. */
function liveProcess(): ReturnType<typeof spawn> {
  const child = spawn(process.execPath, ["-e", "process.stdin.on('end', () => process.exit()).resume()"], { stdio: ["pipe", "ignore", "ignore"] });
  alive.push(child);
  return child;
}

const ended = (child: ReturnType<typeof spawn>) => new Promise<void>((resolve) => (child.once("exit", () => resolve()), child.kill()));
const leaseFile = (pid: number) => path.join(scratch, "state", SESSIONS_DIR, `${pid}.json`);

describe("the sessions a project's running tool servers name", () => {
  test("a lease of a running process names its host's session, this process's own included", () => {
    const tmb = updater();
    tmb.startSession(project, liveProcess().pid!, { hostSession: { host: "claude-code", id: "one" } });
    tmb.startSession(project, process.pid, { hostSession: { host: "claude-code", id: "own" } });
    const { sessions, unnamed } = tmb.connections(project)!;
    expect(sessions.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([{ host: "claude-code", id: "one" }, { host: "claude-code", id: "own" }]);
    expect(unnamed).toBe(false);
    expect(tmb.leases(-1).map((lease) => lease.hostSession?.id).sort()).toEqual(["one", "own"]);
  });

  test("a lease whose process is gone names nothing", async () => {
    const tmb = updater();
    const server = liveProcess();
    tmb.startSession(project, server.pid!, { hostSession: { host: "claude-code", id: "one" } });
    await ended(server);
    expect(tmb.connections(project)).toEqual({ sessions: [], unnamed: false });
    expect(existsSync(leaseFile(server.pid!))).toBe(false);
  });

  test("a lease of another project names its session as elsewhere, once, and one that names none changes nothing", () => {
    const tmb = updater();
    const other = path.join(scratch, "other");
    tmb.startSession(other, liveProcess().pid!);
    expect(tmb.connections(project)).toEqual({ sessions: [], unnamed: false });
    for (const folder of [other, path.join(scratch, "third")]) tmb.startSession(folder, liveProcess().pid!, { hostSession: { host: "claude-code", id: "away" } });
    expect(tmb.connections(project)).toEqual({ sessions: [], unnamed: false, elsewhere: [{ host: "claude-code", id: "away" }] });
    expect(connectionsOf(tmb)(project)).toMatchObject({ sessions: [], unnamed: false, elsewhere: [{ host: "claude-code", hostSessionId: "away" }] });
  });

  test("a session that leases of both projects name is not elsewhere", () => {
    const tmb = updater();
    for (const folder of [path.join(scratch, "other"), project]) tmb.startSession(folder, liveProcess().pid!, { hostSession: { host: "claude-code", id: "both" } });
    expect(tmb.connections(project)).toEqual({ sessions: [{ host: "claude-code", id: "both" }], unnamed: false });
  });

  test("a lease of another project whose process is gone gives no session elsewhere", async () => {
    const tmb = updater();
    const server = liveProcess();
    tmb.startSession(path.join(scratch, "other"), server.pid!, { hostSession: { host: "claude-code", id: "away" } });
    await ended(server);
    expect(tmb.connections(project)).toEqual({ sessions: [], unnamed: false });
  });

  test("a lease without the field, as an older build wrote it, is read as a running session that names none", () => {
    const tmb = updater();
    const pid = liveProcess().pid!;
    mkdirSync(path.dirname(leaseFile(pid)), { recursive: true });
    writeFileSync(leaseFile(pid), JSON.stringify({ pid, project, startedAt: new Date().toISOString(), build: "0.1.0-dev.1" }));
    tmb.startSession(project, liveProcess().pid!);
    expect(tmb.leases(-1).map((lease) => [lease.build, "hostSession" in lease]).sort()).toEqual([["0.1.0-dev.1", false], ["0.1.0-dev.2", false]]);
    expect(tmb.connections(project)).toEqual({ sessions: [], unnamed: true });
    tmb.startSession(project, process.pid, { hostSession: { host: "claude-code", id: "own" } });
    expect(tmb.connections(project)).toEqual({ sessions: [{ host: "claude-code", id: "own" }], unnamed: true });
  });

  test("a change to a lease keeps the session it names", () => {
    const tmb = updater();
    const pid = liveProcess().pid!;
    tmb.startSession(project, pid, { hostSession: { host: "claude-code", id: "one" } });
    tmb.updateSession(pid, { build: "0.1.0-dev.3", waitReason: "a check is running" });
    expect(tmb.connections(project)!.sessions).toEqual([{ host: "claude-code", id: "one" }]);
  });

  test("a lease with only hostSession and one with neither session field both read without error, and only the latter is unnamed", () => {
    const tmb = updater();
    const neither = liveProcess().pid!;
    const onlyStart = liveProcess().pid!;
    mkdirSync(path.dirname(leaseFile(neither)), { recursive: true });
    writeFileSync(leaseFile(neither), JSON.stringify({ pid: neither, project, startedAt: new Date().toISOString(), build: "0.1.0-dev.1" }));
    writeFileSync(leaseFile(onlyStart), JSON.stringify({ pid: onlyStart, project, startedAt: new Date().toISOString(), build: "0.1.0-dev.1", hostSession: { host: "claude-code", id: "start-only" } }));
    expect(tmb.connections(project)).toEqual({ sessions: [{ host: "claude-code", id: "start-only" }], unnamed: true });
  });

  test("a lease with hostSession: null reads as naming no session", () => {
    const tmb = updater();
    const pid = liveProcess().pid!;
    mkdirSync(path.dirname(leaseFile(pid)), { recursive: true });
    writeFileSync(leaseFile(pid), JSON.stringify({ pid, project, startedAt: new Date().toISOString(), build: "0.1.0-dev.1", hostSession: null }));
    expect(tmb.connections(project)).toEqual({ sessions: [], unnamed: true });
  });

  test("addHostSession returns whether the lease now holds the session", () => {
    const tmb = updater();
    const pid = liveProcess().pid!;
    expect(tmb.addHostSession(pid, { host: "codex", id: "c-1" })).toBe(false);
    tmb.startSession(project, pid);
    expect(tmb.addHostSession(pid, { host: "codex", id: "c-1" })).toBe(true);
    expect(tmb.addHostSession(pid, { host: "codex", id: "c-1" })).toBe(true);
  });

  test("addHostSession records sessions once, keeps every lease update before and after, and deduplicates across both fields", () => {
    const tmb = updater();
    const pid = liveProcess().pid!;
    tmb.startSession(project, pid, { build: "0.1.0-dev.2", codeGraphs: ["cg-1"] });
    tmb.updateSession(pid, { build: "0.1.0-dev.3", waitReason: "waiting for version", moveError: "boom", codeGraph: "cg-1", codeGraphs: ["cg-1", "cg-2"] });
    expect(tmb.connections(project)).toEqual({ sessions: [], unnamed: true });

    tmb.addHostSession(pid, { host: "codex", id: "c-1" });
    tmb.addHostSession(pid, { host: "codex", id: "c-1" });
    tmb.addHostSession(pid, { host: "codex", id: "c-2" });
    tmb.updateSession(pid, { build: "0.1.0-dev.4", waitReason: null, moveError: "second error", codeGraph: "cg-2", codeGraphs: ["cg-2"] });

    const lease = tmb.leases(-1).find((held) => held.pid === pid)!;
    expect(lease).toMatchObject({
      build: "0.1.0-dev.4",
      waitReason: null,
      moveError: "second error",
      codeGraph: "cg-2",
      codeGraphs: ["cg-2"],
      hostSessions: [
        { host: "codex", id: "c-1" },
        { host: "codex", id: "c-2" },
      ],
    });
    expect(tmb.connections(project)).toEqual({
      sessions: [
        { host: "codex", id: "c-1" },
        { host: "codex", id: "c-2" },
      ],
      unnamed: false,
    });

    // A lease with both hostSession and hostSessions deduplicates repeats across both fields.
    const second = liveProcess().pid!;
    tmb.startSession(project, second, { hostSession: { host: "codex", id: "c-1" } });
    tmb.addHostSession(second, { host: "codex", id: "c-1" });
    tmb.addHostSession(second, { host: "antigravity", id: "a-1" });
    const combined = tmb.connections(project)!;
    expect(combined.unnamed).toBe(false);
    expect(combined.sessions.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([
      { host: "antigravity", id: "a-1" },
      { host: "codex", id: "c-1" },
      { host: "codex", id: "c-2" },
    ]);
  });

  test("the dashboard's namingHosts holds claude-code, codex and antigravity", () => {
    expect(namingHostsOf().toSorted()).toEqual(["antigravity", "claude-code", "codex"]);
  });

  test("a tmb that keeps no lease for a session, as one run from source, tells nothing", () => {
    expect(updater(null).connections(project)).toBeNull();
  });
});

describe("the projects this program remembers", () => {
  test("are those a session ran in, each once, also after it ended, with a reader of their connections", () => {
    const tmb = updater();
    expect(tmb.rememberedProjects()).toEqual([]);
    const other = path.join(scratch, "other");
    const server = liveProcess();
    tmb.startSession(project, server.pid!);
    tmb.endSession(server.pid!);
    for (const _ of [1, 2]) tmb.startSession(other, liveProcess().pid!, { hostSession: { host: "claude-code", id: "one" } });
    const { folders, connections } = rememberedProjectsOf(() => tmb);
    expect(folders().toSorted()).toEqual([other, project]);
    expect(connections!(other)!.sessions).toEqual([{ host: "claude-code", hostSessionId: "one" }]);
  });

  test("leave out a file that names none, and another state folder's", () => {
    const tmb = updater();
    tmb.startSession(project, process.pid);
    for (const [name, text] of [["damaged.json", "{"], ["nameless.json", "{}"], ["number.json", '{"project":1}'], ["left.json.7.tmp", '{"project":"/gone"}']] as const) writeFileSync(path.join(scratch, "state", "projects", name), text);
    expect(tmb.rememberedProjects()).toEqual([project]);
    const channel = new Updater({ version: "0.1.0", target: path.join(scratch, "bin", "tmb-dev"), stateDir: path.join(scratch, "other-state"), releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true });
    expect(channel.rememberedProjects()).toEqual([]);
  });

  test("are none for a tmb that keeps no lease for a session, as one run from source", () => {
    updater().startSession(project, process.pid);
    expect(updater(null).rememberedProjects()).toEqual([]);
  });
});
