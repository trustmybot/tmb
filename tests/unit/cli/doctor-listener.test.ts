// trustmybot/tmb#70: tmb doctor reads the session listener's sync_state row as the listener's, not as a
// poll: its error is its own `session listener` finding, and its synced_at (when it started) is no sync.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { lastSynced, remoteSyncCheck } from "../../../src/cli/commands/doctor/state-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { emptySyncRow, openProjectStore, readSettings, type Store, type SyncRow } from "../../../src/engine/index.ts";
import { LISTENER_ROW } from "../../../src/syncer/index.ts";
import { git } from "../../lib/git.ts";
import { of } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const POLLED = "2026-11-19T08:00:00.000Z";
const STARTED = "2026-11-20T09:00:00.000Z";
let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-doctor-listener-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
});

afterEach(() => rmSync(project, { recursive: true, force: true }));

function withStore<T>(use: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

const put = (list: string, fields: Partial<SyncRow>): void => withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, list), ...fields }));

// remoteSyncCheck reads only the clock of doctor's environment.
const DOCTOR_ENV = { now: () => new Date("2026-11-20T10:00:00Z") } as DoctorEnv;
const check = () => withStore((store) => remoteSyncCheck(DOCTOR_ENV, project, store, readSettings(store)));

test("a failed listener gives a session listener finding with its reason, and the poll reads as fine", () => {
  put("issues", { syncedAt: POLLED });
  put(LISTENER_ROW, { syncedAt: STARTED, lastError: "https://github.com/trustmybot/tmb/pull/7: gh event listen ended with 1: not in the preview" });
  const findings = check();
  const [listener] = of(findings, "session listener");
  expect(of(findings, "session listener")).toHaveLength(1);
  expect(listener!.status).toBe("ok");
  expect(listener!.summary).toContain(REMOTE);
  expect(listener!.summary).toContain("not in the preview");
  expect(listener!.summary).toContain("still come in by polling");
  expect(listener!.fix!.say).toContain("the next session start tries again");
  expect(listener!.fix!.apply).toBeUndefined();
  const [poll] = of(findings, "remote sync");
  expect(poll!.status).toBe("ok");
  expect(poll!.summary).not.toContain("did not run");
  expect(poll!.summary).toBe(`the project: ${REMOTE} last synced ${POLLED}`);
});

test("a listener that found no gh points at installing gh", () => {
  put(LISTENER_ROW, { lastError: "https://github.com/trustmybot/tmb/pull/7: gh is not installed" });
  const [listener] = of(check(), "session listener");
  expect(listener!.fix!.say).toContain("https://cli.github.com");
});

test("a failed poll is still the poll's warning beside the listener's finding", () => {
  put("issues", { syncedAt: POLLED, lastError: "no_network: offline" });
  put(LISTENER_ROW, { syncedAt: STARTED, lastError: "could not start tmb sync listen: it gave no pid" });
  const findings = check();
  expect(of(findings, "remote sync")[0]!.summary).toContain("did not run (no_network: offline)");
  expect(of(findings, "remote sync")[0]!.summary).toContain(`last synced ${POLLED}`);
  expect(of(findings, "session listener")[0]!.summary).toContain("it gave no pid");
});

test("the listener's start is never the remote's last sync", () => {
  put(LISTENER_ROW, { syncedAt: STARTED, claimedBy: "1@host", claimUntil: STARTED });
  const findings = check();
  expect(of(findings, "remote sync")[0]!.summary).toContain("is not synced yet");
  expect(lastSynced([{ ...emptySyncRow(REMOTE, "issues"), syncedAt: POLLED }, { ...emptySyncRow(REMOTE, LISTENER_ROW), syncedAt: STARTED }])).toBe(POLLED);
  expect(lastSynced([{ ...emptySyncRow(REMOTE, LISTENER_ROW), syncedAt: STARTED }])).toBeNull();
});

test("a listener's wait is not the poll's wait", () => {
  put("issues", { syncedAt: POLLED });
  put(LISTENER_ROW, { waitUntil: "2026-11-21T00:00:00.000Z" });
  expect(of(check(), "remote sync")[0]!.summary).not.toContain("asked tmb to wait");
});

test("a listener row with no error, or no listener row, adds no finding", () => {
  put("issues", { syncedAt: POLLED });
  expect(of(check(), "session listener")).toEqual([]);
  put(LISTENER_ROW, { syncedAt: STARTED, claimedBy: "1@host", claimUntil: STARTED, lastError: null });
  const findings = check();
  expect(of(findings, "session listener")).toEqual([]);
  expect(findings).toHaveLength(1);
});
