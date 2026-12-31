// The rollout a hook names, checked against its header and Codex's own state, all in a temporary Codex folder.
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";

setDefaultTimeout(30_000);

const conversation = "5dc26009-2d7d-45f6-b08b-6130dbec0311";
const page = "bbc26009-2d7d-45f6-b08b-6130dbec0311";
const nextPage = "ccc26009-2d7d-45f6-b08b-6130dbec0311";
const other = "aac26009-2d7d-45f6-b08b-6130dbec0311";
const paginated = { history_mode: "paginated" };
const basedOn = (thread_id: unknown) => ({ ...paginated, history_base: { thread_id, end_ordinal_exclusive: 4, end_byte_offset: 900 } });

// Codex's own columns, without its constraints, so a test can also write a row Codex never would.
const createThreads = "CREATE TABLE threads (id TEXT, rollout_path, cwd TEXT, archived, archived_at INTEGER)";

let home: string;
let project: string;
let state: string;
let first: string;
let later: string;
let writer: Database | undefined;

function writeRollout(file: string, meta: object = {}): void {
  const payload = { id: conversation, cwd: project, thread_source: "user", originator: "Codex Desktop", source: "vscode", ...meta };
  writeFileSync(file, `${JSON.stringify({ type: "session_meta", payload })}\n`, { mode: 0o600 });
}

function openState(journal = "WAL"): Database {
  writer = new Database(state);
  writer.exec(`PRAGMA journal_mode = ${journal}; ${createThreads}`);
  return writer;
}

function addRow(rollout: SQLQueryBindings, archived: SQLQueryBindings = 0, id = conversation): void {
  (writer ?? openState()).query("INSERT INTO threads (id, rollout_path, cwd, archived) VALUES (?, ?, ?, ?)").run(id, rollout, project, archived);
}

function mapTo(rollout: string, archived: SQLQueryBindings = 0): void {
  (writer ?? openState()).exec("DELETE FROM threads");
  addRow(rollout, archived);
}

/** Each makes the state exist without proving that `rollout` is the conversation's live one. */
const unproven: [string, (rollout: string) => void][] = [
  ["no row", () => openState()],
  ["a row of another conversation only", (rollout) => addRow(rollout, 0, other)],
  ["two rows", (rollout) => { addRow(rollout); addRow(rollout); }],
  ["a live and an archived row", (rollout) => { addRow(rollout); addRow(rollout, 1); }],
  ["a path that is no text", (rollout) => addRow(Buffer.from(rollout))],
  ["the exact path archived", (rollout) => mapTo(rollout, 1)],
  ["a null archived flag", (rollout) => mapTo(rollout, null)],
  ["a text archived flag", (rollout) => mapTo(rollout, "0")],
  ["a blob archived flag", (rollout) => mapTo(rollout, Buffer.from("0"))],
  ["a real archived flag", (rollout) => { mapTo(rollout); writer!.exec("UPDATE threads SET archived = 0.0"); }],
  ["an unknown archived flag", (rollout) => mapTo(rollout, 2)],
  ["no archived column", (rollout) => { mapTo(rollout); writer!.exec("ALTER TABLE threads DROP COLUMN archived"); }],
  ["no threads table", () => openState().exec("DROP TABLE threads")],
  ["a file that is no database", () => writeFileSync(state, "not a database", { mode: 0o600 })],
  ["an empty file", () => writeFileSync(state, "", { mode: 0o600 })],
  ["a folder in its place", () => mkdirSync(state)],
  ["a dangling link in its place", () => symlinkSync(path.join(home, "gone.sqlite"), state)],
  ["a file others can write", (rollout) => { mapTo(rollout); chmodSync(state, 0o666); }],
  ["a file its owner cannot read", (rollout) => { mapTo(rollout); chmodSync(state, 0); }],
  ["a lock held by a writer", (rollout) => { openState("DELETE"); mapTo(rollout); writer!.exec("BEGIN EXCLUSIVE"); }],
];

const accepts = (rollout: string, hostSessionId = conversation) =>
  adapter.provesBotobSession({ event: "UserPromptSubmit", hostSessionId, cwd: project, rollout }, home, project);

beforeEach(() => {
  const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-rollout-")));
  home = path.join(scratch, "codex ?#% home");
  project = path.join(scratch, "project");
  state = path.join(home, "state_5.sqlite");
  mkdirSync(path.join(home, "sessions"), { recursive: true });
  mkdirSync(project);
  first = path.join(home, "sessions", `rollout-2026-12-31T01-00-00-${conversation}.jsonl`);
  later = path.join(home, "sessions", `rollout-2026-12-31T02-00-00-${conversation}_${page}.jsonl`);
  writeRollout(first, paginated);
  writeRollout(later, basedOn(conversation));
});

