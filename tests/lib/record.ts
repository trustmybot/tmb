// A record for a test of a module above the engine, so the test imports no engine source
// (.dependency-cruiser.json, unit-tests-of-<module>). The empty record is made once per test process
// and copied for each test: a copy takes a few milliseconds, a new record about 40 times as long.
import { cpSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, projectDbPath, type Store, writeSetting } from "../../src/engine/index.ts";

type SettingName = Parameters<typeof writeSetting>[2];

export type TestRecord = {
  /** The project's folder, fresh for this record. */
  dir: string;
  /** The record's database file. */
  path: string;
  store: Store;
  /** Stores a setting as the Human does. */
  set(name: SettingName, value: unknown): void;
  /** Closes the record and removes the project's folder. */
  close(): void;
};

/** The empty record's folder, under the run's state folder (isolate-state.ts), which the run removes. */
let template: string | undefined;

function open(dir: string, create: boolean): Store {
  const opened = openProjectStore(dir, { create });
  if (!opened.ok) throw opened.error;
  return opened.store;
}

function emptyRecord(): string {
  if (template === undefined || !Bun.file(projectDbPath(template)).size) {
    template = mkdtempSync(path.join(process.env.TMB_STATE_DIR ?? tmpdir(), "record-template-"));
    open(template, true).close();
  }
  return template;
}

/** An open record in a new project folder, with `settings` stored in the order given. */
export function openRecord(settings: Partial<Record<SettingName, unknown>> = {}): TestRecord {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-record-")));
  const folder = path.dirname(projectDbPath(dir));
  cpSync(path.dirname(projectDbPath(emptyRecord())), folder, { recursive: true });
  const store = open(dir, false);
  const set = (name: SettingName, value: unknown) => void writeSetting(store, { kind: "human" }, name, value);
  for (const [name, value] of Object.entries(settings)) set(name as SettingName, value);
  return {
    dir,
    path: projectDbPath(dir),
    store,
    set,
    close: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
