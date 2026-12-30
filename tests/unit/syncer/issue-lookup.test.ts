// The reader that brings one issue the record lacks in from its remote on the spot, on a made-up
// remote that answers as GitHub does. No network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { type Ask, remoteIssueReader, type Request, syncProject } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { issueNode } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);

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

let record: TestRecord;
let dir: string;

beforeEach(() => {
  record = openRecord();
  dir = record.dir;
  spawnSync("git", ["init", "-q", dir]);
  spawnSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]);
});

afterEach(() => record.close());

/** What the reader answers for issue `number` of the project's remote: null once it is brought in, else why not. */
function lookUp(ask: Ask, number: number, options: { reader?: ReturnType<typeof remoteIssueReader>; waitMs?: number } = {}): Promise<string | null> {
  const read = options.reader ?? remoteIssueReader({ askFor: () => ask, waitMs: options.waitMs });
  return read(record.store, { repo: { path: ".", dir }, remote: { host: "github.com", owner: "trustmybot", name: "tmb" }, number, openOnly: true });
}

const held = (number: number) => record.store.mirror.issuesNumbered(number).map((found) => record.store.getIssue(found.id)!);
const parentsOf = (number: number) => record.store.parentsOf(held(number)[0]!.id, 1).map((parent) => parent.title);

describe("a lookup", () => {
  test("brings that issue in, with its type, and asks for no other", async () => {
    const stand = remote([raw(7), raw(8)]);
    expect(await lookUp(stand.ask, 7)).toBeNull();
    expect(held(7)).toMatchObject([{ title: "issue 7", type: "Bug" }]);
    expect(stand.direct()).toEqual(["repos/trustmybot/tmb/issues/7"]);
    expect(held(8)).toEqual([]);
  });

  test("links its parent the record holds", async () => {
    const stand = remote([raw(5), raw(7)], { I_7: { parent: { id: "I_5" } } });
    await lookUp(stand.ask, 5);
    await lookUp(stand.ask, 7);
    expect(parentsOf(7)).toEqual(["issue 5"]);
  });

  test("of the same issue twice at once asks once and makes one row", async () => {
    const stand = remote([raw(7)]);
    const reader = remoteIssueReader({ askFor: () => stand.ask });
    await Promise.all([1, 2].map(() => lookUp(stand.ask, 7, { reader })));
    expect(stand.direct()).toHaveLength(1);
    expect(held(7)).toHaveLength(1);
  });
});

describe("an answer the remote cannot give names the reason and brings nothing in", () => {
  async function why(issues: Raw[], answer?: () => ReturnType<typeof readGhOutput>): Promise<string> {
    const stand = remote(issues, {}, answer);
    const reason = await lookUp(stand.ask, 7);
    expect(held(7)).toEqual([]);
    return reason!;
  }

  test("an open issue while only closed ones are copied", async () => {
    record.set("sync", { issues: { state: "closed" } });
    expect(await why([raw(7)])).toContain("copies closed issues only");
  });
  test("a number that is a pull request", async () => {
    expect(await why([raw(7, { pull_request: {}, html_url: "https://github.com/trustmybot/tmb/pull/7" })])).toContain("has no issue of that number");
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
    expect(await lookUp(silent, 7, { waitMs: 20 })).toContain("did not answer within");
  });
});

test("the poll after a lookup keeps its place and still links the parent the lookup lacked", async () => {
  const stand = remote([raw(5), raw(7)], { I_7: { parent: { id: "I_5" } } });
  await lookUp(stand.ask, 7);
  expect(record.store.mirror.syncRows("github.com/trustmybot/tmb").filter((row) => row.list !== "details")).toEqual([]);
  const [outcome] = await syncProject(dir, { askFor: () => stand.ask });
  expect(outcome?.ok).toBe(true);
  expect(parentsOf(7)).toEqual(["issue 5"]);
});
