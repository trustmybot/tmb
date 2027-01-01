import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  checkStable,
  fallbackNote,
  main,
  moveMain,
  previousTag,
  releaseNotes,
  RELEASES_REPO,
  RUNS_TOKEN_VAR,
  type RunResult,
  type Runner,
} from "../../../scripts/release-rules.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

setDefaultTimeout(30_000);

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

type Call = { program: string; args: readonly string[]; env?: Readonly<Record<string, string>> };

/** A stub for git and gh: each call is answered by the first handler that returns a result. */
function stub(handlers: ((call: Call) => RunResult | undefined)[]): { run: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const run: Runner = (program, args, env) => {
    const call = { program, args, env };
    calls.push(call);
    for (const handler of handlers) {
      const result = handler(call);
      if (result) return result;
    }
    return { status: 1, stdout: "", stderr: `unexpected ${program} ${args.join(" ")}` };
  };
  return { run, calls };
}

const ok = (stdout = ""): RunResult => ({ status: 0, stdout, stderr: "" });
const fail = (stderr: string, status = 1): RunResult => ({ status, stdout: "", stderr });

type Run = {
  id: number;
  name: string;
  path: string;
  workflow_id: number;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
};

/** A workflow run of `workflow` started by the push of `tag`. */
function wfRun(tag: string, workflow: string, id: number, status = "completed", conclusion: string | null = "success", workflowId = 0): Run {
  return {
    id,
    name: workflow,
    path: `.github/workflows/${workflow}.yml`,
    workflow_id: workflowId || workflow.length,
    head_branch: tag,
    head_sha: SHA,
    status,
    conclusion,
    html_url: `https://github.com/trustmybot/tmb/actions/runs/${id}`,
  };
}

/** Every tag's push started ci and release, and both concluded success. */
function greenRuns(tags: Record<string, string>): Run[] {
  return Object.entries(tags).flatMap(([tag, sha], i) => [
    { ...wfRun(tag, "ci", 100 + i * 2, "completed", "success", 1), head_sha: sha },
    { ...wfRun(tag, "release", 101 + i * 2, "completed", "success", 2), head_sha: sha },
  ]);
}

/**
 * A repo with tags pointing at commits, the prereleases published in the release repo, and the
 * workflow runs GitHub's actions API lists (all green by default).
 */
function repo(tags: Record<string, string>, published: string[], runs: Run[] = greenRuns(tags)): ((call: Call) => RunResult | undefined)[] {
  return [
    ({ program, args }) => {
      if (program !== "gh" || args[0] !== "api" || !args[1]!.includes("/actions/runs?")) return undefined;
      const sha = /head_sha=([0-9a-f]+)/.exec(args[1]!)![1];
      const onSha = runs.filter((r) => tags[r.head_branch] === sha || !(r.head_branch in tags));
      return ok(JSON.stringify({ total_count: onSha.length, workflow_runs: onSha }));
    },
    ({ program, args }) => {
      if (program !== "git" || args[0] !== "tag" || args[1] !== "--list") return undefined;
      const pattern = new RegExp(`^${args[2]!.split("*").map(RegExp.escape).join(".*")}$`);
      return ok(Object.keys(tags).filter((t) => pattern.test(t)).join("\n") + "\n");
    },
    ({ program, args }) => {
      if (program !== "git" || args[0] !== "rev-list") return undefined;
      const commit = tags[args[3]!];
      return commit ? ok(`${commit}\n`) : fail(`unknown revision ${args[3]}`, 128);
    },
    ({ program, args }) => {
      if (program !== "gh" || args[0] !== "release" || args[1] !== "view") return undefined;
      expect(args).toContain(RELEASES_REPO);
      return published.includes(args[2]!) ? ok("true\n") : fail("release not found");
    },
  ];
}

