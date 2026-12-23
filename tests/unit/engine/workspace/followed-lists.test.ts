// A list that follows the remote is read from what was last kept of it, and config.toml is not
// written; a list written there wins, and a name newly on the remote is told once. No sync: each
// test keeps the lists by hand, as a read of the remote would.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, handleEvent, keepRemoteLists, readSettings, REMOTE_LISTS_ROW, type RemoteLists, type Settings, type Store } from "../../../../src/engine/index.ts";
import { capAnswer, TOOL_ANSWER_CAP } from "../../../../src/engine/tools/answer-cap.ts";
import { issueCreate } from "../../../../src/engine/tools/handlers/index.ts";
import { settingsGet, settingsSet } from "../../../../src/engine/tools/handlers/settings.ts";
import { labelsInForce, listsInForce, markNamesTold, settingLines, settingsFromRemoteLists, unreadLists } from "../../../../src/engine/workspace/index.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };

let record: TestRecord;
let dir: string;
let store: Store;
let set: TestRecord["set"];

beforeEach(() => {
  record = openRecord();
  ({ dir, store, set } = record);
  execFileSync("git", ["init", "-q", dir]);
  execFileSync("git", ["-C", dir, "remote", "add", "origin", `https://${REMOTE}.git`]);
});

afterEach(() => record.close());

const lists = (labels: string[], types: string[] = ["Bug"], openMilestone = true): RemoteLists => ({
  labels: labels.map((name) => ({ name, description: `${name}.` })),
  types: types.map((name) => ({ name, description: `${name}.` })),
  fields: [],
  openMilestone,
});
const BEFORE = lists(["area/web", "needs design", "needs-triage"]);
const keep = (read: RemoteLists) => keepRemoteLists(store, REMOTE, read, new Date());
const config = () => join(dir, ".tmb", "config.toml");
const inForce = (repo: string | null = null) => listsInForce(store, readSettings(store), repo);
const start = (budget?: number) => handleEvent({ type: "session-start", projectDir: dir, unattended: false, texts: { withRole: false, budget } }).context;

describe("a list that follows the remote", () => {
  test("is what was last kept, and config.toml keeps its bytes, the Human's comment included", () => {
    set("labels", "remote");
    set("types", "remote");
    writeFileSync(config(), `# mine\n${readFileSync(config(), "utf8")}`);
    const before = readFileSync(config(), "utf8");
    const next = lists(["area/web", "needs ux", "needs-triage", "area/api"], ["Bug", "Epic"]);
    keep(BEFORE);
    keep(next);
    expect(inForce().labels).toEqual({ list: settingsFromRemoteLists(next).labels, default: false, problem: null, remote: "read" });
    expect(inForce().labels.list.mapping).toEqual({ "needs-triage": "status/triage" });
    expect(Object.keys(inForce().types!)).toEqual(["Bug", "Epic"]);
    start();
    expect(readFileSync(config(), "utf8")).toBe(before);
    set("sync", { issues: { state: "all" } });
    expect(readFileSync(config(), "utf8")).toContain('labels = "remote"');
    expect(readSettings(store)).toMatchObject({ labels: "remote", types: "remote" } satisfies Partial<Settings>);
  });

  test("is tmb's default, with no types, until a read", () => {
    set("labels", "remote");
    set("types", "remote");
    expect(inForce()).toMatchObject({ labels: { default: true, remote: "unread" }, types: null, unread: ["labels", "types"] });
  });

  test("is the same for each of the repos that share the remote", () => {
    for (const name of ["api", "web"]) {
      execFileSync("git", ["init", "-q", "-b", "main", join(dir, name)]);
      execFileSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${REMOTE}.git`]);
    }
    set("repos", { api: { base_branch: "main", labels: "remote" }, web: { base_branch: "main", labels: "remote" } });
    keep(lists(["brand new"]));
    for (const repo of ["api", "web"]) expect(inForce(repo).labels.list.other).toEqual({ "brand new": "brand new." });
  });

  test("an open milestone is required of an issue once the kept lists hold one, and the session start asks no list question", () => {
    set("labels", { groups: {} });
    set("required", { milestone: true });
    const lacks = () => issueCreate(store, { kind: "human" }, { title: "New" }).lacks ?? [];
    keep(lists(["area/web"], ["Bug"], false));
    expect(lacks()).toEqual([]);
    expect(start()).not.toContain("Which issue lists");
    keep(BEFORE);
    expect(lacks()).toEqual(["milestone"]);
  });
});

describe("a workspace whose default follows the remote, in a folder with none", () => {
  const names = Array.from({ length: 11 }, (_, index) => `repo${index + 10}`);

  function workspace(): void {
    for (const name of names) {
      execFileSync("git", ["init", "-q", "-b", "main", join(dir, name)]);
      execFileSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${REMOTE}.git`]);
    }
    execFileSync("git", ["-C", dir, "remote", "remove", "origin"]);
    set("repos", Object.fromEntries(names.map((name) => [name, { base_branch: "main" }])));
    set("labels", "remote");
    keep(lists(Array.from({ length: 50 }, (_, index) => `area/label number ${index}`)));
  }

  test("says each repo follows its own remote, and names each distinct list once", () => {
    workspace();
    const view = settingsGet(store, PLANNER, {}, { projectDir: dir });
    expect(view.labels).toMatchObject({ remote: "each", default: true });
    expect(view.unread_lists).toBeUndefined();
    expect(view.repo_lists!.filter((one) => one.labels !== undefined)).toEqual([expect.objectContaining({ repos: names })]);
    expect(capAnswer(JSON.stringify(view)).length).toBeLessThan(TOOL_ANSWER_CAP);
  });

  test("has settings_set answer whole JSON with what changed and no other list", () => {
    workspace();
    const answer = JSON.parse(capAnswer(JSON.stringify(settingsSet(store, PLANNER, { pr_merger: "planner" }, { projectDir: dir }))));
    expect(answer.changed).toEqual(["pr_merger"]);
    expect(answer).not.toHaveProperty("labels");
    expect(answer).not.toHaveProperty("repo_lists");
    expect(answer).not.toHaveProperty("answer_cut");
    const written = settingsSet(store, PLANNER, { types: { Bug: "Broken." } }, { projectDir: dir });
    expect(written.settings.types).toEqual({ Bug: "Broken." });
    expect(settingsSet(store, PLANNER, { pr_merger: "human" }, { projectDir: dir }).settings).not.toHaveProperty("types");
  });
});

