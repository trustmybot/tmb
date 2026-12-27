// Who edited a title or a text on the remote, from a saved GitHub answer, and who other than the user did since the text
// in force. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Answer, Ask, Request } from "../../../src/syncer/index.ts";
import { editsSince, readTextEdits, type TextEdits, type TextVersion } from "../../../src/syncer/text-edits.ts";
import { graphqlStandIn } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);

type Raw = Record<string, any>;
const REPO = { host: "github.com", owner: "trustmybot", name: "tmb-sync-test" };
const SAVED = (JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "text-edits.json"), "utf8")) as Raw).data.nodes as Raw[];
const [ISSUE, EDITED, UNEDITED] = SAVED.map((node) => node.id as string) as [string, string, string];
const MISSED = { kind: "missed" } as const;
const NOT_SAID = { kind: "not_said" } as const;
const POSTED_AT = "2026-12-26T20:00:15Z";
const EDITED_AT = "2026-12-26T20:00:35Z";

const answering = (over: Record<string, Raw> = {}): ((request: Request) => Answer) => graphqlStandIn(Object.fromEntries(SAVED.map((node) => [node.id, { ...node, ...over[node.id] }])));
const read = (ask: (request: Request) => Answer | Promise<Answer>, ids: string[] = [ISSUE, EDITED, UNEDITED]) => readTextEdits({ repo: REPO, ask: (async (request) => ask(request)) as Ask, ids });
const reply = (body: unknown, status = 200, headers: Record<string, string> = {}): Answer => ({ sent: true, status, headers, body: JSON.stringify(body) });
const byUser = (at: string, text: string): TextVersion => ({ login: "ZaxShen", at, text });
const versionsOf = (edits: TextEdits | undefined): TextVersion[] => (edits?.kind === "read" ? edits.versions : []);

