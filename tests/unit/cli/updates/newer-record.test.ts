// Once a newer build upgrades the record, a session still on an older build gets out at its next
// call by itself (docs/flows/1_INSTALL.md, "A running session keeps its build"): a hook is no longer
// handed over to a kept build that cannot read the record, and the session's tool server moves
// whatever it waited for, except a call of its own still running.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { moveWait, projectTasks, type ProjectTasks } from "../../../../src/cli/updates/index.ts";
import { runFront } from "../../../../src/cli/updates/tool-front.ts";
import { Updater } from "../../../../src/cli/updates/updater.ts";
import { type Actor, openProjectStore, projectDbPath, SCHEMA_VERSION } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const KEPT = "0.1.0-dev.1";
const INSTALLED = "0.1.0-dev.2";
/** A build installed after the session moved to INSTALLED. */
const NEWER = "0.1.0-dev.3";
/** The schema an older kept build reads up to, below the record's. */
const OLDER = SCHEMA_VERSION - 2;

let scratch: string;
let alive: ReturnType<typeof spawn> | undefined;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-newer-record-")));
});

afterEach(() => {
  alive?.kill();
  alive = undefined;
  rmSync(scratch, { recursive: true, force: true });
});

function updater(version: string): Updater {
  const target = path.join(scratch, "bin", "tmb-dev");
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `build ${version}`);
  return new Updater({ version, target, stateDir: path.join(scratch, "state"), releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true });
}

/** A process that stays alive, standing in for a session's tool server. */
function liveProcess(): number {
  alive = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  return alive.pid!;
}

/** A record with a task in progress and a live run of the host session "busy" on it, its user_version set to `schema`. */
function recordAt(project: string, schema: number): void {
  mkdirSync(project, { recursive: true });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const issueId = opened.store.createIssue(HUMAN, { title: "Work in progress" });
  const taskId = opened.store.appendTask(HUMAN, { issueId, title: "A task in the middle", state: "in_progress" });
  const session = opened.store.openSession({ host: "claude-code", hostSessionId: "busy", role: "worker" });
  opened.store.appendRun({ kind: "agent", role: "worker", host: "claude-code", session }, { role: "worker", taskId });
  opened.store.close();
  const db = new Database(projectDbPath(project));
  db.run(`PRAGMA user_version = ${schema}`);
  db.close();
}

/** Puts a stand-in for the kept build KEPT that answers the schema probe with `answer`. */
function keptBuildAnswering(installed: Updater, answer: string): void {
  const kept = installed.keptFile(KEPT);
  mkdirSync(path.dirname(kept), { recursive: true });
  writeFileSync(kept, `#!/bin/sh\nif [ "$1 $2" = "mcp --schema-version" ]; then echo ${answer}; exit 0; fi\nexit 1\n`);
  chmodSync(kept, 0o755);
}

/** A project with a session pinned to KEPT and a task open, and the installed build INSTALLED. */
function pinnedProject(recordSchema: number): { project: string; installed: Updater } {
  const project = path.join(scratch, "a");
  recordAt(project, recordSchema);
  updater(KEPT).startSession(project, liveProcess(), { hostSession: { host: "claude-code", hostSessionId: "busy" } });
  return { project, installed: updater(INSTALLED) };
}

