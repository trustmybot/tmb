// A list taken from the remote follows it after a whole poll, at most once an hour; one the Human
// edited is left, and what is new on the remote is told once. Recorded answers, no network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { handleEvent, keepRemoteLists, keptRemoteLists, readSettings, type RemoteLists, type Store, writeSetting } from "../../../src/engine/index.ts";
import { openedPullRequestLacks } from "../../../src/engine/session/index.ts";
import { markTaken, settingsFromRemoteLists } from "../../../src/engine/workspace/index.ts";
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

/** The project took the lists of a read made `age` ago. */
function take(age = 2 * HOUR): void {
  withStore((store) => {
    const { labels, types } = settingsFromRemoteLists(BEFORE);
    writeSetting(store, HUMAN, "labels", labels);
    writeSetting(store, HUMAN, "types", types);
    keepRemoteLists(store, REMOTE, BEFORE, new Date(NOW.getTime() - age));
    markTaken(store, HUMAN, dir);
  });
}

/** Polls with the remote's lists answering `now`, or failing when null; returns how often they were asked. */
async function poll(now: RemoteLists | null, options: { at?: Date; lists?: ("comments" | "review_comments")[]; during?: () => void } = {}): Promise<number> {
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
  const [outcome] = await syncProject(dir, { askFor: () => ask, now: () => options.at ?? NOW, force: true, lists: options.lists });
  expect(outcome).toMatchObject({ ok: true });
  return reads;
}

const settings = () => withStore((store) => readSettings(store));
const config = () => join(dir, ".tmb", "config.toml");
const names = (store: Store) => readSettings(store).labels!.other;
const start = () => handleEvent({ type: "session-start", projectDir: dir, unattended: false }).context;

describe("a list as taken", () => {
  test("follows labels added, renamed and removed, and the mapping of one that stays, as tmb's syncer", async () => {
    take();
    expect(await poll(lists(["area/web", "needs ux", "needs-triage", "area/api"], ["Bug", "Epic"]))).toBe(1);
    const after = settings();
    expect(after.labels).toEqual(settingsFromRemoteLists(lists(["area/web", "needs ux", "needs-triage", "area/api"])).labels);
    expect(after.labels!.mapping).toEqual({ "needs-triage": "status/triage" });
    expect(Object.keys(after.types!)).toEqual(["Bug", "Epic"]);
    withStore((store) => {
      expect(store.newestSettingChange("labels", null, true)!.createdBy).toMatchObject({ kind: "tmb" });
      expect(keptRemoteLists(store, REMOTE)!.taken!["."]!.labels).toEqual(after.labels!);
    });
    expect(await poll(lists([]), { at: new Date(NOW.getTime() + 2 * HOUR) })).toBe(1);
    expect(settings().labels).toEqual({ groups: {} });
  });

  test("is read again only an hour after the last read, and not by a poll of some lists", async () => {
    take(HOUR / 2);
    expect(await poll(lists([]))).toBe(0);
    take();
    expect(await poll(lists([]), { lists: ["comments", "review_comments"] })).toBe(0);
  });

  test("is left when the read fails, which is not repeated before the next hour", async () => {
    take();
    const before = settings();
    expect(await poll(null)).toBe(1);
    expect(settings()).toEqual(before);
    expect(await poll(lists([]))).toBe(0);
  });

  test("keeps a type list that was not read", async () => {
    take();
    await poll({ ...BEFORE, types: null });
    expect(Object.keys(settings().types!)).toEqual(["Bug"]);
  });

  test("keeps another key of the config file edited while the remote was read", async () => {
    take();
    await poll(lists(["x"]), { during: () => writeFileSync(config(), `issue_sync = "all"\n${readFileSync(config(), "utf8")}`) });
    expect(settings().issue_sync).toBe("all");
    withStore((store) => expect(names(store)).toEqual({ x: "x." }));
  });

});

describe("lists with nothing taken", () => {
  const later = (hours: number) => ({ at: new Date(NOW.getTime() + hours * HOUR) });
  const kept = () => withStore((store) => keptRemoteLists(store, REMOTE));
  const requireMilestone = () => withStore((store) => writeSetting(store, HUMAN, "required", { milestone: true }));

  test("are not read while none were kept and nothing is required", async () => {
    expect(await poll(lists([]))).toBe(0);
    expect(kept()).toBeNull();
  });

  test("kept before are read again each hour, and none is taken", async () => {
    withStore((store) => keepRemoteLists(store, REMOTE, BEFORE, new Date(0)));
    expect(await poll(lists(["x"]))).toBe(1);
    expect(kept()!.lists.labels.map((label) => label.name)).toEqual(["x"]);
    expect(kept()!.taken).toBeUndefined();
    expect(settings().labels).toBeNull();
    expect(await poll(lists([]), later(0.5))).toBe(0);
  });

  test("never read are read where something is required, so a first milestone counts within the hour", async () => {
    withStore((store) => writeSetting(store, HUMAN, "labels", { groups: {} }));
    requireMilestone();
    const lacks = () => withStore((store) => openedPullRequestLacks(store, null));
    expect(await poll({ ...BEFORE, openMilestone: false })).toBe(1);
    expect(lacks()).toEqual([]);
    expect(start()).not.toContain("Which issue lists");
    expect(await poll(BEFORE, later(2))).toBe(1);
    expect(lacks()).toEqual(["milestone"]);
    expect(settings().labels).toEqual({ groups: {} });
  });

  test("whose first read failed wait an hour for the next", async () => {
    requireMilestone();
    expect(await poll(null)).toBe(1);
    expect(await poll(BEFORE, later(0.5))).toBe(0);
    expect(await poll(BEFORE, later(2))).toBe(1);
  });
});

describe("a list the Human edited", () => {
  test("stays as edited, and what is new on the remote is told once", async () => {
    take();
    const edited = { groups: {}, other: { mine: "Mine." } };
    withStore((store) => writeSetting(store, HUMAN, "labels", edited));
    await poll(lists(["area/web", "needs design", "needs-triage", "mine", "shiny"]));
    expect(settings().labels).toEqual(edited);
    const line = 'New on the remote of this project: labels "shiny". The project\'s own list was left as the Human edited it.';
    expect(start()).toContain(line);
    expect(start()).not.toContain("New on the remote");
    await poll(lists(["area/web", "needs design", "needs-triage", "mine", "shiny"]), { at: new Date(NOW.getTime() + 2 * HOUR) });
    expect(start()).not.toContain("New on the remote");
  });
});