describe("the read of a text's edits", () => {
  test("gives each version of an issue's and a comment's text with its editor and time, newest first, from the saved answer", async () => {
    const { edits, failure, requests } = await read(answering());
    expect({ failure, requests }).toEqual({ failure: null, requests: 1 });
    expect(edits.get(ISSUE)!.body).toEqual({
      kind: "read",
      versions: [byUser(EDITED_AT, "Body EDITED on GitHub."), byUser(POSTED_AT, "A test issue posted by tmb. **Bold**, `code`, a [link](https://example.com), 中文 and a list:\n\n- one\n- two")],
      more: false,
    });
    expect(edits.get(EDITED)).toEqual({ body: { kind: "read", versions: [byUser(EDITED_AT, "First note, EDITED on GitHub."), byUser(POSTED_AT, "First note, written before the issue was posted.")], more: false } });
    expect(edits.get(UNEDITED)).toEqual({ body: { kind: "read", versions: [], more: false } });
  });

  test("gives a title's renames as versions of the same kind, the first title by the issue's author", async () => {
    const { edits } = await read(answering());
    expect(edits.get(ISSUE)!.title).toEqual({ kind: "read", versions: [byUser(EDITED_AT, "🔬 Posting test, renamed on GitHub"), byUser(POSTED_AT, "🔬 Posting test from tmb")], more: false });
  });

  test("a review comment's text is read as an issue comment's", async () => {
    const { edits } = await read(answering({ [EDITED]: { __typename: "PullRequestReviewComment" } }));
    expect(versionsOf(edits.get(EDITED)!.body)).toHaveLength(2);
  });

  test("an account the remote no longer names has no login, a deleted version no text, and a longer history says so", async () => {
    const issue = SAVED[0]!;
    const [newest, oldest] = issue.userContentEdits.nodes;
    const { edits } = await read(
      answering({
        [ISSUE]: {
          userContentEdits: { pageInfo: { hasNextPage: true }, nodes: [{ ...newest, editor: null }, { ...oldest, deletedAt: EDITED_AT }] },
          renames: { ...issue.renames, pageInfo: { hasPreviousPage: true } },
        },
        [EDITED]: { includesCreatedEdit: false },
      }),
    );
    expect(edits.get(ISSUE)).toEqual({
      body: { kind: "read", versions: [{ login: null, at: EDITED_AT, text: "Body EDITED on GitHub." }, { login: "ZaxShen", at: POSTED_AT, text: null }], more: true },
      title: { kind: "read", versions: [byUser(EDITED_AT, "🔬 Posting test, renamed on GitHub")], more: true },
    });
    expect(edits.get(EDITED)!.body).toMatchObject({ more: true });
  });

  test("a last edit the list of versions leaves out is a version with no text", async () => {
    const later = "2026-12-26T21:00:00Z";
    const { edits } = await read(answering({ [EDITED]: { lastEditedAt: later, editor: { login: "mallory" } }, [UNEDITED]: { lastEditedAt: later, editor: { login: "mallory" } } }));
    expect(versionsOf(edits.get(EDITED)!.body)).toHaveLength(3);
    expect(versionsOf(edits.get(EDITED)!.body)[0]).toEqual({ login: "mallory", at: later, text: null });
    expect(edits.get(UNEDITED)!.body).toEqual({ kind: "read", versions: [{ login: "mallory", at: later, text: null }], more: true });
  });

  test("a partial answer misses only what it left out: an item, or one text of an item", async () => {
    const { edits, failure } = await read(answering({ [ISSUE]: { userContentEdits: null } }), [ISSUE, EDITED, "IC_gone"]);
    expect(failure).toBeNull();
    expect(edits.get(ISSUE)).toMatchObject({ body: MISSED, title: { kind: "read" } });
    expect(edits.get(EDITED)!.body.kind).toBe("read");
    expect(edits.get("IC_gone")!.body).toEqual(MISSED);
  });

  test("a wait or a failure at the second batch misses that batch alone, and hands the wait back", async () => {
    const ids = [ISSUE, ...Array.from({ length: 99 }, (_, at) => `X${at}`), EDITED];
    for (const [refused, waits] of [[reply({ message: "API rate limit exceeded" }, 403, { "retry-after": "60" }), true], [reply({ message: "Server error" }, 500), false]] as const) {
      let asked = 0;
      const stand = answering();
      const { edits, failure } = await read((request) => (asked++ === 0 ? stand(request) : refused), ids);
      expect(asked).toBe(2);
      expect(failure!.waitUntil !== null).toBe(waits);
      expect(edits.get(ISSUE)!.body.kind).toBe("read");
      expect(edits.get(EDITED)!.body).toEqual(MISSED);
    }
  });

  test("an item the remote refuses even alone is missed, and the others of its batch are read", async () => {
    const stand = answering();
    const { edits, rejected } = await read((request) =>
      (request.graphql!.variables.ids as string[]).includes(EDITED) ? reply({ data: null, errors: [{ type: "FORBIDDEN", message: "no access" }] }) : stand(request),
    );
    expect(rejected).toEqual([{ id: EDITED, why: expect.stringContaining("no access") }]);
    expect([ISSUE, EDITED, UNEDITED].map((id) => edits.get(id)!.body.kind)).toEqual(["read", "missed", "read"]);
  });

  test("a server that lacks the versions' fields is asked again without them: each text is not said, and a title still read", async () => {
    const stand = answering();
    const lacks = ["Issue", "IssueComment", "PullRequestReviewComment"].map((type) => ({ message: `Field 'userContentEdits' doesn't exist on type '${type}'` }));
    const { edits, requests, failure } = await read((request) => (request.graphql!.query.includes("userContentEdits") ? reply({ errors: lacks }) : stand(request)));
    expect({ requests, failure }).toEqual({ requests: 2, failure: null });
    expect(edits.get(ISSUE)).toMatchObject({ body: NOT_SAID, title: { kind: "read" } });
    expect(edits.get(EDITED)).toEqual({ body: NOT_SAID });
  });

  test("a server that lacks the rename event says nothing of a title, and a text is still read", async () => {
    const stand = answering();
    const { edits } = await read((request) => (request.graphql!.query.includes("RenamedTitleEvent") ? reply({ errors: [{ message: "No such type RenamedTitleEvent, so it can't be a fragment condition" }] }) : stand(request)));
    expect(edits.get(ISSUE)).toMatchObject({ body: { kind: "read" }, title: NOT_SAID });
  });
});

