// What a main planner's session start says of writing to another planner with BoToB, and who is not told.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type BotobAtStart, handleEvent, type SessionStartTexts, writeSetting } from "../../../../src/engine/index.ts";
import { ATTRIBUTION_HEADING, BOTOB_HEADING } from "../../../../src/engine/hooks/session-start.ts";
import { HUMAN, onboarded, type Shared, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);

const shared = { project: "" } satisfies Shared;
setUpEachTest(shared);

const HOST = "host-a";
const CHAT = "chat-1";
const HOW = "Use BoToB: `~/.local/bin/btb send <name>` with the text on standard input; `tmb session list` shows the names tmb knows, and `~/.local/bin/btb --help` the rest.";
const UNKNOWN = `${BOTOB_HEADING}\n\n${HOW} tmb knows no BoToB name of this chat. If it has not joined, run \`~/.local/bin/btb join <name>\` only once the user asks for it. A chat that joined by hand gets messages, but tmb does not wake it for comments.`;

beforeEach(() => withStore(onboarded));

const start = (texts: Partial<SessionStartTexts> = {}, unattended = false, botob?: () => BotobAtStart | null): string =>
  handleEvent({ type: "session-start", projectDir: shared.project, unattended, host: HOST, hostSessionId: CHAT, ...(botob === undefined ? {} : { botob }), texts: { withRole: false, hostFamily: "Claude", platform: "darwin", ...texts } }).context;

function bind(name: string, scope = realpathSync(shared.project)): void {
  withStore((store) => {
    const sessionId = store.openSession({ host: HOST, hostSessionId: CHAT, role: "planner" });
    expect(store.botobDelivery.saveBinding({ sessionId, hostSessionId: CHAT, name, bindingRef: "private-reference", scope, verifiedAt: "2026-01-02T03:04:05.000Z" })).toBe(true);
  });
}

test("a planner with no binding in the record is told how to write, that tmb knows no name of it, to join only once the user asks, and that one joined by hand gets messages and no wakes", () => {
  const told = start();
  expect(told).toContain(`\n\n${UNKNOWN}\n\n`);
  expect(told.indexOf(ATTRIBUTION_HEADING)).toBeLessThan(told.indexOf(BOTOB_HEADING));
  expect(UNKNOWN.length).toBeLessThanOrEqual(450);
});

test("a planner with a verified binding of this project is told its name, and not how to join", () => {
  bind("desk-a");
  const told = start();
  expect(told).toContain(`${BOTOB_HEADING}\n\n${HOW} This chat's BoToB name is desk-a.\n\n`);
  expect(told).not.toContain("btb join");
  expect(told).not.toContain("private-reference");
});

test("each command names the shared program by its path, so an agent's PATH does not decide which one runs", () => {
  const commands = (told: string) => told.match(/`[^`]*\bbtb [^`]*`/g);
  expect(commands(start())).toEqual(["`~/.local/bin/btb send <name>`", "`~/.local/bin/btb --help`", "`~/.local/bin/btb join <name>`"]);
  bind("desk-a");
  expect(commands(start())).toEqual(["`~/.local/bin/btb send <name>`", "`~/.local/bin/btb --help`"]);
});

test("a binding of another folder gives no name", () => {
  bind("desk-a", "/another/project");
  expect(start()).toContain(UNKNOWN);
});

test("an unattended start and another system have no such section", () => {
  expect(start({}, true)).not.toContain("btb");
  for (const platform of ["linux", "win32"] as const) expect(start({ platform })).not.toContain("btb");
});

test("the dropped switches and an empty wake_from take nothing away", () => {
  const file = path.join(shared.project, ".tmb", "config.toml");
  writeFileSync(file, `${readFileSync(file, "utf8")}\n[botob]\nenabled = false\ndeliver_requests = false\n`);
  expect(start()).toContain(UNKNOWN);
  withStore((store) => writeSetting(store, HUMAN, "wake_from", []));
  expect(start()).toContain(UNKNOWN);
});

