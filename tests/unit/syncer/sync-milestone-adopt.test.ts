// The syncer's fold of a remote milestone whose title a local milestone already has: the local row is adopted.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Folder } from "../../../src/syncer/index.ts";
import { changes, item, setUpEachTest, withStore } from "./sync-fixtures.ts";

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

  test("a row that already has a remote id is never adopted by another remote milestone of that title", () => {
    withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV1", 7)], issues: [], comments: [], pullRequests: [] })));
    const [held] = milestoneRows();
    expect(() => withStore((store) => new Folder(store, ".").fold(changes({ milestones: [remoteV1("MV2", 8)], issues: [], comments: [], pullRequests: [] })))).toThrow(/UNIQUE/i);
    expect(milestoneRows()).toEqual([{ id: held!.id, title: "v1", remote_id: "MV1" }]);
  });
});
