// A record for a test: openRecord for a module above the engine, so the test imports no engine source
// (.dependency-cruiser.json, unit-tests-of-<module>). The empty record is made once per test process
// and copied for each test: a copy takes a few milliseconds, a new record about 40 times as long.
import type { Database } from "bun:sqlite";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor } from "../../src/engine/record/index.ts";
import {
  emptySyncRow,
  EXTRACTOR_VERSION,
  graphDbPath,
  openGraphDb,
  openProjectStore,
  projectDbPath,
  readSettings,
  type Settings,
  type Store,
  tiedProgram,
  writeSetting,
  type SyncRow,
} from "../../src/engine/index.ts";
import { madeOnce } from "./made-once.ts";

/** An agent's tool call, for a test that compares a command with its tool. */
export { ticksToConfirm } from "../../src/engine/index.ts";
export { listRemoteEdits, readSettings, remoteEditsOfIssue, remoteEditsOfPullRequest, runTool } from "../../src/engine/index.ts";
/** What a sync does with the Human's waiting changes once it read the issues, for a test that plays one step by step. */
export { sendPendingChanges } from "../../src/engine/index.ts";
/** tmb's own move of an issue's status, as when a task starts, for a test of what it does to a waiting change. */
export { moveIssues } from "../../src/engine/index.ts";
/** tmb's own close of an issue whose work is done, as when its pull request merges, for a test of what holds it back. */
export { closeIssuesIfDone, issuesNoLongerKeptOpen } from "../../src/engine/index.ts";
/** Takes a setting out, for a test of what holds without it. */
export { syncOf, unsetSetting } from "../../src/engine/index.ts";
/** The command a host runs a role with, for a test of a start on a stand-in host. */
export { registerCommandPair, registerRoleCommand } from "../../src/engine/index.ts";
/** Whether a model a host reports is another than the one a start named. */
export { isAnotherModel } from "../../src/engine/index.ts";
/** A host's event as its adapter raises it, for a stand-in host whose session claims a run. */
export { handleEvent } from "../../src/engine/index.ts";
/** What `tmb role start` does once its host ended, for a test of what a host's own hooks and output leave together. */
export { recordHostRun } from "../../src/engine/index.ts";
/** The variables `tmb role start` gives the host it starts, for a test of a hook in such a session. */
export { roleStartEnvironment } from "../../src/engine/index.ts";
/** The names of the sessions that are open, as `tmb session list` reads them. */
export { listSessions, readHostNames } from "../../src/engine/session/addresses.ts";
/** The claims of outside changes and what tells them and the rest of the news, for a test of a turn or of a record that holds them. */
export { changeClaims, continueCleared, routeOutsideChanges, takeOutsideChanges, takePendingNews, wakeForComments } from "../../src/engine/session/index.ts";
/** A host that tells its sessions nothing at a turn, for a test of what a page says of one; and the hosts tmb ships, each registered as it is. */
export { registerNewsAtStartOnly } from "../../src/engine/index.ts";
export { HOST_ADAPTERS } from "../../src/adapters/index.ts";
/** The roles of a project as a host runs them, each with its capabilities. */
export { subagentRolesOf } from "../../src/engine/index.ts";

type SettingName = Parameters<typeof writeSetting>[2];

export type TestRecord = {
  /** The project's folder, fresh for this record. */
  dir: string;
  /** The record's database file. */
  path: string;
  store: Store;
  /** Stores a setting as the Human does. */
  set(name: SettingName, value: unknown): void;
  /** Every setting as the engine reads it. */
  settings(): Settings;
  /** The program that last wired the project, null when none did. */
  tied(): ReturnType<typeof tiedProgram>;
  /** Stores a remote's sync row for `list`, empty but for `fields`. */
  putSyncRow(remote: string, list: string, fields?: Partial<SyncRow>): void;
  /** Where the code graph of `repo`, or of the project's one repo, is kept. */
  graphFile(repo?: string): string;
  /** That graph open for hand-made rows, made empty when it is not there; the caller closes it. */
  openGraph(repo?: string): Database;
  /** Writes that graph's own row of the base layer, as this tmb's build at `commit` leaves it, with no code read. */
  builtAt(commit: string, repo?: string): void;
  /** Closes the record and removes the project's folder. */
  close(): void;
};

function open(dir: string, create: boolean): Store {
  const opened = openProjectStore(dir, { create });
  if (!opened.ok) throw opened.error;
  return opened.store;
}

