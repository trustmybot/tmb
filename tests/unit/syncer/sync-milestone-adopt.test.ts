// The syncer's fold of a remote milestone whose title another milestone already has: a local row is adopted, or steps aside with any other.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Folder, type RemoteMilestone, syncProject } from "../../../src/syncer/index.ts";
import { changes, dir, eventCount, everyList, item, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const HUMAN = { kind: "human", id: "human" } as const;
const milestoneRows = (): { id: string; title: string; remote_id: string | null }[] =>
  withStore((store) => store.mirror["log"].db.query("SELECT id, title, remote_id FROM milestones ORDER BY id").all() as { id: string; title: string; remote_id: string | null }[]);
const remoteV1 = (remoteId: string, number: number) => ({
  ...item(remoteId, `https://github.com/trustmybot/tmb/milestone/${number}`),
  number,
  title: "v1",
  description: "the first release",
  dueOn: null,
  state: "closed" as const,
});

/** One fold of an answer that holds only these milestones. */
const fold = (...milestones: RemoteMilestone[]) => withStore((store) => new Folder(store, ".").fold(changes({ milestones, issues: [], comments: [], pullRequests: [] })));
const titleOf = (id: string) => withStore((store) => store.mirror.rowOf("milestone", id)!.title);
const localId = () => milestoneRows().find((row) => row.remote_id === null)!.id;
const shortId = (id: string) => id.slice(-8).toLowerCase();

/** The same answer again writes no event, and no title is held twice. */
function expectNothingNew(...milestones: RemoteMilestone[]): void {
  const before = eventCount();
  expect(fold(...milestones)).toEqual({ created: 0, updated: 0, skipped: 0 });
  expect(eventCount()).toBe(before);
  const titles = milestoneRows().map(({ title }) => title);
  expect(new Set(titles).size).toBe(titles.length);
}

describe("adopting a local milestone of the remote's title", () => {
  test("a remote milestone titled like a local one with no remote fills that row's remote columns, keeping its id and its issues", () => {
    const issueId = withStore((store) => store.createIssue(HUMAN, { title: "Ship it", milestone: "v1" }));
    const [local] = milestoneRows();
    expect(local).toMatchObject({ title: "v1", remote_id: null });

    const count = withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV1", 7)], issues: [], comments: [], pullRequests: [] })));
    expect(count).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(milestoneRows()).toEqual([{ id: local!.id, title: "v1", remote_id: "MV1" }]);
    withStore((store) => {
      expect(store.mirror.findMirrored("milestone", "MV1")).toMatchObject({ id: local!.id, remote: "github.com/trustmybot/tmb", description: "the first release", state: "closed", remote_gone_at: null });
      expect(store.mirror["log"].db.query("SELECT milestone_id FROM issues WHERE id = ?").get(issueId)).toEqual({ milestone_id: local!.id });
      expect(store.getIssue(issueId)!.milestone).toBe("v1");
      const last = store.history(local!.id).at(-1)!;
      expect(last.actor).toEqual({ kind: "tmb", source: "syncer" });
    });

    // The adopted row is then folded as any mirrored one: the same answer again writes nothing.
    const again = withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV1", 7)], issues: [], comments: [], pullRequests: [] })));
    expect(again).toEqual({ created: 0, updated: 0, skipped: 0 });
  });

  test("a remote milestone whose title no local row has is inserted as a new mirrored row", () => {
    withStore((store) => store.createIssue(HUMAN, { title: "Later", milestone: "v2" }));
    const count = withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV1", 7)], issues: [], comments: [], pullRequests: [] })));
    expect(count).toEqual({ created: 1, updated: 0, skipped: 0 });
    const rows = milestoneRows();
    expect(rows.map(({ title, remote_id }) => ({ title, remote_id }))).toEqual([
      { title: "v2", remote_id: null },
      { title: "v1", remote_id: "MV1" },
    ]);
  });

  test("a new remote milestone titled like a gone mirrored one renames the gone row, which keeps its id and its issues, and later folds succeed", () => {
    withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV1", 7)], comments: [], pullRequests: [] })));
    const [gone] = milestoneRows();
    const issueId = withStore((store) => {
      store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "issue", store.mirror.findMirrored("issue", "I1")!.id, { milestone_id: gone!.id });
      new Folder(store, ".").markGone("milestone", gone!.id, "2026-11-27T00:00:00Z");
      return store.mirror.findMirrored("issue", "I1")!.id;
    });

    const next = changes({ milestones: [remoteV1("MV2", 8)], issues: [], comments: [], pullRequests: [] });
    const count = withStore((store) => new Folder(store, ".").fold(next));
    expect(count).toEqual({ created: 1, updated: 1, skipped: 0 });
    const rows = milestoneRows();
    expect(rows[0]).toEqual({ id: gone!.id, title: "v1 (gone)", remote_id: "MV1" });
    expect(rows[1]).toMatchObject({ title: "v1", remote_id: "MV2" });
    withStore((store) => expect(store.mirror["log"].db.query("SELECT milestone_id FROM issues WHERE id = ?").get(issueId)).toEqual({ milestone_id: gone!.id }));
    // The repo's later folds succeed, and write nothing for the same answer.
    expect(withStore((store) => new Folder(store, ".").fold(next))).toEqual({ created: 0, updated: 0, skipped: 0 });
  });

  test("a gone row whose `(gone)` title is taken too is renamed with its short id", () => {
    withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV1", 7)], issues: [], comments: [], pullRequests: [] })));
    const [first] = milestoneRows();
    withStore((store) => new Folder(store, ".").markGone("milestone", first!.id, "2026-11-27T00:00:00Z"));
    withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV2", 8)], issues: [], comments: [], pullRequests: [] })));
    const second = withStore((store) => store.mirror.findMirrored("milestone", "MV2")!);
    withStore((store) => new Folder(store, ".").markGone("milestone", second.id, "2026-11-28T00:00:00Z"));

    const count = withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV3", 9)], issues: [], comments: [], pullRequests: [] })));
    expect(count).toEqual({ created: 1, updated: 1, skipped: 0 });
    expect(milestoneRows().map(({ id, title }) => ({ id, title }))).toEqual([
      { id: first!.id, title: "v1 (gone)" },
      { id: second.id, title: `v1 (gone ${second.id.slice(-8).toLowerCase()})` },
      { id: withStore((store) => store.mirror.findMirrored("milestone", "MV3")!.id), title: "v1" },
    ]);
  });

  test("a gone mirrored milestone is never adopted as a local one: a remote milestone renamed onto its title frees it first", () => {
    withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV1", 7), { ...remoteV1("MV2", 8), title: "v2" }], issues: [], comments: [], pullRequests: [] })));
    const goneId = withStore((store) => store.mirror.findMirrored("milestone", "MV1")!.id);
    withStore((store) => new Folder(store, ".").markGone("milestone", goneId, "2026-11-27T00:00:00Z"));
    const renamed = { ...remoteV1("MV2", 8), remoteUpdatedAt: "2026-11-28T00:00:00Z" };
    withStore((store) => new Folder(store, ".").fold(changes({ milestones: [renamed], issues: [], comments: [], pullRequests: [] })));
    withStore((store) => {
      expect(store.mirror.findMirrored("milestone", "MV1")).toMatchObject({ id: goneId, title: "v1 (gone)" });
      expect(store.mirror.findMirrored("milestone", "MV2")).toMatchObject({ title: "v1", remote_gone_at: null });
    });
  });

  test("a row that already has a remote id is never adopted by another remote milestone of that title: it steps aside, and gets its own title back when a later poll brings it", () => {
    fold(remoteV1("MV1", 7));
    const [held] = milestoneRows();
    const standIn = `v1 (stand-in ${shortId(held!.id)})`;
    expect(fold(remoteV1("MV2", 8))).toEqual({ created: 1, updated: 1, skipped: 0 });
    expect(milestoneRows().map(({ title, remote_id }) => ({ title, remote_id }))).toEqual([
      { title: standIn, remote_id: "MV1" },
      { title: "v1", remote_id: "MV2" },
    ]);

    // Its remote time is the one held, so the title alone brings the write.
    expect(fold({ ...remoteV1("MV1", 7), title: "v0" })).toEqual({ created: 0, updated: 1, skipped: 0 });
    expect(titleOf(held!.id)).toBe("v0");
  });
});

