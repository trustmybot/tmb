// A whole poll's read of the issue fields of the open issues the record mirrors. GitHub is a stand-in that behaves as measured on
// 2026-12-24: a change of an issue field adds a timeline event and leaves the issue's `updated_at`, and so its list, as they were.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, type Ask, keepRemoteLists, type Request, syncProject } from "../../../src/syncer/index.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir, eventCount, issueFieldAsks, openedStore, queryRecord, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const READ = "2026-11-26T00:00:00Z";
const NOW = new Date("2026-12-24T10:00:00.000Z");
const DAY = 24 * 60 * 60_000;

type Fields = Record<string, string | number>;
type Node = Record<string, unknown>;
type Issue = { number: number; state: "open" | "closed"; updatedAt: string; fields: Fields; events: Node[] };

/** GitHub with `count` open issues, each with these fields. `inTheWay` changes the answer to the ask for issue fields. */
function github(count: number, fields: Fields = {}) {
  const issues = Array.from({ length: count }, (_, at): Issue => ({ number: at + 1, state: "open", updatedAt: READ, fields: { ...fields }, events: [] }));
  const asked: Request[] = [];
  const inTheWay: { node?: (node: Node) => unknown; answer?: () => Answer } = {};
  const kindOf = (value: string | number) => (typeof value === "number" ? "Number" : /^\d{4}-/.test(value) ? "Date" : "SingleSelect");
  const listed = ({ number, state, updatedAt, fields: values }: Issue) => ({
    node_id: `I${number}`, number, html_url: `https://${REMOTE}/issues/${number}`, title: `Issue ${number}`, body: "", state, state_reason: null, labels: [], assignees: [], milestone: null,
    user: { login: "ann" }, author_association: "OWNER", created_at: READ, updated_at: updatedAt,
    issue_field_values: Object.entries(values).map(([name, value]) => (kindOf(value) === "SingleSelect" ? { issue_field_name: name, data_type: "single_select", single_select_option: { name: value } } : { issue_field_name: name, data_type: kindOf(value).toLowerCase(), value })),
  });
  const node = ({ number, fields: values, events }: Issue): Node => ({
    id: `I${number}`,
    issueFieldValues: {
      nodes: Object.entries(values).map(([name, value]) => ({ __typename: `IssueField${kindOf(value)}Value`, field: { name }, [{ Number: "number", Date: "date", SingleSelect: "name" }[kindOf(value)]!]: value })),
      pageInfo: { hasNextPage: false },
    },
    fieldTimeline: { nodes: events },
  });
  const ask: Ask = async (request) => {
    asked.push(request);
    if (request.path.includes("/issues?")) {
      const tag = issues.map(({ updatedAt }) => updatedAt).join();
      const page = Number(/[?&]page=(\d+)/.exec(request.path)?.[1] ?? 1);
      if (request.tag === tag) return { sent: true, status: 304, headers: {}, body: "" };
      const next: Record<string, string> = page * 100 < issues.length ? { link: `<https://api.github.com/repos/trustmybot/tmb/issues?state=all&per_page=100&page=${page + 1}>; rel="next"` } : {};
      return { ...ok(issues.slice((page - 1) * 100, page * 100).map(listed)), headers: { etag: tag, ...next } } as Answer;
    }
    if (request.graphql === undefined) return ok([]);
    const ids = (request.graphql.variables.ids ?? []) as string[];
    if (issueFieldAsks([request]).length === 0) return ok({ data: { nodes: ids.map((id) => ({ id, state: "OPEN", timelineItems: { nodes: [] } })) } });
    return inTheWay.answer?.() ?? ok({ data: { nodes: ids.map((id) => node(issues[Number(id.slice(1)) - 1]!)).map((each) => inTheWay.node?.(each) ?? each) } });
  };
  /** Sets one field, or takes it off, as `login` does on GitHub at `at`. */
  const setField = (name: string, value: string | number | null, at: string, login = "bo", issue = issues[0]!) => {
    const kind = value === null ? "Removed" : name in issue.fields ? "Changed" : "Added";
    issue.events.push({ __typename: `IssueField${kind}Event`, createdAt: at, actor: { login }, issueField: { name }, ...(value === null ? {} : { [kind === "Added" ? "value" : "newValue"]: String(value) }) });
    if (value === null) delete issue.fields[name];
    else issue.fields[name] = value;
  };
  const poll = async (more: Record<string, unknown> = {}): Promise<number> => {
    const before = issueFieldAsks(asked).length;
    expect(await syncProject(dir, { askFor: () => ask, force: true, now: () => NOW, ...more })).toMatchObject([{ ok: true }]);
    return issueFieldAsks(asked).length - before;
  };
  return { issues, asked, inTheWay, setField, poll };
}

