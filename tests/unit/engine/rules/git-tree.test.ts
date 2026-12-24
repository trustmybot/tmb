// readFilesAt: the text of many files at one commit, read in one `git cat-file --batch` call.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { readFilesAt } from "../../../../src/engine/rules/index.ts";
import { makeFixtureRepo, PAGES } from "./fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let repo: string | undefined;

afterEach(() => {
  if (repo !== undefined) rmSync(repo, { recursive: true, force: true });
});

describe("readFilesAt", () => {
  test("a missing file whose name holds spaces leaves every other file read correctly", () => {
    repo = makeFixtureRepo("tmb-git-tree-");
    const read = readFilesAt(repo, "main", ["my figure.csv", "docs/a.md", "a b c.csv", "x blob 5", "docs/b.md"]);
    expect([...read]).toEqual([
      ["docs/a.md", PAGES["docs/a.md"]!],
      ["docs/b.md", PAGES["docs/b.md"]!],
    ]);
  });
});