describe("a remote milestone renamed onto a title another row holds", () => {
  test("a local row steps aside as `(local)`, keeping its id, its issues, its state, description and due date", () => {
    fold(remoteV1("MV1", 7));
    const issueId = withStore((store) => store.createIssue(HUMAN, { title: "Ship it", milestone: "v2" }));
    const local = localId();
    withStore((store) => store.mirror["log"].update(HUMAN, "milestone", local, { description: "mine", due_on: "2027-01-18", state: "closed" }));

    const renamed = { ...remoteV1("MV1", 7), title: "v2", remoteUpdatedAt: "2026-11-28T00:00:00Z" };
    expect(fold(renamed)).toEqual({ created: 0, updated: 2, skipped: 0 });
    withStore((store) => {
      expect(store.mirror.findMirrored("milestone", "MV1")).toMatchObject({ title: "v2" });
      expect(store.mirror.rowOf("milestone", local)).toMatchObject({ title: "v2 (local)", remote_id: null, state: "closed", description: "mine", due_on: "2027-01-18" });
      expect(store.mirror["log"].db.query("SELECT milestone_id FROM issues WHERE id = ?").get(issueId)).toEqual({ milestone_id: local });
      const last = store.history(local).at(-1)!;
      expect(last.actor).toEqual({ kind: "tmb", source: "syncer" });
      expect(last.data).toEqual({ title: "v2 (local)" });
    });
    expectNothingNew(renamed);
  });

  test("a local row whose `(local)` title is taken too is renamed with its short id", () => {
    fold(remoteV1("MV1", 7), { ...remoteV1("MV2", 8), title: "v2 (local)" });
    withStore((store) => store.createIssue(HUMAN, { title: "Ship it", milestone: "v2" }));
    const local = localId();
    fold({ ...remoteV1("MV1", 7), title: "v2" });
    expect(titleOf(local)).toBe(`v2 (local ${shortId(local)})`);
  });

  test("two that swapped titles each have their own after one fold, the holder through a stand-in title", () => {
    fold(remoteV1("MV1", 7), { ...remoteV1("MV2", 8), title: "v2" });
    const swapped = [{ ...remoteV1("MV1", 7), title: "v2" }, remoteV1("MV2", 8)];
    expect(fold(...swapped)).toEqual({ created: 0, updated: 3, skipped: 0 });
    expect(milestoneRows().map(({ title, remote_id }) => ({ title, remote_id }))).toEqual([
      { title: "v2", remote_id: "MV1" },
      { title: "v1", remote_id: "MV2" },
    ]);
    withStore((store) => {
      const second = store.mirror.findMirrored("milestone", "MV2")!.id;
      expect(store.history(second).slice(-2).map((event) => (event.data as { title: string }).title)).toEqual([`v2 (stand-in ${shortId(second)})`, "v1"]);
    });
    expectNothingNew(...swapped);
  });

  test("one takes the title another just gave up, whichever the answer lists first", () => {
    fold(remoteV1("MV1", 7), { ...remoteV1("MV2", 8), title: "v2" });
    const moved = [{ ...remoteV1("MV1", 7), title: "v2" }, { ...remoteV1("MV2", 8), title: "v3" }];
    fold(...moved);
    expect(milestoneRows().map(({ title }) => title)).toEqual(["v2", "v3"]);
    expectNothingNew(...moved);

    const back = [{ ...remoteV1("MV2", 8), title: "v4" }, { ...remoteV1("MV1", 7), title: "v3" }];
    fold(...back);
    expect(milestoneRows().map(({ title }) => title)).toEqual(["v3", "v4"]);
    expectNothingNew(...back);
  });

  test("a holder deleted on the remote waits under its stand-in title, and becomes `(gone)` once a full pass marks it gone", () => {
    fold(remoteV1("MV1", 7), { ...remoteV1("MV2", 8), title: "v2" });
    const holder = withStore((store) => store.mirror.findMirrored("milestone", "MV2")!.id);
    fold({ ...remoteV1("MV1", 7), title: "v2" });
    expect(titleOf(holder)).toBe(`v2 (stand-in ${shortId(holder)})`);

    const before = eventCount();
    withStore((store) => new Folder(store, ".").markGone("milestone", holder, "2026-11-29T00:00:00Z"));
    expect(eventCount()).toBe(before + 1);
    withStore((store) => expect(store.mirror.rowOf("milestone", holder)).toMatchObject({ title: "v2 (gone)", remote_gone_at: "2026-11-29T00:00:00Z" }));
  });
});