const row = (id = "I1") => {
  const { priority, fields, remote_updated_at: updatedAt } = openedStore().mirror.findMirrored("issue", id)!;
  return { priority, fields: fields == null ? null : (JSON.parse(String(fields)) as Fields), updatedAt };
};
const lastActor = () => withStore((store) => store.history(String(store.mirror.findMirrored("issue", "I1")!.id)).at(-1)!.actor);
const memory = () => queryRecord("SELECT resume, last_error, wait_until FROM sync_state WHERE list = 'issue_fields'")[0];

describe("a field changed alone on GitHub, its issue's updated_at as it was", () => {
  test.each<[string, Fields, string | null, string | null]>([
    ["changed", { Priority: "High", Effort: 5 }, "Low", "low"],
    ["set", { Effort: 5 }, "Urgent", "urgent"],
    ["removed", { Priority: "High", Effort: 5 }, null, null],
  ])("a Priority %s comes in at the next whole poll, named with its login; a poll after it writes nothing", async (_how, before, value, priority) => {
    const remote = github(1, before);
    await remote.poll();
    remote.setField("Priority", value, "2026-12-24T09:00:00Z");
    expect(await remote.poll()).toBe(1);
    expect(row()).toEqual({ priority, fields: { Effort: "5", ...(value === null ? {} : { Priority: value }) }, updatedAt: READ });
    expect(lastActor()).toMatchObject({ source: "syncer", remote: "bo" });
    const events = eventCount();
    expect(await remote.poll()).toBe(1);
    expect(eventCount()).toBe(events);
  });

  test("another field comes in too, of each kind that is read, and the newest change names the login", async () => {
    const remote = github(1, { Priority: "High" });
    await remote.poll();
    remote.setField("Effort", 8, "2026-12-24T09:00:00Z", "eve");
    remote.setField("Due", "2027-01-02", "2026-12-24T09:30:00Z", "cy");
    await remote.poll();
    expect(row()).toMatchObject({ priority: "high", fields: { Priority: "High", Effort: "8", Due: "2027-01-02" } });
    expect(lastActor()).toMatchObject({ source: "syncer", remote: "cy" });
  });

  test("a closed issue's comes in when the issue next changes", async () => {
    const remote = github(1, { Priority: "High" });
    await remote.poll();
    Object.assign(remote.issues[0]!, { state: "closed", updatedAt: "2026-12-24T08:00:00Z" });
    await remote.poll();
    remote.setField("Priority", "Low", "2026-12-24T09:00:00Z");
    expect(await remote.poll()).toBe(0);
    expect(row().priority).toBe("high");
    remote.issues[0]!.updatedAt = "2026-12-24T09:30:00Z";
    await remote.poll();
    expect(row().priority).toBe("low");
  });
});

