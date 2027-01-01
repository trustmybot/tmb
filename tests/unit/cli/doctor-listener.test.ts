// trustmybot/tmb#70: tmb doctor reads the session listener's sync_state row as the listener's, not as a
// poll: its error is its own `session listener` finding, and its synced_at (when it started) is no sync.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { lastSynced, remoteSyncCheck } from "../../../src/cli/commands/doctor/state-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { wakeCheck } from "../../../src/cli/commands/doctor/wake-check.ts";
import { botobServiceIdentity } from "../../../src/cli/program/botob-runtime.ts";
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
/** The HOME and the state folder of doctor's environment; nothing reads the real ones. */
let scratch: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-doctor-wakes-")));
  record = openRecord();
  project = record.dir;
  git(project, "init", "-q", "-b", "main");
  git(project, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
});

afterEach(() => {
  record.close();
  rmSync(scratch, { recursive: true, force: true });
});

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

test("a listener that runs on after its stream stopped is said to read comments, and one that ended to have stopped", () => {
  const lastError = "https://github.com/trustmybot/tmb/pull/7: not in the preview";
  const own = `${process.pid}@${hostname()}`;
  const summary = (fields: Partial<SyncRow>): string => {
    put(LISTENER_ROW, { syncedAt: STARTED, lastError, ...fields });
    return of(check(), "session listener")[0]!.summary;
  };
  const running = summary({ claimedBy: own, claimUntil: "2026-11-20T10:20:00.000Z" });
  expect(running).toContain(`an event stream of the session listener of ${REMOTE} stopped (${lastError})`);
  expect(running).toContain("still reads comments");

  const ended = `the session listener of ${REMOTE} stopped (${lastError}); the issues and pull requests still come in by polling`;
  // Its claim cleared, its lease run out, or its process gone.
  expect(summary({})).toBe(`the project: ${ended}`);
  expect(summary({ claimedBy: own, claimUntil: "2026-11-20T09:59:00.000Z" })).toBe(`the project: ${ended}`);
  expect(summary({ claimedBy: `${2 ** 30}@${hostname()}`, claimUntil: "2026-11-20T10:20:00.000Z" })).toBe(`the project: ${ended}`);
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

const DELIVERED: Settings["botob"] = { deliver_requests: true };

const LOUD = "loud";
/** Two hosts whose chats tmb does not register in BoToB, and one whose main chats it does. */
const ADAPTERS = [{ id: LOUD, name: "Claude Code", toolCallSessionId: () => null }, { id: "quiet", name: "Antigravity" }, { id: "registered", name: "Codex", botobHookEvidence: () => null }];
type Waking = { installed?: string | null; channel?: "dev" | "rc" | "stable"; credential?: boolean; bound?: string[]; elsewhere?: string[]; unbound?: string[]; sharing?: string[]; botob?: Settings["botob"]; platform?: NodeJS.Platform; now?: () => Date };

/** Where the project's service credential is kept, in folders made now. */
function credentialPath(): string {
  const managed = path.join(scratch, "botob-releases");
  mkdirSync(path.join(managed, "services"), { recursive: true, mode: 0o700 });
  return botobServiceIdentity(managed, realpathSync(project), path.join(scratch, ".btb"))!.credentialFile;
}

/** What doctor says of waking (trustmybot/tmb#1198), with these sessions connected, `bound` with a BoToB binding of this project, `elsewhere` with another's, `sharing` with one name for all. */
function waking(settings: Partial<Settings>, { bound = [], elsewhere = [], unbound = [], sharing = [], botob = DELIVERED, platform = "darwin", now = DOCTOR_ENV.now, installed = "/bin/tmb-dev", channel = "dev", credential = true }: Waking = {}) {
  if (credential) writeFileSync(credentialPath(), "1".repeat(32), { mode: 0o600 });
  const host = LOUD;
  const sessions = [...bound, ...elsewhere, ...unbound, ...sharing].map((id) => ({ host, id }));
  const env = { now, platform, installed, program: { name: channel === "dev" ? "tmb-dev" : "tmb", channel }, stateDir: scratch, codeGraph: { env: { HOME: scratch } }, adapters: ADAPTERS, connections: () => ({ sessions, unnamed: false }) } as unknown as DoctorEnv;
  openRecord({ botob }, project).close();
  return withStore((store) => {
    const bind = (id: string, scope: string, name = id): void => {
      const sessionId = store.openSession({ host, hostSessionId: id, role: "planner" });
      store.botobDelivery.saveBinding({ sessionId, hostSessionId: id, name, bindingRef: `reference-${id}`, scope, verifiedAt: STARTED });
    };
    for (const id of [...bound, "closed"]) bind(id, realpathSync(project));
    for (const id of elsewhere) bind(id, "/another/project");
    for (const id of sharing) bind(id, realpathSync(project), "same");
    for (const id of unbound) store.openSession({ host, hostSessionId: id, role: "planner" });
    return wakeCheck(env, project, store, { ...SETTINGS, account: null, wake_from: null, botob, ...settings } as Settings);
  });
}

test("with wake_from naming someone, one line says whether the listener runs, when comments were read, how many sessions can be woken, and a listed login of the account", () => {
  put("comments", { syncedAt: POLLED });
  put("review_comments", { syncedAt: "2026-11-20T09:58:00.000Z" });
  put("issues", { syncedAt: "2026-11-20T09:59:00.000Z" });
  put(LISTENER_ROW, { syncedAt: STARTED, claimedBy: `${process.pid}@${hostname()}`, claimUntil: "2026-11-20T10:20:00.000Z" });
  const findings = waking({ wake_from: ["ann", "Zax", "api-bot"], account: ["zax"], repos: { api: { base_branch: "main", account: ["api-bot"] } } } as unknown as Partial<Settings>, { bound: ["a", "b"], elsewhere: ["c"], unbound: ["d"] });
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ check: "comment wakes", status: "ok" });
  expect(findings[0]!.summary).toBe(
    "wake_from names ann, Zax, api-bot: the session listener runs; comments were last read 2026-11-20T09:58:00.000Z; the BoToB service credential is on disk; 2 of 4 open sessions have a usable BoToB name; Zax, api-bot of the list are the project's own account, whose comments wake nobody",
  );
});