describe("a title that steps aside is one no other milestone of the repo holds", () => {
  test("a stand-in title already taken gets a counter, and a full pass still knows it for a stand-in", () => {
    fold(remoteV1("MV1", 7));
    const holder = milestoneRows()[0]!.id;
    const planted = { ...remoteV1("MV2", 8), title: `v1 (stand-in ${shortId(holder)})` };
    const second = { ...remoteV1("MV3", 9), title: `v1 (stand-in ${shortId(holder)} 2)` };
    fold(planted, second);

    const answer = [planted, second, remoteV1("MV4", 10)];
    expect(fold(...answer)).toEqual({ created: 1, updated: 1, skipped: 0 });
    expect(titleOf(holder)).toBe(`v1 (stand-in ${shortId(holder)} 3)`);
    expectNothingNew(...answer);

    withStore((store) => new Folder(store, ".").markGone("milestone", holder, "2026-11-29T00:00:00Z"));
    expect(titleOf(holder)).toBe("v1 (gone)");
    expectNothingNew(...answer);
  });

  test("a local row whose `(local)` titles are taken, the one with its short id too, gets a counter", () => {
    withStore((store) => store.createIssue(HUMAN, { title: "Ship it", milestone: "v1" }));
    const holder = localId();
    const others = [remoteV1("MV1", 7), { ...remoteV1("MV2", 8), title: "v1 (local)" }, { ...remoteV1("MV3", 9), title: `v1 (local ${shortId(holder)})` }];
    fold({ ...others[0]!, title: "v0" }, others[1]!, others[2]!);

    fold(...others);
    expect(titleOf(holder)).toBe(`v1 (local ${shortId(holder)} 2)`);
    expectNothingNew(...others);
  });

  test("a gone row whose `(gone)` titles are taken, the one with its short id too, gets a counter", () => {
    fold(remoteV1("MV1", 7));
    const holder = milestoneRows()[0]!.id;
    withStore((store) => new Folder(store, ".").markGone("milestone", holder, "2026-11-27T00:00:00Z"));
    const answer = [{ ...remoteV1("MV2", 8), title: "v1 (gone)" }, { ...remoteV1("MV3", 9), title: `v1 (gone ${shortId(holder)})` }, remoteV1("MV4", 10)];

    expect(fold(...answer)).toEqual({ created: 3, updated: 1, skipped: 0 });
    expect(titleOf(holder)).toBe(`v1 (gone ${shortId(holder)} 2)`);
    expectNothingNew(...answer);
  });

  test("a stand-in found gone whose own title and `(gone)` titles are all taken gets a counter", () => {
    fold(remoteV1("MV1", 7));
    const holder = milestoneRows()[0]!.id;
    const answer = [remoteV1("MV2", 8), { ...remoteV1("MV3", 9), title: "v1 (gone)" }, { ...remoteV1("MV4", 10), title: `v1 (gone ${shortId(holder)})` }];
    fold(...answer);
    withStore((store) => new Folder(store, ".").markGone("milestone", holder, "2026-11-29T00:00:00Z"));
    expect(titleOf(holder)).toBe(`v1 (gone ${shortId(holder)} 2)`);
    expectNothingNew(...answer);
  });
});