describe("how often it is asked", () => {
  test.each([[1, 1], [100, 1], [101, 2]])("%p open issues take %p asks a poll, each for the values and their events", async (count, asks) => {
    const remote = github(count);
    await remote.poll();
    expect(await remote.poll()).toBe(asks);
    const [{ graphql }] = issueFieldAsks(remote.asked) as [Request];
    expect(graphql!.query.match(/\((?:first|itemTypes)[^)]*\)/g)).toEqual(["(itemTypes: [ISSUE_FIELD_ADDED_EVENT, ISSUE_FIELD_CHANGED_EVENT, ISSUE_FIELD_REMOVED_EVENT], last: 30)", "(first: 100)"]);
  });

  test("none where the record holds no open issue of the remote, nor by a read of some lists alone", async () => {
    expect(await github(0).poll()).toBe(0);
    const remote = github(1);
    await remote.poll();
    expect(await remote.poll({ lists: ["comments"] })).toBe(0);
    remote.issues[0]!.state = "closed";
    remote.issues[0]!.updatedAt = "2026-12-24T09:00:00Z";
    expect(await remote.poll()).toBe(0);
  });

  test("none where the remote's lists say it has no issue fields, and one where they were not read", async () => {
    const remote = github(1);
    const lists = (fields: [] | null) => withStore((store) => keepRemoteLists(store, REMOTE, { labels: [], types: null, fields, openMilestone: false }, NOW));
    lists(null);
    expect(await remote.poll()).toBe(1);
    lists([]);
    expect(await remote.poll()).toBe(0);
  });

  test("a server that knows no issue fields in GraphQL is remembered, and asked again only by a full pass", async () => {
    const remote = github(1, { Priority: "High" });
    const unknown = { extensions: { code: "undefinedField", typeName: "Issue", fieldName: "issueFieldValues" }, message: "Field 'issueFieldValues' doesn't exist on type 'Issue'" };
    remote.inTheWay.answer = () => ok({ errors: [unknown] });
    expect(await remote.poll()).toBe(1);
    expect(memory()).toMatchObject({ resume: expect.any(String), last_error: null, wait_until: null });
    expect(await remote.poll()).toBe(0);
    expect(row().priority).toBe("high");
    remote.inTheWay.answer = undefined;
    remote.setField("Priority", "Low", "2026-12-24T09:00:00Z");
    expect(await remote.poll({ now: () => new Date(NOW.getTime() + 8 * DAY) })).toBe(1);
    expect(row().priority).toBe("low");
    expect(memory()).toMatchObject({ resume: null });
  });
});

describe("an answer that does not give an issue's fields changes nothing of it", () => {
  const values = (more: Node) => (node: Node) => ({ ...node, issueFieldValues: { nodes: [], pageInfo: { hasNextPage: false }, ...more } });
  test.each<[string, (node: Node) => unknown]>([
    ["cut short", values({ pageInfo: { hasNextPage: true } })],
    ["with no list of them", ({ issueFieldValues: _, ...node }) => node],
    ["null in their place", (node) => ({ ...node, issueFieldValues: null })],
    ["for another issue only", (node) => ({ ...node, id: "I9" })],
    ["with a value of a kind not read", values({ nodes: [{ __typename: "IssueFieldMultiSelectValue" }] })],
  ])("%s", async (_how, node) => {
    const remote = github(1, { Priority: "High" });
    await remote.poll();
    const events = eventCount();
    remote.inTheWay.node = node;
    expect(await remote.poll()).toBe(1);
    expect(row()).toMatchObject({ priority: "high", fields: { Priority: "High" } });
    expect(eventCount()).toBe(events);
  });

  test("beside a value of a kind not read, a removal its event tells of still comes in", async () => {
    const remote = github(1, { Priority: "High", Effort: 5 });
    await remote.poll();
    remote.setField("Priority", null, "2026-12-24T09:00:00Z");
    remote.inTheWay.node = values({ nodes: [{ __typename: "IssueFieldMultiSelectValue" }] });
    await remote.poll();
    expect(row()).toMatchObject({ priority: null, fields: { Effort: "5" } });
  });

  test("refused: the poll goes on, keeps the reason and the wait, and the next one asks again", async () => {
    const remote = github(1, { Priority: "High" });
    remote.inTheWay.answer = () => ({ sent: true, status: 500, headers: {}, body: "no" });
    await remote.poll();
    expect(row().priority).toBe("high");
    expect(memory()).toMatchObject({ resume: null, last_error: expect.stringContaining("failed") });
    remote.inTheWay.answer = undefined;
    remote.setField("Priority", "Low", "2026-12-24T09:00:00Z");
    expect(await remote.poll()).toBe(1);
    expect(row().priority).toBe("low");
    expect(memory()).toMatchObject({ last_error: null });
  });
});