test("with no listener, no read and no open session, the line says each", () => {
  put(LISTENER_ROW, { syncedAt: STARTED });
  expect(waking({ wake_from: ["ann"], account: ["zax"] }, { credential: false })[0]!.summary).toBe("wake_from names ann: the session listener does not run; comments were never read; no BoToB service credential is on disk, so this tmb can send no wake; 0 of 0 open sessions have a usable BoToB name");
});

test.each([
  ["unset", {}, "deliver_requests is off under [botob]", "set deliver_requests = true under [botob] in .tmb/config.toml yourself, or empty wake_from"],
  ["off", { deliver_requests: false }, "deliver_requests is off under [botob]", "set deliver_requests = true under [botob] in .tmb/config.toml yourself, or empty wake_from"],
  ["on, with BoToB disabled", { enabled: false, deliver_requests: true }, "BoToB is off under [botob]", "set enabled = true and deliver_requests = true under [botob] in .tmb/config.toml yourself, or empty wake_from"],
] as const)("with delivery %s, doctor asks for a look and names the setting", (_, botob, why, say) => {
  expect(waking({ wake_from: ["ann"] }, { bound: ["a"], botob })).toEqual([
    { check: "comment wakes", scope: "project", status: "warn", summary: `wake_from names ann, but no comment can wake a session: ${why}`, fix: { say } },
  ]);
});

test.each([["off", {}], ["on", DELIVERED]] as const)("on a system BoToB does not run on, with delivery %s, one ok line says so", (_, botob) => {
  expect(waking({ wake_from: ["ann"] }, { bound: ["a"], botob, platform: "linux" })).toEqual([
    { check: "comment wakes", scope: "project", status: "ok", summary: "wake_from names ann; comments wake sessions through BoToB, which tmb runs on macOS alone, so none wakes a session on this system" },
  ]);
});