describe.skipIf(process.platform === "win32")("a kept build that cannot read the record no longer holds the pin", () => {
  test("a record newer than the kept build reads drops the pin; one it reads keeps it", () => {
    const { project, installed } = pinnedProject(SCHEMA_VERSION);
    keptBuildAnswering(installed, String(OLDER));
    expect(installed.pinOf(project)).toBeNull();
    const db = new Database(projectDbPath(project));
    db.run(`PRAGMA user_version = ${OLDER}`);
    db.close();
    expect(installed.pinOf(project)).toBe(KEPT);
  });

  test("a kept build whose schema cannot be read keeps the pin: missing, or with no answer", () => {
    const { project, installed } = pinnedProject(SCHEMA_VERSION);
    expect(installed.pinOf(project)).toBe(KEPT);
    keptBuildAnswering(installed, "no-number");
    expect(installed.pinOf(project)).toBe(KEPT);
  });

  test("a record whose schema cannot be read keeps the pin", () => {
    const { project, installed } = pinnedProject(SCHEMA_VERSION);
    keptBuildAnswering(installed, String(OLDER));
    for (const suffix of ["", "-wal", "-shm"]) rmSync(projectDbPath(project) + suffix, { force: true });
    writeFileSync(projectDbPath(project), "not a database");
    expect(installed.pinOf(project)).toBe(KEPT);
  });
});