afterEach(() => {
  writer?.close();
  writer = undefined;
  rmSync(path.dirname(home), { recursive: true, force: true });
});

describe("a paginated conversation", () => {
  test("accepts only the page Codex maps now, whichever it is", () => {
    mapTo(first);
    expect([first, later].map((file) => accepts(file))).toEqual([true, false]);
    mapTo(later);
    expect([first, later].map((file) => accepts(file))).toEqual([false, true]);
  });

  test("accepts a mapped later page that starts its history anew", () => {
    writeRollout(later, paginated);
    mapTo(later);
    expect(accepts(later)).toBe(true);
  });

  test("accepts only the third page after a second rewind, though its history builds on the second", () => {
    const third = path.join(home, "sessions", `rollout-2026-12-31T03-00-00-${conversation}_${nextPage}.jsonl`);
    writeRollout(third, basedOn(page));
    expect(accepts(third)).toBe(false);
    mapTo(third);
    expect([first, later, third].map((file) => accepts(file))).toEqual([false, false, true]);
    expect([page, nextPage].map((id) => accepts(third, id))).toEqual([false, false]);
    rmSync(later);
    expect(accepts(third)).toBe(true);
  });

  test("a fork that builds on its parent's page is only its own conversation", () => {
    const fork = path.join(home, "sessions", `rollout-2026-12-31T03-00-00-${other}.jsonl`);
    writeRollout(fork, { ...basedOn(page), id: other, forked_from_id: conversation });
    mapTo(later);
    addRow(fork, 0, other);
    expect([other, conversation].map((id) => accepts(fork, id))).toEqual([true, false]);
  });

  test("the page ID never selects the conversation", () => {
    mapTo(later);
    addRow(later, 0, page);
    expect(accepts(later, page)).toBe(false);
    writeRollout(later, { ...basedOn(conversation), id: page });
    expect([conversation, page].map((id) => accepts(later, id))).toEqual([false, false]);
  });

  test.each<[string, object]>([
    ["another root session", { ...basedOn(conversation), session_id: other }],
    ["another thread", { ...basedOn(conversation), thread_id: other }],
    ["another root thread", { ...basedOn(conversation), root_thread_id: other }],
    ["a parent", { ...basedOn(conversation), parent_thread_id: other }],
    ["a subagent", { ...basedOn(conversation), thread_source: "subagent" }],
    ["an agent role", { ...basedOn(conversation), agent_role: "worker" }],
    ["another conversation, with a base in this one", { ...basedOn(conversation), id: other }],
    ["itself as its base", basedOn(page)],
    ["a base that is no rollout ID", basedOn("first")],
    ["a base with a list for its rollout ID", basedOn([conversation])],
    ["a base with no rollout ID", { ...paginated, history_base: {} }],
    ["a base that is no object", { ...paginated, history_base: "first" }],
    ["no history mode", { history_mode: undefined }],
    ["an unknown history mode", { ...basedOn(conversation), history_mode: "future" }],
    ["another project", { ...basedOn(conversation), cwd: path.dirname(import.meta.path) }],
  ])("refuses a mapped page whose header names %s", (_name, meta) => {
    mapTo(later);
    expect(accepts(later)).toBe(true);
    writeRollout(later, meta);
    expect(accepts(later)).toBe(false);
  });

  test.each([["no base", paginated], ["a base in the root", basedOn(conversation)], ["a base in a later page", basedOn(page)]])("refuses a same-directory fork that reports the shared root ID, with %s", (_name, history) => {
    const fork = path.join(home, "sessions", `rollout-2026-12-31T03-00-00-${other}.jsonl`);
    writeRollout(fork, { ...history, id: other, session_id: conversation, forked_from_id: conversation });
    mapTo(later);
    expect(accepts(fork)).toBe(false);
    mapTo(fork);
    expect(accepts(fork)).toBe(false);
  });

  test("refuses a mapped file outside the sessions folder or reached through a link", () => {
    const outside = path.join(home, path.basename(later));
    renameSync(later, outside);
    mapTo(outside);
    expect(accepts(outside)).toBe(false);
    symlinkSync(outside, later);
    mapTo(later);
    expect(accepts(later)).toBe(false);
  });

  test.each(unproven)("refuses state with %s", (_name, prepare) => {
    prepare(later);
    expect(accepts(later)).toBe(false);
  });
});