describe("who edited a text since the one in force", () => {
  const USER = new Set(["zaxshen", "Zax-TMB"]);
  const version = (login: string | null, text: string | null, minute: number): TextVersion => ({ login, at: `2026-12-26T20:0${minute}:00Z`, text });
  const at = (login: string | null, minute: number) => ({ login, at: `2026-12-26T20:0${minute}:00Z`, yours: login !== null && login !== "mallory" });

  test("names somebody else whose edit lies under a later edit by the user, and that one first", () => {
    const versions = [version("ZaxShen", "c", 3), version("mallory", "b", 2), version("ZaxShen", "a", 1)];
    expect(editsSince("body", "a", versions, USER)).toEqual({ edits: [at("ZaxShen", 3), at("mallory", 2)], sure: true });
  });

  test("names the user alone when only their logins edited since, in any letter case, whoever edited before", () => {
    const versions = [version("ZaxShen", "d", 4), version("zax-tmb", "c", 3), version("ZaxShen", "b\r\n", 2), version("mallory", "a", 1)];
    expect(editsSince("body", "b", versions, USER)).toEqual({ edits: [at("ZaxShen", 4), at("zax-tmb", 3)], sure: true });
  });

  test("an account the remote no longer names is somebody else", () => {
    expect(editsSince("body", "a", [version(null, "b", 2), version("ZaxShen", "a", 1)], USER)).toEqual({ edits: [at(null, 2)], sure: true });
  });

  test("is not sure when the text in force is not among the versions, and counts every one read", () => {
    const versions = [version("ZaxShen", "c", 3), version("mallory", "b", 2)];
    expect(editsSince("body", "a", versions, USER)).toEqual({ edits: [at("ZaxShen", 3), at("mallory", 2)], sure: false });
    expect(editsSince("body", "a", [], USER)).toEqual({ edits: [], sure: false });
  });

  test("is not sure when a version before the text in force was deleted, and counts every one read", () => {
    const versions = [version("ZaxShen", "d", 4), version("ZaxShen", null, 3), version("ZaxShen", "a", 2), version("mallory", "z", 1)];
    expect(editsSince("body", "a", versions, USER)).toEqual({ edits: [at("ZaxShen", 4), at("ZaxShen", 3), at("ZaxShen", 2), at("mallory", 1)], sure: false });
  });

  test("a version deleted before the text in force was written changes nothing", () => {
    expect(editsSince("body", "a", [version("ZaxShen", "a", 2), version("mallory", null, 1)], USER)).toEqual({ edits: [], sure: true });
  });

  test("answers for a title's renames as for a body's versions", async () => {
    const renames = SAVED[0]!.renames;
    const { edits } = await read(answering({ [ISSUE]: { renames: { ...renames, nodes: [{ ...renames.nodes[0], actor: { login: "mallory" } }] } } }));
    const versions = versionsOf(edits.get(ISSUE)!.title);
    expect(editsSince("title", " 🔬 Posting test from tmb ", versions, USER)).toEqual({ edits: [{ login: "mallory", at: EDITED_AT, yours: false }], sure: true });
    expect(editsSince("title", "🔬 Posting test, renamed on GitHub", versions, USER)).toEqual({ edits: [], sure: true });
    expect(editsSince("title", "another title", versions, USER)).toEqual({ edits: [{ login: "mallory", at: EDITED_AT, yours: false }, { login: "ZaxShen", at: POSTED_AT, yours: true }], sure: false });
  });
});