/** The store of an open that worked; throws the open's error otherwise. */
export function openedStore(opened: ReturnType<typeof openProjectStore>): Store {
  if (!opened.ok) throw opened.error;
  return opened.store;
}

/** Runs `use` on the opened store and closes it, throwing the open's error when it failed. */
export function usingStore<T>(opened: ReturnType<typeof openProjectStore>, use: (store: Store) => T): T {
  const store = openedStore(opened);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

/** The row of `list` in the remote's sync rows. */
export function syncRowOf(store: Store, remote: string, list: string): SyncRow | undefined {
  return store.mirror.syncRows(remote).find((row) => row.list === list);
}

/** What each setting change by a program's refresh recorded. */
export function refreshesOf(store: Store): Record<string, any>[] {
  return store.listSettingChanges("program").flatMap((change) => (store.history(change.id)[0]!.data.refresh ? [store.history(change.id)[0]!.data.refresh as Record<string, any>] : []));
}

/** A pull request of the project's repo, `.`, as the syncer mirrors it from `remote`; returns its id. */
export function mirrorPull(store: Store, syncer: Actor, remote: string, number: number, fields: { state: string; head: string | null; base: string }): string {
  const repoId = store.mirror.repoId(syncer, ".");
  return store.mirror.createMirrored(syncer, "pull_request", {
    url: `https://${remote}/pull/${number}`,
    repo_id: repoId,
    state: fields.state,
    head_commit: fields.head,
    base_branch: fields.base,
    remote,
    remote_id: `PR${number}`,
  });
}

/** The project folder that holds the empty record, closed, so its database file is the whole record. */
function emptyRecord(): string {
  return madeOnce("empty record", (folder) => open(folder, true).close()).folder;
}

/** Puts a copy of the empty record at `dbPath`, unless a file is there. */
export function copyEmptyRecord(dbPath: string): void {
  if (existsSync(dbPath)) return;
  mkdirSync(path.dirname(dbPath), { recursive: true });
  cpSync(projectDbPath(emptyRecord()), dbPath);
}

/** openProjectStore with `create`, for a test whose subject is not the new record: a folder with none starts from a copy of the empty one. */
export function openCopiedProjectStore(projectDir: string): ReturnType<typeof openProjectStore> {
  copyEmptyRecord(projectDbPath(projectDir));
  return openProjectStore(projectDir, { create: true });
}

/** `use` on the record of the project at `dir`, as openRecord opens it, closed after. */
export function withRecordAt<T>(dir: string, use: (store: Store) => T): T {
  const { store } = openRecord({}, dir);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

/**
 * An open record in a new project folder, with `settings` stored in the order given. With `at`, the
 * record of that folder, made when it holds none; `close` then leaves the folder.
 */
export function openRecord(settings: Partial<Record<SettingName, unknown>> = {}, at?: string): TestRecord {
  const dir = at ?? realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-record-")));
  const folder = path.dirname(projectDbPath(dir));
  if (!Bun.file(projectDbPath(dir)).size) cpSync(path.dirname(projectDbPath(emptyRecord())), folder, { recursive: true, force: false });
  const store = open(dir, false);
  const set = (name: SettingName, value: unknown) => void writeSetting(store, { kind: "human" }, name, value);
  for (const [name, value] of Object.entries(settings)) set(name as SettingName, value);
  return {
    dir,
    path: projectDbPath(dir),
    store,
    set,
    settings: () => readSettings(store),
    tied: () => tiedProgram(store),
    putSyncRow: (remote, list, fields = {}) => store.mirror.putSyncRow({ ...emptySyncRow(remote, list), ...fields }),
    graphFile: (repo) => graphDbPath(dir, repo),
    openGraph: (repo) => openGraphDb(dir, repo),
    builtAt: (commit, repo) => {
      const graph = openGraphDb(dir, repo);
      try {
        graph.run("INSERT OR REPLACE INTO layers (layer, commit_sha, extractor, built_at, files, symbols, edges, unresolved) VALUES ('base', ?, ?, '2026-01-01T00:00:00.000Z', 1, 0, 0, 0)", [commit, EXTRACTOR_VERSION]);
      } finally {
        graph.close();
      }
    },
    close: () => {
      store.close();
      if (at === undefined) rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** The record the folder already holds, for reading what a command left; throws when there is none, as it makes none. */
export function existingRecord(dir: string): TestRecord {
  if (!existsSync(projectDbPath(dir))) throw new Error(`no record in ${dir}`);
  return openRecord({}, dir);
}
