// tmb feedback's real GitHub call, through a fake `gh` on PATH: the issue is filed with the issue
// type Bug, filed again without it when the repo refuses the type, and any other failure throws
// (trustmybot/tmb#403).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FEEDBACK_ISSUE_TYPE, GH_FEEDBACK_GITHUB } from "../../../../src/engine/feedback/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REPO = { owner: "trustmybot", name: "tmb" };
const LINK = "https://github.com/trustmybot/tmb/issues/950";

let bin: string;
let savedPath: string | undefined;

/** A gh on PATH that logs each call's arguments, one per line and calls split by `--`, then runs `script`. */
function fakeGh(script: string): void {
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nfor a in "$@"; do echo "$a" >> "${bin}/calls"; done\necho -- >> "${bin}/calls"\n${script}\n`);
  chmodSync(path.join(bin, "gh"), 0o755);
}

function calls(): string[][] {
  const text = readFileSync(path.join(bin, "calls"), "utf8");
  return text.split("--\n").filter((call) => call !== "").map((call) => call.trimEnd().split("\n"));
}

beforeEach(() => {
  bin = mkdtempSync(path.join(tmpdir(), "tmb-fake-gh-"));
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
});

afterEach(() => {
  if (savedPath !== undefined) process.env.PATH = savedPath;
  rmSync(bin, { recursive: true, force: true });
});

describe("GH_FEEDBACK_GITHUB.createIssue", () => {
  test("files the issue with the issue type Bug, not a label", () => {
    fakeGh(`echo '{"html_url":"${LINK}"}'`);
    expect(FEEDBACK_ISSUE_TYPE).toBe("Bug");
    expect(GH_FEEDBACK_GITHUB.createIssue(REPO, "A title", "A body")).toBe(LINK);
    const made = calls();
    expect(made).toHaveLength(1);
    expect(made[0]).toContain("repos/trustmybot/tmb/issues");
    expect(made[0]).toContain("type=Bug");
    expect(made[0]).toContain("title=A title");
    expect(made[0]).toContain("body=A body");
    expect(made[0]!.some((arg) => arg.startsWith("labels"))).toBe(false);
  });

  test("files it again without the type when the repo refuses the type, and returns the link", () => {
    fakeGh(
      `for a in "$@"; do case "$a" in type=*) echo '{"message":"Validation Failed","errors":[{"resource":"Issue","field":"type","code":"invalid"}],"status":"422"}'; echo "gh: Validation Failed (HTTP 422)" >&2; exit 1 ;; esac; done\necho '{"html_url":"${LINK}"}'`,
    );
    expect(GH_FEEDBACK_GITHUB.createIssue(REPO, "A title", "A body")).toBe(LINK);
    const made = calls();
    expect(made).toHaveLength(2);
    expect(made[0]).toContain("type=Bug");
    expect(made[1]!.some((arg) => arg.startsWith("type="))).toBe(false);
    expect(made[1]).toContain("title=A title");
    expect(made[1]).toContain("body=A body");
  });

  test("throws GitHub's answer on any other failure, without filing again", () => {
    fakeGh(`echo '{"message":"Not Found","status":"404"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1`);
    expect(() => GH_FEEDBACK_GITHUB.createIssue(REPO, "A title", "A body")).toThrow(/Not Found \(HTTP 404\)/);
    expect(calls()).toHaveLength(1);
  });

  test("throws when the issue cannot be filed even without the type", () => {
    fakeGh(`echo '{"message":"Validation Failed","errors":[{"field":"type"}],"status":"422"}'; echo "gh: Validation Failed (HTTP 422)" >&2; exit 1`);
    expect(() => GH_FEEDBACK_GITHUB.createIssue(REPO, "A title", "A body")).toThrow(/Validation Failed/);
    expect(calls()).toHaveLength(2);
  });
});
