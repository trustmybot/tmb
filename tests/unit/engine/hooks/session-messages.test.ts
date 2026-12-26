// What a planner's session is told of the messages between sessions at its start and at each turn, beside the outside changes and
// in the same text budget (trustmybot/tmb#1146), and the name a hook's input gives the session.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { MESSAGES_HEADING, messageActs, NOT_THE_USER, OUTSIDE_CHANGES_HEADING } from "../../../../src/engine/session/index.ts";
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

test("a session opened while a notice holds is told at its start, and one whose start had no room at its next turn", () => {
  acts().notice("I hold the release branch");
  expect(start("later")).toContain(MESSAGES_HEADING);
  expect(turn("later")).not.toContain(MESSAGES_HEADING);
  expect(start("cramped", 200)).not.toContain(MESSAGES_HEADING);
  expect(turn("cramped")).toContain(MESSAGES_HEADING);
});

test("the name a hook's input gives the session is kept, and a later one replaces it without changing the address", () => {
  acts().list();
  expect(store.getSession(sender)).toMatchObject({ name: "release-desk", hostName: "Release desk" });
  turn("sender", { sessionTitle: "Billing" });
  expect(store.getSession(sender)).toMatchObject({ name: "release-desk", hostName: "Billing" });
});
