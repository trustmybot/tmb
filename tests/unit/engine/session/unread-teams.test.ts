// The planner's session start says once while it lasts that the sync cannot read the teams the account is in (trustmybot/tmb#1042).
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { handleEvent, keepTeams, teamsReadFailed } from "../../../../src/engine/index.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const REMOTE = "github.com/octo/shop";
let record: TestRecord;
beforeEach(() => {
  record = openRecord();
  execFileSync("git", ["init", "-q", record.dir]);
  execFileSync("git", ["-C", record.dir, "remote", "add", "origin", `https://${REMOTE}.git`]);
  record.set("account", "zax");
  record.set("sync", { preset: "participating" });
});
afterEach(() => record.close());

const refused = (why = "Your token has not been granted\nthe required scopes.", waitUntil: string | null = null): void => teamsReadFailed(record.store, REMOTE, ["zax"], new Date(), { why, waitUntil });
const read = (): void => keepTeams(record.store, REMOTE, new Map([["zax", ["core"]]]), new Date());
const start = (budget?: number): string => handleEvent({ type: "session-start", projectDir: record.dir, unattended: false, texts: { withRole: false, budget } }).context;
const LINE = "The account's teams: ";

test("says it once while it lasts, and again once a good read was followed by another refusal", () => {
  expect(start()).not.toContain(LINE);
  refused();
  expect(start()).toContain(
    "The account's teams: the sync could not read the teams the account is in for github.com/octo/shop, and goes on with none, as none was read before: \"Your token has not been granted the required scopes.\". For the Human to run: `gh auth refresh -s read:org`, if gh's sign-in lacks the scope read:org.",
  );
  expect(start()).not.toContain(LINE);
  refused("another reason");
  expect(start()).not.toContain(LINE);
  read();
  expect(start()).not.toContain(LINE);
  refused();
  expect(start()).toContain("goes on with those last read");
});

test("a line its budget cut comes at the next start", () => {
  refused();
  expect(start(200)).not.toContain("read:org");
  expect(start()).toContain(LINE);
});

test("a wait the remote asked for, and a filter that counts no team, are not told", () => {
  refused("the remote asked for a wait until later", "2030-01-01T00:00:00.000Z");
  expect(start()).not.toContain(LINE);
  refused();
  record.set("sync", { preset: "all-activity" });
  expect(start()).not.toContain(LINE);
});
