// The read of a repo's labels, issue types, issue fields and open milestones, from recorded
// answers, and the kept row of the last read. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { settingsFromRemoteLists, validateSetting } from "../../../src/engine/index.ts";
import { type Answer, keepRemoteLists, keptOf, keptRemoteLists, readRemoteLists, REMOTE_LISTS_ROW, type Request } from "../../../src/syncer/index.ts";
import { lastSynced } from "../../../src/cli/commands/doctor/index.ts";
import { recordedAsk, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };

const said = (body: unknown, status = 200): Answer => ({ sent: true, status, headers: {}, body: JSON.stringify(body) });
const labelsPage = (names: string[], next: string | null = null) => ({ nodes: names.map((name) => ({ name, description: `${name}.` })), pageInfo: { hasNextPage: next !== null, endCursor: next } });
const repository = (labels: string[], rest: Record<string, unknown> = {}) => ({
  labels: labelsPage(labels),
  issueTypes: { nodes: [{ name: "Bug", description: "Broken.", isEnabled: true }, { name: "Old", description: null, isEnabled: false }] },
  issueFields: { nodes: [{ name: "Size", options: [{ name: "S" }] }, { name: "Due" }] },
  milestones: { totalCount: 1 },
  ...rest,
});

async function read(answer: (request: Request) => Answer) {
  const { ask, asked } = recordedAsk([["graphql", answer]]);
  return { got: await readRemoteLists({ repo: REPO, ask }), asked };
}

async function listsOf(answer: (request: Request) => Answer) {
  const { got } = await read(answer);
  if (!got.ok) throw new Error(got.why);
  return got.lists;
}

const has = (request: Request, field: string) => request.graphql!.query.includes(`${field}(`);

