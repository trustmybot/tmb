// A listener's fold of one pull request (trustmybot/tmb#70) keeps what an earlier poll's batched
// ask missed on the details row, so the next poll still asks for it. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { emptySyncRow, openProjectStore } from "../../../src/engine/index.ts";
import { type Answer, foldPullRequest } from "../../../src/syncer/index.ts";
import { DETAILS_ROW } from "../../../src/syncer/sync.ts";
import { dir, graphqlStandIn, pullRequestNode, recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };

// Pull request 2 as GitHub's REST API gives one pull request.
const pull: Answer = {
  sent: true,
  status: 200,
  headers: {},
  body: JSON.stringify({
    html_url: "https://github.com/trustmybot/tmb/pull/2",
    node_id: "P2",
    number: 2,
    title: "Mirror",
    body: "",
    state: "open",
    merged_at: null,
    draft: false,
    user: { login: "octocat" },
    head: { sha: "abc1234", ref: "feat/mirror", repo: { full_name: "trustmybot/tmb" } },
    base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } },
    labels: [],
    assignees: [],
    created_at: "2026-11-26T00:00:00Z",
    updated_at: "2026-11-27T00:00:00Z",
  }),
};

const leftover = [{ kind: "issue", remoteId: "I9", close: true }];
const seedResume = () => withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, DETAILS_ROW), resume: JSON.stringify(leftover) }));
const resume = () => withStore((store) => JSON.parse(store.mirror.syncRows(REMOTE).find((row) => row.list === DETAILS_ROW)?.resume ?? "null"));
const fold = (graphql: Parameters<typeof recordedAsk>[0][number][1]) => {
  const recorded = recordedAsk([["graphql", graphql], ["/pulls/2", pull]]);
  return { recorded, done: foldOnOwnStore(recorded.ask) };
};

// The store stays open until the fold's promise settles, as the listener keeps its own.
async function foldOnOwnStore(ask: Parameters<typeof foldPullRequest>[3]) {
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return await foldPullRequest(opened.store, ".", REPO, ask, 2, { now: () => new Date("2026-11-30T00:00:00Z") });
  } finally {
    opened.store.close();
  }
}

describe("a listener's fold of a pull request not yet held", () => {
  test("keeps the poll's leftover items on the details row, with their close, and does not ask the remote about them", async () => {
    seedResume();
    const { recorded, done } = fold(graphqlStandIn({ P2: pullRequestNode() }));
    expect(await done).toEqual({ ok: true, state: "open" });
    expect(recorded.asked.filter((request) => request.path === "graphql").map((request) => request.graphql!.variables.ids)).toEqual([["P2"]]);
    expect(resume()).toEqual(leftover);
  });

  test("a failed batched ask keeps both the leftover and the pull request it missed", async () => {
    seedResume();
    const down: Answer = { sent: true, status: 502, headers: {}, body: JSON.stringify({ message: "Bad Gateway" }) };
    const { done } = fold(down);
    expect(await done).toEqual({ ok: true, state: "open" });
    expect(resume()).toEqual([...leftover, { kind: "pull_request", remoteId: "P2", close: false }]);
  });

  test("the leftover is kept beside the pull request before the batched ask, so a fold given up during it loses neither", async () => {
    seedResume();
    let seen: unknown = undefined;
    const { done } = fold((request) => {
      seen = resume();
      return graphqlStandIn({ P2: pullRequestNode() })(request);
    });
    expect(await done).toEqual({ ok: true, state: "open" });
    expect(seen).toEqual([...leftover, { kind: "pull_request", remoteId: "P2", close: false }]);
  });
});
