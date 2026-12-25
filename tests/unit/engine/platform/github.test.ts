// Reading origin's address as a GitHub repository: the forms git accepts for a remote, and the
// local paths that name none.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueRepoOf } from "../../../../src/engine/index.ts";
import { parseRemoteUrl } from "../../../../src/engine/platform/github.ts";

setDefaultTimeout(30_000);

const REPO = { host: "github.com", owner: "example", name: "project" };

describe("parseRemoteUrl", () => {
  test("reads https, ssh:// and scp-like addresses, with or without .git", () => {
    expect(parseRemoteUrl("https://github.com/example/project.git")).toEqual(REPO);
    expect(parseRemoteUrl("https://github.com/example/project")).toEqual(REPO);
    expect(parseRemoteUrl("https://token@github.com/example/project.git\n")).toEqual(REPO);
    expect(parseRemoteUrl("https://user:pa@ss@github.com/example/project.git")).toEqual(REPO);
    expect(parseRemoteUrl("ssh://git@github.com/example/project.git")).toEqual(REPO);
    expect(parseRemoteUrl("ssh://git@github.com:22/example/project.git")).toEqual(REPO);
    expect(parseRemoteUrl("git@github.com:example/project.git")).toEqual(REPO);
    expect(parseRemoteUrl("git@ghe.example.com:team/tool")).toEqual({ host: "ghe.example.com", owner: "team", name: "tool" });
  });

  test("a local path or an address with no owner and name is no GitHub repository", () => {
    for (const url of ["/x/y.git", "./x", "../x/y", "C:/x/y.git", "C:x/y", "file:///x/y.git", "https://github.com/example", "", "origin"]) {
      expect(parseRemoteUrl(url)).toBeNull();
    }
  });
});

describe("issueRepoOf (trustmybot/tmb#411)", () => {
  let repo: string;
  const git = (...args: string[]) => {
    const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  };

  beforeEach(() => {
    repo = mkdtempSync(path.join(tmpdir(), "tmb-issue-repo-"));
    git("init", "-q");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  test("unset is origin's repository, as githubRepoOf reads it", () => {
    git("remote", "add", "origin", "git@ghe.example.com:me/fork.git");
    expect(issueRepoOf(repo, null)).toEqual({ host: "ghe.example.com", owner: "me", name: "fork" });
  });

  test("a remote's name is the repository that remote's URL names", () => {
    git("remote", "add", "origin", "https://github.com/me/fork.git");
    git("remote", "add", "upstream", "https://github.com/example/project.git");
    expect(issueRepoOf(repo, "upstream")).toEqual(REPO);
  });

  test("an owner/name is that repository on origin's host", () => {
    git("remote", "add", "origin", "git@ghe.example.com:me/fork.git");
    expect(issueRepoOf(repo, "team/tool")).toEqual({ host: "ghe.example.com", owner: "team", name: "tool" });
  });

  test("null for a remote that does not exist, and for an owner/name or unset when origin names no GitHub repository", () => {
    git("remote", "add", "origin", "/some/local/path.git");
    expect(issueRepoOf(repo, "upstream")).toBeNull();
    expect(issueRepoOf(repo, "team/tool")).toBeNull();
    expect(issueRepoOf(repo, null)).toBeNull();
  });
});
