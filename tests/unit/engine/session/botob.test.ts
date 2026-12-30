// The optional name in BoToB (docs/architecture/COMMUNICATION.md, "An optional name in BoToB"): who is asked, once, and what proves it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Store } from "../../../../src/engine/record/index.ts";
import { BOTOB_CHECKS_MAX, botobAddress, type BotobPrompt, botobTurn, listSessions, signsOf, withBotob } from "../../../../src/engine/session/index.ts";
import { unsetSetting, writeSetting } from "../../../../src/engine/workspace/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "host-a";
const HOST_SESSION = "chat-1";
let project: string;
let store: Store;
let session: string;
/** What the stand-in client was asked, and what it answers. */
let calls: string[];
let answers: { ready: boolean; holds: boolean };

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, { kind: "human" }, "botob", { enabled: true });
  session = store.openSession({ host: HOST, hostSessionId: HOST_SESSION, role: "planner" });
  calls = [];
  answers = { ready: true, holds: false };
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const prompt = (over: Partial<BotobPrompt> = {}): BotobPrompt => ({
  client: {
    ready: () => (calls.push("ready"), answers.ready),
    holds: (address, hostSessionId) => (calls.push(`holds ${address} ${hostSessionId}`), answers.holds),
  },
  attended: true,
  startNamed: false,
  otherHostSession: false,
  environmentSession: HOST_SESSION,
  supportedSurface: () => true,
  ...over,
});
const turn = (over: Partial<BotobPrompt> = {}, id: string | null = session, runner?: string, budget?: number): string => botobTurn(store, id, prompt(over), runner, budget);
const folder = () => path.join(store.folder, "botob");
const stateFile = () => path.join(folder(), `${session}.json`);
const state = () => JSON.parse(readFileSync(stateFile(), "utf8"));
const standing = () => withBotob(store, listSessions(store, null, signsOf(project, {})))[0]!.botob;
const nothingDone = () => expect({ calls, folder: existsSync(folder()) }).toEqual({ calls: [], folder: false });

describe("the ask", () => {
  test("names the session's own address, once, and forbids every way round a refusal", () => {
    const text = turn();
    expect(text).toContain(`\`btb join tmb-${session.toLowerCase()}\` once, as a plain foreground shell command of your own, not a subagent's`);
    expect(text).toContain("no retry, no other name, no `--replace`, and no step outside a sandbox or a permission");
    expect(text).toContain("`session_message`");
    expect(readdirSync(folder())).toEqual([`${session}.json`]);
    expect(turn()).toBe("");
  });

  test("is off by default and with enabled = false: nothing is read of the surface, no client runs and no file is made", () => {
    for (const off of [() => writeSetting(store, { kind: "human" }, "botob", { enabled: false }), () => unsetSetting(store, { kind: "human" }, "botob")]) {
      off();
      expect(turn({ supportedSurface: () => (calls.push("surface"), true) })).toBe("");
    }
    nothingDone();
  });

  test.each<[string, Partial<BotobPrompt>]>([
    ["a run no one can answer", { attended: false }],
    ["an environment that names a role start", { startNamed: true }],
    ["an environment that holds another host's session too", { otherHostSession: true }],
    ["an environment that names another session", { environmentSession: "chat-2" }],
    ["an environment whose session is empty", { environmentSession: "" }],
    ["an unsupported or unknown surface", { supportedSurface: () => false }],
    ["a surface that cannot be read", { supportedSurface: () => { throw new Error("unreadable"); } }],
  ])("is never made for %s", (_why, over) => {
    expect(turn(over)).toBe("");
    nothingDone();
  });

  test("is made when the environment names no session", () => {
    expect(turn({ environmentSession: undefined })).toContain(botobAddress(session));
  });

  test("is never made for a named agent, even the planner, an unknown session or a host that says nothing", () => {
    for (const runner of ["worker", "reviewer", "planner", "someone"]) expect(turn({}, session, runner)).toBe("");
    expect(turn({}, null)).toBe("");
    expect(turn({}, "01MA0000000000000000000000")).toBe("");
    expect(botobTurn(store, session, undefined, undefined)).toBe("");
    nothingDone();
  });

  test("is never made for a worker's session, one with a parent, an ended one, or on a host in another role", () => {
    expect(turn({ environmentSession: "w" }, store.openSession({ host: HOST, hostSessionId: "w", role: "worker" }))).toBe("");
    expect(turn({ environmentSession: "c" }, store.openSession({ host: HOST, hostSessionId: "c", role: "planner", parentId: session }))).toBe("");
    writeSetting(store, { kind: "human" }, "host_roles", { [HOST]: "reviewer" });
    expect(turn()).toBe("");
    writeSetting(store, { kind: "human" }, "host_roles", { [HOST]: "planner" });
    store.endSession(HOST, HOST_SESSION);
    expect(turn()).toBe("");
    nothingDone();
  });

  test("waits for room in the turn and for a checked client, and makes no file until then", () => {
    expect(turn({}, session, undefined, 100)).toBe("");
    nothingDone();
    answers.ready = false;
    expect(turn()).toBe("");
    expect(existsSync(folder())).toBe(false);
    expect(standing()).toEqual({ state: "not_asked" });
    answers.ready = true;
    const text = turn({}, session, undefined, 2_000);
    expect(text).not.toBe("");
    expect(text.length).toBeLessThanOrEqual(2_000);
  });

  test("is not made when another hook made the file meanwhile", () => {
    const text = turn({
      client: {
        ready: () => {
          mkdirSync(folder(), { recursive: true });
          writeFileSync(stateFile(), JSON.stringify({ asked_at: new Date().toISOString(), checks: 0, proven_at: null }));
          return true;
        },
        holds: () => false,
      },
    });
    expect(text).toBe("");
  });
});

