// The lists a remote holds are read after a whole poll, at most once an hour, and kept; a list that
// follows the remote is read from there, and config.toml is never written. Recorded answers, no network.
import { issueCreate } from "../../../src/engine/tools/handlers/index.ts";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, emptySyncRow, handleEvent, keepRemoteLists, keptRemoteLists, readSettings, type RemoteLists, type Settings, writeSetting } from "../../../src/engine/index.ts";
import { capAnswer, TOOL_ANSWER_CAP } from "../../../src/engine/tools/answer-cap.ts";
import { settingsGet, settingsSet } from "../../../src/engine/tools/handlers/settings.ts";
import { labelsInForce, listsInForce, settingLines, settingsFromRemoteLists, unreadLists } from "../../../src/engine/workspace/index.ts";
import { type Request, syncProject } from "../../../src/syncer/index.ts";
import { dir, everyList, type Recording, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const NOW = new Date("2026-12-22T10:00:00.000Z");
const HOUR = 60 * 60_000;
const HUMAN = { kind: "human" } as const;

const lists = (labels: string[], types: string[] = ["Bug"]): RemoteLists => ({
  labels: labels.map((name) => ({ name, description: `${name}.` })),
  types: types.map((name) => ({ name, description: `${name}.` })),
  fields: [],
  openMilestone: true,
});
const BEFORE = lists(["area/web", "needs design", "needs-triage"]);

/** Polls with the remote's lists answering `now`, or failing when null; returns how often they were asked. */
async function poll(now: RemoteLists | null, options: { at?: Date; lists?: ("comments" | "review_comments")[]; during?: () => void; force?: false } = {}): Promise<number> {
  let reads = 0;
  const answers = everyList();
  const details = answers[0]![1] as string;
  const graphql: Recording = (request: Request) => {
    if (!request.graphql!.query.includes("labels(")) return { sent: true, status: 200, headers: {}, body: details.slice(details.indexOf("{")) };
    reads += 1;
    options.during?.();
    if (now === null) return { sent: true, status: 500, headers: {}, body: "no" };
    const repository = {
      labels: { nodes: now.labels, pageInfo: { hasNextPage: false, endCursor: null } },
      issueTypes: now.types === null ? null : { nodes: now.types },
      issueFields: { nodes: [] },
      milestones: { totalCount: now.openMilestone === false ? 0 : 1 },
    };
    return { sent: true, status: 200, headers: {}, body: JSON.stringify({ data: { repository } }) };
  };
  const { ask } = recordedAsk([["graphql", graphql], ...answers.slice(1)]);
  const [outcome] = await syncProject(dir, { askFor: () => ask, now: () => options.at ?? NOW, force: options.force ?? true, lists: options.lists });
  expect(outcome).toMatchObject({ ok: true });
  return reads;
}

const config = () => join(dir, ".tmb", "config.toml");
const settings = () => withStore((store) => readSettings(store));
const inForce = (repo: string | null = null) => withStore((store) => listsInForce(store, readSettings(store), repo));
const kept = () => withStore((store) => keptRemoteLists(store, REMOTE));
const set = (name: "labels" | "types" | "fields" | "required" | "repos" | "issue_sync", value: unknown) => withStore((store) => writeSetting(store, HUMAN, name, value));
const keep = (read: RemoteLists, age = 2 * HOUR) => withStore((store) => keepRemoteLists(store, REMOTE, read, new Date(NOW.getTime() - age)));
const later = (hours: number) => ({ at: new Date(NOW.getTime() + hours * HOUR) });
const start = (budget?: number) => handleEvent({ type: "session-start", projectDir: dir, unattended: false, texts: { withRole: false, budget } }).context;
const otherOf = (repo: string | null = null) => inForce(repo).labels.list.other;

describe("a list that follows the remote", () => {
  test("is what was last read, and config.toml keeps its bytes, the Human's comment included", async () => {
    set("labels", "remote");
    set("types", "remote");
    writeFileSync(config(), `# mine\n${readFileSync(config(), "utf8")}`);
    const before = readFileSync(config(), "utf8");
    keep(BEFORE);
    const next = lists(["area/web", "needs ux", "needs-triage", "area/api"], ["Bug", "Epic"]);
    expect(await poll(next)).toBe(1);
    expect(inForce().labels).toEqual({ list: settingsFromRemoteLists(next).labels, default: false, problem: null, remote: "read" });
    expect(inForce().labels.list.mapping).toEqual({ "needs-triage": "status/triage" });
    expect(Object.keys(inForce().types!)).toEqual(["Bug", "Epic"]);
    start();
    expect(readFileSync(config(), "utf8")).toBe(before);
    set("issue_sync", "all");
    expect(readFileSync(config(), "utf8")).toContain('labels = "remote"');
    expect(settings()).toMatchObject({ labels: "remote", types: "remote" } satisfies Partial<Settings>);
  });

  test("is tmb's default, with no types, until a read, and keeps the last one past a failed read", async () => {
    set("labels", "remote");
    set("types", "remote");
    expect(inForce()).toMatchObject({ labels: { default: true, remote: "unread" }, types: null, unread: ["labels", "types"] });
    expect(await poll(null)).toBe(1);
    expect(await poll(BEFORE, later(0.5))).toBe(0);
    expect(await poll(BEFORE, later(2))).toBe(1);
    expect(await poll(null, later(4))).toBe(1);
    expect(otherOf()).toHaveProperty("needs design");
  });

  test("is read again only an hour after the last read, and not by a poll of some lists", async () => {
    keep(BEFORE, HOUR / 2);
    expect(await poll(lists([]))).toBe(0);
    keep(BEFORE);
    expect(await poll(lists([]), { lists: ["comments", "review_comments"] })).toBe(0);
  });

  test("is not read while the remote asked for a wait, the batched ask's included", async () => {
    keep(BEFORE);
    withStore((store) => {
      store.mirror.remoteOf(HUMAN, REMOTE, ".");
      store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "details"), waitUntil: new Date(NOW.getTime() + HOUR).toISOString() });
    });
    expect(await poll(lists([]))).toBe(0);
  });
});

