// `tmb update` says which sessions stay on an old build: one line for a session alone, one
// counted line for several that wait in the same project, on the same build, for the same reason.
import { expect, setDefaultTimeout, test } from "bun:test";
import { waitingLines } from "../../../src/cli/commands/update.ts";

setDefaultTimeout(30_000);

const lease = (pid: number, project: string, title: string | null = null) => ({ pid, project, startedAt: "2026-01-02T03:04:05.000Z", build: "1.0.0-dev.1", title });
const NEXT_CALL = "it moves at its next tool call";
const NO_VERSION = "the installed build did not say its version";

test("a session alone is named by its title and start time", () => {
  const lines = waitingLines([{ lease: lease(1, "/p", "Bro"), reason: NEXT_CALL }]);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toStartWith('The session in /p ("Bro", started ');
  expect(lines[0]).toEndWith("stays on 1.0.0-dev.1: it moves at its next tool call.");
});

test("several sessions that wait alike in one project are one counted line", () => {
  const waiting = [1, 2, 3].map((pid) => ({ lease: lease(pid, "/p"), reason: NEXT_CALL }));
  expect(waitingLines(waiting)).toEqual(["3 sessions in /p stay on 1.0.0-dev.1: they move at their next tool call."]);
});

test("another project or another reason is its own line", () => {
  const lines = waitingLines([
    { lease: lease(1, "/p"), reason: NO_VERSION },
    { lease: lease(2, "/p"), reason: NO_VERSION },
    { lease: lease(3, "/q"), reason: NEXT_CALL },
  ]);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toBe("2 sessions in /p stay on 1.0.0-dev.1: the installed build did not say its version.");
  expect(lines[1]).toStartWith("The session in /q (started ");
});

test("a session whose front alone stays is named by both versions, alone and counted", () => {
  const reason = "it could not move (this system cannot replace a running process); the session keeps working, and gets the rest of the new build when the host is next restarted";
  const alone = waitingLines([{ lease: lease(1, "/p"), front: "0.9.0", reason }]);
  expect(alone[0]).toEndWith(`runs 1.0.0-dev.1, but its front stays on 0.9.0: ${reason}.`);
  const waiting = [1, 2].map((pid) => ({ lease: lease(pid, "/p"), front: "0.9.0", reason: "it moves once no call is running" }));
  expect(waitingLines(waiting)).toEqual(["2 sessions in /p run 1.0.0-dev.1, but their fronts stay on 0.9.0: they move once no call is running."]);
  const stuck = [1, 2].map((pid) => ({ lease: lease(pid, "/p"), front: "0.9.0", reason }));
  expect(waitingLines(stuck)).toEqual(["2 sessions in /p run 1.0.0-dev.1, but their fronts stay on 0.9.0: they could not move (this system cannot replace a running process); the sessions keep working, and get the rest of the new build when the host is next restarted."]);
});

test("no line names a task as what holds a session", () => {
  const waiting = [1, 2].map((pid) => ({ lease: lease(pid, "/p"), reason: NEXT_CALL }));
  expect(waitingLines(waiting)).toEqual(["2 sessions in /p stay on 1.0.0-dev.1: they move at their next tool call."]);
  expect(waitingLines(waiting).join("\n")).not.toMatch(/task is open|live run/);
});
