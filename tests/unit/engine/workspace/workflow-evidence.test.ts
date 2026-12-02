// The workflow scan's reading, in temporary git repositories: branches, remotes, tags and
// environment branches from git; GitHub through a fake query, so no test reaches the network.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { collectWorkflowEvidence, type GithubQuery, scanWorkflow } from "../../../../src/engine/workspace/index.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const GIT_ENV = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES"] as const;
const savedEnv = Object.fromEntries(GIT_ENV.map((name) => [name, process.env[name]]));

let scratch: string;

beforeAll(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-workflow-scan-")));
  // Keep the machine's git configuration, and any repository above the scratch folder, out of the tests.
  process.env.GIT_CONFIG_GLOBAL = path.join(scratch, "no-gitconfig");
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CEILING_DIRECTORIES = scratch;
});

afterAll(() => {
  for (const name of GIT_ENV) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  rmSync(scratch, { recursive: true, force: true });
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(scratch, "case-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function commit(message: string): void {
  writeFileSync(path.join(dir, `${message}.txt`), message);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
}

function repoWithMain(): void {
  git(dir, "init", "-q", "-b", "main");
  commit("first");
}

/** A fake gh that fails as a signed-out gh does, counting its calls. */
function signedOut(): GithubQuery & { calls: number } {
  const query: GithubQuery = () => {
    counted.calls += 1;
    return { ok: false, why: "gh auth login: you are not logged into any GitHub hosts", notFound: false };
  };
  const counted = Object.assign(query, { calls: 0 });
  return counted;
}

describe("collectWorkflowEvidence", () => {
  test("reports local branches, remotes, remote branches and tags", () => {
    repoWithMain();
    git(dir, "branch", "develop");
    git(dir, "tag", "v1.0");
    git(dir, "remote", "add", "upstream", path.join(scratch, "nowhere"));
    git(dir, "update-ref", "refs/remotes/upstream/release/2.3", "HEAD");
    const evidence = collectWorkflowEvidence(dir, signedOut());
    expect(evidence.hasHistory).toBe(true);
    expect(evidence.baseBranch).toBe("main");
    expect(evidence.localBranches).toEqual(["develop", "main"]);
    expect(evidence.remotes).toEqual(["upstream"]);
    expect(evidence.remoteBranches).toEqual(["upstream/release/2.3"]);
    expect(evidence.tags).toEqual(["v1.0"]);
    expect(evidence.tagCount).toBe(1);
  });

  test("a repo with no commit, branch or remote reports no history", () => {
    git(dir, "init", "-q", "-b", "main");
    const gh = signedOut();
    const result = scanWorkflow(dir, gh);
    expect(result.evidence.hasHistory).toBe(false);
    expect(result.evidence.localBranches).toEqual([]);
    expect(result.matched[0]!.row).toBe(1);
    expect(result.preset.id).toBe("github-flow");
    expect(gh.calls).toBe(0);
  });

  test("a folder that is no git repo reports no history and git as unread", () => {
    const evidence = collectWorkflowEvidence(dir, signedOut());
    expect(evidence.hasHistory).toBe(false);
    expect(evidence.unread.map((source) => source.source)).toEqual(["git", "github"]);
  });

  test("with no GitHub origin, GitHub is unread and the preset comes from git alone", () => {
    repoWithMain();
    git(dir, "branch", "develop");
    const gh = signedOut();
    const result = scanWorkflow(dir, gh);
    expect(gh.calls).toBe(0);
    expect(result.evidence.github).toBeNull();
    expect(result.evidence.unread).toEqual([{ source: "github", why: expect.stringMatching(/origin names no GitHub repository/) }]);
    expect(result.preset.id).toBe("gitflow");
  });

  test("with gh signed out, GitHub is unread with gh's reason and the preset still comes from git", () => {
    repoWithMain();
    git(dir, "branch", "release/1.0");
    git(dir, "branch", "hotfix/crash");
    git(dir, "remote", "add", "origin", "https://github.com/acme/app.git");
    const gh = signedOut();
    const result = scanWorkflow(dir, gh);
    expect(gh.calls).toBe(1);
    expect(result.evidence.github).toBeNull();
    expect(result.evidence.unread).toEqual([{ source: "github", why: expect.stringMatching(/gh could not read acme\/app: .*not logged in/) }]);
    expect(result.preset.id).toBe("gitflow");
    expect(result.branchingStrategy).toBe("feature-branch");
  });

  test("with gh absent, GitHub is unread and the scan still answers", () => {
    repoWithMain();
    git(dir, "remote", "add", "origin", "git@github.com:acme/app.git");
    const absent: GithubQuery = () => ({ ok: false, why: "spawnSync gh ENOENT", notFound: false });
    const result = scanWorkflow(dir, absent);
    expect(result.evidence.unread[0]).toEqual({ source: "github", why: expect.stringMatching(/ENOENT/) });
    expect(result.preset).toBeDefined();
  });

  test("an origin on another host is not read as GitHub", () => {
    repoWithMain();
    git(dir, "remote", "add", "origin", "https://gitlab.com/acme/app.git");
    const gh = signedOut();
    const evidence = collectWorkflowEvidence(dir, gh);
    expect(gh.calls).toBe(0);
    expect(evidence.unread[0]!.why).toBe("origin is on gitlab.com, not GitHub");
  });

  test("reads GitHub's merged pull requests and the fork flag, newest first", () => {
    repoWithMain();
    git(dir, "remote", "add", "origin", "https://github.com/acme/app.git");
    const node = (number: number, closes: number) => ({
      number,
      baseRefName: "main",
      headRefName: `fix-${number}`,
      createdAt: "2026-01-01T00:00:00Z",
      mergedAt: "2026-01-02T00:00:00Z",
      additions: 10,
      deletions: 2,
      closingIssuesReferences: { totalCount: closes },
    });
    let asked: Record<string, string> = {};
    const gh: GithubQuery = (_dir, _repo, _query, variables) => {
      asked = variables;
      return { ok: true, stdout: JSON.stringify({ data: { repository: { isFork: false, pullRequests: { nodes: [node(4, 1), node(7, 1), node(5, 1)] } } } }) };
    };
    const result = scanWorkflow(dir, gh);
    expect(asked).toEqual({ owner: "acme", name: "app" });
    expect(result.evidence.unread).toEqual([]);
    expect(result.evidence.github?.repo).toBe("acme/app");
    expect(result.evidence.github?.mergedPullRequests.map((pull) => [pull.number, pull.headBranch, pull.closesIssues])).toEqual([
      [7, "fix-7", 1],
      [5, "fix-5", 1],
      [4, "fix-4", 1],
    ]);
    expect(result.preset.id).toBe("trunk-based");
    expect(result.branchingStrategy).toBe("trunk-based");
  });

  test("GitHub's answer that is not JSON leaves GitHub unread", () => {
    repoWithMain();
    git(dir, "remote", "add", "origin", "https://github.com/acme/app.git");
    const evidence = collectWorkflowEvidence(dir, () => ({ ok: true, stdout: "<html>" }));
    expect(evidence.unread).toEqual([{ source: "github", why: "GitHub's answer was not JSON" }]);
  });

  test("an environment branch that main is merged into is reported with its merges", () => {
    repoWithMain();
    git(dir, "checkout", "-q", "-b", "production");
    commit("hotfix-on-production");
    git(dir, "checkout", "-q", "main");
    commit("feature");
    git(dir, "checkout", "-q", "production");
    git(dir, "merge", "-q", "--no-ff", "--no-edit", "main");
    git(dir, "checkout", "-q", "main");
    const result = scanWorkflow(dir, signedOut());
    expect(result.evidence.environmentBranches).toEqual([{ branch: "production", mergesFromBase: 1, atBaseCommit: false }]);
    expect(result.preset.id).toBe("gitlab-flow");
  });

  test("the same repo gives the same answer", () => {
    repoWithMain();
    git(dir, "branch", "develop");
    expect(scanWorkflow(dir, signedOut())).toEqual(scanWorkflow(dir, signedOut()));
  });
});
