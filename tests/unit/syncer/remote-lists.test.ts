// The read of a repo's labels, issue types, issue fields and open milestones, from recorded
// answers, and the kept row of the last read. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, keepRemoteLists, keptOf, keptRemoteLists, readRemoteLists, REMOTE_LISTS_ROW, type Request } from "../../../src/syncer/index.ts";
import { recordedAsk, REMOTE, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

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
});

test("a label's color and id, and a type's color, are read by the same one query and kept with them", async () => {
  const label = { id: "LA_1", name: "area/api", description: null, color: "5319e7" };
  const { got, asked } = await read(() =>
    said({ data: { repository: repository([], { labels: { nodes: [label], pageInfo: { hasNextPage: false, endCursor: null } }, issueTypes: { nodes: [{ name: "Bug", description: "Broken.", color: "RED", isEnabled: true }] } }) } }),
  );
  if (!got.ok) throw new Error(got.why);
  expect(asked).toHaveLength(1);
  expect(asked[0]!.graphql!.query).toMatch(/labels\(.*nodes \{ id name description color \}/);
  expect(asked[0]!.graphql!.query).toMatch(/issueTypes\(.*nodes \{ name description color isEnabled \}/);
  withStore((store) => {
    keepRemoteLists(store, REMOTE, got.lists);
    expect(keptRemoteLists(store, REMOTE)!.lists).toMatchObject({ labels: [label], types: [{ name: "Bug", description: "Broken.", color: "RED" }] });
  });
});

describe("who the read was signed in as, and whether they belong to the project", () => {
  const viewerOf = async (role: Record<string, unknown>, rest: Record<string, unknown> = {}, login: string | null = "octo") =>
    (await listsOf(() => said({ data: { viewer: { login }, repository: repository(["a"], role) }, ...rest }))).viewer;
  const org = (viewerIsAMember: boolean) => ({ __typename: "Organization", viewerIsAMember });

  test("comes with the lists' one query: a permission beyond reading, the organization's membership or a private repo", async () => {
    for (const viewerPermission of ["ADMIN", "MAINTAIN", "WRITE", "TRIAGE"]) expect(await viewerOf({ viewerPermission, isPrivate: false, owner: org(false) })).toEqual({ login: "octo", belongs: true });
    expect(await viewerOf({ viewerPermission: "READ", isPrivate: false, owner: org(true) })).toEqual({ login: "octo", belongs: true });
    expect(await viewerOf({ viewerPermission: "READ", isPrivate: true, owner: org(false) })).toEqual({ login: "octo", belongs: true });
    expect(await viewerOf({ viewerPermission: "READ", isPrivate: false, owner: org(false) })).toEqual({ login: "octo", belongs: false });
    expect(await viewerOf({ viewerPermission: "READ", isPrivate: false, owner: { __typename: "User" } })).toEqual({ login: "octo", belongs: false });
  });

  test("is left out when the remote does not say, never read as an outsider", async () => {
    expect(await viewerOf({})).toBeUndefined();
    expect(await viewerOf({ viewerPermission: "WRITE" }, {}, null)).toBeUndefined();
    const errors = [{ type: "FORBIDDEN", path: ["repository", "owner", "viewerIsAMember"], message: "no" }];
    expect(await viewerOf({ viewerPermission: "READ", isPrivate: false, owner: null }, { errors })).toBeUndefined();
  });

  test("a server without the field still gives the rest", async () => {
    const lists = await listsOf((request) =>
      request.graphql!.query.includes("viewerIsAMember") ? said({ errors: [{ message: "Field 'viewerIsAMember' doesn't exist on type 'Organization'" }] }) : said({ data: { repository: repository(["a"]) } }),
    );
    expect(lists.viewer).toBeUndefined();
    expect(lists.types).toEqual([{ name: "Bug", description: "Broken." }]);
  });

  // An error on a non-null field nulls its parent: the repository, or for the viewer the whole data.
  const forbidden = (...path: string[]) => ({ type: "FORBIDDEN", path, message: "Resource not accessible" });
  const refusals: [string, unknown][] = [
    ["the membership", { data: { viewer: { login: "octo" }, repository: null }, errors: [forbidden("repository", "owner", "viewerIsAMember")] }],
    ["the owner", { data: { viewer: { login: "octo" }, repository: null }, errors: [forbidden("repository", "owner")] }],
    ["the permission", { data: { viewer: { login: "octo" }, repository: null }, errors: [forbidden("repository", "viewerPermission")] }],
    ["the privacy", { data: { viewer: { login: "octo" }, repository: null }, errors: [forbidden("repository", "isPrivate")] }],
    ["the login", { data: null, errors: [forbidden("viewer", "login")] }],
    ["the viewer", { data: null, errors: [forbidden("viewer")] }],
    ["a viewer the server lacks", { errors: [{ message: "Field 'viewer' doesn't exist on type 'Query'" }] }],
    ["an owner the server lacks", { errors: [{ message: "Field 'owner' doesn't exist on type 'Repository'" }] }],
    ["an organization type the server lacks", { errors: [{ message: "No such type Organization, so it can't be a fragment condition" }] }],
  ];
  test.each(refusals)("an error on %s costs one more ask, and the lists read whole", async (_, refusal) => {
    const { got, asked } = await read((request) => (request.graphql!.query.includes("viewer") ? said(refusal) : said({ data: { repository: repository(["a"]) } })));
    expect(got).toEqual({
      ok: true,
      lists: { labels: [{ name: "a", description: "a." }], types: [{ name: "Bug", description: "Broken." }], fields: [{ name: "Size", options: ["S"] }, { name: "Due", options: [] }], openMilestone: true },
    });
    expect(asked).toHaveLength(2);
    for (const field of ["labels", "issueTypes", "issueFields", "milestones"]) expect(has(asked[1]!, field)).toBe(true);
  });
});

test("an error on another optional part that nulls the repository drops that part alone", async () => {
  const lists = await listsOf((request) =>
    has(request, "issueFields") ? said({ data: { repository: null }, errors: [{ path: ["repository", "issueFields", "nodes", 0, "name"], message: "no" }] }) : said({ data: { repository: repository(["a"], { issueFields: undefined }) } }),
  );
  expect(lists).toMatchObject({ labels: [{ name: "a" }], types: [{ name: "Bug" }], fields: null, openMilestone: true });
});

test("a missing repository and a rate limit are not asked again, even where the answer names a part", async () => {
  const missing = await read(() => said({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository with the name 'octo/milestones'." }] }));
  expect(missing.got).toMatchObject({ ok: false, cannot: "failed" });
  expect(missing.asked).toHaveLength(1);
  const limited = await read(() => said({ data: null, errors: [{ type: "RATE_LIMITED", path: ["viewer"], message: "slow" }] }));
  expect(limited.got).toMatchObject({ ok: false, cannot: "rate_limited" });
  expect(limited.asked).toHaveLength(1);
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
