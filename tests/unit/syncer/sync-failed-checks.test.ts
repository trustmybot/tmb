import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, type Ask, foldPullRequest, syncProject } from "../../../src/syncer/index.ts";
import { dir, everyList, nothingChanged, recordedAsk, setUpEachTest, withStore } from "./sync-fixtures.ts";
import { openProjectStore } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const repo = { host: "github.com", owner: "trustmybot", name: "tmb" };
const pull = {
  node_id: "P2", number: 2, html_url: "https://github.com/trustmybot/tmb/pull/2",
  title: "CI", body: "", state: "open", user: { login: "octocat" },
  head: { sha: "new", ref: "feature" }, base: { ref: "main" },
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
};
const response = (body: unknown, next = false): Answer => ({
  sent: true, status: 200, headers: next ? { link: '<https://api.github.com/next>; rel="next"' } : {}, body: JSON.stringify(body),
});
const run = (id: number, sha: string, conclusion: string) => ({
  id, head_sha: sha, name: "build", conclusion, completed_at: "2026-01-03T00:00:00Z",
  html_url: `https://github.com/trustmybot/tmb/actions/runs/${id}`,
});

describe("failed pull request checks", () => {
  test("polls unchanged PRs, retains failures across commits and reruns, and retries a partial read", async () => {
    let phase = 0;
    let requests = 0;
    const ask: Ask = async (request) => {
      const path = request.path;
      if (path.includes("/pulls/2/commits?")) {
        requests++;
        return response([{ sha: "old" }, { sha: "new" }]);
      }
      if (path.includes("/check-runs?")) {
        requests++;
        if (phase === 0 && path.includes("/new/")) return { sent: false, why: "no_network", said: "offline" };
        if (path.includes("/old/") && path.includes("page=1") && !path.includes("page=2")) {
          return response({ check_runs: [run(1, "old", "failure"), run(2, "old", "success")] }, true);
        }
        if (path.includes("/old/")) return response({ check_runs: [run(3, "old", "timed_out")] });
        return response({ check_runs: [run(4, "new", "failure"), run(5, "new", "skipped")] });
      }
      if (path.includes("/pulls?") && phase === 0) return response([pull]);
      if (path.includes("graphql")) return response({ data: { nodes: [] } });
      return recordedAsk(phase === 0 ? everyList() : nothingChanged()).ask(request);
    };
    const poll = () => syncProject(dir, { askFor: () => ask, force: true });
    expect((await poll())[0]).toMatchObject({ ok: true });
    const checks = () => withStore((store) => {
      const pr = store.mirror.findMirrored("pull_request", "P2")!;
      return store.listFailedPullRequestChecks(pr.id);
    });
    expect(checks().map((check) => check.remoteRunId).sort()).toEqual(["1", "3"]);
    phase = 1;
    expect((await poll())[0]).toMatchObject({ ok: true, changed: false });
    expect(checks().map((check) => check.remoteRunId).sort()).toEqual(["1", "3", "4"]);
    expect(checks()).toEqual(expect.arrayContaining([
      expect.objectContaining({ headCommit: "old", name: "build", conclusion: "failure", url: expect.stringContaining("/1") }),
      expect.objectContaining({ headCommit: "new", conclusion: "failure" }),
    ]));
    await poll();
    expect(checks()).toHaveLength(3);
    expect(requests).toBeLessThanOrEqual(36);
  });

  test("focused reads collect checks even when the PR is closed", async () => {
    const ask: Ask = async (request) => {
      if (request.path.includes("/pulls/2/commits?")) return response([{ sha: "old" }]);
      if (request.path.includes("/check-runs?")) return response({ check_runs: [run(1, "old", "failure")] });
      if (request.path.includes("/pulls/2")) return response({ ...pull, state: "closed" });
      return response({ data: { nodes: [] } });
    };
    const opened = openProjectStore(dir, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      expect(await foldPullRequest(opened.store, ".", repo, ask, 2)).toEqual({ ok: true, state: "closed" });
      const pr = opened.store.mirror.findMirrored("pull_request", "P2")!;
      expect(opened.store.listFailedPullRequestChecks(pr.id)).toHaveLength(1);
    } finally {
      opened.store.close();
    }
  });

  test("checks the current head first when the commits endpoint omits it, then resumes history", async () => {
    let head = "first";
    const paths: string[] = [];
    const ask: Ask = async (request) => {
      paths.push(request.path);
      if (request.path.includes("/pulls/2/commits?")) {
        return response(Array.from({ length: 100 }, (_, index) => ({ sha: `old-${index}` })), true);
      }
      if (request.path.includes("/check-runs?")) {
        const sha = request.path.split("/commits/")[1]!.split("/")[0]!;
        return response({ check_runs: [run(sha === "first" ? 101 : sha === "second" ? 102 : Number(sha.split("-")[1]) + 1, sha, "failure")] });
      }
      if (request.path.includes("/pulls/2")) return response({ ...pull, head: { ...pull.head, sha: head } });
      return response({ data: { nodes: [] } });
    };
    const opened = openProjectStore(dir, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      const fold = () => foldPullRequest(opened.store, ".", repo, ask, 2);
      await fold();
      const pr = opened.store.mirror.findMirrored("pull_request", "P2")!;
      const checks = () => opened.store.listFailedPullRequestChecks(pr.id);
      expect(checks()).toEqual(expect.arrayContaining([expect.objectContaining({ headCommit: "first" }), expect.objectContaining({ headCommit: "old-0" })]));
      const firstHistory = paths.findIndex((path) => path.includes("/commits?"));
      expect(paths.findIndex((path) => path.includes("/first/check-runs"))).toBeLessThan(firstHistory);
      head = "second";
      paths.length = 0;
      await fold();
      expect(checks()).toEqual(expect.arrayContaining([expect.objectContaining({ headCommit: "second" }), expect.objectContaining({ headCommit: "old-6" })]));
      expect(paths.filter((path) => path.includes("/commits?")).length).toBeLessThanOrEqual(1);
      expect(paths.filter((path) => path.includes("/check-runs?")).length).toBeLessThanOrEqual(12);
    } finally { opened.store.close(); }
  });

  test("rejects mismatched SHAs and explicitly unrelated pull requests", async () => {
    const ask: Ask = async (request) => {
      if (request.path.includes("/pulls/2/commits?")) return response([]);
      if (request.path.includes("/check-runs?")) return response({ check_runs: [
        run(1, "wrong", "failure"),
        { ...run(2, "new", "failure"), pull_requests: [{ number: 99 }] },
        { ...run(3, "new", "failure"), pull_requests: [] },
        { ...run(4, "new", "failure"), pull_requests: [{ number: 99 }, { number: 2 }] },
        run(5, "new", "failure"),
      ] });
      if (request.path.includes("/pulls/2")) return response(pull);
      return response({ data: { nodes: [] } });
    };
    const opened = openProjectStore(dir, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      await foldPullRequest(opened.store, ".", repo, ask, 2);
      const pr = opened.store.mirror.findMirrored("pull_request", "P2")!;
      expect(opened.store.listFailedPullRequestChecks(pr.id).map((check) => check.remoteRunId).sort()).toEqual(["3", "4", "5"]);
    } finally { opened.store.close(); }
  });

  test("bounds each refresh and resumes long histories after a rate limit", async () => {
    let time = new Date("2026-01-04T00:00:00Z");
    let limited = false;
    let calls = 0;
    const ask: Ask = async (request) => {
      if (request.path.includes("/pulls/2/commits?")) {
        calls++;
        return response(Array.from({ length: 20 }, (_, index) => ({ sha: String(index) })));
      }
      if (request.path.includes("/check-runs?")) {
        calls++;
        if (!limited && request.path.includes("/3/")) {
          limited = true;
          return { sent: true, status: 429, headers: { "retry-after": "60" }, body: "" };
        }
        const sha = request.path.split("/commits/")[1]!.split("/")[0]!;
        return response({ check_runs: [run(Number(sha) + 1, sha, "failure")] });
      }
      if (request.path.includes("/pulls/2")) return response(pull);
      return response({ data: { nodes: [] } });
    };
    const opened = openProjectStore(dir, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      const fold = () => foldPullRequest(opened.store, ".", repo, ask, 2, { now: () => time });
      await fold();
      expect(limited).toBe(true);
      expect(calls).toBeLessThanOrEqual(12);
      const before = calls;
      expect(await fold()).toMatchObject({ ok: false, cannot: "too_soon" });
      expect(calls).toBe(before);
      time = new Date(time.getTime() + 61_000);
      for (let index = 0; index < 5; index++) {
        const start = calls;
        await fold();
        expect(calls - start).toBeLessThanOrEqual(12);
      }
      const pr = opened.store.mirror.findMirrored("pull_request", "P2")!;
      expect(opened.store.listFailedPullRequestChecks(pr.id)).toHaveLength(20);
    } finally {
      opened.store.close();
    }
  });
});
