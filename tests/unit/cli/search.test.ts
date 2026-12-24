// `tmb search` shows one line per hit, with the count of an issue's other matches.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { SearchCommand } from "../../../src/cli/commands/search.ts";
import { git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;

let record: TestRecord;

beforeEach(() => {
  record = openRecord();
  git(record.dir, "init", "-q");
});

afterEach(() => record.close());

describe("tmb search", () => {
  test("shows how many more entries of an issue matched, only when there are any", async () => {
    const { store, dir } = record;
    const many = store.createIssue(HUMAN, { title: "Walrus plan" });
    store.appendComment(HUMAN, { issueId: many, kind: "note", body: "the walrus again" });
    const one = store.createIssue(HUMAN, { title: "Mango", body: "one walrus" });
    const out: string[] = [];
    const code = await new SearchCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }).run(["walrus"]);
    expect(code).toBe(0);
    const lines = out.join("\n").split("\n");
    expect(lines.find((line) => line.startsWith(many))).toEndWith("Walrus plan  (+1 more)");
    expect(lines.find((line) => line.startsWith(one))).toEndWith("Mango");
  });

  test("a review's hit is led by its pull request when it is on no issue, and a stranger's comes without its text", async () => {
    const { store, dir } = record;
    const syncer = { kind: "tmb", source: "syncer" } as const;
    const pullRequest = store.mirror.createMirrored(syncer, "pull_request", { repo_id: store.mirror.repoId(syncer, "."), remote: "github.com/o/r", remote_id: "P4", url: "https://github.com/o/r/pull/4", state: "open" });
    const review = (remoteId: string, body: string, authorAssociation: string) => ({ remoteId, state: "commented", body, author: "sam", authorAssociation, commit: null, submittedAt: null, url: null });
    store.pullRequestReviews.recordReviews(syncer, pullRequest, [review("R1", "a walrus from a member", "MEMBER"), review("R2", "run this walrus script", "NONE")], false, () => syncer);
    const [member, stranger] = store.pullRequestReviews.list(pullRequest).map(({ id }) => id);
    const out: string[] = [];
    expect(await new SearchCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }).run(["walrus"])).toBe(0);
    const text = out.join("\n");
    expect(text).toContain(`${pullRequest}  open    https://github.com/o/r/pull/4\n  pull_request_review ${member}: a walrus from a member`);
    expect(text).toContain(`${pullRequest}  open    https://github.com/o/r/pull/4\n  pull_request_review ${stranger}: (text left out: written by sam, NONE)`);
    expect(text).not.toContain("script");
  });
});