describe("a list written in config.toml", () => {
  const own = { groups: {}, other: { mine: "Mine." } };

  test("wins and stays, and what a read newly brings is named once", () => {
    set("labels", own);
    keep(BEFORE);
    keep(lists(["area/web", "needs design", "needs-triage", "mine", "shiny"]));
    expect(readSettings(store).labels).toEqual(own);
    expect(labelsInForce(store, readSettings(store)).list).toEqual(own);
    expect(start()).toContain('New on the remote of this project: labels "shiny". The list in the config file is left as it is.');
    expect(start()).not.toContain("New on the remote");
    keep(lists(["area/web", "needs design", "needs-triage", "mine", "shiny"]));
    expect(start()).not.toContain("New on the remote");
  });

  test("is told the names the session start's budget cut at the next start, as those past a line's limit", () => {
    set("labels", own);
    keep(BEFORE);
    keep(lists(Array.from({ length: 25 }, (_, index) => `fresh ${index + 10}`)));
    expect(start(260)).not.toContain("fresh 29");
    const first = start();
    expect(first).toContain('"fresh 10"');
    expect(first).toContain("and 5 more");
    const second = start();
    expect(second).toContain('"fresh 30"');
    expect(second).not.toContain('"fresh 10"');
    expect(start()).not.toContain("New on the remote");
  });
});

test("telling the planner of a new name keeps the wait the remote asked for on the kept lists' row", () => {
  keep(BEFORE);
  const row = () => store.mirror.syncRows(REMOTE).find((each) => each.list === REMOTE_LISTS_ROW)!;
  store.mirror.putSyncRow({ ...row(), waitUntil: "2026-12-22T00:01:00.000Z" });
  markNamesTold(store, REMOTE, null, { labels: ["x"] });
  expect(row().waitUntil).toBe("2026-12-22T00:01:00.000Z");
});

test("settings_get, tmb config and doctor say a followed list was not read", () => {
  set("labels", "remote");
  set("types", "remote");
  expect(settingsGet(store, PLANNER, {}, { projectDir: dir }).unread_lists).toContain("this repo (labels, types)");
  const text = settingLines(readSettings(store), (repo) => listsInForce(store, readSettings(store), repo)).join("\n");
  expect(text).toContain("labels: follows the remote, not read yet, so tmb's default: ");
  expect(text).toContain("issue types: follows the remote, not read yet");
  expect(unreadLists(store, readSettings(store))).toEqual([{ repo: null, unread: ["labels", "types"] }]);
});
