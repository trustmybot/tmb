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
});
