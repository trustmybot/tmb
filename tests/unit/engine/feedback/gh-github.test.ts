// tmb feedback's real GitHub call, through a fake `gh` on PATH: the issue is filed with the issue
// type Bug, filed again without it when the repo refuses the type, and any other failure throws
// (trustmybot/tmb#403).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FEEDBACK_ISSUE_TYPE, GH_FEEDBACK_GITHUB } from "../../../../src/engine/feedback/index.ts";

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

describe("GH_FEEDBACK_GITHUB.searchIssues", () => {
  test("searches the repo's open issues for the text, at most the limit, and returns each link, title and writer", () => {
    fakeGh(`echo '[{"url":"${LINK}","title":"A crash","author":{"login":"sam"},"authorAssociation":"NONE"},{"url":"https://github.com/trustmybot/tmb/issues/951","title":"Another"}]'`);
    expect(GH_FEEDBACK_GITHUB.searchIssues(REPO, "-Error: boom", 5)).toEqual([
      { url: LINK, title: "A crash", login: "sam", role: "NONE" },
      { url: "https://github.com/trustmybot/tmb/issues/951", title: "Another", login: null, role: null },
    ]);
    // The log splits calls at `--`, which this call passes too: read its arguments from the raw log.
    const made = readFileSync(path.join(bin, "calls"), "utf8").trimEnd().split("\n");
    expect(made.slice(0, 2)).toEqual(["search", "issues"]);
    expect(made[made.indexOf("--repo") + 1]).toBe("trustmybot/tmb");
    expect(made[made.indexOf("--state") + 1]).toBe("open");
    expect(made[made.indexOf("--limit") + 1]).toBe("5");
    expect(made[made.indexOf("--json") + 1]).toBe("url,title,author,authorAssociation");
    // The text comes after `--`, so an error that starts with a dash is not read as a flag.
    expect(made.slice(-3)).toEqual(["--", "-Error: boom", "--"]);
  });

  test("throws GitHub's answer when the search fails or answers with no list", () => {
    fakeGh(`echo "gh: HTTP 403: rate limit exceeded" >&2; exit 1`);
    expect(() => GH_FEEDBACK_GITHUB.searchIssues(REPO, "boom", 5)).toThrow(/rate limit exceeded/);
    fakeGh(`echo 'not json'`);
    expect(() => GH_FEEDBACK_GITHUB.searchIssues(REPO, "boom", 5)).toThrow(/no list of issues/);
    // An answer cut short may hold a stranger's title, so the error quotes none of it.
    fakeGh(`echo '[{"title":"quokka'`);
    expect(() => GH_FEEDBACK_GITHUB.searchIssues(REPO, "boom", 5)).toThrow(/^gh search gave no list of issues$/);
  });
});

describe("GH_FEEDBACK_GITHUB.commentIssue", () => {
  test("comments on the issue with the body and returns the comment's link", () => {
    fakeGh(`echo '${LINK}#issuecomment-1'`);
    expect(GH_FEEDBACK_GITHUB.commentIssue(LINK, "The details")).toBe(`${LINK}#issuecomment-1`);
    expect(calls()[0]).toEqual(["issue", "comment", LINK, "--body", "The details"]);
  });

  test("throws GitHub's answer when it cannot comment", () => {
    fakeGh(`echo "gh: issue is locked" >&2; exit 1`);
    expect(() => GH_FEEDBACK_GITHUB.commentIssue(LINK, "The details")).toThrow(/issue is locked/);
  });
});
