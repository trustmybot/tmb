// A GitHub milestone's due date in the record: read as a day, moved and cleared with the remote's, and
// filled on a milestone held from before the schema step that added it, though nothing else of it changed.
import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { toMilestone } from "../../../src/syncer/github.ts";
import { type Answer, type Request, syncProject } from "../../../src/syncer/index.ts";
import { runStepTo } from "../../lib/older-record.ts";
import { downgradeMilestoneDueOnToV49 } from "../engine/record/store-fixtures.ts";
import { dir, everyList, recordedAsk, recordFile, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const raw = (number: number, dueOn: string | null, updatedAt: string) => ({ node_id: `M${number}`, number, html_url: `https://${REMOTE}/milestone/${number}`, title: `v${number}`, description: "", state: "open", updated_at: updatedAt, due_on: dueOn });

/** One forced poll of a remote with these milestones, which answers "not modified" to the tag it last gave for them. */
async function poll(milestones: ReturnType<typeof raw>[]) {
  const tag = `"${Bun.hash(JSON.stringify(milestones))}"`;
  const answer = (request: Request): Answer =>
    request.tag === tag ? { sent: true, status: 304, headers: {}, body: "" } : { sent: true, status: 200, headers: { etag: tag }, body: JSON.stringify(milestones) };
  const { ask } = recordedAsk([["/milestones", answer], ...everyList()]);
  const [outcome] = await syncProject(dir, { askFor: () => ask, force: true });
  expect(outcome).toMatchObject({ ok: true });
  return outcome as Extract<typeof outcome, { ok: true }>;
}

const held = (number: number) => withStore((store) => store.mirror.findMirrored("milestone", `M${number}`)!);

test("the reader keeps the day of GitHub's timestamp, and none for null or an answer without it", () => {
  const read = (dueOn: unknown) => toMilestone({ ...raw(1, null, "2026-12-01T00:00:00Z"), due_on: dueOn }, REMOTE).dueOn;
  expect(read("2027-01-18T00:00:00Z")).toBe("2027-01-18");
  expect(read("2027-01-18T08:00:00Z")).toBe("2027-01-18");
  expect(read(null)).toBeNull();
  expect(read(undefined)).toBeNull();
});

test("a due date comes in with a poll, and one moved or cleared on GitHub follows at the next", async () => {
  await poll([raw(1, "2027-01-18T08:00:00Z", "2026-12-01T00:00:00Z")]);
  expect(held(1).due_on).toBe("2027-01-18");
  await poll([raw(1, "2027-02-01T08:00:00Z", "2026-12-02T00:00:00Z")]);
  expect(held(1).due_on).toBe("2027-02-01");
  await poll([raw(1, null, "2026-12-03T00:00:00Z")]);
  expect(held(1).due_on).toBeNull();
});

test("the first poll after the upgrade to version 50 fills the dates of held milestones the remote shows unchanged", async () => {
  const remote = [raw(1, "2027-01-18T08:00:00Z", "2026-11-01T00:00:00Z"), raw(2, "2027-03-01T08:00:00Z", "2026-12-01T00:00:00Z")];
  await poll(remote);
  const db = new Database(recordFile());
  try {
    downgradeMilestoneDueOnToV49(db);
    runStepTo(db, 50);
    db.run("PRAGMA user_version = 50");
  } finally {
    db.close();
  }
  expect([held(1).due_on, held(2).due_on]).toEqual([null, null]);

  // The other lists' full pass is recent, but the upgrade forgot the milestones' own.
  expect((await poll(remote)).fullPass).toBe(true);
  expect([held(1).due_on, held(2).due_on]).toEqual(["2027-01-18", "2027-03-01"]);
  withStore((store) => {
    expect(store.history(held(1).id as string).at(-1)!.data).toEqual({ due_on: "2027-01-18", number: 1, url: `https://${REMOTE}/milestone/1`, remote_updated_at: "2026-11-01T00:00:00Z" });
    store.rebuildProjections();
  });
  expect(held(1).due_on).toBe("2027-01-18");
  expect(await poll(remote)).toMatchObject({ fullPass: false, count: { created: 0, updated: 0 } });
});