describe("check-stable", () => {
  test("passes a stable tag whose commit an rc of the same version passed", () => {
    const { run } = stub(repo({ "v1.2.0-rc.1": OTHER, "v1.2.0-rc.2": SHA }, ["v1.2.0-rc.1", "v1.2.0-rc.2"]));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict).toEqual({ ok: true, message: `v1.2.0 on ${SHA} passed as v1.2.0-rc.2` });
  });

  test("refuses a stable tag with no rc of its version", () => {
    const { run } = stub(repo({ "v1.1.0-rc.1": SHA }, ["v1.1.0-rc.1"]));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("no rc tag v1.2.0-rc.N exists");
  });

  test("refuses a stable tag when the rc of the same version is on another commit", () => {
    const { run } = stub(repo({ "v1.2.0-rc.1": OTHER }, ["v1.2.0-rc.1"]));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain(`no rc tag of v1.2.0 points at ${SHA}`);
    expect(verdict.message).toContain("v1.2.0-rc.1");
  });

  test("refuses a stable tag whose rc on the same commit has no published prerelease", () => {
    const { run } = stub(repo({ "v1.2.0-rc.1": SHA }, []));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain(`has no published prerelease in ${RELEASES_REPO}`);
  });

  test("does not take an rc of another version on the same commit", () => {
    const { run } = stub(repo({ "v1.2.1-rc.1": SHA, "v1.2.0-rc.1": OTHER }, ["v1.2.1-rc.1", "v1.2.0-rc.1"]));
    expect(checkStable("v1.2.0", SHA, run).ok).toBe(false);
  });

  test("always passes an rc tag, without asking git or gh", () => {
    const { run, calls } = stub([]);
    expect(checkStable("v1.2.0-rc.3", SHA, run).ok).toBe(true);
    expect(calls).toEqual([]);
  });

  test("refuses a tag of any other shape", () => {
    const { run } = stub([]);
    expect(checkStable("v1.2", SHA, run)).toEqual({ ok: false, message: "v1.2 is neither vX.Y.Z nor vX.Y.Z-rc.N" });
  });

  test("asks GitHub's actions API for the rc's runs on the commit", () => {
    const { run, calls } = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"]));
    expect(checkStable("v1.2.0", SHA, run).ok).toBe(true);
    const api = calls.find((c) => c.program === "gh" && c.args[0] === "api")!;
    expect(api.args[1]).toBe(`repos/trustmybot/tmb/actions/runs?head_sha=${SHA}&event=push&per_page=100`);
  });

  test.each([
    ["a different workflow named release", { path: ".github/workflows/other.yml" }],
    ["a release run on another commit", { head_sha: OTHER }],
    ["a release run for another version", { head_branch: "v1.2.1-rc.1" }],
  ])("refuses stable when the only release evidence is %s", (_description, mismatch) => {
    const tag = "v1.2.0-rc.1";
    const runs = [
      wfRun(tag, "ci", 7, "completed", "success", 1),
      { ...wfRun(tag, "release", 8, "completed", "success", 2), ...mismatch },
    ];
    const { run } = stub(repo({ [tag]: SHA }, [tag], runs));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain(`${tag} has no release workflow run`);
  });

  test("recognizes a ref-qualified release workflow path regardless of its display name", () => {
    const tag = "v1.2.0-rc.1";
    const release = { ...wfRun(tag, "Publish RC", 8), path: `.github/workflows/release.yml@refs/tags/${tag}` };
    const { run } = stub(repo({ [tag]: SHA }, [tag], [release]));
    expect(checkStable("v1.2.0", SHA, run).ok).toBe(true);
  });

  test("refuses when an rc tag workflow concluded failure, naming the run", () => {
    const tags = { "v1.2.0-rc.1": SHA };
    const runs = [wfRun("v1.2.0-rc.1", "ci", 7, "completed", "failure", 1), wfRun("v1.2.0-rc.1", "release", 8, "completed", "success", 2)];
    const { run } = stub(repo(tags, ["v1.2.0-rc.1"], runs));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain('v1.2.0-rc.1\'s tag workflow run "ci" (https://github.com/trustmybot/tmb/actions/runs/7) concluded failure');
    expect(verdict.message).not.toContain("runs/8");
  });

  test("refuses when an rc tag workflow has not finished, naming the run", () => {
    const runs = [wfRun("v1.2.0-rc.1", "windows-hook", 9, "in_progress", null, 3), wfRun("v1.2.0-rc.1", "release", 10, "completed", "success", 2)];
    const { run } = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"], runs));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain('"windows-hook" (https://github.com/trustmybot/tmb/actions/runs/9) has not finished');
  });

  test("refuses a cancelled or skipped run: only success passes", () => {
    const runs = [wfRun("v1.2.0-rc.1", "ci", 11, "completed", "cancelled", 1)];
    const { run } = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"], runs));
    expect(checkStable("v1.2.0", SHA, run).message).toContain("concluded cancelled");
  });

  test("refuses an rc with no workflow runs at all", () => {
    const { run } = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"], []));
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("v1.2.0-rc.1 has no workflow runs in trustmybot/tmb");
  });

  test("ignores the runs of other tags on the same commit", () => {
    const runs = [...greenRuns({ "v1.2.0-rc.1": SHA }), wfRun("v1.2.0", "release", 50, "in_progress", null, 2)];
    const { run } = stub(repo({ "v1.2.0-rc.1": SHA, "v1.2.0": SHA }, ["v1.2.0-rc.1"], runs));
    expect(checkStable("v1.2.0", SHA, run).ok).toBe(true);
  });

  test("counts only the newest run of each workflow when the rc tag was pushed again", () => {
    const runs = [
      wfRun("v1.2.0-rc.1", "release", 20, "completed", "failure", 2),
      wfRun("v1.2.0-rc.1", "release", 21, "completed", "success", 2),
    ];
    const { run } = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"], runs));
    expect(checkStable("v1.2.0", SHA, run).ok).toBe(true);
  });

  test("passes on a green rc when another rc on the same commit went red", () => {
    const tags = { "v1.2.0-rc.1": SHA, "v1.2.0-rc.2": SHA };
    const runs = [
      wfRun("v1.2.0-rc.2", "release", 31, "completed", "failure", 2),
      wfRun("v1.2.0-rc.1", "release", 30, "completed", "success", 2),
    ];
    const { run } = stub(repo(tags, ["v1.2.0-rc.1", "v1.2.0-rc.2"], runs));
    expect(checkStable("v1.2.0", SHA, run)).toEqual({ ok: true, message: `v1.2.0 on ${SHA} passed as v1.2.0-rc.1` });
  });

  test("checks later pages for failed and pending workflows and newest runs", () => {
    const tag = "v1.2.0-rc.1";
    for (const [status, conclusion] of [["completed", "failure"], ["in_progress", null]] as const) {
      const first = Array.from({ length: 100 }, (_, i) => wfRun(tag, "ci", i + 1, "completed", "success", 1));
      const last = wfRun(tag, "release", 101, status, conclusion, 2);
      const { run, calls } = stub([
        ({ program, args }) => {
          if (program !== "gh" || args[0] !== "api") return undefined;
          const page = new URLSearchParams(args[1]!.split("?")[1]).get("page") ?? "1";
          return ok(JSON.stringify({ total_count: 101, workflow_runs: page === "1" ? first : [last] }));
        },
        ...repo({ [tag]: SHA }, [tag]),
      ]);
      expect(checkStable("v1.2.0", SHA, run, "workflow-token").ok).toBe(false);
      const pages = calls.filter(c => c.program === "gh" && c.args[0] === "api");
      expect(pages).toHaveLength(2);
      for (const page of pages) expect(page.env).toEqual({ GH_TOKEN: "workflow-token" });
    }
  });

  test("uses the newest run across pages", () => {
    const tag = "v1.2.0-rc.1";
    const first = Array.from({ length: 100 }, (_, i) => wfRun(tag, "ci", i + 1, "completed", "success", 1));
    const { run } = stub([
      ({ program, args }) => {
        if (program !== "gh" || args[0] !== "api") return undefined;
        const page = new URLSearchParams(args[1]!.split("?")[1]).get("page") ?? "1";
        return ok(JSON.stringify({ total_count: 101, workflow_runs: page === "1" ? first : [wfRun(tag, "ci", 101, "completed", "failure", 1)] }));
      },
      ...repo({ [tag]: SHA }, [tag]),
    ]);
    expect(checkStable("v1.2.0", SHA, run).message).toContain("concluded failure");
  });

  test("fails closed when a later page fails or is incomplete or malformed", () => {
    const tag = "v1.2.0-rc.1";
    const first = Array.from({ length: 100 }, (_, i) => wfRun(tag, "ci", i + 1, "completed", "success", 1));
    for (const second of [
      fail("HTTP 403"),
      ok("{"),
      ok(JSON.stringify({ total_count: 101, workflow_runs: [] })),
      ok(JSON.stringify({ total_count: 101, workflow_runs: [{}] })),
      ok(JSON.stringify({ total_count: 101, workflow_runs: [first[0]] })),
      ok(JSON.stringify({ total_count: 102, workflow_runs: [wfRun(tag, "ci", 101)] })),
    ]) {
      const { run } = stub([
        ({ program, args }) => {
          if (program !== "gh" || args[0] !== "api") return undefined;
          return args[1]!.includes("page=2") ? second : ok(JSON.stringify({ total_count: 101, workflow_runs: first }));
        },
        ...repo({ [tag]: SHA }, [tag]),
      ]);
      expect(checkStable("v1.2.0", SHA, run).ok).toBe(false);
    }
  });

  test("refuses when the actions API fails, saying so", () => {
    const { run } = stub([
      ({ program, args }) => (program === "gh" && args[0] === "api" ? fail("HTTP 403: Resource not accessible") : undefined),
      ...repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"]),
    ]);
    const verdict = checkStable("v1.2.0", SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain("could not read the workflow runs of v1.2.0-rc.1: HTTP 403");
  });

  test("the command exits non-zero on a refusal and zero on a pass", () => {
    const refused = stub(repo({}, []));
    expect(main(["check-stable", "v1.2.0", SHA], refused.run)).toBe(1);
    const passed = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"]));
    expect(main(["check-stable", "v1.2.0", SHA], passed.run)).toBe(0);
  });

  const runsCall = (calls: Call[]) => calls.find((c) => c.program === "gh" && c.args[0] === "api" && c.args[1]!.includes("/actions/runs"))!;
  const releaseCall = (calls: Call[]) => calls.find((c) => c.program === "gh" && c.args[0] === "release")!;

  test("reads the runs with the workflow's own token when it is given, and the prerelease with the ambient one", () => {
    const { run, calls } = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"]));
    expect(main(["check-stable", "v1.2.0", SHA], run, { GH_TOKEN: "releases-secret", [RUNS_TOKEN_VAR]: "workflow-token" })).toBe(0);
    expect(runsCall(calls).env).toEqual({ GH_TOKEN: "workflow-token" });
    expect(releaseCall(calls).args).toContain(RELEASES_REPO);
    expect(releaseCall(calls).env).toBeUndefined();
    for (const call of calls.filter((c) => c.program === "git")) expect(call.env).toBeUndefined();
  });

  test("falls back to the ambient GH_TOKEN for the runs when the workflow's token is absent or blank", () => {
    for (const env of [{ GH_TOKEN: "releases-secret" }, { GH_TOKEN: "releases-secret", [RUNS_TOKEN_VAR]: "  " }]) {
      const { run, calls } = stub(repo({ "v1.2.0-rc.1": SHA }, ["v1.2.0-rc.1"]));
      expect(main(["check-stable", "v1.2.0", SHA], run, env)).toBe(0);
      expect(runsCall(calls).env).toBeUndefined();
      expect(releaseCall(calls).env).toBeUndefined();
    }
  });
});

