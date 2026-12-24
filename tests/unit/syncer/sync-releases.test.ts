// A repo's releases and tags in the record: read only while sync.releases is on, page by page, resumed when cut
// short, and asked for again only when the first page changed or a week passed.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, type Request, syncProject } from "../../../src/syncer/index.ts";
import saved from "./fixtures/releases.json";
import { dir, everyList, openedStore, queryRecord, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

type Raw = Record<string, unknown>;
const DAY = 24 * 60 * 60_000;
let clock: number;
beforeEach(() => {
  clock = Date.parse("2026-12-23T00:00:00Z");
});

/** A list answered `size` items a page, "not modified" to the tag of its first page. */
function paged(items: Raw[], size = 100): (request: Request) => Answer {
  return (request) => {
    const page = Number(/[?&]page=(\d+)/.exec(request.path)?.[1] ?? 1);
    const shown = items.slice((page - 1) * size, page * size);
    const etag = `"${Bun.hash(JSON.stringify(shown))}"`;
    if (request.tag === etag) return { sent: true, status: 304, headers: {}, body: "" };
    const next: Record<string, string> = page * size < items.length ? { link: `<https://api.github.com/${request.path.replace(/&page=\d+/, "")}&page=${page + 1}>; rel="next"` } : {};
    return { sent: true, status: 200, headers: { etag, ...next }, body: JSON.stringify(shown) };
  };
}

/** One forced poll; returns its outcome and the release and tag requests it made, each as `list` or `list page N`, with `?` when it asked "has anything changed?". */
async function poll(remote: { releases: Raw[]; tags: Raw[] }, options: { size?: number; pageLimit?: number } = {}) {
  const { ask, asked } = recordedAsk([["/releases", paged(remote.releases, options.size)], ["/tags", paged(remote.tags, options.size)], ...everyList()]);
  const [outcome] = await syncProject(dir, { askFor: () => ask, force: true, now: () => new Date(clock), pageLimit: options.pageLimit });
  expect(outcome).toMatchObject({ ok: true });
  clock += 60 * 60_000;
  const requests = asked.flatMap((request) => {
    const list = /\/(releases|tags)\?/.exec(request.path)?.[1];
    const page = /[?&]page=(\d+)/.exec(request.path)?.[1];
    return list === undefined ? [] : [`${list}${page === undefined ? "" : ` page ${page}`}${request.tag ? "?" : ""}`];
  });
  return { outcome: outcome as Extract<typeof outcome, { ok: true }>, requests };
}

const rows = () => queryRecord("SELECT * FROM releases ORDER BY tag_name");
const live = () => queryRecord("SELECT tag_name FROM releases WHERE remote_gone_at IS NULL ORDER BY tag_name").map((row) => row.tag_name);
const tags = (count: number): Raw[] => Array.from({ length: count }, (_, n) => ({ name: `t${count - n}`, commit: { sha: `c${count - n}` } }));

test("with sync.releases unset or off, no release or tag is asked for", async () => {
  expect((await poll(saved)).requests).toEqual([]);
  set("sync", { releases: { enabled: false } });
  expect((await poll(saved)).requests).toEqual([]);
  clock += 8 * DAY;
  expect((await poll(saved)).requests).toEqual([]);
  expect(rows()).toEqual([]);
});

describe("with sync.releases on", () => {
  beforeEach(() => set("sync", { releases: { enabled: true } }));

  test("each release and tag is stored with name, commit, time and prerelease flag, and a rebuild gives the same rows", async () => {
    expect((await poll(saved)).requests).toEqual(["releases", "tags"]);
    const stored = rows();
    expect(stored).toMatchObject([
      { tag_name: "v0.9.0", name: null, commit_sha: "0909090", published_at: null, prerelease: null, remote_id: null },
      { tag_name: "v1.0.0", name: null, commit_sha: "a1a1a1a", target_branch: "main", draft: 0, prerelease: 0, remote_created_at: "2026-12-01T08:00:00Z", published_at: "2026-12-01T09:00:00Z", remote_id: "RE_1" },
      {
        tag_name: "v1.1.0-rc.1", name: "1.1 release candidate", commit_sha: "b2b2b2b", target_branch: "main", draft: 0, prerelease: 1, remote_created_at: "2026-12-10T08:00:00Z", published_at: "2026-12-10T09:00:00Z",
        url: "https://github.com/trustmybot/tmb/releases/tag/v1.1.0-rc.1", remote_author: "octocat", remote_id: "RE_2", remote_updated_at: "2026-12-10T09:05:00Z", remote_gone_at: null,
      },
    ]);
    expect(withStore((store) => store.history(stored[2]!.id)[0]!.actor)).toEqual({ kind: "tmb", source: "syncer", remote: "octocat" });
    openedStore().rebuildProjections();
    expect(rows()).toEqual(stored);
  });

  test("nothing changed costs two conditional requests and writes nothing; a changed release has its tag read too", async () => {
    await poll(saved);
    const again = await poll(saved);
    expect(again).toMatchObject({ requests: ["releases?", "tags?"], outcome: { count: { created: 0, updated: 0 } } });
    const published = { ...saved.releases[0]!, node_id: "RE_3", tag_name: "v0.9.0", name: "Late" };
    expect((await poll({ releases: [published, ...saved.releases], tags: saved.tags })).requests).toEqual(["releases?", "tags"]);
    expect(rows()).toMatchObject([{ tag_name: "v0.9.0", name: "Late", commit_sha: "0909090", remote_id: "RE_3" }, {}, {}]);
  });

  test("a deleted release is marked gone, and its row stays", async () => {
    await poll(saved);
    await poll({ releases: saved.releases.slice(1), tags: saved.tags.slice(1) });
    expect(live()).toEqual(["v0.9.0", "v1.0.0"]);
    expect(rows()).toHaveLength(3);
  });

  test("a list cut short is carried on at the next poll, marking nothing gone", async () => {
    const remote = { releases: [], tags: tags(5) };
    expect(await poll(remote, { size: 2, pageLimit: 2 })).toMatchObject({ requests: ["releases", "tags", "tags page 2"], outcome: { incomplete: ["tags"] } });
    expect(live()).toEqual(["t2", "t3", "t4", "t5"]);
    expect(await poll(remote, { size: 2, pageLimit: 2 })).toMatchObject({ requests: ["releases?", "tags page 3"], outcome: { incomplete: [] } });
    expect(live()).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    expect((await poll(remote, { size: 2, pageLimit: 2 })).requests).toEqual(["releases?", "tags?"]);
  });

  test("a change past the first page comes in once a week passed, when both lists are read whole", async () => {
    await poll({ releases: [], tags: tags(3) }, { size: 2 });
    const fewer = { releases: [], tags: tags(3).slice(0, 2) };
    expect((await poll({ releases: [], tags: tags(3) }, { size: 2 })).requests).toEqual(["releases?", "tags?"]);
    clock += 8 * DAY;
    expect((await poll(fewer, { size: 2 })).requests).toEqual(["releases", "tags"]);
    expect(live()).toEqual(["t2", "t3"]);
  });

  test("where each list stopped is kept in sync_state, and turned off neither is asked for again", async () => {
    await poll(saved);
    expect(withStore((store) => store.mirror.syncRows(REMOTE)).filter((row) => ["releases", "tags"].includes(row.list))).toMatchObject([{ resume: null, lastError: null }, { resume: null, lastError: null }]);
    set("sync", { releases: { enabled: false } });
    expect((await poll({ releases: [], tags: [] })).requests).toEqual([]);
    expect(live()).toHaveLength(3);
  });
});