describe("the proof", () => {
  beforeEach(() => {
    turn();
    calls = [];
  });

  test("is the client's yes for the session's own address, and no check follows it", () => {
    expect(standing()).toEqual({ state: "asked" });
    answers.holds = true;
    expect(turn()).toBe("");
    expect(calls).toEqual([`holds ${botobAddress(session)} ${HOST_SESSION}`]);
    expect(standing()).toEqual({ state: "proven", proven_at: expect.any(String) });
    turn();
    expect(calls).toHaveLength(1);
  });

  test("is looked for five times at most, and never asked again", () => {
    for (let i = 0; i < BOTOB_CHECKS_MAX + 3; i++) expect(turn()).toBe("");
    expect(calls).toHaveLength(5);
    expect(state()).toMatchObject({ checks: 5, proven_at: null });
    expect(standing()).toEqual({ state: "asked" });
  });

  test("a check that throws counts, and proves nothing", () => {
    expect(turn({ client: { ready: () => true, holds: () => { throw new Error("gone"); } } })).toBe("");
    expect(state()).toMatchObject({ checks: 1, proven_at: null });
  });

  test("an ineligible turn of an asked session checks nothing", () => {
    answers.holds = true;
    turn({ attended: false });
    turn({ otherHostSession: true });
    turn({ environmentSession: "chat-2" });
    expect(calls).toEqual([]);
    expect(standing()).toEqual({ state: "asked" });
  });

  test.each(["", "{", "null", "[]", '{"asked_at":"x","checks":0,"proven_at":null}', '{"asked_at":"2026-01-01T00:00:00.000Z","checks":-1,"proven_at":null}', '{"asked_at":"2026-01-01T00:00:00.000Z","checks":0,"proven_at":true}'])(
    "a file that reads %j is asked and unproven, for good",
    (text) => {
      writeFileSync(stateFile(), text);
      answers.holds = true;
      expect(turn()).toBe("");
      expect(calls).toEqual([]);
      expect(standing()).toEqual({ state: "asked" });
      expect(readFileSync(stateFile(), "utf8")).toBe(text);
    },
  );

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a folder that cannot be written breaks nothing and proves nothing", () => {
    answers.holds = true;
    chmodSync(folder(), 0o555);
    try {
      expect(turn()).toBe("");
      expect(standing()).toEqual({ state: "asked" });
    } finally {
      chmodSync(folder(), 0o755);
    }
  });
});

describe("a proven session while requests go through BoToB", () => {
  beforeEach(() => {
    turn();
    answers.holds = true;
    turn();
    writeFileSync(stateFile(), JSON.stringify({ ...state(), proven_at: "2026-01-01T00:00:00.000Z" }));
    calls = [];
  });
  const deliver = (deliver_requests: boolean) => writeSetting(store, { kind: "human" }, "botob", { enabled: true, deliver_requests });

  test("is checked again at each prompt, past the limit of checks: a yes renews its proof", () => {
    deliver(true);
    for (let i = 0; i < BOTOB_CHECKS_MAX + 2; i++) expect(turn()).toBe("");
    expect(calls).toHaveLength(BOTOB_CHECKS_MAX + 2);
    expect(state().checks).toBe(1);
    expect(Date.parse(state().proven_at)).toBeGreaterThan(Date.parse("2026-01-01T00:00:00.000Z"));
  });

  test("loses its proof on a no and on a check that throws, and is then checked as an unproven one is", () => {
    deliver(true);
    answers.holds = false;
    turn();
    expect(state()).toMatchObject({ checks: 0, proven_at: null });
    answers.holds = true;
    turn();
    expect(standing()!.state).toBe("proven");
    turn({ client: { ready: () => true, holds: () => { throw new Error("gone"); } } });
    expect(state()).toMatchObject({ checks: 0, proven_at: null });
  });

  test("proven at its fifth check and cleared by one failed check, is proven again at its next prompt, with all its checks anew", () => {
    deliver(true);
    writeFileSync(stateFile(), JSON.stringify({ ...state(), checks: BOTOB_CHECKS_MAX }));
    turn();
    expect(state().checks).toBe(BOTOB_CHECKS_MAX);
    answers.holds = false;
    turn();
    expect(standing()).toEqual({ state: "asked" });
    answers.holds = true;
    turn();
    expect(standing()!.state).toBe("proven");
    answers.holds = false;
    turn();
    calls = [];
    for (let i = 0; i < BOTOB_CHECKS_MAX + 2; i++) turn();
    expect(calls).toHaveLength(BOTOB_CHECKS_MAX);
  });

  test("is not checked again with deliver_requests off", () => {
    deliver(false);
    turn();
    expect(calls).toEqual([]);
    expect(state().proven_at).toBe("2026-01-01T00:00:00.000Z");
  });
});

test("the sessions listed are as they were while the setting is off", () => {
  turn();
  writeSetting(store, { kind: "human" }, "botob", { enabled: false });
  const listed = listSessions(store, null, signsOf(project, {}));
  expect(withBotob(store, listed)).toEqual(listed);
});