describe("repos that share a remote", () => {
  /** A workspace of api and web, both reading their issues from the one remote. */
  function workspace(web: Record<string, unknown> = {}, api: Record<string, unknown> = {}): void {
    for (const name of ["api", "web"]) {
      execFileSync("git", ["init", "-q", "-b", "main", join(dir, name)]);
      execFileSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${REMOTE}.git`]);
    }
    set("repos", { api: { base_branch: "main", ...api }, web: { base_branch: "main", ...web } });
  }

  test("that both follow it both hold a new label after one poll, with one request", async () => {
    workspace({ labels: "remote" }, { labels: "remote" });
    keep(BEFORE);
    expect(await poll(lists(["brand new"]))).toBe(1);
    for (const repo of ["api", "web"]) expect(otherOf(repo)).toEqual({ "brand new": "brand new." });
  });

  test("have lists never read read when only the second one polled follows or requires something", async () => {
    workspace({ required: { milestone: true } });
    expect(await poll(BEFORE, { force: false })).toBe(1);
  });
});

describe("a workspace whose default follows the remote, in a folder with none", () => {
  const names = Array.from({ length: 11 }, (_, index) => `repo${index + 10}`);
  const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };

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
    withStore((store) => {
      const view = settingsGet(store, PLANNER, {}, { projectDir: dir });
      expect(view.labels).toMatchObject({ remote: "each", default: true });
      expect(view.unread_lists).toBeUndefined();
      expect(view.repo_lists!.filter((one) => one.labels !== undefined)).toEqual([expect.objectContaining({ repos: names })]);
      expect(capAnswer(JSON.stringify(view)).length).toBeLessThan(TOOL_ANSWER_CAP);
    });
  });

  test("has settings_set answer whole JSON with what changed and no other list", () => {
    workspace();
    withStore((store) => {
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
});

describe("lists no repo follows", () => {
  test("are not read while none were kept and nothing is required", async () => {
    expect(await poll(lists([]))).toBe(0);
    expect(kept()).toBeNull();
  });

  test("kept before are read again each hour, and no setting is written", async () => {
    keep(BEFORE);
    expect(await poll(lists(["x"]))).toBe(1);
    expect(kept()!.lists.labels.map((label) => label.name)).toEqual(["x"]);
    expect(settings().labels).toBeNull();
    expect(await poll(lists([]), later(0.5))).toBe(0);
  });

  test("never read are read where something is required, so a first milestone counts within the hour", async () => {
    set("labels", { groups: {} });
    set("required", { milestone: true });
    const lacks = () => withStore((store) => issueCreate(store, { kind: "human" }, { title: "New" }).lacks ?? []);
    expect(await poll({ ...BEFORE, openMilestone: false })).toBe(1);
    expect(lacks()).toEqual([]);
    expect(start()).not.toContain("Which issue lists");
    expect(await poll(BEFORE, later(2))).toBe(1);
    expect(lacks()).toEqual(["milestone"]);
  });
});

describe("a list written in config.toml", () => {
  const own = { groups: {}, other: { mine: "Mine." } };

  test("wins and stays, and what a read newly brings is named once", async () => {
    set("labels", own);
    keep(BEFORE);
    await poll(lists(["area/web", "needs design", "needs-triage", "mine", "shiny"]));
    expect(settings().labels).toEqual(own);
    withStore((store) => expect(labelsInForce(store, readSettings(store)).list).toEqual(own));
    expect(start()).toContain('New on the remote of this project: labels "shiny". The list in the config file is left as it is.');
    expect(start()).not.toContain("New on the remote");
    await poll(lists(["area/web", "needs design", "needs-triage", "mine", "shiny"]), later(2));
    expect(start()).not.toContain("New on the remote");
  });

  test("is told the names the session start's budget cut at the next start, as those past a line's limit", async () => {
    set("labels", own);
    keep(BEFORE);
    await poll(lists(Array.from({ length: 25 }, (_, index) => `fresh ${index + 10}`)));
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

test("settings_get, tmb config and doctor say a followed list was not read", async () => {
  set("labels", "remote");
  set("types", "remote");
  withStore((store) => {
    const planner: Actor = { kind: "agent", role: "planner", host: "test" };
    expect(settingsGet(store, planner, {}, { projectDir: dir }).unread_lists).toContain("this repo (labels, types)");
    const text = settingLines(readSettings(store), (repo) => listsInForce(store, readSettings(store), repo)).join("\n");
    expect(text).toContain("labels: follows the remote, not read yet, so tmb's default: ");
    expect(text).toContain("issue types: follows the remote, not read yet");
    expect(unreadLists(store, readSettings(store))).toEqual([{ repo: null, unread: ["labels", "types"] }]);
  });
});
