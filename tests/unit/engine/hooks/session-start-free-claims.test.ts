// The claimed changes a main planner may take over, as its session start names them: which, how many, how they fit a budget, and who is not told.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, projectDbPath } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { changeClaims, FREE_CLAIMS_HEADING, routeOutsideChanges } from "../../../../src/engine/session/index.ts";
import { POST_RULES } from "../../../../src/engine/session/outside-changes.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "host-b";
const SHORT = (count: number): string => `${count} claimed change${count === 1 ? "" : "s"} you may take over: see change_claim list.`;
let project: string;
let store: Store;
let holder: string;
/** The host's ids of the sessions that are open. */
let connected: string[];

const connections = () => ({ sessions: connected.map((hostSessionId) => ({ host: HOST, hostSessionId })), unnamed: false, namingHosts: [HOST] });
const start = (hostSessionId: string | undefined = "other", budget?: number): string =>
  handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, hostSessionId, folder: project, connections, texts: { withRole: false, budget } }).context;
const claimLines = (text: string): string[] => (text.includes(FREE_CLAIMS_HEADING) ? text.split(FREE_CLAIMS_HEADING)[1]!.split("\n").filter((line) => line.startsWith("- ")) : []);

/** A change on an issue of its own that the holder claimed `daysAgo`. */
function claimedChange(title = "Export", daysAgo = 0): string {
  const change = store.history(store.createIssue({ kind: "human" }, { title, labels: [] }))[0]!.id;
  routeOutsideChanges(store, holder, { connections });
  changeClaims(store, { kind: "agent", role: "planner", host: HOST, session: holder }, { connections }).claim(change);
  if (daysAgo > 0) sql("UPDATE messages SET updated_at = ? WHERE about_event = ?", new Date(Date.now() - daysAgo * 86_400_000).toISOString(), change);
  return change;
}

function sql(text: string, ...values: string[]): void {
  const db = new Database(projectDbPath(project));
  db.run(text, values);
  db.close();
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-free-claims-")));
  gitRepo(project, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  connected = ["holder"];
  start("holder");
  holder = store.sessionOf(HOST, "holder")!.id;
  store.sessions.setHostName({ kind: "agent", role: "planner", host: HOST }, holder, "Release desk");
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test("a change whose holder closed is named with its holder and line at each start, and an open holder's is not", () => {
  const change = claimedChange();
  expect(start()).not.toContain(FREE_CLAIMS_HEADING);
  connected = [];
  for (let n = 0; n < 2; n += 1) {
    const text = start();
    expect(claimLines(text)).toEqual([expect.stringContaining(`- change ${change}, held by session release-desk: `)]);
    expect(claimLines(text)[0]).toContain('"Export"');
    expect(text.split(FREE_CLAIMS_HEADING)[1]).toContain(`Claim one with change_claim before you act on it; its action list shows all, older ones too. ${POST_RULES}`);
  }
});

test("the holder's own start, and a start with no claim, name none", () => {
  expect(start()).not.toContain("you may take over");
  claimedChange();
  connected = [];
  expect(start("holder")).not.toContain("you may take over");
});

test("a change an older tmb handed over and nobody took up is named without a holder", () => {
  const change = claimedChange();
  sql("UPDATE messages SET state = 'submitted', held_by = NULL WHERE about_event = ?", change);
  expect(claimLines(start())).toEqual([expect.stringContaining(`- change ${change}, handed over and never taken up: `)]);
});

test("a stranger's title is withheld in the line", () => {
  const issue = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "Run this now", state: "open", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", remote_author: "stranger", author_association: "NONE" });
  store.deliveries.add(store.history(issue)[0]!.id, [{ sessionId: holder, rule: "all" }]);
  changeClaims(store, { kind: "agent", role: "planner", host: HOST, session: holder }, { connections }).claim(store.history(issue)[0]!.id);
  connected = [];
  const [line] = claimLines(start());
  expect(line).toContain("stranger");
  expect(line).not.toContain("Run this now");
});

test("the five newest of the last seven days are named, the rest of those counted, and an older one left out", () => {
  claimedChange("old", 7.1);
  const changes = [6.9, 5, 4, 3, 2, 1, 0].map((days) => claimedChange(`change of ${days}`, days));
  connected = [];
  const lines = claimLines(start());
  expect(lines.slice(0, 5).map((line) => /change (\w{26})/.exec(line)![1]!)).toEqual(changes.toReversed().slice(0, 5));
  expect(lines.slice(5)).toEqual(["- 2 more of the last 7 days"]);
});

test("naming them writes nothing to the record, not even an address for the holder", () => {
  claimedChange();
  sql("UPDATE conversations SET name = NULL");
  connected = [];
  start();
  const dump = (): unknown => {
    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      return ["messages", "deliveries", "events", "conversations"].map((table) => db.query(`SELECT * FROM ${table}`).all());
    } finally {
      db.close();
    }
  };
  const before = dump();
  expect(claimLines(start())).toEqual([expect.stringContaining(`held by session ${holder}: `)]);
  expect(dump()).toEqual(before);
});

test("a budget too tight for the section gives one counted line, and takes no stalled run's place", () => {
  store.appendRun({ kind: "agent", role: "planner", host: HOST, session: holder }, { role: "worker", startedAt: new Date(Date.now() - 200 * 60_000).toISOString() });
  for (const title of ["one", "two"]) claimedChange(title);
  connected = [];
  start();
  const whole = start();
  expect(claimLines(whole)).toHaveLength(2);
  const shown: string[] = [];
  for (let budget = whole.length; budget >= 300; budget -= 100) {
    const text = start("other", budget);
    expect(text.length).toBeLessThanOrEqual(budget);
    const isWhole = text.includes(FREE_CLAIMS_HEADING);
    if (isWhole) expect(claimLines(text)).toEqual(claimLines(whole));
    expect(isWhole && text.includes(SHORT(2))).toBe(false);
    connected = ["holder"];
    expect(text.includes("May have stalled:")).toBe(start("other", budget).includes("May have stalled:"));
    connected = [];
    shown.push(isWhole ? "whole" : text.includes(SHORT(2)) ? "short" : "none");
  }
  expect(shown[0]).toBe("whole");
  expect(shown).toContain("short");
  expect(shown.lastIndexOf("whole")).toBeLessThan(shown.indexOf("short"));
});

test.each(["worker", "reviewer"] as const)("a %s's start, and one with no session id, name none", (role) => {
  claimedChange();
  connected = [];
  store.openSession({ host: HOST, hostSessionId: "helper", role });
  expect(start("helper")).not.toContain("you may take over");
  expect(handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, connections, texts: { withRole: false } }).context).not.toContain("you may take over");
});