describe("the move rule with a record newer than the session's own build", () => {
  const facts = (own: number, others: number, schema: number | null): ProjectTasks => ({ own, others, schema });

  test("moves at once, with its own task in progress or another session's under a different schema", () => {
    let asked = 0;
    expect(moveWait(facts(1, 0, SCHEMA_VERSION), () => (asked++, SCHEMA_VERSION), OLDER)).toBeNull();
    expect(moveWait(facts(0, 1, SCHEMA_VERSION), () => (asked++, SCHEMA_VERSION + 1), OLDER)).toBeNull();
    expect(moveWait(facts(2, 3, SCHEMA_VERSION), () => (asked++, null), OLDER)).toBeNull();
    expect(asked).toBe(0);
  });

  test("a record the session's own build reads still waits as before", () => {
    expect(moveWait(facts(1, 0, OLDER), () => SCHEMA_VERSION, OLDER)).toBe("one of its own tasks has a live run");
    expect(moveWait(facts(0, 1, null), () => SCHEMA_VERSION, OLDER)).toBe("the record cannot be read");
  });

  test("reads the record's schema from the file, without upgrading it", () => {
    const project = path.join(scratch, "a");
    recordAt(project, SCHEMA_VERSION);
    expect(moveWait(projectTasks(project, null, OLDER, []), () => null, OLDER)).toBeNull();
    const after = new Database(projectDbPath(project), { readonly: true });
    expect((after.query("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    after.close();
  });

  test("a record past the running engine's schema moves the session without reading its tables", () => {
    const project = path.join(scratch, "a");
    recordAt(project, SCHEMA_VERSION + 1);
    // A later schema that renamed the tables the task queries read.
    const db = new Database(projectDbPath(project));
    db.run("ALTER TABLE tasks RENAME TO work_items");
    db.run("ALTER TABLE sessions RENAME TO host_sessions");
    db.close();
    const session = { host: "claude-code", hostSessionId: "mine" };
    expect(projectTasks(project, session, SCHEMA_VERSION, [])).toEqual({ own: 0, others: 0, schema: SCHEMA_VERSION + 1 });
    expect(moveWait(projectTasks(project, session, SCHEMA_VERSION, []), () => null, SCHEMA_VERSION)).toBeNull();
    // An engine that reads up to that schema, or one whose schema is unknown, still reads the tables, and cannot.
    expect(projectTasks(project, session, SCHEMA_VERSION + 1, [])).toBeNull();
    expect(projectTasks(project, session, null, [])).toBeNull();
  });
});

describe("the tool server with a record newer than its own build", () => {
  const ENGINE = path.join(import.meta.dir, "stall-engine.ts");
  type Answer = { id?: unknown; result?: { content?: { text: string }[] } };

  /**
   * A front on build KEPT, whose engine reads up to `ownSchema`, with the record at SCHEMA_VERSION
   * and its own task in progress, under the real move rule. `install(version, schema)` puts a build
   * in place that reads up to `schema` (null: it cannot say); INSTALLED at SCHEMA_VERSION unless given.
   */
  function session(ownSchema = OLDER) {
    const input = new PassThrough();
    const output = new PassThrough();
    const answers = new Map<unknown, (answer: Answer) => void>();
    createInterface({ input: output }).on("line", (line) => {
      const answer = JSON.parse(line) as Answer;
      if (answer.id !== undefined) answers.get(answer.id)?.(answer);
    });
    const waits: (string | null)[] = [];
    let installed = KEPT;
    let installedSchema: number | null = ownSchema;
    // The installed file's engine: replaced in place, as a new install replaces the file.
    const installedEngine = [process.execPath, ENGINE, installed];
    const front = runFront({
      ownEngine: [process.execPath, ENGINE, KEPT],
      installedEngine,
      installedVersion: () => installed,
      moveWait: (runningSchema) => moveWait({ own: 1, others: 0, schema: SCHEMA_VERSION }, () => installedSchema, runningSchema),
      ownSchema,
      installedSchema: () => installedSchema,
      env: { ...process.env },
      onVersion: () => {},
      onWait: (reason) => waits.push(reason),
      onMoveFailed: () => {},
      reconnect: "restart it",
      program: "tmb",
      input,
      output,
    });
    const send = (message: Record<string, unknown>) => input.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
    const ask = (id: number, method: string, params: Record<string, unknown>) =>
      new Promise<Answer>((resolve) => {
        answers.set(id, resolve);
        send({ id, method, params });
      });
    const open = async () => {
      await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
      send({ method: "notifications/initialized" });
    };
    const call = (id: number, name: string) => ask(id, "tools/call", { name, arguments: {} });
    const close = async () => {
      input.end();
      return front;
    };
    const install = (version = INSTALLED, schema: number | null = SCHEMA_VERSION) => {
      installed = version;
      installedSchema = schema;
      installedEngine[2] = version;
    };
    return { open, call, install, close, waits };
  }

  const firstText = (answer: Answer) => answer.result?.content?.[0]?.text;

  test("moves at its next call, its own task in progress notwithstanding", async () => {
    const host = session();
    await host.open();
    host.install();
    expect(firstText(await host.call(2, "echo"))).toBe(INSTALLED);
    expect(host.waits).toEqual([]);
    await host.close();
  });

  test("a call of its own still running still holds it", async () => {
    const host = session();
    await host.open();
    void host.call(2, "stall");
    await Bun.sleep(50);
    host.install();
    expect(firstText(await host.call(3, "echo"))).toBe(KEPT);
    expect(host.waits).toEqual(["a call of its own is still running"]);
    await host.close();
  });

  test("after a move to a build with the record's schema, its own task holds it when a newer build comes", async () => {
    const host = session();
    await host.open();
    host.install();
    expect(firstText(await host.call(2, "echo"))).toBe(INSTALLED);
    host.install(NEWER, SCHEMA_VERSION + 1);
    expect(firstText(await host.call(3, "echo"))).toBe(INSTALLED);
    expect(host.waits).toEqual(["one of its own tasks has a live run"]);
    await host.close();
  });

  test("after a move to a build still behind the record, it moves again at its next call", async () => {
    const host = session(OLDER - 1);
    await host.open();
    host.install(INSTALLED, OLDER);
    expect(firstText(await host.call(2, "echo"))).toBe(INSTALLED);
    host.install(NEWER, SCHEMA_VERSION);
    expect(firstText(await host.call(3, "echo"))).toBe(NEWER);
    expect(host.waits).toEqual([]);
    await host.close();
  });

  test("after a move to a build whose schema cannot be read, its own task holds it", async () => {
    const host = session();
    await host.open();
    host.install(INSTALLED, null);
    expect(firstText(await host.call(2, "echo"))).toBe(INSTALLED);
    host.install(NEWER, SCHEMA_VERSION);
    expect(firstText(await host.call(3, "echo"))).toBe(INSTALLED);
    expect(host.waits).toEqual(["one of its own tasks has a live run"]);
    await host.close();
  });
});
