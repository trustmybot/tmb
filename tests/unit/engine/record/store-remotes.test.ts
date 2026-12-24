// A `remotes` table, and every mirrored row and sync_state row names its remote by foreign key (trustmybot/tmb#467).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { newId } from "../../../../src/engine/platform/ids.ts";
import { type Actor, SCHEMA_VERSION, type Store, openStore } from "../../../../src/engine/record/index.ts";
import { emptySyncRow } from "../../../../src/engine/record/mirror.ts";
import { type RecordKind, applyEvent } from "../../../../src/engine/record/projections.ts";
import { SCHEMA_STEPS, runStep } from "../../../../src/engine/record/schema.ts";
import { dbPath, openTestStore, peek, snapshot, useStoreFixture, NOT_STATUS_UPGRADE } from "./store-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const TMB = "github.com/trustmybot/tmb";
const FORK = "github.com/someone/tmb";
const ONLY_POLLED = "github.com/trustmybot/docs";
const at = (n: number) => `2026-11-01T00:00:${String(n).padStart(2, "0")}.000Z`;

const MIRRORED_TABLES = ["issues", "comments", "milestones", "pull_requests"] as const;

describe("remotes: every mirrored row names its remote by foreign key (trustmybot/tmb#467)", () => {
  /**
   * Leaves a version-19 database as tmb at version 19 wrote it, each row folded from its event:
   * a `web` repo (no row for the project folder), a milestone, two issues and a comment on TMB, an
   * issue and a pull request on FORK, a local issue, and sync_state rows for TMB and ONLY_POLLED.
   */
  function version19Database() {
    const old = new Database(dbPath, { create: true });
    for (const step of SCHEMA_STEPS.slice(0, 19)) runStep(old, step);
    old.run("PRAGMA user_version = 19");
    const write = (kind: RecordKind, data: Record<string, unknown>, n: number, type: "created" | "updated" = "created", id = newId()): string => {
      const event = { id: newId(), recordKind: kind, recordId: id, type, data, actor: { kind: "tmb", source: "syncer", remote: "octocat" } as Actor, at: at(n) };
      old
        .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_source, actor_remote, at) VALUES (?, ?, ?, ?, ?, 'tmb', 'syncer', 'octocat', ?)")
        .run(event.id, kind, id, type, JSON.stringify(data), event.at);
      applyEvent(old, event);
      return id;
    };
    const web = write("repo", { path: "web" }, 0);
    const milestone = write("milestone", { title: "Level 1", state: "open", repo_id: web, remote: TMB, remote_id: "M1" }, 1);
    const first = write("issue", { title: "First", body: "", remote: TMB, remote_id: "I1", remote_url: "https://github.com/trustmybot/tmb/issues/1", milestone_id: milestone }, 2);
    const second = write("issue", { title: "Second", body: "", remote: TMB, remote_id: "I2", remote_url: "https://github.com/trustmybot/tmb/issues/2" }, 3);
    const forked = write("issue", { title: "On the fork", body: "", remote: FORK, remote_id: "I3", remote_url: "https://github.com/someone/tmb/issues/3" }, 4);
    const local = write("issue", { title: "Local", body: "" }, 5);
    // Version 19 named a comment a discussion, in its event and its table; today's fold knows only the comments table.
    const comment = newId();
    old
      .query("INSERT INTO events (id, record_kind, record_id, type, data, actor_kind, actor_source, actor_remote, at) VALUES (?, 'discussion', ?, 'created', ?, 'tmb', 'syncer', 'octocat', ?)")
      .run(newId(), comment, JSON.stringify({ issue_id: first, kind: "comment", body: "words", remote: TMB, remote_id: "C1" }), at(6));
    old
      .query("INSERT INTO discussions (id, issue_id, kind, body, remote, remote_id, created_by, created_at) VALUES (?, ?, 'comment', 'words', ?, 'C1', ?, ?)")
      .run(comment, first, TMB, JSON.stringify({ kind: "tmb", source: "syncer", remote: "octocat" }), at(6));
    old.query("INSERT INTO search (record_kind, record_id, issue_id, title, body) VALUES ('discussion', ?, ?, '', 'words')").run(comment, first);
    const pullRequest = write("pull_request", { url: "https://github.com/someone/tmb/pull/4", repo_id: web, state: "open", remote: FORK, remote_id: "P4" }, 7);
    // A later change keeps its own time, which the upgrade must leave as the row's updated_at.
    write("issue", { title: "Second, renamed" }, 8, "updated", second);
    for (const [remote, list, tag] of [[TMB, "issues", "t1"], [TMB, "milestones", null], [ONLY_POLLED, "issues", "t2"]] as const) {
      old
        .query("INSERT INTO sync_state (remote, list, tag, since, synced_at, claim_until) VALUES (?, ?, ?, ?, ?, ?)")
        .run(remote, list, tag, at(9), at(10), at(11));
    }
    const syncState = old.query("SELECT * FROM sync_state ORDER BY remote, list").all();
    old.close();
    return { web, milestone, first, second, forked, local, comment, pullRequest, syncState };
  }

  test("an upgrade from v19 keeps every row, each pointing at its remotes row, and a rebuild from events gives the same rows", () => {
    const ids = version19Database();
    const result = openStore(dbPath, { create: false });
    if (!result.ok) throw result.error;
    const s = (store = result.store);

    const urlOf = peek((db) => {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: SCHEMA_VERSION });
      for (const table of [...MIRRORED_TABLES, "sync_state"]) {
        expect(db.query(`PRAGMA foreign_key_list(${table})`).all()).toContainEqual(expect.objectContaining({ table: "remotes", from: "remote", to: "id" }));
      }
      expect(db.query("PRAGMA foreign_key_list(remotes)").all()).toContainEqual(expect.objectContaining({ table: "repos", from: "repo_id", to: "id" }));
      expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
      // Each remote a row named has one row, of the project folder's repo, which the upgrade made.
      expect(db.query("SELECT r.url, p.path, r.remote_id, json_extract(r.created_by, '$.source') AS by FROM remotes r JOIN repos p ON p.id = r.repo_id ORDER BY r.url").all()).toEqual([
        { url: FORK, path: ".", remote_id: null, by: "upgrade" },
        { url: ONLY_POLLED, path: ".", remote_id: null, by: "upgrade" },
        { url: TMB, path: ".", remote_id: null, by: "upgrade" },
      ]);
      // A remote is stamped at the first row that named it.
      expect(db.query("SELECT created_at FROM remotes WHERE url = ?").get(TMB)).toEqual({ created_at: at(1) });
      for (const [table, n] of [["issues", 4], ["comments", 1], ["milestones", 1], ["pull_requests", 1]] as const) {
        expect(db.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n });
      }
      const rows = db
        .query(`SELECT t.id, r.url FROM (${MIRRORED_TABLES.map((table) => `SELECT id, remote FROM ${table}`).join(" UNION ALL ")}) t LEFT JOIN remotes r ON r.id = t.remote`)
        .all() as { id: string; url: string | null }[];
      // The second issue's last change stays its own.
      expect(db.query("SELECT updated_at FROM issues WHERE id = ?").get(ids.second)).toEqual({ updated_at: at(8) });
      return Object.fromEntries(rows.map((row) => [row.id, row.url]));
    });
    expect(urlOf).toEqual({
      [ids.milestone]: TMB,
      [ids.first]: TMB,
      [ids.second]: TMB,
      [ids.forked]: FORK,
      [ids.local]: null,
      [ids.comment]: TMB,
      [ids.pullRequest]: FORK,
    });

    // Readers return the remote's text as before.
    expect(s.mirror.findMirrored("issue", "I1")).toMatchObject({ id: ids.first, remote: TMB });
    expect(s.mirror.rowOf("pull_request", ids.pullRequest)).toMatchObject({ remote: FORK, remote_id: "P4" });
    expect(s.mirror.rowOf("issue", ids.local)).toMatchObject({ remote: null, remote_id: null });
    expect(s.mirror.findMirrored("comment", "C1")).toMatchObject({ id: ids.comment, remote: TMB });
    expect(s.mirror.milestoneTitled(TMB, "Level 1")?.id).toBe(ids.milestone);
    expect(s.mirror.issueIdOn(TMB, 2)).toBe(ids.second);
    expect(s.mirror.issueIdOn(FORK, 2)).toBeNull();
    expect(s.mirror.presentMirrored("issue", TMB).map((row) => row.id)).toEqual([ids.first, ids.second]);
    expect(s.mirror.presentMirrored("pull_request", FORK)).toEqual([{ id: ids.pullRequest, remoteId: "P4", url: "https://github.com/someone/tmb/pull/4", state: "open" }]);
    const syncRows = s.mirror.syncRows();
    expect(syncRows.map((row) => [row.remote, row.list, row.tag])).toEqual([
      [ONLY_POLLED, "issues", null],
      [TMB, "issues", null],
      [TMB, "milestones", null],
    ]);
    // Versions 50 and 52 have each list read from the start again, so none keeps its tag or since-time.
    expect(syncRows.map((row) => [row.since, row.syncedAt, row.claimUntil])).toEqual(syncRows.map(() => [null, at(10), at(11)]));
    expect(s.mirror.syncRows(TMB).map((row) => row.list)).toEqual(["issues", "milestones"]);

    // The upgrade's events are tmb's: the project folder's repo, then each remote, then each mirrored row.
    const upgradeKinds = peek((db) => db.query(`SELECT record_kind, type, count(*) AS n FROM events WHERE actor_source = 'upgrade' AND ${NOT_STATUS_UPGRADE} GROUP BY record_kind, type ORDER BY min(id)`).all());
    expect(upgradeKinds).toEqual([
      { record_kind: "repo", type: "created", n: 1 },
      { record_kind: "remote", type: "created", n: 3 },
      // Three from version 20's remotes, three from version 30 naming each mirrored issue's repo, and one
      // from version 39 giving the local issue that names none the project folder's.
      { record_kind: "issue", type: "updated", n: 7 },
      { record_kind: "discussion", type: "updated", n: 1 },
      { record_kind: "milestone", type: "updated", n: 1 },
      { record_kind: "pull_request", type: "updated", n: 1 },
      // The logins the mirrored rows name, from version 58.
      { record_kind: "account", type: "created", n: 2 },
    ]);
    const before = peek(snapshot);
    const syncStateBefore = peek((db) => db.query("SELECT * FROM sync_state ORDER BY remote, list").all());
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
    expect(peek((db) => db.query("SELECT * FROM sync_state ORDER BY remote, list").all())).toEqual(syncStateBefore);
    expect(peek((db) => db.query("PRAGMA foreign_key_check").all())).toEqual([]);
  });

  test("a new mirror write makes the remotes row once and reuses it, and reads its text back", () => {
    const s = (store = openTestStore());
    const first = s.mirror.createMirrored(SYNCER, "issue", { title: "One", body: "", remote: TMB, remote_id: "I1", remote_url: "https://github.com/trustmybot/tmb/issues/1" });
    const second = s.mirror.createMirrored(SYNCER, "issue", { title: "Two", body: "", remote: TMB, remote_id: "I2", remote_url: "https://github.com/trustmybot/tmb/issues/2" });
    s.mirror.putSyncRow({ ...emptySyncRow(TMB, "issues"), tag: "t1" });
    s.mirror.updateMirrored(SYNCER, "issue", second, { remote: FORK, remote_url: "https://github.com/someone/tmb/issues/2" });
    s.mirror.putSyncRow({ ...emptySyncRow(FORK, "issues"), tag: "t2" });

    const remotes = peek((db) => db.query("SELECT r.id, r.url, p.path FROM remotes r JOIN repos p ON p.id = r.repo_id ORDER BY r.url").all() as { id: string; url: string; path: string }[]);
    expect(remotes.map((row) => [row.url, row.path])).toEqual([
      [FORK, "."],
      [TMB, "."],
    ]);
    const idOf = Object.fromEntries(remotes.map((row) => [row.url, row.id]));
    // The events and the rows name the remote by its row; readers give its text.
    expect(s.history(first)[0]!.data.remote).toBe(idOf[TMB]);
    expect(s.history(second).at(-1)!.data.remote).toBe(idOf[FORK]);
    peek((db) => {
      expect(db.query("SELECT remote FROM issues ORDER BY id").all()).toEqual([{ remote: idOf[TMB] }, { remote: idOf[FORK] }]);
      expect(db.query("SELECT remote, list FROM sync_state ORDER BY tag").all()).toEqual([
        { remote: idOf[TMB], list: "issues" },
        { remote: idOf[FORK], list: "issues" },
      ]);
      expect(db.query("SELECT count(*) AS n FROM events WHERE record_kind = 'remote'").get()).toEqual({ n: 2 });
    });
    expect(s.mirror.rowOf("issue", first)?.remote).toBe(TMB);
    expect(s.mirror.rowOf("issue", second)?.remote).toBe(FORK);
    expect(s.mirror.syncRows().map((row) => [row.remote, row.tag])).toEqual([
      [FORK, "t2"],
      [TMB, "t1"],
    ]);
    // A claim on a held remote writes its rows under the same remotes row.
    expect(s.mirror.claim(TMB, ["issues", "milestones"], "me", at(30), at(20), false)).toBeNull();
    expect(peek((db) => db.query("SELECT count(*) AS n FROM remotes").get())).toEqual({ n: 2 });

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });

  test("the repo the syncer polls a remote for becomes its repo, once, and never moves it from another repo", () => {
    const s = (store = openTestStore());
    const made = s.mirror.remoteOf(SYNCER, TMB);
    expect(s.mirror.remoteOf(SYNCER, TMB, "web")).toBe(made);
    expect(s.mirror.remoteOf(SYNCER, TMB, "web")).toBe(made);
    expect(s.mirror.remoteOf(SYNCER, TMB, "api")).toBe(made);
    expect(s.mirror.remoteOf(SYNCER, TMB)).toBe(made);
    const fresh = s.mirror.remoteOf(SYNCER, FORK, "api");
    const pathOf = (id: string) => peek((db) => (db.query("SELECT p.path FROM remotes r JOIN repos p ON p.id = r.repo_id WHERE r.id = ?").get(id) as { path: string }).path);
    expect(pathOf(made)).toBe("web");
    expect(pathOf(fresh)).toBe("api");
    expect(s.history(made).map((event) => [event.type, event.actor])).toEqual([
      ["created", SYNCER],
      ["updated", SYNCER],
    ]);

    const before = peek(snapshot);
    s.rebuildProjections();
    expect(peek(snapshot)).toEqual(before);
  });
});
