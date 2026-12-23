// A record an older tmb wrote into, when it could publish a local issue itself: `tmb issue show` still
// gives the address, and `tmb issue publish` answers as any unknown subcommand does.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { IssueCommand } from "../../../src/cli/commands/issue.ts";
import { UnknownActionError } from "../../../src/cli/program/command.ts";
import { git } from "../../lib/git.ts";
import { ISSUE_URL, writeOldPublishedRecord } from "../../lib/old-publish.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

function command(dir: string): { run: (args: string[]) => Promise<number>; out: string[] } {
  const out: string[] = [];
  const issue = new IssueCommand({ output: { out: (text) => out.push(text), err: (text) => out.push(text) }, cwd: () => dir });
  return { run: (args) => issue.run(args), out };
}

async function inProject(work: (record: TestRecord) => Promise<void>): Promise<void> {
  const record = openRecord();
  try {
    git(record.dir, "init", "-q");
    await work(record);
  } finally {
    record.close();
  }
}

describe("a record an older tmb published into", () => {
  test("shows the issue's address in the command", async () => {
    await inProject(async (record) => {
      const { issueId } = writeOldPublishedRecord(record);
      const shown = command(record.dir);
      expect(await shown.run(["show", issueId, "--json"])).toBe(0);
      expect(JSON.parse(shown.out.join("\n")).issue.remoteUrl).toBe(ISSUE_URL);
    });
  });
});

describe("tmb issue publish", () => {
  test("is an unknown subcommand, in both its former forms", async () => {
    await inProject(async (record) => {
      const { run } = command(record.dir);
      for (const args of [["publish", "X"], ["publish", "--note", "X"]]) await expect(run(args)).rejects.toThrow(UnknownActionError);
    });
  });

  test("is in no help line", () => {
    expect(new IssueCommand({ output: { out: () => {}, err: () => {} }, cwd: () => "." }).usage()).not.toContain("publish");
  });
});