describe("the read", () => {
  test("asks one GraphQL query per page of labels, and only queries", async () => {
    const { got, asked } = await read((request) =>
      request.graphql!.variables.after === null
        ? said({ data: { repository: repository(["a"], { labels: labelsPage(["a"], "next") }) } })
        : said({ data: { repository: { labels: labelsPage(["b"]) } } }),
    );
    expect(got).toEqual({
      ok: true,
      lists: {
        labels: [{ name: "a", description: "a." }, { name: "b", description: "b." }],
        types: [{ name: "Bug", description: "Broken." }],
        fields: [{ name: "Size", options: ["S"] }, { name: "Due", options: [] }],
        openMilestone: true,
      },
    });
    expect(asked.map((request) => request.graphql!.variables.after)).toEqual([null, "next"]);
    expect(asked.every((request) => request.path === "graphql" && /^\s*query\b/.test(request.graphql!.query) && !/\bmutation\b/.test(request.graphql!.query))).toBe(true);
  });

  test("gives the labels when a server has no issueTypes or issueFields field, and leaves those null", async () => {
    const lists = await listsOf((request) => {
      if (has(request, "issueTypes")) return said({ errors: [{ message: "Field 'issueTypes' doesn't exist on type 'Repository'", extensions: { code: "undefinedField", typeName: "Repository", fieldName: "issueTypes" } }] });
      if (has(request, "issueFields")) return said({ errors: [{ message: "No such type IssueFieldCommon, so it can't be a fragment condition" }] });
      return said({ data: { repository: { labels: labelsPage(["a"]), milestones: { totalCount: 0 } } } });
    });
    expect(lists).toEqual({ labels: [{ name: "a", description: "a." }], types: null, fields: null, openMilestone: false });
  });

  test("drops only the field the server refuses", async () => {
    const lists = await listsOf((request) =>
      has(request, "issueFields") ? said({ errors: [{ message: "Field 'issueFields' doesn't exist on type 'Repository'" }] }) : said({ data: { repository: repository(["a"], { issueFields: undefined }) } }),
    );
    expect(lists.fields).toBeNull();
    expect(lists.types).toEqual([{ name: "Bug", description: "Broken." }]);
  });

  test("reads a null with no error as the repo having none", async () => {
    const lists = await listsOf(() => said({ data: { repository: repository(["a"], { issueTypes: null, issueFields: null }) } }));
    expect(lists).toMatchObject({ types: [], fields: [] });
  });

  test("reads a field the repo refuses as null, never as empty", async () => {
    const lists = await listsOf(() =>
      said({ data: { repository: repository(["a"], { issueTypes: null, issueFields: { nodes: [null] } }) }, errors: [{ type: "FORBIDDEN", path: ["repository", "issueTypes"], message: "no" }, { type: "FORBIDDEN", path: ["repository", "issueFields", "nodes", 0], message: "no" }] }),
    );
    expect(lists).toMatchObject({ types: null, fields: null });
  });

  test("says why it failed and throws nothing", async () => {
    const why = async (answer: (request: Request) => Answer) => {
      const { got } = await read(answer);
      if (got.ok) throw new Error("expected a failure");
      return `${got.cannot}: ${got.why}`;
    };
    expect(await why(() => ({ sent: false, why: "no_network", said: "gh timed out" }))).toBe("no_network: gh timed out");
    expect(await why(() => said({ message: "Bad credentials" }, 401))).toContain("no_sign_in");
    expect(await why(() => said({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository" }] }))).toContain("Could not resolve");
    expect(await why(() => said({ errors: [{ type: "RATE_LIMITED", message: "slow" }] }))).toContain("rate_limited");
    expect(await why(() => said({ data: { repository: repository([], { labels: null }) } }))).toContain("labels");
    expect(await why(() => said({ data: { repository: repository([], { labels: labelsPage(["a"], "again") }) } }))).toContain("labels");
    expect(await why(() => { throw new Error("boom"); })).toBe("failed: boom");
    expect((await readRemoteLists({ repo: null, ask: async () => said({}) })).ok).toBe(false);
  });

  test("converts a repo with its own labels, a stock one, tmb's and one that refuses types and fields", async () => {
    const convert = async (labels: string[], refused = false) => {
      const lists = await listsOf((request) =>
        refused && (has(request, "issueTypes") || has(request, "issueFields"))
          ? said({ errors: [{ message: "Field 'issueTypes' doesn't exist on type 'Repository'" }] })
          : said({ data: { repository: repository(labels) } }),
      );
      const settings = settingsFromRemoteLists(lists);
      validateSetting("labels", settings.labels);
      if (settings.types !== null) validateSetting("types", settings.types);
      if (settings.fields !== null) validateSetting("fields", settings.fields);
      return settings;
    };
    expect((await convert(["needs design", "bug"])).kind).toBe("own");
    expect((await convert(["bug", "wontfix"])).kind).toBe("stock");
    expect((await convert(["status/triage", "decision/reviewed"])).kind).toBe("tmb");
    expect(await convert(["bug"], true)).toMatchObject({ kind: "stock", types: null, fields: null });
  });
});

describe("the kept row", () => {
  const lists = { labels: [{ name: "a", description: null }], types: null, fields: [], openMilestone: true };

  test("keeps the last read of a remote with its time, and is no polled list", () => {
    withStore((store) => {
      expect(keptRemoteLists(store, REMOTE)).toBeNull();
      keepRemoteLists(store, REMOTE, lists, new Date("2026-12-01T00:00:00.000Z"));
      keepRemoteLists(store, REMOTE, lists, new Date("2026-12-02T00:00:00.000Z"));
      expect(keptRemoteLists(store, REMOTE)).toEqual({ readAt: "2026-12-02T00:00:00.000Z", lists });
      const rows = store.mirror.syncRows(REMOTE);
      expect(rows.map((row) => row.list)).toEqual([REMOTE_LISTS_ROW]);
      expect(rows[0]).toMatchObject({ syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null });
      expect(keptOf(rows)).toEqual({ lists: {}, notBefore: null, waitUntil: null });
      expect(lastSynced(rows)).toBeNull();
    });
  });
});

test("a read with the labels and not the types or fields keeps those last read", () => {
  const read = { labels: [], types: [{ name: "Bug", description: null }], fields: [{ name: "Size", options: [] }], openMilestone: true };
  withStore((store) => {
    keepRemoteLists(store, REMOTE, read);
    keepRemoteLists(store, REMOTE, { ...read, labels: [{ name: "b", description: null }], types: null, fields: null });
    expect(keptRemoteLists(store, REMOTE)!.lists).toMatchObject({ labels: [{ name: "b" }], types: read.types, fields: read.fields });
  });
});

test("a null beside an error that names no path is not read, never none", async () => {
  const answer = await listsOf(() => said({ errors: [{ message: "Something went wrong" }], data: { repository: repository(["a"], { issueTypes: null, issueFields: null }) } }));
  expect(answer).toMatchObject({ types: null, fields: null });
});