describe("a milestone of a remote the repo no longer reads", () => {
  const FORK = "github.com/octocat/tmb";
  const onFork = { ...remoteV1("MF1", 7), remote: FORK, url: `https://${FORK}/milestone/7` };

  test("becomes `(gone)` in the fold that takes its title, all else as it was, and has its own title again once its remote is read again", () => {
    fold(onFork);
    const holder = milestoneRows()[0]!.id;
    const before = withStore((store) => store.mirror.rowOf("milestone", holder)!);

    expect(fold(remoteV1("MV1", 1))).toEqual({ created: 1, updated: 1, skipped: 0 });
    withStore((store) => {
      const { updated_at: _then, ...kept } = before;
      expect(store.mirror.rowOf("milestone", holder)).toMatchObject({ ...kept, title: "v1 (gone)", remote: FORK, remote_gone_at: null });
      expect(store.history(holder).at(-1)!.data).toEqual({ title: "v1 (gone)" });
    });
    expectNothingNew(remoteV1("MV1", 1));

    fold(onFork);
    expect(titleOf(holder)).toBe("v1");
    expectNothingNew(onFork);
  });

  test("gets its short id when `(gone)` is taken too", () => {
    fold(onFork);
    const holder = milestoneRows()[0]!.id;
    const answer = [{ ...remoteV1("MV1", 1), title: "v1 (gone)" }, remoteV1("MV2", 2)];
    fold(...answer);
    expect(titleOf(holder)).toBe(`v1 (gone ${shortId(holder)})`);
    expectNothingNew(...answer);
  });
});

test("polls go on when the remote renames a milestone to a local one's title, and the second writes no event", async () => {
  const raw = (title: string) => ({ node_id: "MV1", number: 7, html_url: `https://${REMOTE}/milestone/7`, title, description: "", state: "open", updated_at: "2026-12-01T00:00:00Z", due_on: null });
  const poll = async (title: string) => {
    const { ask } = recordedAsk([["/milestones", { sent: true, status: 200, headers: {}, body: JSON.stringify([raw(title)]) }], ...everyList()]);
    const [outcome] = await syncProject(dir, { askFor: () => ask, force: true });
    return outcome;
  };
  expect(await poll("v1")).toMatchObject({ ok: true });
  withStore((store) => store.createIssue(HUMAN, { title: "Ship it", milestone: "v2" }));
  expect(await poll("v2")).toMatchObject({ ok: true });
  expect(milestoneRows().map(({ title }) => title).sort()).toEqual(["v2", "v2 (local)"]);
  const before = eventCount();
  expect(await poll("v2")).toMatchObject({ ok: true });
  expect(eventCount()).toBe(before);
});