describe("the service credential is read from disk", () => {
  const SECRET = "1".repeat(32);
  const look = () => waking({ wake_from: ["ann"] }, { bound: ["a"], credential: false })[0]!;
  const LEAD = "wake_from names ann, but no comment can wake a session: ";

  test("and a private one is a fact of the line", () => {
    writeFileSync(credentialPath(), SECRET, { mode: 0o600 });
    expect(look()).toMatchObject({ status: "ok", summary: expect.stringContaining("; the BoToB service credential is on disk;") });
  });

  test.each([["others can read", SECRET, 0o644], ["holds no credential", "", 0o600]] as const)("and one that %s is told from a missing one, with a step that setup does not stop at", (_, contents, mode) => {
    const credentialFile = credentialPath();
    writeFileSync(credentialFile, contents, { mode });
    const found = look();
    expect(found.status).toBe("warn");
    expect(found.summary).toStartWith(`${LEAD}a BoToB service credential file is on disk, but it is not a private file of yours with a credential in it, so this tmb can send no wake; `);
    expect(found.fix!.say).toBe(`move \`${credentialFile}\` out of its folder, as setup asks for no new credential while it is there. Then run \`tmb-dev update\` in a terminal in the project's folder, which asks you to let tmb wake its sessions`);
    expect(JSON.stringify(found)).not.toContain(SECRET);
    rmSync(credentialFile);
    expect(look().summary).toStartWith(`${LEAD}no BoToB service credential is on disk, so this tmb can send no wake; `);
  });

  test("and a folder of credentials that is not private is named, as setup stops at it too", () => {
    const credentialFile = credentialPath();
    writeFileSync(credentialFile, SECRET, { mode: 0o600 });
    chmodSync(path.dirname(credentialFile), 0o755);
    const found = look();
    expect(found.summary).toStartWith(`${LEAD}the folder of tmb's BoToB service credentials is not a private folder of yours, so this tmb can send no wake; `);
    expect(found.fix!.say).toBe(`make \`${path.dirname(credentialFile)}\` a real folder of yours that only you can open (mode 0700), then run \`tmb-dev doctor\` again`);
  });

  test("and is not called missing when tmb could not look for it", () => {
    writeFileSync(credentialPath(), SECRET, { mode: 0o600 });
    chmodSync(path.join(scratch, "botob-releases"), 0o755);
    const found = look();
    expect(found.summary).toStartWith(`${LEAD}tmb could not check its BoToB service credential, so this tmb can send no wake; `);
    expect(found.fix!.say).toBe("run `tmb-dev update` in a terminal in the project's folder, which checks BoToB's folders and says where it stops");
  });
});

test("each open session that cannot be woken is listed with why", () => {
  const [found] = waking({ wake_from: ["ann"] }, { bound: ["a"], elsewhere: ["b"], unbound: ["c"], sharing: ["d", "e"] });
  const named = (id: string) => record.store.sessionOf(LOUD, id)!.id;
  expect(found!.status).toBe("ok");
  expect(found!.summary).toContain("1 of 5 open sessions has a usable BoToB name");
  expect(found!.details!.toSorted()).toEqual([
    `${named("b")} cannot be woken: its BoToB name was verified for another folder`,
    `${named("c")} cannot be woken: tmb knows no BoToB name of it`,
    `${named("d")} cannot be woken: another open session has the same BoToB name`,
    `${named("e")} cannot be woken: another open session has the same BoToB name`,
  ].toSorted());
});

