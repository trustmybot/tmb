// A check suite finishing on a pull request of tmb's own work reaches the planner: the listener's
// fold of that pull request writes its finished checks as an event, and takeOutsideChanges tells
// it once. The fold here is the one a listener's event runs (foldPullRequest). No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Actor, openProjectStore, takeOutsideChanges } from "../../../src/engine/index.ts";
import { type Answer, foldPullRequest } from "../../../src/syncer/index.ts";
import { dir, graphqlStandIn, pullRequestNode, recordedAsk, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const URL = "https://github.com/trustmybot/tmb/pull/2";

/** Pull request 2 as GitHub's REST API gives it at head commit `head`: open, its updated_at unmoved by a check suite. */
const pullAt = (head: string): Answer => ({
  sent: true,
  status: 200,
  headers: {},
  body: JSON.stringify({
    html_url: URL,
    node_id: "P2",
    number: 2,
    title: "Mirror",
    body: "",
    state: "open",
    merged_at: null,
    draft: false,
    user: { login: "octocat" },
    head: { sha: head, ref: "feat/ci", repo: { full_name: "trustmybot/tmb" } },
    base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
    labels: [],
    assignees: [],
    created_at: "2026-11-26T00:00:00Z",
    updated_at: "2026-11-27T00:00:00Z",
  }),
});

/** The fold a listener runs on an event, with the remote's checks as `checks` (GitHub's upper-case word, or null) at head commit `head`. */
async function foldWithChecks(checks: string | null, head = "abc1234"): Promise<void> {
  const { ask } = recordedAsk([
    ["graphql", graphqlStandIn({ P2: pullRequestNode({ checks }) })],
    ["/pulls/2", pullAt(head)],
  ]);
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    expect(await foldPullRequest(opened.store, ".", REPO, ask, 2, { now: () => new Date("2026-11-30T00:00:00Z") })).toEqual({ ok: true, state: "open" });
  } finally {
    opened.store.close();
  }
}

const told = () => withStore((store) => takeOutsideChanges(store));
const listed = (text: string) => text.split("\n").filter((line) => line.startsWith("- "));

/** The feature branch feat/ci with the pull request tmb opened for it: a row with its address and no remote id yet. */
function tmbOpenedPullRequest(): void {
  withStore((store) => {
    const id = store.createFeature(PLANNER, { name: "feat/ci", baseBranch: "dev", baseCommit: "abc1234" });
    store.updateFeature(PLANNER, id, { prUrl: URL, state: "pr_open" });
  });
}

describe("checks finishing on tmb's pull request, through the syncer's fold", () => {
  test("checks: a check suite finishing turns pending into success in one event the planner is told of once", async () => {
    tmbOpenedPullRequest();
    await foldWithChecks("PENDING");
    told();
    await foldWithChecks("SUCCESS");
    expect(withStore((store) => store.mirror.pullRequestAt(URL))).toMatchObject({ remote_id: "P2", checks: "success" });
    expect(listed(told())).toEqual([expect.stringContaining(`- pull request #2 ${URL} (feature branch feat/ci): checks passed, read by tmb's syncer at`)]);
    // An event with nothing new folds nothing and tells nothing.
    await foldWithChecks("SUCCESS");
    expect(told()).toBe("");
  });

  test("checks: a failure is told with the remote's word, and a re-run back to pending is not told", async () => {
    tmbOpenedPullRequest();
    await foldWithChecks("PENDING");
    told();
    await foldWithChecks("FAILURE");
    expect(listed(told())).toEqual([expect.stringContaining(`(feature branch feat/ci): checks failed: "failure"`)]);
    await foldWithChecks("PENDING");
    expect(told()).toBe("");
    await foldWithChecks("FAILURE");
    expect(listed(told())).toEqual([expect.stringContaining(`checks failed: "failure"`)]);
  });

  test("checks: a pull request tmb opened whose checks finished before its first fold is told once, not missed", async () => {
    tmbOpenedPullRequest();
    told();
    await foldWithChecks("SUCCESS");
    expect(listed(told())).toEqual([expect.stringContaining(`- pull request #2 ${URL} (feature branch feat/ci): checks passed`)]);
    expect(told()).toBe("");
  });

  test("checks: a new head whose run ends as the last head's did is told again, once per head", async () => {
    tmbOpenedPullRequest();
    told();
    await foldWithChecks("SUCCESS", "aaa1111");
    // A push to the pull request whose checks already passed when it is first folded: no pending fold between.
    await foldWithChecks("SUCCESS", "bbb2222");
    const lines = listed(told());
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toContain(`- pull request #2 ${URL} (feature branch feat/ci): checks passed`);
    expect(withStore((store) => store.mirror.pullRequestAt(URL))).toMatchObject({ head_commit: "bbb2222", checks: "success" });
  });

  test("checks: a failure at a new head after a failure is told again", async () => {
    tmbOpenedPullRequest();
    told();
    await foldWithChecks("FAILURE", "aaa1111");
    await foldWithChecks("FAILURE", "bbb2222");
    expect(listed(told())).toEqual([expect.stringContaining(`checks failed: "failure"`), expect.stringContaining(`checks failed: "failure"`)]);
  });

  test("checks: a fold with the same head and the same checks tells nothing and writes no event", async () => {
    tmbOpenedPullRequest();
    await foldWithChecks("SUCCESS", "aaa1111");
    told();
    const events = () => withStore((store) => store.history(String(store.mirror.pullRequestAt(URL)!.id)).length);
    const before = events();
    await foldWithChecks("SUCCESS", "aaa1111");
    expect(told()).toBe("");
    expect(events()).toBe(before);
  });
});
