// What a planner's session is told of the claims of outside changes at its start and at each turn, beside the outside changes and
// in the same text budget, and the name a hook's input gives the session.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, projectDbPath } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { changeClaims, CLAIMS_HEADING, listSessions, OPEN_WORK_HEADING, OUTSIDE_CHANGES_HEADING, PENDING_NEWS_HEADING, routeOutsideChanges } from "../../../../src/engine/session/index.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "host-b";
let project: string;
let store: Store;
let holder: string;

const start = (hostSessionId: string, budget?: number, sessionTitle?: string): string =>
  handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, hostSessionId, folder: project, sessionTitle, texts: { withRole: false, budget } }).context;
const turn = (hostSessionId: string, extra: { budget?: number; sessionTitle?: string } = {}): string =>
  handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId, folder: project, prompt: "go on", ...extra }).context;
/** A change on an issue of its own that these sessions were told of, claimed by the holder. */
function claimedChange(...toldTo: string[]): string {
  const issueId = store.createIssue({ kind: "human" }, { title: "Export", labels: [] });
  const change = store.history(issueId)[0]!.id;
  routeOutsideChanges(store, holder);
  for (const name of toldTo) turn(name);
  changeClaims(store, { kind: "agent", role: "planner", host: HOST, session: holder }, {}).claim(change);
  return change;
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-claim-hooks-")));
  gitRepo(project, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  start("holder", undefined, "Release desk");
  holder = store.sessionOf(HOST, "holder")!.id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("a turn tells an open session of a claim once, before the outside changes; the holder hears nothing", () => {
  start("other");
  const change = claimedChange("other");
  store.createIssue({ kind: "human" }, { title: "Import", labels: [] });
  const text = turn("other");
  expect(text).toContain(`session release-desk claimed the change ${change}`);
  expect(text.indexOf(CLAIMS_HEADING)).toBeLessThan(text.indexOf(OUTSIDE_CHANGES_HEADING));
  expect(turn("other")).not.toContain(CLAIMS_HEADING);
  expect(turn("holder")).not.toContain(CLAIMS_HEADING);
});

test("a claim made between two starts of a session is told at the second, or at its next turn when that start had no room", () => {
  for (const name of ["roomy", "cramped"]) start(name);
  claimedChange("roomy", "cramped");
  expect(start("roomy")).toContain(CLAIMS_HEADING);
  expect(turn("roomy")).not.toContain(CLAIMS_HEADING);
  expect(start("cramped", 200)).not.toContain(CLAIMS_HEADING);
  expect(turn("cramped")).toContain(CLAIMS_HEADING);
});

test("a start too short for every list names the stalled runs, then claims, pending news and outside changes, before the open work", () => {
  start("other");
  store.appendRun({ kind: "agent", role: "planner", host: HOST, session: holder }, { role: "worker", startedAt: new Date(Date.now() - 200 * 60_000).toISOString() });
  claimedChange("other");
  const issue = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "Export", state: "open", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
  store.pendingChanges.keep({ kind: "human" }, { issueId: issue, field: "title", value: "Mine", base: "Old", baseUpdatedAt: null, askedAt: new Date().toISOString(), state: "waiting", why: null, theirs: null });
  store.createIssue({ kind: "human" }, { title: "Import", labels: [] });
  // The first budget under the shortest version; each longer start marked the news told, so it is made untold again.
  let text = start("other");
  let budget = text.length;
  while (!text.includes("…cut to fit")) {
    const db = new Database(projectDbPath(project));
    db.run("UPDATE deliveries SET told_at = NULL");
    db.close();
    text = start("other", (budget -= 50));
  }
  expect(text.length).toBeLessThanOrEqual(budget);
  const places = ["May have stalled:", CLAIMS_HEADING, PENDING_NEWS_HEADING, OUTSIDE_CHANGES_HEADING, OPEN_WORK_HEADING].map((piece) => text.indexOf(piece));
  expect(places).not.toContain(-1);
  expect(places).toEqual(places.toSorted((one, other) => one - other));
  for (const heading of [CLAIMS_HEADING, PENDING_NEWS_HEADING, OUTSIDE_CHANGES_HEADING]) expect(turn("other")).not.toContain(heading);
});

test("the name a hook's input gives the session is kept, and a later one replaces it without changing the address", () => {
  listSessions(store, holder, {});
  expect(store.getSession(holder)).toMatchObject({ name: "release-desk", hostName: "Release desk" });
  turn("holder", { sessionTitle: "Billing" });
  expect(store.getSession(holder)).toMatchObject({ name: "release-desk", hostName: "Billing" });
});