describe("with delivery on and a planner open, doctor warns when no comment can wake one", () => {
  const WAKE_FROM = { wake_from: ["ann"] };
  const NO_CREDENTIAL = "no BoToB service credential is on disk, so this tmb can send no wake";
  const NO_PROVIDER = "this tmb can wake no session, as only an installed tmb-dev can use BoToB, and an installed tmb-dev that serves this project may wake them";
  const AUTHORIZE = "run `tmb-dev update` in a terminal in the project's folder, which asks you to let tmb wake its sessions";
  const NO_ROUTE = "A Claude Code or Antigravity chat cannot be woken, also when it joined BoToB itself: with those alone, nothing can be done yet";
  const LEAD = "wake_from names ann, but no comment can wake a session: ";

  test("as none has a usable name", () => {
    expect(waking(WAKE_FROM, { unbound: ["c"] })[0]).toMatchObject({
      status: "warn",
      summary: `${LEAD}the one open planner session has no usable BoToB name; the session listener does not run; comments were never read; the BoToB service credential is on disk`,
      fix: { say: `open a Codex main chat in the project's folder, as tmb registers those alone. ${NO_ROUTE}` },
    });
  });

  test("as those with a name share it", () => {
    const [found] = waking(WAKE_FROM, { sharing: ["d", "e"] });
    expect(found).toMatchObject({ status: "warn", fix: { say: `open a Codex main chat in the project's folder, as tmb registers those alone; of open sessions that share a BoToB name, close all but one. ${NO_ROUTE}` } });
    expect(found!.summary).toStartWith(`${LEAD}none of the 2 open planner sessions has a usable BoToB name; `);
  });

  test("as no service credential is on disk, also beside a missing name", () => {
    const [found] = waking(WAKE_FROM, { bound: ["a"], credential: false });
    expect(found).toMatchObject({ status: "warn", fix: { say: AUTHORIZE } });
    expect(found!.summary).toStartWith(`${LEAD}${NO_CREDENTIAL}; the session listener`);
    const [both] = waking(WAKE_FROM, { elsewhere: ["b"], credential: false });
    expect(both!.summary).toStartWith(`${LEAD}${NO_CREDENTIAL}; the one open planner session has no usable BoToB name; `);
    expect(both!.fix!.say).toStartWith(`${AUTHORIZE}. Then open a Codex main chat`);
  });

  test.each([["a stable build", { channel: "stable" }], ["a run from source", { installed: null }]] as const)("as %s has no BoToB provider", (_, install) => {
    const [found] = waking(WAKE_FROM, { bound: ["a"], ...install });
    expect(found).toMatchObject({ status: "warn", fix: { say: "if a tmb-dev is installed, run `tmb-dev doctor` in the project's folder to see whether it can wake a session; with this tmb nothing can be done" } });
    expect(found!.summary).toStartWith(`wake_from names ann, but ${NO_PROVIDER}; `);
    expect(found!.summary).not.toContain("no comment can wake");
  });

  test("and is fine with no planner open, whatever else is missing, which it still says", () => {
    const [found] = waking(WAKE_FROM, { credential: false, channel: "stable" });
    expect(found).toMatchObject({ status: "ok", summary: `wake_from names ann: the session listener does not run; comments were never read; ${NO_PROVIDER}; 0 of 0 open sessions have a usable BoToB name` });
    expect(found!.fix).toBeUndefined();
  });
});