describe("previousTag", () => {
  const tags = ["v1.0.0", "v1.0.0-rc.1", "v1.1.0-rc.1", "v1.1.0-rc.2", "v1.1.0", "v1.2.0-rc.1", "v0.9.0", "not-a-tag", "v1.10.0-rc.1"];

  test("a stable tag's previous tag is the newest earlier stable tag", () => {
    expect(previousTag("v1.2.0", tags)).toBe("v1.1.0");
    expect(previousTag("v1.1.0", tags)).toBe("v1.0.0");
  });

  test("an rc tag's previous tag is the newest earlier rc tag, of any version", () => {
    expect(previousTag("v1.2.0-rc.2", tags)).toBe("v1.2.0-rc.1");
    expect(previousTag("v1.2.0-rc.1", tags)).toBe("v1.1.0-rc.2");
  });

  test("versions compare by number, not by text", () => {
    expect(previousTag("v1.10.0-rc.2", tags)).toBe("v1.10.0-rc.1");
    expect(previousTag("v1.9.0-rc.1", tags)).toBe("v1.2.0-rc.1");
  });

  test("the first tag of its kind has none", () => {
    expect(previousTag("v0.9.0", tags)).toBeUndefined();
    expect(previousTag("v1.0.0-rc.1", tags)).toBeUndefined();
  });
});

