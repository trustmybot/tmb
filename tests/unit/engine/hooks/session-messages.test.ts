// What a planner's session is told of the messages between sessions at its start and at each turn, beside the outside changes and
// in the same text budget (trustmybot/tmb#1146), and the name a hook's input gives the session.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, projectDbPath } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { MESSAGES_HEADING, messageActs, NOT_THE_USER, OPEN_WORK_HEADING, OUTSIDE_CHANGES_HEADING, PENDING_NEWS_HEADING, sendUserNotice } from "../../../../src/engine/session/index.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "host-b";
let project: string;
let store: Store;
let sender: string;

const start = (hostSessionId: string, budget?: number, sessionTitle?: string): string =>
  handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, hostSessionId, folder: project, sessionTitle, texts: { withRole: false, budget } }).context;
const turn = (hostSessionId: string, extra: { budget?: number; sessionTitle?: string } = {}): string =>
  handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId, folder: project, prompt: "go on", ...extra }).context;
const acts = () => messageActs(store, { kind: "agent", role: "planner", host: HOST, session: sender }, {});

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-message-hooks-")));
  gitRepo(project, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  start("sender", undefined, "Release desk");
  sender = store.sessionOf(HOST, "sender")!.id;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("a turn tells an open session of a notice once, before the outside changes; the sender hears nothing", () => {
  start("other");
  acts().notice("I hold the release branch");
  store.createIssue({ kind: "human" }, { title: "Export", labels: [] });
  const text = turn("other");
  expect(text).toContain('from release-desk: "I hold the release branch"');
  expect(text).toContain(NOT_THE_USER);
  expect(text.indexOf(MESSAGES_HEADING)).toBeLessThan(text.indexOf(OUTSIDE_CHANGES_HEADING));
  expect(turn("other")).not.toContain(MESSAGES_HEADING);
  expect(turn("sender")).not.toContain(MESSAGES_HEADING);
});

test("the user's notice is told at an open session's next turn and at the start of one opened later, once each", () => {
  start("other");
  sendUserNotice(store, { kind: "human" }, {}, "Stop starting tasks");
  for (const text of [turn("other"), turn("sender"), start("later")]) expect(text).toContain('from the user: "Stop starting tasks"');
  for (const each of ["other", "sender", "later"]) expect(turn(each)).not.toContain(MESSAGES_HEADING);
});

test("a session opened while a notice holds is told at its start, and one whose start had no room at its next turn", () => {
  acts().notice("I hold the release branch");
  expect(start("later")).toContain(MESSAGES_HEADING);
  expect(turn("later")).not.toContain(MESSAGES_HEADING);
  expect(start("cramped", 200)).not.toContain(MESSAGES_HEADING);
  expect(turn("cramped")).toContain(MESSAGES_HEADING);
});

test("a start too short for every list names the stalled runs, then messages, pending news and outside changes, before the open work", () => {
  start("other");
  store.appendRun({ kind: "agent", role: "planner", host: HOST, session: sender }, { role: "worker", startedAt: new Date(Date.now() - 200 * 60_000).toISOString() });
  acts().notice("I hold the release branch");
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
  const places = ["May have stalled:", MESSAGES_HEADING, PENDING_NEWS_HEADING, OUTSIDE_CHANGES_HEADING, OPEN_WORK_HEADING].map((piece) => text.indexOf(piece));
  expect(places).not.toContain(-1);
  expect(places).toEqual(places.toSorted((one, other) => one - other));
  for (const heading of [MESSAGES_HEADING, PENDING_NEWS_HEADING, OUTSIDE_CHANGES_HEADING]) expect(turn("other")).not.toContain(heading);
});

test("the name a hook's input gives the session is kept, and a later one replaces it without changing the address", () => {
  acts().list();
  expect(store.getSession(sender)).toMatchObject({ name: "release-desk", hostName: "Release desk" });
  turn("sender", { sessionTitle: "Billing" });
  expect(store.getSession(sender)).toMatchObject({ name: "release-desk", hostName: "Billing" });
});