describe("what became of the comment wakes", () => {
  const SYNCER = { kind: "tmb", source: "syncer" } as const;
  const TOLD_NOBODY = "no session was told of the comment at a turn since";
  const WAKE_FROM = { wake_from: ["ann"] };
  const SKIPPED = "What this check says of waking is as it is now; the record keeps no reason from then";
  let session: string;
  let number: number;

  beforeEach(() => {
    number = 0;
    record.set("wake_from", ["ann"]);
    session = record.store.openSession({ host: LOUD, hostSessionId: "a", role: "planner" });
    record.store.sessions.setName({ kind: "human" }, session, "desk", "user");
    record.store.botobDelivery.saveBinding({ sessionId: session, hostSessionId: "a", name: "a", bindingRef: "reference-a", scope: realpathSync(project), verifiedAt: STARTED });
  });

  /** A comment that mentions the account, on an item of the next number; returns its event. */
  function comment(author = "ann", kind: "issues" | "pull" = "issues"): string {
    number += 1;
    const { store } = record;
    const at = new Date().toISOString();
    const issue = store.createIssue({ kind: "human" }, { title: "A private title" });
    const id = store.mirror.createMirrored(SYNCER, "comment", {
      issue_id: issue, kind: "comment", body: "@zax the secret words", mentioned: true, url: `https://${REMOTE}/${kind}/${number}#issuecomment-${number}`, remote: REMOTE,
      remote_id: `C${number}`, remote_author: author, author_association: "MEMBER", remote_created_at: at, remote_updated_at: at,
    });
    return store.history(id)[0]!.id;
  }

  const routes = () => record.store.botobDelivery.comments;
  type Settled = [Parameters<ReturnType<typeof routes>["settleEnqueue"]>[2], Parameters<ReturnType<typeof routes>["settleEnqueue"]>[3]?];
  /** A wake of the session for a new comment it was given and not told of, with this result; returns the comment's event and when it was sent. */
  function wake(settled: Settled | null, kind?: "issues" | "pull"): { event: string; at: string } {
    const event = comment("ann", kind);
    record.store.deliveries.add(event, [{ sessionId: session, rule: "all" }]);
    routes().addRoute(event, event, record.store.botobDelivery.getBinding(session)!);
    const at = routes().claimDispatch(event, session)!.claimedAt!;
    if (settled !== null) routes().settleEnqueue(event, session, ...settled);
    Bun.sleepSync(2);
    return { event, at };
  }
  const look = (options: Waking = {}) => waking(WAKE_FROM, { bound: ["a"], now: () => new Date(), ...options })[0]!;

  test.each([
    [["not_sent"], "refused (not_sent): it never reached BoToB"],
    [["unauthorized"], "refused (unauthorized): BoToB rejected tmb's service credential"],
    [["not_enrolled"], "refused (not_enrolled): the name is not enrolled in BoToB"],
    [["target_changed"], "refused (target_changed): the chat's BoToB binding changed"],
    [["queued", "unsupported_host"], "refused (unsupported_host): BoToB has no way to wake a chat of this app"],
    [["queued", "expired"], "refused (expired): it expired before its delivery"],
    [["queued", "revoked"], "refused (revoked): its grant in BoToB was revoked"],
    [["queued", "target_changed"], "refused (target_changed): the chat's BoToB binding changed"],
    [["queued", "host_refused"], "refused (host_refused): the app refused it"],
    [["queued"], "waiting (queued): BoToB holds the wake"],
    [["duplicate"], "waiting (duplicate): BoToB already held the wake"],
    [["queued", "queued"], "waiting (queued): BoToB holds the wake"],
    [["queued", "waiting_for_idle"], "waiting (waiting_for_idle): the chat was still working"],
    [["queued", "waiting_for_permission"], "waiting (waiting_for_permission): the app needs a permission"],
    [["queued", "waiting_for_host"], "waiting (waiting_for_host): the app could not be reached"],
    [["queued", "dispatching"], "waiting (dispatching): BoToB was handing it to the app"],
    [["queued", "host_accepted"], "accepted by the app (host_accepted): the app accepted the signal; this does not show that the chat woke"],
    [["queued", "host_written"], "accepted by the app (host_written): the signal was written to the app; this does not show that the chat woke"],
    [["queued", "ambiguous"], "uncertain (ambiguous): BoToB could not tell how the attempt ended; it is not sent again"],
    [["unknown"], "uncertain (unknown): BoToB may have taken it; it is not sent again"],
    [null, "uncertain (no result): tmb kept no answer of BoToB; it is not sent again"],
  ] as [Settled | null, string][])("a wake settled as %j shows as: %s", (settled, text) => {
    const { at } = wake(settled);
    const found = look();
    expect(found.status).toBe("ok");
    expect(found.details).toEqual(["the last comment wakes of the last 7 days, at most 5:", `issue #1, to desk at ${at}: ${text}; ${TOLD_NOBODY}`]);
  });

  test("a receipt that came after an unclear answer replaces it", () => {
    const { event } = wake(["unknown"]);
    routes().recordReceipt(event, session, "host_accepted");
    expect(look().details![1]).toContain("accepted by the app (host_accepted)");
  });

  test("a wake says whether its session, or another one, was told of the comment since", () => {
    const { event } = wake(["queued", "host_accepted"], "pull");
    const other = record.store.openSession({ host: LOUD, hostSessionId: "other", role: "planner" });
    record.store.deliveries.add(event, [{ sessionId: other, rule: "all" }]);
    record.store.deliveries.markTold(other, [event]);
    expect(look().details![1]).toStartWith("pull request #1, to desk at ");
    expect(look().details![1]).toEndWith("; another session was told of the comment at a turn since");
    record.store.deliveries.markTold(session, [event]);
    expect(look().details![1]).toEndWith("; that session was told of the comment at a turn since");
  });

  test.each([
    [["queued"], "queued", "BoToB holds the wake"],
    [["queued", "waiting_for_idle"], "waiting_for_idle", "the chat was still working"],
  ] as [Settled, string, string][])("a wake last seen as %j is uncertain once tmb no longer looks it up", (settled, state, means) => {
    const { event, at } = wake(settled);
    const after = (ms: number) => look({ now: () => new Date(Date.parse(at) + ms) }).details![1];
    const uncertain = `uncertain (${state}): last known: ${means}; tmb did not learn the final result; `;
    expect(after(86_399_999)).toContain(`: waiting (${state}): ${means}; `);
    expect(after(86_400_000)).toContain(`: ${uncertain}${TOLD_NOBODY}`);
    record.store.deliveries.markTold(session, [event]);
    expect(after(1_000)).toContain(`: ${uncertain}that session was told of the comment at a turn since`);
  });

  describe("a waiting wake that the lookup passes over is uncertain", () => {
    const WAITING = ": waiting (waiting_for_idle): the chat was still working; ";
    const UNCERTAIN = ": uncertain (waiting_for_idle): last known: the chat was still working; tmb did not learn the final result; ";
    const rebind = (name: string, bindingRef: string, scope = realpathSync(project)): void =>
      void record.store.botobDelivery.saveBinding({ sessionId: session, hostSessionId: "a", name, bindingRef, scope, verifiedAt: new Date().toISOString() });
    const OPEN_AS_BOUND: Waking = { bound: [], unbound: ["a"] };

    beforeEach(() => void wake(["queued", "waiting_for_idle"]));

    test("but not while its session is open with the binding it was sent by", () => {
      expect(look(OPEN_AS_BOUND).details![1]).toContain(WAITING);
    });

    test("as its session closed", () => {
      expect(look({ bound: [] }).details![1]).toContain(UNCERTAIN);
    });

    test.each([["reference", "a", "another-reference"], ["name", "b", "reference-a"]])("as the %s of its binding changed", (_, name, reference) => {
      rebind(name, reference);
      expect(look(OPEN_AS_BOUND).details!.find((line) => line.startsWith("issue #1"))).toContain(UNCERTAIN);
    });

    test("as its session is bound for another folder", () => {
      rebind("a", "reference-a", "/another/project");
      expect(look(OPEN_AS_BOUND).details!.find((line) => line.startsWith("issue #1"))).toContain(UNCERTAIN);
    });

    test.each([["deliver_requests", {}], ["BoToB", { enabled: false, deliver_requests: true }]] as const)("as %s is off", (_, botob) => {
      expect(look({ botob }).details![1]).toContain(UNCERTAIN);
    });
  });

  test("a final result stays as it is after the lookups end", () => {
    wake(["queued", "host_accepted"]);
    expect(look({ now: () => new Date(Date.now() + 2 * 86_400_000) }).details![1]).toContain("accepted by the app (host_accepted): the app accepted the signal");
  });

  test("in a project of several repositories, a wake names its comment's own", () => {
    wake(["queued"]);
    wake(["queued"], "pull");
    const places = () => look().details!.slice(1).map((line) => line.split(",")[0]);
    record.set("repos", { web: { base_branch: "main" } });
    expect(places()).toEqual(["pull request #2", "issue #1"]);
    record.set("repos", { web: { base_branch: "main" }, api: { base_branch: "main" } });
    expect(places()).toEqual(["pull request trustmybot/tmb#2", "issue trustmybot/tmb#1"]);
  });

  test("the last five of seven days are shown, newest first, with no text or title, also once delivery is off", () => {
    for (let n = 0; n < 6; n += 1) wake(["queued"]);
    const shown = (details: string[] | undefined) => details!.slice(1).map((line) => line.split(",")[0]);
    expect(shown(look().details)).toEqual(["issue #6", "issue #5", "issue #4", "issue #3", "issue #2"]);
    expect(look().details!.join("\n")).not.toMatch(/secret|private/);
    const off = look({ botob: {} });
    expect(off.status).toBe("warn");
    expect(shown(off.details)).toHaveLength(5);
    expect(look({ now: () => new Date(Date.now() + 8 * 86_400_000) }).details).toBeUndefined();
  });

  test("comments that wake_from allows and that went to nobody are counted as skipped", () => {
    wake(["queued"]);
    comment("stranger");
    comment();
    expect(look().details!.at(-1)).toBe(`skipped: 1 comment of the last 7 days that wake_from allows was sent to no session. ${SKIPPED}`);
    // A claim since does not change that no wake was sent for it.
    record.store.messages.claimChange({ kind: "agent", role: "planner", host: LOUD, session }, { aboutEvent: comment() }, session);
    expect(look().details!.at(-1)).toStartWith("skipped: 2 comments of the last 7 days that wake_from allows were sent to no session.");
  });
});

test("with wake_from empty or unset, doctor says nothing of waking", () => {
  expect(waking({ wake_from: [] }, { bound: ["a"] })).toEqual([]);
  expect(waking({}, { bound: ["a"] })).toEqual([]);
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