describe("what the program found of BoToB on this device", () => {
  const PROBLEM = "Tell the user: The reason. To repair it, run `tmb-dev botob install` in a terminal.";

  test("a program nobody can use is named at each start, in place of how to write", () => {
    for (let n = 0; n < 2; n += 1) {
      const told = start({}, false, () => ({ state: "unusable", problem: PROBLEM }));
      expect(told).toContain(`${BOTOB_HEADING}\n\n${PROBLEM}\n\n`);
      expect(told).not.toContain("btb send");
    }
  });

  test("a failure that leaves the program usable stands before how to write, and is marked as told once it was sent", () => {
    let marked = 0;
    const told = start({}, false, () => ({ state: "usable", problem: PROBLEM, markTold: () => void marked++ }));
    expect(told).toContain(`${BOTOB_HEADING}\n\n${PROBLEM}\n\n${UNKNOWN.slice(BOTOB_HEADING.length + 2)}`);
    expect(marked).toBe(1);
    expect(start({}, false, () => null)).toContain(UNKNOWN);
  });

  test("a start with no room for the line does not mark it as told", () => {
    let marked = 0;
    const told = start({ budget: 300 }, false, () => ({ state: "usable", problem: PROBLEM, markTold: () => void marked++ }));
    expect(told).not.toContain(PROBLEM);
    expect(marked).toBe(0);
  });

  test.each(["linux", "win32"] as const)("on %s one sentence says it is not available yet, and names no command", (platform) => {
    const told = start({ platform }, false, () => ({ state: "unavailable" }));
    expect(told).toContain(`${BOTOB_HEADING}\n\nMessaging another planner through BoToB is not available on this system yet.\n\n`);
    expect(told).not.toContain("btb");
  });

  test("nothing it does can fail the start", () => {
    expect(start({}, false, () => { throw new Error("no folder"); })).toContain(UNKNOWN);
    expect(start({}, false, () => ({ state: "usable", problem: PROBLEM, markTold: () => { throw new Error("read-only"); } }))).toContain(PROBLEM);
  });

  test("an unattended start does not say it", () => {
    expect(start({}, true, () => ({ state: "unusable", problem: PROBLEM }))).not.toContain(PROBLEM);
  });

  test("nor does the session of another role", () => {
    withStore((store) => void store.openSession({ host: HOST, hostSessionId: CHAT, role: "worker" }));
    expect(start({}, false, () => ({ state: "unusable", problem: PROBLEM }))).not.toContain(PROBLEM);
  });
});

test.each(["worker", "reviewer"] as const)("a %s's session has no such section", (role) => {
  withStore((store) => void store.openSession({ host: HOST, hostSessionId: CHAT, role }));
  expect(start()).not.toContain("btb");
});

test("a host set up as the reviewer, and a start with no session id, have no such section", () => {
  expect(handleEvent({ type: "session-start", projectDir: shared.project, unattended: false, host: HOST, texts: { withRole: false, platform: "darwin" } }).context).not.toContain("btb");
  withStore((store) => writeSetting(store, HUMAN, "host_roles", { [HOST]: "reviewer" }));
  expect(start()).not.toContain("btb");
});

test("a budget that not even the shortest lists fit leaves it whole or out, after the attribution lines", () => {
  withStore((store) => {
    for (let n = 0; n < 40; n += 1) store.createIssue({ kind: "agent", role: "planner", host: HOST }, { title: `an issue with a long title number ${n}` });
  });
  const kept = [500, 600, 700, 800, 900, 1000, 1100].map((budget) => {
    const told = start({ budget, leftovers: () => [`${"Something left to settle. ".repeat(40)}`, "Something left."] });
    expect(told.length).toBeLessThanOrEqual(budget);
    expect(told).toContain("cut to fit");
    if (told.includes("btb")) expect(told).toContain(UNKNOWN);
    return told.includes(UNKNOWN);
  });
  expect(kept).toEqual(kept.toSorted());
  expect([kept[0], kept.at(-1)]).toEqual([false, true]);
});
