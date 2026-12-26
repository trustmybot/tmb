// The lists a remote holds are read after a whole poll, at most once an hour, and kept; config.toml is
// never written. Recorded answers, no network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RemoteLists } from "../../../src/engine/index.ts";
import { type Answer, keepRemoteLists, keptRemoteLists, type Request, syncProject } from "../../../src/syncer/index.ts";
import { dir, emptySyncRow, everyList, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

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
  const others = answers[0]![1] as (request: Request) => Answer;
  const graphql: Recording = (request: Request) => {
    if (!request.graphql!.query.includes("labels(")) return others(request);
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
  // A recorded comment is on an issue the recorded lists lack: a read of the comments alone asks for it, and it is gone.
  const gone: Answer = { sent: true, status: 404, headers: {}, body: "{}" };
  const { ask } = recordedAsk([["graphql", graphql], ["repos/trustmybot/tmb/issues/308", gone], ...answers.slice(1)]);
  const [outcome] = await syncProject(dir, { askFor: () => ask, now: () => options.at ?? NOW, force: options.force ?? true, lists: options.lists });
  expect(outcome).toMatchObject({ ok: true });
  return reads;
}

const config = () => join(dir, ".tmb", "config.toml");
const kept = () => withStore((store) => keptRemoteLists(store, REMOTE));
const keptLabels = () => kept()?.lists.labels.map((label) => label.name);
const keep = (read: RemoteLists, age = 2 * HOUR) => withStore((store) => keepRemoteLists(store, REMOTE, read, new Date(NOW.getTime() - age)));
const later = (hours: number) => ({ at: new Date(NOW.getTime() + hours * HOUR) });

describe("a list that follows the remote", () => {
  test("is what was last read, and config.toml keeps its bytes, the Human's comment included", async () => {
    set("labels", "remote");
    set("types", "remote");
    writeFileSync(config(), `# mine\n${readFileSync(config(), "utf8")}`);
    const before = readFileSync(config(), "utf8");
    keep(BEFORE);
    const next = lists(["area/web", "needs ux", "needs-triage", "area/api"], ["Bug", "Epic"]);
    expect(await poll(next)).toBe(1);
    expect(kept()!.lists).toEqual(next);
    expect(readFileSync(config(), "utf8")).toBe(before);
  });

  test("is not kept from a failed read, and the last one stays past a later failed read", async () => {
    set("labels", "remote");
    set("types", "remote");
    expect(await poll(null)).toBe(1);
    expect(kept()).toBeNull();
    expect(await poll(BEFORE, later(0.5))).toBe(0);
    expect(await poll(BEFORE, later(2))).toBe(1);
    expect(await poll(null, later(4))).toBe(1);
    expect(keptLabels()).toContain("needs design");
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

  test("that both follow it are read with one request, which one poll keeps", async () => {
    workspace({ labels: "remote" }, { labels: "remote" });
    keep(BEFORE);
    expect(await poll(lists(["brand new"]))).toBe(1);
    expect(keptLabels()).toEqual(["brand new"]);
  });

  test("have lists never read read when only the second one polled follows or requires something", async () => {
    workspace({ required: { milestone: true } });
    expect(await poll(BEFORE, { force: false })).toBe(1);
  });
});

describe("lists no repo follows", () => {
  test("are not read while none were kept and nothing is required", async () => {
    expect(await poll(lists([]))).toBe(0);
    expect(kept()).toBeNull();
  });

  test("kept before are read again each hour, and config.toml is not written", async () => {
    set("sync", { issues: { state: "all" } });
    const before = readFileSync(config(), "utf8");
    keep(BEFORE);
    expect(await poll(lists(["x"]))).toBe(1);
    expect(keptLabels()).toEqual(["x"]);
    expect(readFileSync(config(), "utf8")).toBe(before);
    expect(await poll(lists([]), later(0.5))).toBe(0);
  });

  test("never read are read where something is required, and again the hour after", async () => {
    set("labels", { groups: {} });
    set("required", { milestone: true });
    expect(await poll({ ...BEFORE, openMilestone: false })).toBe(1);
    expect(kept()!.lists.openMilestone).toBe(false);
    expect(await poll(BEFORE, later(2))).toBe(1);
    expect(kept()!.lists.openMilestone).toBe(true);
  });
});
