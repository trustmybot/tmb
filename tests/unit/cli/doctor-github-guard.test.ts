// `tmb doctor` reports the rules only GitHub can enforce on a Feature branch repo's base: a pull
// request with an approval or tmb's status check, that check required, and no direct pushes. Local
// is at least as strict as online, so the check only reports: it never fails and never blocks.
// GitHub is a fake runner here; no test calls gh or the network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { runChecks, exitCode } from "../../../src/cli/commands/doctor/index.ts";
import type { GhResult, GithubRepo } from "../../../src/engine/index.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { env, HUMAN, of, project, setUpEachTest, withStore } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const CHECK = "github guards";
const PROTECTION = "repos/acme/app/branches/main/protection";
const RULES = "repos/acme/app/rules/branches/main";

/** A fake GitHub that answers each endpoint from `answers`, and keeps what was asked. */
function fakeGithub(answers: Record<string, GhResult>): { asked: string[]; githubApi: (repoDir: string, repo: GithubRepo, endpoint: string) => GhResult } {
  const asked: string[] = [];
  return {
    asked,
    githubApi: (_repoDir, repo, endpoint) => {
      expect(repo).toEqual({ host: "github.com", owner: "acme", name: "app" });
      asked.push(endpoint);
      return answers[endpoint] ?? { ok: false, why: `gh: Not Found (HTTP 404) for ${endpoint}`, notFound: true };
    },
  };
}

const json = (body: unknown): GhResult => ({ ok: true, stdout: JSON.stringify(body) });
const unprotected: GhResult = { ok: false, why: "gh: Branch not protected (HTTP 404)", notFound: true };
const noRules = json([]);

function onGithub(): void {
  git(project, "remote", "add", "origin", "https://github.com/acme/app.git");
}

function guards(answers: Record<string, GhResult>, overrides: Parameters<typeof env>[0] = {}) {
  const github = fakeGithub(answers);
  const findings = runChecks(env({ githubApi: github.githubApi, ...overrides }));
  return { findings, guard: of(findings, CHECK), asked: github.asked };
}

describe("the GitHub guards of a Feature branch repo's base", () => {
  test("a base that requires a pull request with an approval, tmb/review and no direct push has no finding", () => {
    onGithub();
    const { guard, asked } = guards({
      [PROTECTION]: json({ required_status_checks: { contexts: ["tmb/review"], checks: [{ context: "tmb/review" }] }, required_pull_request_reviews: { required_approving_review_count: 1 } }),
      [RULES]: noRules,
    });
    expect(asked).toContain(PROTECTION);
    expect(guard.length).toBe(1);
    expect(guard[0]!.status).toBe("ok");
    expect(guard[0]!.summary).toContain("tmb/review");
  });

  test("a ruleset gives the same guards as branch protection", () => {
    onGithub();
    const { guard } = guards({
      [PROTECTION]: unprotected,
      [RULES]: json([
        { type: "pull_request", parameters: { required_approving_review_count: 1 } },
        { type: "required_status_checks", parameters: { required_status_checks: [{ context: "tmb/review" }] } },
      ]),
    });
    expect(guard.map((finding) => finding.status)).toEqual(["ok"]);
  });

  test("an unprotected base reports each missing guard with what to turn on, and doctor still passes", () => {
    onGithub();
    const { findings, guard } = guards({ [PROTECTION]: unprotected, [RULES]: noRules });
    expect(guard.length).toBe(3);
    for (const finding of guard) {
      expect(finding.status).toBe("warn");
      expect(finding.fix!.say).toContain("GitHub");
      expect(finding.fix!.apply).toBeUndefined();
    }
    const said = guard.map((finding) => `${finding.summary} ${finding.fix!.say}`).join("\n");
    expect(said).toContain("merged by hand");
    expect(said).toContain("--no-verify");
    expect(said).toContain("direct pushes");
    expect(said).toContain("Require a pull request before merging");
    expect(said).toContain("Require status checks to pass");
    expect(said).toContain("tmb/review");
    expect(exitCode(findings)).toBe(0);
  });

  test("protection with a pull request and no tmb/review reports only --no-verify", () => {
    onGithub();
    const { guard } = guards({
      [PROTECTION]: json({ required_status_checks: { contexts: ["ci/build"], checks: [] }, required_pull_request_reviews: { required_approving_review_count: 1 } }),
      [RULES]: noRules,
    });
    expect(guard.length).toBe(1);
    expect(guard[0]!.status).toBe("warn");
    expect(guard[0]!.summary).toContain("--no-verify");
    expect(guard[0]!.fix!.say).toContain("tmb/review");
  });

  test("tmb/review alone guards against a hand merge and --no-verify, and direct pushes stay open", () => {
    onGithub();
    const { guard } = guards({ [PROTECTION]: json({ required_status_checks: { contexts: ["tmb/review"] } }), [RULES]: noRules });
    expect(guard.length).toBe(1);
    expect(guard[0]!.status).toBe("warn");
    expect(guard[0]!.summary).toContain("direct pushes");
  });

  test("gh missing is a note that could not check, never a failure, and asks GitHub nothing", () => {
    onGithub();
    const { findings, guard, asked } = guards({}, { gh: () => ({ installed: false, signedIn: false }) });
    expect(asked).toEqual([]);
    expect(guard.length).toBe(1);
    expect(guard[0]!.status).toBe("ok");
    expect(guard[0]!.summary).toContain("could not check");
    expect(guard[0]!.summary).toContain("not installed");
    expect(exitCode(findings)).toBe(0);
  });

  test("gh signed out is a note that could not check", () => {
    onGithub();
    const { guard, asked } = guards({}, { gh: () => ({ installed: true, signedIn: false }) });
    expect(asked).toEqual([]);
    expect(guard[0]!.status).toBe("ok");
    expect(guard[0]!.summary).toContain("could not check");
  });

  test("GitHub refusing or offline is a note that could not check, with the reason", () => {
    onGithub();
    const { guard } = guards({
      [PROTECTION]: { ok: false, why: "gh: Must have admin rights to Repository. (HTTP 403)", notFound: false },
      [RULES]: { ok: false, why: "error connecting to api.github.com", notFound: false },
    });
    expect(guard.length).toBe(1);
    expect(guard[0]!.status).toBe("ok");
    expect(guard[0]!.summary).toContain("could not check");
    expect(guard[0]!.summary).toContain("HTTP 403");
    expect(guard[0]!.summary).toContain("error connecting");
  });

  test("doctor without a GitHub client asks nothing and notes it could not check", () => {
    onGithub();
    const [guard] = of(runChecks(env()), CHECK);
    expect(guard!.status).toBe("ok");
    expect(guard!.summary).toContain("could not check");
  });

  test("a repo whose origin is not GitHub is not asked", () => {
    const { guard, asked } = guards({});
    expect(asked).toEqual([]);
    expect(guard[0]!.status).toBe("ok");
    expect(guard[0]!.summary).toContain("no GitHub repository");
  });

  test("a repo that follows another branching strategy is not asked", () => {
    onGithub();
    withStore(project, (store) => writeSetting(store, HUMAN, "branching_strategy", "github-flow"));
    const { guard, asked } = guards({ [PROTECTION]: unprotected, [RULES]: noRules });
    expect(asked).toEqual([]);
    expect(guard[0]!.status).toBe("ok");
    expect(guard[0]!.summary).toContain("Feature branch");
  });
});