describe("notes", () => {
  const tags = { "v1.1.0": OTHER, "v1.2.0-rc.1": SHA, "v1.2.0": SHA };

  test("asks GitHub for the notes since the previous tag of the same kind", () => {
    const { run, calls } = stub([
      ...repo(tags, []),
      ({ program, args }) => (program === "gh" && args[0] === "api" ? ok("## What's Changed\n* a change\n") : undefined),
    ]);
    expect(releaseNotes("v1.2.0", SHA, run)).toEqual({ notes: "## What's Changed\n* a change", generated: true });
    const api = calls.find((c) => c.program === "gh")!;
    expect(api.args).toEqual([
      "api",
      "repos/trustmybot/tmb/releases/generate-notes",
      "-f",
      "tag_name=v1.2.0",
      "-f",
      "previous_tag_name=v1.1.0",
      "-q",
      ".body",
    ]);
  });

  test("leaves the previous tag out when there is none", () => {
    const { run, calls } = stub([...repo({ "v1.2.0-rc.1": SHA }, []), ({ program }) => (program === "gh" ? ok("notes") : undefined)]);
    releaseNotes("v1.2.0-rc.1", SHA, run);
    expect(calls.find((c) => c.program === "gh")!.args.some((a) => a.startsWith("previous_tag_name="))).toBe(false);
  });

  test("falls back to the one-line note when the API fails", () => {
    const { run } = stub([...repo(tags, []), ({ program }) => (program === "gh" ? fail("HTTP 403") : undefined)]);
    const result = releaseNotes("v1.2.0", SHA, run);
    expect(result.generated).toBe(false);
    expect(result.notes).toBe(`tmb 1.2.0 (stable) from trustmybot/tmb@${SHA}.`);
    expect(result.warning).toContain("HTTP 403");
  });

  test("falls back when the API returns no notes", () => {
    const { run } = stub([...repo(tags, []), ({ program }) => (program === "gh" ? ok("\n") : undefined)]);
    expect(releaseNotes("v1.2.0-rc.1", SHA, run).notes).toBe(fallbackNote("v1.2.0-rc.1", SHA));
    expect(fallbackNote("v1.2.0-rc.1", SHA)).toBe(`tmb 1.2.0-rc.1 (rc) from trustmybot/tmb@${SHA}.`);
  });

  test("the command prints the notes and exits zero even on the fallback", () => {
    const { run } = stub([...repo(tags, []), ({ program }) => (program === "gh" ? fail("down") : undefined)]);
    expect(main(["notes", "v1.2.0"], run, { GITHUB_SHA: SHA })).toBe(0);
  });
});

