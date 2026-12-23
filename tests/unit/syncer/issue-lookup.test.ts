// A tool given owner/repo#N that the record lacks brings that one issue in on the spot, on a
// made-up remote that answers as GitHub does. No network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Actor, openProjectStore, runTool, type Store, writeSetting } from "../../../src/engine/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { type Ask, remoteIssueReader, type Request, syncProject } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";
import { issueNode } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const REF = "trustmybot/tmb#7";

type Raw = Record<string, unknown> & { node_id: string; number: number };

function raw(number: number, extra: Record<string, unknown> = {}): Raw {
  return { node_id: `I_${number}`, number, title: `issue ${number}`, body: "", state: "open", type: { name: "Bug" }, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-02T00:00:00Z", html_url: `https://github.com/trustmybot/tmb/issues/${number}`, user: { login: "octocat" }, labels: [], assignees: [], ...extra };
}

const ok = (body: unknown) => readGhOutput(`HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(body)}`, "");

/** A remote holding `issues`: their own addresses, the issues list, the batched ask. `answer` overrides a direct ask. */
function remote(issues: Raw[], nodes: Record<string, unknown> = {}, answer?: () => ReturnType<typeof readGhOutput>): { ask: Ask; asked: Request[]; direct: () => string[] } {
  const asked: Request[] = [];
  const ask: Ask = async (request) => {
    asked.push(request);
    if (request.graphql !== undefined) return ok({ data: { nodes: (request.graphql.variables.ids as string[]).map((id) => ({ id, ...issueNode(null), ...(nodes[id] ?? {}) })) } });
    const one = /\/issues\/(\d+)$/.exec(request.path);
    if (one !== null) {
      if (answer !== undefined) return answer();
      const found = issues.find((issue) => issue.number === Number(one[1]));
      return found === undefined ? readGhOutput("HTTP/2.0 404 Not Found\r\n\r\n{}", "") : ok(found);
    }
    return ok(request.path.includes("/issues?") ? issues : []);
  };
  return { ask, asked, direct: () => asked.map((request) => request.path).filter((path) => /\/issues\/\d+$/.test(path)) };
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmb-issue-lookup-"));
  spawnSync("git", ["init", "-q", dir]);
  spawnSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]);
  withStore(() => undefined, true);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function withStore<T>(work: (store: Store) => T, create = false): T {
  const opened = openProjectStore(dir, { create });
  if (!opened.ok) throw opened.error;
  try {
    return work(opened.store);
  } finally {
    opened.store.close();
  }
}

/** One record tool run as `actor`, with the lookup on `ask`. */
async function call(ask: Ask, name: string, input: Record<string, unknown>, actor: Actor = PLANNER, waitMs?: number): Promise<any> {
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return await runTool(name, opened.store, actor, input, { projectDir: dir, readRemoteIssue: remoteIssueReader({ askFor: () => ask, waitMs }) });
  } finally {
    opened.store.close();
  }
}

const rows = () => withStore((store) => store.mirror.issuesNumbered(7).length);

describe("a tool given a reference the record lacks", () => {
  test("issue_get brings that issue in, with its type, and asks for no other", async () => {
    const stand = remote([raw(7), raw(8)]);
    const got = await call(stand.ask, "issue_get", { id: REF });
    expect(got.issue.title).toBe("issue 7");
    expect(got.issue.type).toBe("Bug");
    expect(stand.direct()).toEqual(["repos/trustmybot/tmb/issues/7"]);
    expect(withStore((store) => store.mirror.issuesNumbered(8))).toEqual([]);
  });

  test("issue_note, issue_history, issue_update and a link's target work at once", async () => {
    const stand = remote([raw(7), raw(8), raw(9), raw(10)]);
    expect((await call(stand.ask, "issue_note", { issue_id: REF, body: "n", kind: "note" })).body).toBe("n");
    expect((await call(stand.ask, "issue_history", { id: "trustmybot/tmb#8" })).length).toBeGreaterThan(0);
    const updated = await call(stand.ask, "issue_update", { id: "TrustMyBot/TMB#9", link: [{ kind: "blocked_by", target: "trustmybot/tmb#10" }] });
    expect(updated.changed).toEqual(["links"]);
  });

  test("task_start finds the issue, and refuses only for what comes after it", async () => {
    const stand = remote([raw(7)]);
    const started = call(stand.ask, "task_start", { issue_id: REF, kind: "code", intent: "do it", files: ["a"], criteria: ["c"] });
    await expect(started).rejects.toThrow(/strategy|base branch|commit/);
    expect(rows()).toBe(1);
  });

  test("the server's own calls bring it in", async () => {
    const stand = remote([raw(7)]);
    const session = new ToolSession(dir, "host-a", false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, undefined, undefined, undefined, undefined, remoteIssueReader({ askFor: () => stand.ask }));
    const answer = await session.call("issue_get", { id: REF });
    session.close();
    expect(answer.isError).toBeUndefined();
  });

  test("its parent the record holds is linked", async () => {
    const stand = remote([raw(5), raw(7)], { I_7: { parent: { id: "I_5" } } });
    await call(stand.ask, "issue_get", { id: "trustmybot/tmb#5" });
    const got = await call(stand.ask, "issue_get", { id: REF });
    expect(got.intent.parents.map((parent: { title: string }) => parent.title)).toEqual(["issue 5"]);
  });

  test("two lookups of the same issue at once ask once and make one row", async () => {
    const stand = remote([raw(7)]);
    const opened = openProjectStore(dir, { create: false });
    if (!opened.ok) throw opened.error;
    const context = { projectDir: dir, readRemoteIssue: remoteIssueReader({ askFor: () => stand.ask }) };
    await Promise.all([1, 2].map(() => runTool("issue_get", opened.store, PLANNER, { id: REF }, context)));
    opened.store.close();
    expect(stand.direct()).toHaveLength(1);
    expect(rows()).toBe(1);
  });
});

