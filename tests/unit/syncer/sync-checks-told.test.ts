// A check suite finishing on a pull request of tmb's own work: the listener's fold of that pull
// request writes its finished checks as an event, once, which the planner is told from. The fold here
// is the one a listener's event runs (foldPullRequest). No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Actor } from "../../../src/engine/index.ts";
import { type Answer, foldPullRequest } from "../../../src/syncer/index.ts";
import { graphqlStandIn, openedStore, pullRequestNode, recordedAsk, setUpEachTest, withStore } from "./sync-fixtures.ts";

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
  expect(await foldPullRequest(openedStore(), ".", REPO, ask, 2, { now: () => new Date("2026-11-30T00:00:00Z") })).toEqual({ ok: true, state: "open" });
}

/** The checks each event of the pull request's row set, oldest first, with the head commit the record held then. */
const checksWritten = () =>
  withStore((store) => {
    let head: unknown = null;
    return store.history(store.mirror.pullRequestAt(URL)!.id as string).flatMap(({ data }) => {
      head = data.head_commit ?? head;
      return "checks" in data && data.checks !== null ? [[head, data.checks]] : [];
    });
  });

/** The feature branch feat/ci with the pull request tmb opened for it: a row with its address and no remote id yet. */
function tmbOpenedPullRequest(): void {
  withStore((store) => {
    const id = store.createFeature(PLANNER, { name: "feat/ci", baseBranch: "dev", baseCommit: "abc1234" });
    store.updateFeature(PLANNER, id, { prUrl: URL, state: "pr_open" });
  });
}

describe("checks finishing on tmb's pull request, through the syncer's fold", () => {
  test("checks: a pull request tmb opened whose checks finished before its first fold gets an event that sets them", async () => {
    tmbOpenedPullRequest();
    await foldWithChecks("SUCCESS");
    expect(checksWritten()).toEqual([["abc1234", "success"]]);
  });

  test("checks: a new head whose run ends as the last head's did is written again, once per head", async () => {
    tmbOpenedPullRequest();
    await foldWithChecks("SUCCESS", "aaa1111");
    // A push to the pull request whose checks already passed when it is first folded: no pending fold between.
    await foldWithChecks("SUCCESS", "bbb2222");
    expect(checksWritten()).toEqual([["aaa1111", "success"], ["bbb2222", "success"]]);
    expect(withStore((store) => store.mirror.pullRequestAt(URL))).toMatchObject({ head_commit: "bbb2222", checks: "success" });
  });

  test("checks: a failure at a new head after a failure is written again", async () => {
    tmbOpenedPullRequest();
    await foldWithChecks("FAILURE", "aaa1111");
    await foldWithChecks("FAILURE", "bbb2222");
    expect(checksWritten()).toEqual([["aaa1111", "failure"], ["bbb2222", "failure"]]);
  });
});