describe("Codex's state", () => {
  test("a missing database is refused and not created", () => {
    expect(accepts(later)).toBe(false);
    expect(readdirSync(home)).toEqual(["sessions"]);
  });

  test("a WAL database without its side files is refused and gets none", () => {
    mapTo(later);
    writer!.close();
    writer = undefined;
    for (const suffix of ["-wal", "-shm"]) rmSync(state + suffix, { force: true });
    expect(accepts(later)).toBe(false);
    expect(readdirSync(home).sort()).toEqual(["sessions", "state_5.sqlite"]);
  });

  test("a database with a rollback journal is read", () => {
    openState("DELETE");
    mapTo(later);
    expect(accepts(later)).toBe(true);
    expect(existsSync(`${state}-wal`)).toBe(false);
  });

  test("reads another process's uncheckpointed commit and changes no file", async () => {
    const holder = Bun.spawn([process.execPath, "-e", `
      const { Database } = require("bun:sqlite");
      const db = new Database(process.argv[1]);
      db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; " + process.argv[4]);
      db.query("INSERT INTO threads (id, rollout_path, archived) VALUES (?, ?, 0)").run(process.argv[2], process.argv[3]);
      console.log("ready");
      process.stdin.on("end", () => db.close()).resume();
    `, state, conversation, later, createThreads], { stdin: "pipe", stdout: "pipe" });
    try {
      await holder.stdout.getReader().read();
      const files = ["", "-wal", "-shm"].map((suffix) => state + suffix);
      const snapshot = () => files.map((file) => [statSync(file).ino, statSync(file).mtimeMs, readFileSync(file).toString("base64")]);
      const before = snapshot();
      expect([first, later].map((file) => accepts(file))).toEqual([false, true]);
      expect(snapshot()).toEqual(before);
    } finally {
      holder.stdin.end();
      await holder.exited;
    }
  });

  test.each(["", "-wal", "-shm"])("a state file%s that others can write is refused", (suffix) => {
    mapTo(later);
    chmodSync(state + suffix, 0o666);
    expect(accepts(later)).toBe(false);
  });

  test("a linked database is refused", () => {
    openState("DELETE");
    mapTo(later);
    writer!.close();
    writer = undefined;
    const target = path.join(path.dirname(home), "elsewhere.sqlite");
    renameSync(state, target);
    symlinkSync(target, state);
    expect(accepts(later)).toBe(false);
  });

  test("a locked database is refused after a short wait", () => {
    openState("DELETE");
    mapTo(later);
    writer!.exec("BEGIN EXCLUSIVE");
    const started = Date.now();
    expect(accepts(later)).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("a conversation without pages", () => {
  test.each<[string, object]>([["no mode", {}], ["the legacy mode", { history_mode: "legacy" }]])("with %s needs no state when Codex has none", (_name, meta) => {
    writeRollout(first, meta);
    expect(accepts(first)).toBe(true);
    expect(readdirSync(home)).toEqual(["sessions"]);
  });

  describe.each<[string, object]>([["no mode", {}], ["the legacy mode", { history_mode: "legacy" }]])("with %s", (_name, meta) => {
    test("refuses a header that names another session, mapped or not", () => {
      writeRollout(first, { ...meta, session_id: other });
      expect(accepts(first)).toBe(false);
      mapTo(first);
      expect(accepts(first)).toBe(false);
      writeRollout(first, { ...meta, session_id: conversation });
      expect(accepts(first)).toBe(true);
    });

    test("accepts only the exact path of a known mapping", () => {
      writeRollout(first, meta);
      mapTo(first);
      expect(accepts(first)).toBe(true);
      const sibling = path.join(home, "sessions", `rollout-2026-12-31T04-00-00-${conversation}.jsonl`);
      writeRollout(sibling, meta);
      for (const mapped of [sibling, path.join(home, "archived_sessions", path.basename(first)), later, ""]) {
        mapTo(mapped);
        expect([mapped, accepts(first)]).toEqual([mapped, false]);
      }
    });

    test.each(unproven)("refuses state with %s", (_state, prepare) => {
      writeRollout(first, meta);
      expect(accepts(first)).toBe(true);
      prepare(first);
      expect(accepts(first)).toBe(false);
    });

    test("refuses a WAL database without its side files", () => {
      writeRollout(first, meta);
      mapTo(first);
      writer!.close();
      writer = undefined;
      for (const suffix of ["-wal", "-shm"]) rmSync(state + suffix, { force: true });
      expect(accepts(first)).toBe(false);
      expect(readdirSync(home).sort()).toEqual(["sessions", "state_5.sqlite"]);
    });
  });
});