describe("no request is made", () => {
  async function refused(name: string, input: Record<string, unknown>, actor: Actor = PLANNER): Promise<void> {
    const stand = remote([raw(7)]);
    await expect(call(stand.ask, name, input, actor)).rejects.toThrow();
    expect(stand.asked).toEqual([]);
  }

  test("for a call the role may not make", () => refused("task_start", { issue_id: REF, kind: "code", intent: "i", files: ["a"], criteria: ["c"] }, WORKER));
  test("for a call its input refuses", async () => {
    await refused("issue_note", { issue_id: REF, body: " ", kind: "note" });
    await refused("issue_update", { id: REF });
    await refused("task_start", { issue_id: REF });
  });
  test("for a bare number or another repository", async () => {
    await refused("issue_get", { id: "#7" });
    await refused("issue_get", { id: "other/repo#7" });
  });
  test("for a call another of whose references cannot be found", async () => {
    await refused("issue_update", { id: "other/repo#1", link: [{ kind: "parent", target: REF }] });
    await refused("issue_update", { id: "01MAFRKW5C5WWXB5EFPFRBRA5Y", link: [{ kind: "parent", target: REF }] });
  });
  test("with issue sync off", async () => {
    withStore((store) => writeSetting(store, { kind: "human" }, "issue_sync", "off"));
    await refused("issue_get", { id: REF });
  });
});

describe("an answer the remote cannot give is today's, with the reason", () => {
  async function why(issues: Raw[], answer?: () => ReturnType<typeof readGhOutput>): Promise<string> {
    const stand = remote(issues, {}, answer);
    const error = (await call(stand.ask, "issue_get", { id: REF }).catch((caught) => caught)) as Error;
    expect(rows()).toBe(0);
    return error.message;
  }

  test("a number that is a pull request", async () => {
    expect(await why([raw(7, { pull_request: {}, html_url: "https://github.com/trustmybot/tmb/pull/7" })])).toMatch(/no issue trustmybot\/tmb#7 in the record.*has no issue of that number/);
  });
  test("an issue that moved to another repository", async () => {
    expect(await why([], () => ok(raw(3, { html_url: "https://github.com/trustmybot/other/issues/3" })))).toContain("moved to github.com/trustmybot/other");
  });
  test("a rate limit", async () => {
    expect(await why([], () => readGhOutput('HTTP/2.0 429 Too Many Requests\r\nRetry-After: 60\r\n\r\n{}', ""))).toContain("asked for a wait");
  });
  test("no network", async () => {
    expect(await why([], () => readGhOutput("", "dial tcp: no such host"))).toContain("no such host");
  });
  test("a remote that does not answer in time", async () => {
    const silent: Ask = () => new Promise(() => undefined);
    await expect(call(silent, "issue_get", { id: REF }, PLANNER, 20)).rejects.toThrow("did not answer within");
  });
});

test("the poll after a fetch keeps its place and still links the parent the fetch lacked", async () => {
  const stand = remote([raw(5), raw(7)], { I_7: { parent: { id: "I_5" } } });
  await call(stand.ask, "issue_get", { id: REF });
  expect(withStore((store) => store.mirror.syncRows("github.com/trustmybot/tmb").filter((row) => row.list !== "details"))).toEqual([]);
  const [outcome] = await syncProject(dir, { askFor: () => stand.ask });
  expect(outcome?.ok).toBe(true);
  const got = await call(stand.ask, "issue_get", { id: REF });
  expect(got.intent.parents.map((parent: { title: string }) => parent.title)).toEqual(["issue 5"]);
});
