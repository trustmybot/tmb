// What a main planner's session start says of writing to another planner with BoToB, and who is not told.
import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { realpathSync } from "node:fs";
import { handleEvent, type SessionStartTexts, writeSetting } from "../../../../src/engine/index.ts";
import { ATTRIBUTION_HEADING, BOTOB_HEADING } from "../../../../src/engine/hooks/session-start.ts";
import { HUMAN, onboarded, type Shared, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);

const shared = { project: "" } satisfies Shared;
setUpEachTest(shared);

const HOST = "host-a";
const CHAT = "chat-1";
const HOW = "Use BoToB: `btb send <name>` with the text on standard input; `tmb session list` shows the names tmb knows, and `btb --help` the rest.";
const UNKNOWN = `${BOTOB_HEADING}\n\n${HOW} tmb knows no BoToB name of this chat. If it has not joined, run \`btb join <name>\` only once the user asks for it. A chat that joined by hand gets messages, but tmb does not wake it for comments.`;

beforeEach(() => withStore(onboarded));

const start = (texts: Partial<SessionStartTexts> = {}, unattended = false): string =>
  handleEvent({ type: "session-start", projectDir: shared.project, unattended, host: HOST, hostSessionId: CHAT, texts: { withRole: false, hostFamily: "Claude", platform: "darwin", ...texts } }).context;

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

test("a binding of another folder gives no name", () => {
  bind("desk-a", "/another/project");
  expect(start()).toContain(UNKNOWN);
});

test("an unattended start and another system have no such section", () => {
  expect(start({}, true)).not.toContain("btb");
  for (const platform of ["linux", "win32"] as const) expect(start({ platform })).not.toContain("btb");
});

test("with BoToB off there is no such section, and delivery off changes nothing", () => {
  withStore((store) => writeSetting(store, HUMAN, "botob", { enabled: false, deliver_requests: true }));
  expect(start()).not.toContain("btb");
  withStore((store) => writeSetting(store, HUMAN, "botob", { deliver_requests: false }));
  expect(start()).toContain(UNKNOWN);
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
