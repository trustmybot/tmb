// One chat is an open planner in one project at a time (docs/architecture/COMMUNICATION.md, section 2): its start or prompt in a project ends
// its session in the others this program remembers, and a record that cannot be used at once is passed over.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Connections, decide, handleEvent, openProjectStore, projectDbPath, registerRememberedProjects, type Store } from "../../../../src/engine/index.ts";
import { listSessions, openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "host-a";
const CHAT = "chat-1";

let scratch: string;
let a: string;
let b: string;
let remembered: string[];
let looks: number;
/** What the running tool servers of a project name; none when left out. */
let connected: Record<string, Connections>;

function makeProject(name: string): string {
  const dir = path.join(scratch, name);
  mkdirSync(dir);
  const opened = openCopiedProjectStore(dir);
  if (!opened.ok) throw opened.error;
  opened.store.close();
  return dir;
}

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-moved-chats-")));
  a = makeProject("a");
  b = makeProject("b");
  remembered = [a, b];
  looks = 0;
  connected = {};
  registerRememberedProjects({ folders: () => (looks++, remembered), connections: (dir) => connected[dir] ?? null });
});

afterEach(() => {
  registerRememberedProjects(null);
  rmSync(scratch, { recursive: true, force: true });
});

function inRecord<T>(project: string, use: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

const event = (projectDir: string) => ({ projectDir, host: HOST, hostSessionId: CHAT, folder: projectDir });
const start = (project: string) => handleEvent({ type: "session-start", unattended: false, ...event(project) });
const prompt = (project: string) => handleEvent({ type: "planner-turn", prompt: "Go on", ...event(project) });
/** A prompt of a chat in which a model answered before. */
const laterPrompt = (project: string) => handleEvent({ type: "planner-turn", prompt: "Go on", cost: [{ model: "m", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }], ...event(project) });
const inUse = (project: string) => handleEvent({ type: "session-in-use", projectDir: project, host: HOST, hostSessionId: CHAT });
const turnEnds = (project: string) => handleEvent({ type: "session-usage", projectDir: project, host: HOST, hostSessionId: CHAT, cost: null, idle: true });
/** Whether the chat's session is open in the project; null with no session there. */
const isOpen = (project: string) => inRecord(project, (store) => {
  const session = store.sessions.factsOf(HOST, CHAT);
  return session === null ? null : session.endedAt === null;
});
const eventsIn = (project: string) => inRecord(project, (store) => store.history(store.sessions.factsOf(HOST, CHAT)!.id));
const naming = (sessions: Connections["sessions"]): Connections => ({ sessions, unnamed: false, namingHosts: [HOST] });

describe("a chat that moves to another project", () => {
  test.each([["a start", start], ["a prompt", prompt], ["a prompt after a model answered", laterPrompt]])("is ended in the one it left by %s in the new one, and the other way round when it comes back", (_, arrive) => {
    start(a);
    arrive(b);
    expect([isOpen(a), isOpen(b)]).toEqual([false, true]);
    expect(eventsIn(a).at(-1)!.data).toMatchObject({ end_reason: "moved" });
    arrive(a);
    expect([isOpen(a), isOpen(b)]).toEqual([true, false]);
    arrive(b);
    expect([isOpen(a), isOpen(b)]).toEqual([false, true]);
  });

  test("is not open in the one it left by that project's tool server, which stays connected to it", () => {
    connected[a] = naming([{ host: HOST, hostSessionId: CHAT }]);
    const openInA = () => inRecord(a, (store) => listSessions(store, null, { connections: () => connected[a]! })).length;
    start(a);
    expect(openInA()).toBe(1);
    start(b);
    expect(openInA()).toBe(0);
    prompt(a);
    expect(openInA()).toBe(1);
  });

  test("whose host ends the session after each turn is moved too while its tool server is connected, and keeps the time of that end", () => {
    start(a);
    turnEnds(a);
    const endedAt = eventsIn(a).at(-1)!.data.ended_at;
    connected[a] = naming([{ host: HOST, hostSessionId: CHAT }]);
    prompt(b);
    expect(eventsIn(a).at(-1)!.data).toEqual({ ended_at: endedAt, end_reason: "moved" });
    inUse(a);
    expect([isOpen(a), isOpen(b)]).toEqual([true, false]);
  });

  test("whose session had ended in the one it left writes nothing there", () => {
    start(a);
    handleEvent({ type: "session-end", projectDir: a, host: HOST, hostSessionId: CHAT });
    const before = eventsIn(a);
    start(b);
    expect(eventsIn(a)).toEqual(before);
  });

  test("is looked for only when its session opens: a prompt of one open here reads no other record", () => {
    start(a);
    const before = looks;
    prompt(a);
    laterPrompt(a);
    start(a);
    expect(looks).toBe(before);
  });

  test("a project remembered under a second path is not another one", () => {
    const link = path.join(scratch, "link");
    symlinkSync(a, link);
    remembered = [link];
    start(a);
    expect(isOpen(a)).toBe(true);
  });

  test("leaves another chat, and another host's chat with the same id, as they are", () => {
    inRecord(a, (store) => {
      store.openSession({ host: HOST, hostSessionId: "chat-2", role: "planner" });
      store.openSession({ host: "host-b", hostSessionId: CHAT, role: "planner" });
    });
    start(b);
    expect(inRecord(a, (store) => store.unendedSessions())).toHaveLength(2);
  });

  test("ends no worker's or reviewer's session, and none that started in a task's or a review's worktree", () => {
    const kinds = [{ role: "worker" }, { role: "reviewer" }, { role: "planner", startedInTask: "task" }, { role: "planner", startedInReview: "feature" }];
    const projects = kinds.map((kind, at) => {
      const dir = makeProject(`kind-${at}`);
      inRecord(dir, (store) => store.openSession({ host: HOST, hostSessionId: CHAT, ...kind }));
      return dir;
    });
    remembered = [...projects, a, b];
    start(a);
    start(b);
    expect(projects.map(isOpen)).toEqual([true, true, true, true]);
    expect(isOpen(a)).toBe(false);
  });

  test("a worker's session that opens ends no planner's", () => {
    start(a);
    inRecord(b, (store) => {
      store.openSession({ host: HOST, hostSessionId: CHAT, role: "worker" });
      store.endSession(HOST, CHAT);
    });
    inUse(b);
    expect([isOpen(a), isOpen(b)]).toEqual([true, true]);
  });

  test("is no open planner by another event than its start or prompt", () => {
    start(a);
    decide({ type: "before-agent-start", projectDir: b, host: HOST, hostSessionId: CHAT, role: "worker", action: "help" });
    expect([isOpen(a), isOpen(b)]).toEqual([true, false]);
    prompt(b);
    expect([isOpen(a), isOpen(b)]).toEqual([false, true]);
  });
});

describe("another project's record that cannot be used at once", () => {
  /** The chat is open in `a`; it moves to `b` while the other records are as `spoil` leaves them. Returns the milliseconds the start took. */
  function moveWith(folders: string[]): number {
    remembered = [...folders, a, b];
    start(a);
    const from = performance.now();
    start(b);
    return performance.now() - from;
  }

  test("missing, damaged, empty or of another shape is passed over as it is, and the ones after it are still read", () => {
    const [damaged, empty, newer, older] = ["damaged", "empty", "newer", "older"].map(makeProject) as [string, string, string, string];
    for (const [dir, text] of [[damaged, "not a database".repeat(200)], [empty, ""]] as const) {
      for (const side of ["-wal", "-shm"]) rmSync(`${projectDbPath(dir)}${side}`, { force: true });
      writeFileSync(projectDbPath(dir), text);
    }
    const shapes = [[newer, 1], [older, -1]] as const;
    const versions = shapes.map(([dir, by]) => {
      inRecord(dir, (store) => store.openSession({ host: HOST, hostSessionId: CHAT, role: "planner" }));
      const db = new Database(projectDbPath(dir));
      const { user_version: held } = db.query("PRAGMA user_version").get() as { user_version: number };
      db.run(`PRAGMA user_version = ${held + by}`);
      db.close();
      return held + by;
    });
    moveWith([path.join(scratch, "gone"), damaged, empty, newer, older]);
    expect([isOpen(a), isOpen(b)]).toEqual([false, true]);
    expect(readFileSync(projectDbPath(damaged), "utf8")).toBe("not a database".repeat(200));
    expect(shapes.map(([dir]) => {
      const db = new Database(projectDbPath(dir), { readonly: true });
      try {
        return [(db.query("PRAGMA user_version").get() as { user_version: number }).user_version, (db.query("SELECT ended_at FROM sessions").get() as { ended_at: string | null }).ended_at];
      } finally {
        db.close();
      }
    })).toEqual(versions.map((version) => [version, null]));
  });

  test("locked is passed over without a wait", () => {
    const locked = makeProject("locked");
    inRecord(locked, (store) => store.openSession({ host: HOST, hostSessionId: CHAT, role: "planner" }));
    const db = new Database(projectDbPath(locked));
    db.run("BEGIN IMMEDIATE");
    try {
      // openProjectStore waits 5 seconds for a lock.
      expect(moveWith([locked])).toBeLessThan(4_000);
    } finally {
      db.run("ROLLBACK");
      db.close();
    }
    expect([isOpen(locked), isOpen(a), isOpen(b)]).toEqual([true, false, true]);
  });

  test("a list of projects that cannot be read changes nothing", () => {
    registerRememberedProjects({ folders: () => { throw new Error("no list"); } });
    start(a);
    start(b);
    expect([isOpen(a), isOpen(b)]).toEqual([true, true]);
  });
});