describe("move-main", () => {
  function gitRepo(ancestor: RunResult, push: RunResult = ok()) {
    return stub([
      ({ program, args }) => (program === "git" && args[0] === "fetch" ? ok() : undefined),
      ({ program, args }) => (program === "git" && args[0] === "merge-base" ? ancestor : undefined),
      ({ program, args }) => (program === "git" && args[0] === "push" ? push : undefined),
    ]);
  }

  test("fast-forwards main to the tag's commit", () => {
    const { run, calls } = gitRepo(ok());
    expect(moveMain(SHA, run)).toEqual({ ok: true, message: `main moved to ${SHA}` });
    expect(calls.map((c) => [c.program, ...c.args].join(" "))).toEqual([
      "git fetch origin main",
      `git merge-base --is-ancestor FETCH_HEAD ${SHA}`,
      `git push origin ${SHA}:refs/heads/main`,
    ]);
  });

  test("refuses, and pushes nothing, when main is not an ancestor of the commit", () => {
    const { run, calls } = gitRepo({ status: 1, stdout: "", stderr: "" });
    const verdict = moveMain(SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toContain(`main cannot fast-forward to ${SHA}`);
    expect(calls.some((c) => c.args[0] === "push")).toBe(false);
    expect(main(["move-main", SHA], run)).toBe(1);
  });

  test("fails with git's message when the push fails for another reason", () => {
    const { run } = gitRepo(ok(), fail("fatal: unable to access 'https://github.com/x/y/': Could not resolve host"));
    const verdict = moveMain(SHA, run);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toBe(
      `pushing ${SHA} to main failed: fatal: unable to access 'https://github.com/x/y/': Could not resolve host`,
    );
  });

  test("says main is protected, that nothing was pushed and what to do, when GitHub refuses a protected main", () => {
    for (const stderr of [
      "remote: error: GH006: Protected branch update failed for refs/heads/main.\n ! [remote rejected] main (protected branch hook declined)",
      "protected branch hook declined",
    ]) {
      const { run } = gitRepo(ok(), fail(stderr));
      const verdict = moveMain(SHA, run);
      expect(verdict.ok).toBe(false);
      expect(verdict.message).toContain("main is protected");
      expect(verdict.message).toContain("workflow's token cannot push to a protected main");
      expect(verdict.message).toContain("Nothing was pushed and the release stays published");
      expect(verdict.message).toContain("settle main by hand");
      expect(verdict.message).not.toContain(stderr);
      expect(main(["move-main", SHA], run)).toBe(1);
    }
  });

  test("gives the moved-main message when main moved between the fetch and the push", () => {
    const moved = moveMain(SHA, gitRepo({ status: 1, stdout: "", stderr: "" }).run);
    for (const stderr of [
      " ! [rejected]        aaaa -> main (non-fast-forward)",
      " ! [rejected]        aaaa -> main (fetch first)\nerror: failed to push some refs",
    ]) {
      const verdict = moveMain(SHA, gitRepo(ok(), fail(stderr)).run);
      expect(verdict).toEqual({ ok: false, message: moved.message });
      expect(verdict.message).toContain("Nothing was pushed and the release stays published");
    }
  });
});

describe("release.yml", () => {
  const workflow = readFileSync(path.join(REPO_ROOT, ".github/workflows/release.yml"), "utf8");

  test("no step reads package.json's version: the version comes from the tag only", () => {
    expect(workflow).not.toMatch(/package\.json|npm_package_version|\.version\b(?!\.outputs)/);
    expect(workflow).toContain('version="${GITHUB_REF_NAME#v}"');
    // Each TMB_VERSION a step sets is the version job's, which the tag gives.
    const settings = [...workflow.matchAll(/TMB_VERSION:\s*(.+)/g)].map((m) => m[1]!.trim());
    expect(settings.length).toBeGreaterThan(0);
    for (const value of settings) expect(value).toBe("${{ needs.version.outputs.tmb_version }}");
  });

  test("the version job checks a stable tag before anything builds", () => {
    const versionJob = workflow.slice(workflow.indexOf("  version:"), workflow.indexOf("  build:"));
    expect(versionJob).toContain('bun scripts/release-rules.ts check-stable "$GITHUB_REF_NAME" "$GITHUB_SHA"');
    expect(workflow).toMatch(/ {2}build:\n {4}needs: version/);
  });

  test("runs the full suite on both build runners only for rc tags", () => {
    const buildJob = workflow.slice(workflow.indexOf("  build:"), workflow.indexOf("  publish:"));
    expect(buildJob).toContain("runner: macos-latest");
    expect(buildJob).toContain("runner: ubuntu-latest");
    expect(buildJob).toMatch(/- if: needs\.version\.outputs\.channel == 'rc'\n {8}run: bun test\n {6}- run: bun scripts\/build\.ts/);
    expect(workflow.match(/run: bun test$/gm)).toHaveLength(1);
  });

  test("check-stable reads the runs with the workflow's own token, which the version job may use for actions: read", () => {
    const versionJob = workflow.slice(workflow.indexOf("  version:"), workflow.indexOf("  build:"));
    expect(versionJob).toMatch(/permissions:\n {6}contents: read\n {6}actions: read/);
    const step = versionJob.slice(versionJob.indexOf("Check the stable tag has a passed rc"));
    expect(step).toContain("GH_TOKEN: ${{ secrets.TMB_RELEASES_TOKEN }}");
    expect(step).toContain(`${RUNS_TOKEN_VAR}: \${{ github.token }}`);
  });

  test("the release takes its notes from the notes command, and main moves only after a stable publish", () => {
    expect(workflow).toContain("bun scripts/release-rules.ts notes");
    expect(workflow).toContain("--notes-file");
    const moveJob = workflow.slice(workflow.indexOf("  move-main:"));
    expect(moveJob).toMatch(/needs: \[version, publish\]\n {4}if: needs\.version\.outputs\.channel == 'stable'/);
    expect(moveJob).toMatch(/permissions:\n {6}contents: write/);
    expect(moveJob).toContain('bun scripts/release-rules.ts move-main "$GITHUB_SHA"');
  });
});
