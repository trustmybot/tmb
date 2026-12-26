// trustmybot/tmb#70: tmb doctor reads the session listener's sync_state row as the listener's, not as a
// poll: its error is its own `session listener` finding, and its synced_at (when it started) is no sync.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { lastSynced, remoteSyncCheck } from "../../../src/cli/commands/doctor/state-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import type { Settings, Store, SyncRow } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { of } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const POLLED = "2026-11-19T08:00:00.000Z";
const STARTED = "2026-11-20T09:00:00.000Z";
/** The row the session listener keeps in sync_state, beside the poll's. */
const LISTENER_ROW = "listener";
/** The row of the ask for the failed tests' names, and what the syncer keeps there when gh is too old. */
const FAILURES_ROW = "failed_check_failures";
const OLDER_GH = "this gh is older than 2.97; update gh";
let record: TestRecord;
let project: string;

beforeEach(() => {
  record = openRecord();
  project = record.dir;
  git(project, "init", "-q", "-b", "main");
  git(project, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
});

afterEach(() => record.close());

const withStore = <T>(use: (store: Store) => T): T => use(record.store);

const row = (list: string, fields: Partial<SyncRow>): SyncRow => ({ remote: REMOTE, list, tag: null, since: null, resume: null, syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null, ...fields });
const put = (list: string, fields: Partial<SyncRow>): void => withStore((store) => store.mirror.putSyncRow(row(list, fields)));

// remoteSyncCheck reads only the clock of doctor's environment.
const DOCTOR_ENV = { now: () => new Date("2026-11-20T10:00:00Z") } as DoctorEnv;
// Issue sync is on unless a setting turns it off.
const SETTINGS = { repos: null, sync: null } as Settings;
const check = () => withStore((store) => remoteSyncCheck(DOCTOR_ENV, project, store, SETTINGS));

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
  expect(lastSynced([row("issues", { syncedAt: POLLED }), row(LISTENER_ROW, { syncedAt: STARTED })])).toBe(POLLED);
  expect(lastSynced([row(LISTENER_ROW, { syncedAt: STARTED })])).toBeNull();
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

test("the last error of a list turned off is no warning", () => {
  put("pull_requests", { lastError: "failed: old" });
  const status = (sync: Settings["sync"]) => withStore((store) => remoteSyncCheck(DOCTOR_ENV, project, store, { ...SETTINGS, sync }))[0]!.status;
  expect(status(null)).toBe("warn");
  expect(status({ pull_requests: { enabled: false } })).toBe("ok");
});

test("with no list polled, the remote is not reported as never synced", () => {
  const sync = { issues: { enabled: false }, pull_requests: { enabled: false }, milestones: { enabled: false } };
  const [poll] = withStore((store) => remoteSyncCheck(DOCTOR_ENV, project, store, { ...SETTINGS, sync }));
  expect(poll!.status).toBe("ok");
  expect(poll!.summary).toBe(`the project: ${REMOTE}: the sync setting polls no list`);
});

test("an error on the failed tests' names alone is a warning of its own, and the poll reads as synced", () => {
  put("issues", { syncedAt: POLLED });
  put(FAILURES_ROW, { lastError: `failed: what failed in a check: ${OLDER_GH}: some refusal` });
  const [poll, names, ...rest] = of(check(), "remote sync");
  expect(rest).toEqual([]);
  expect(poll).toMatchObject({ status: "ok", summary: `the project: ${REMOTE} last synced ${POLLED}` });
  expect(names).toMatchObject({ status: "warn", fix: { say: "update gh: https://cli.github.com" } });
  expect(names!.summary).toContain("only the names of the failed tests");
  expect(names!.summary).toContain("some refusal");
  expect(names!.summary).toContain("the rest of the sync goes on");
});

test("the names' fix follows any other reason, and another row's error still says the read did not run", () => {
  put(FAILURES_ROW, { lastError: "no_sign_in: what failed in a check: gh auth login" });
  expect(of(check(), "remote sync")[1]!.fix!.say).toBe("`gh auth login`");
  put(FAILURES_ROW, { lastError: "failed: what failed in a check: the remote answered 502" });
  expect(of(check(), "remote sync")[1]!.fix!.say).toContain("tries again");
  put("issues", { syncedAt: POLLED, lastError: "no_network: offline" });
  const [poll, names] = of(check(), "remote sync");
  expect(poll!.summary).toContain("did not run (no_network: offline)");
  expect(names!.summary).toContain("only the names of the failed tests");
});

test("the names give no warning while the remote asked for a wait, or once pull requests are not synced", () => {
  put("issues", { syncedAt: POLLED });
  put(FAILURES_ROW, { lastError: "rate_limited: a wait", waitUntil: "2026-11-21T00:00:00.000Z" });
  expect(of(check(), "remote sync").map(({ status }) => status)).toEqual(["ok"]);
  put(FAILURES_ROW, { lastError: "failed: old" });
  const off = withStore((store) => remoteSyncCheck(DOCTOR_ENV, project, store, { ...SETTINGS, sync: { pull_requests: { enabled: false } } }));
  expect(off.map(({ status }) => status)).toEqual(["ok"]);
});
