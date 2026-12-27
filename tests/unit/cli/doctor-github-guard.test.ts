// `tmb doctor` reports the rules only GitHub can enforce on a Feature branch repo's base: a pull
// request with an approval or tmb's status check, that check required, and no direct pushes. Local
// is at least as strict as online, so the check only reports: it never fails and never blocks.
// GitHub is a fake runner here; no test calls gh or the network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runChecks, exitCode } from "../../../src/cli/commands/doctor/index.ts";
import type { GhResult, GithubRepo } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { env, of, project, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const CHECK = "github guards";
const PROTECTION = "repos/acme/app/branches/main/protection";
const RULES = "repos/acme/app/rules/branches/main";
const REPO = "repos/acme/app";

/** The page of the base's rules that `endpoint` asks for, as GitHub cuts it: 30 unless the ask gives a size. */
function rulesPage(answers: Record<string, GhResult>, endpoint: string): GhResult | undefined {
  const [route, query] = endpoint.split("?");
  const answer = route === RULES ? answers[RULES] : undefined;
  if (answer?.ok !== true) return answer;
  const rules: unknown = JSON.parse(answer.stdout);
  return Array.isArray(rules) ? json(rules.slice(0, Number(new URLSearchParams(query).get("per_page") ?? 30))) : answer;
}

/** A fake GitHub that answers each endpoint from `answers`, and keeps what was asked. */
function fakeGithub(answers: Record<string, GhResult>): { asked: string[]; githubApi: (repoDir: string, repo: GithubRepo, endpoint: string) => GhResult } {
  const asked: string[] = [];
  return {
    asked,
    githubApi: (_repoDir, repo, endpoint) => {
      expect(repo).toEqual({ host: "github.com", owner: "acme", name: "app" });
      asked.push(endpoint);
      return rulesPage(answers, endpoint) ?? answers[endpoint] ?? { ok: false, why: `gh: Not Found (HTTP 404) for ${endpoint}`, notFound: true };
    },
  };
}

const json = (body: unknown): GhResult => ({ ok: true, stdout: JSON.stringify(body) });
const unprotected: GhResult = { ok: false, why: "gh: Branch not protected (HTTP 404)", notFound: true };
const noRules = json([]);

function onGithub(): void {
  git(project, "config", "remote.origin.url", "https://github.com/acme/app.git");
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

});

describe("a base with a merge queue", () => {
  const WORKFLOWS = "repos/acme/app/contents/.github/workflows?ref=main";
  const GUARDED = { type: "pull_request", parameters: { required_approving_review_count: 1 } };
  const QUEUE = { type: "merge_queue", parameters: { grouping_strategy: "ALLGREEN" } };
  const requires = (...checks: (string | { context: string; integration_id?: number })[]) => ({
    type: "required_status_checks",
    parameters: { required_status_checks: checks.map((check) => (typeof check === "string" ? { context: check } : check)) },
  });
  const MARK = "name: mark\non: merge_group\njobs:\n  mark:\n    name: tmb/review\n    runs-on: x\n";

  /** The findings beyond the guards themselves, on a base with these rules and workflow files. */
  function queued(rules: unknown[], files: Record<string, string>, more: Record<string, GhResult> = {}) {
    onGithub();
    const names = Object.keys(files);
    const { findings, guard, asked } = guards({
      [PROTECTION]: unprotected,
      [RULES]: json([GUARDED, ...rules]),
      [REPO]: json({ allow_auto_merge: true }),
      [WORKFLOWS]: json(names.map((name) => ({ name, path: `.github/workflows/${name}`, sha: `sha-${name}` }))),
      ...Object.fromEntries(names.map((name) => [`repos/acme/app/git/blobs/sha-${name}`, json({ encoding: "base64", content: Buffer.from(files[name]!).toString("base64") })])),
      ...more,
    });
    expect(exitCode(findings)).toBe(0);
    const said = guard.filter((finding) => /merge queue|merge_group|also runs on|could not check/.test(finding.summary));
    return { said, asked };
  }

  test("a required check whose job runs in no merge_group workflow is warned of, with the file and the event to add", () => {
    const { said } = queued([QUEUE, requires("tmb/review", "test", "Lint it")], {
      "ci.yml": "on: [push, pull_request]\njobs:\n  test:\n    runs-on: x\n  lint:\n    name: Lint it\n    runs-on: x\n",
      "mark.yml": MARK,
      "README.md": "not: [a workflow",
    });
    expect(said.map(({ status }) => status)).toEqual(["warn", "warn"]);
    expect(said[0]!.summary).toContain("requires test,");
    expect(said[1]!.summary).toContain("requires Lint it,");
    for (const { fix } of said) {
      expect(fix!.say).toContain("in .github/workflows/ci.yml");
      expect(fix!.say).toContain("merge_group");
      expect(fix!.apply).toBeUndefined();
    }
  });

  test.each([
    ["merge_group as the one event", "on: merge_group"],
    ["merge_group in a list", "on: [pull_request, merge_group]"],
    ["merge_group with its types", "on:\n  pull_request:\n  merge_group:\n    types: [checks_requested]"],
    ["merge_group with no value", "on:\n  merge_group:\n  pull_request:"],
  ])("a job that runs on %s is not warned of", (_what, on) => {
    expect(queued([QUEUE, requires("test")], { "ci.yml": `${on}\njobs:\n  test:\n    runs-on: x\n` }).said).toEqual([]);
  });

  test("a second workflow that runs the job on merge_group is enough", () => {
    const job = "jobs:\n  test:\n    runs-on: x\n";
    expect(queued([QUEUE, requires("test")], { "ci.yml": `on: pull_request\n${job}`, "queue.yaml": `on: merge_group\n${job}` }).said).toEqual([]);
  });

  test("classic protection's required checks count too", () => {
    const { said } = queued([QUEUE], { "ci.yml": "on: push\njobs:\n  test:\n    runs-on: x\n" }, { [PROTECTION]: json({ required_status_checks: { contexts: ["test"], checks: [{ context: "test", app_id: 15368 }] } }) });
    expect(said).toHaveLength(1);
    expect(said[0]!.summary).toContain("requires test,");
  });

  test.each([
    ["no workflow file holds", "jobs:\n  other:\n    runs-on: x\n"],
    ["only a matrix may report", "jobs:\n  test:\n    strategy:\n      matrix:\n        os: [a]\n    runs-on: x\n"],
    ["only an expression may name", "jobs:\n  a:\n    name: te${{ 'st' }}\n    runs-on: x\n"],
    ["only a reusable workflow may report", "jobs:\n  test:\n    uses: ./.github/workflows/other.yml\n"],
  ])("nothing is said of a required check that %s", (_what, jobs) => {
    expect(queued([QUEUE, requires("test")], { "ci.yml": `on: pull_request\n${jobs}` }).said).toEqual([]);
  });

  test("nothing is said of a check that a job of a name tmb cannot tell may report in the queue", () => {
    const said = (name: string) => queued([QUEUE, requires("test 1")], { "ci.yml": "on: push\njobs:\n  a:\n    name: test 1\n", "queue.yml": `on: merge_group\njobs:\n  a:\n    name: ${name}\n` }).said;
    expect(said("test ${{ 1 }}")).toEqual([]);
  });

  test("a workflow only others call holds no check of its own", () => {
    expect(queued([QUEUE, requires("test")], { "ci.yml": "on: workflow_call\njobs:\n  test:\n    runs-on: x\n" }).said).toEqual([]);
  });

  test("with no queue nothing is said and no workflow file is read", () => {
    const { said, asked } = queued([requires("tmb/review", "test")], { "ci.yml": "on: push\njobs:\n  test:\n    runs-on: x\n" });
    expect(said).toEqual([]);
    expect(asked).not.toContain(WORKFLOWS);
  });

  test("tmb/review with no job in the queue is warned of with the workflow to add, which the docs hold too and which ends the warning", () => {
    const { said } = queued([QUEUE, requires("tmb/review")], {}, { [WORKFLOWS]: { ok: false, why: "gh: Not Found (HTTP 404)", notFound: true } });
    expect(said.map(({ status }) => status)).toEqual(["warn"]);
    expect(said[0]!.summary).toContain("requires tmb/review");
    const say = said[0]!.fix!.say;
    const given = say.slice(say.indexOf("\n") + 1).replace(/^ {8}/gm, "");
    const docs = readFileSync(path.join(import.meta.dir, "../../../docs/flows/3_GIT.md"), "utf8");
    expect(docs).toContain(`\`\`\`yaml\n${given}\n\`\`\``);
  });

  test("the workflow the fix gives, once added, is not warned of", () => {
    const docs = readFileSync(path.join(import.meta.dir, "../../../docs/flows/3_GIT.md"), "utf8");
    const [, given] = /```yaml\n(name: tmb\/review[\s\S]*?)```/.exec(docs)!;
    expect(queued([QUEUE, requires("tmb/review")], { "tmb-review.yml": given! }).said).toEqual([]);
  });

  test("a tmb/review job that runs on another event too is warned of", () => {
    const { said } = queued([QUEUE, requires("tmb/review")], { "mark.yml": MARK.replace("on: merge_group", "on: [merge_group, pull_request]") });
    expect(said).toHaveLength(1);
    expect(said[0]!.status).toBe("warn");
    expect(said[0]!.summary).toContain(".github/workflows/mark.yml also runs on pull_request");
  });

  test("a tmb/review job that runs only on pull_request is warned of, and the queue still lacks one", () => {
    const { said } = queued([QUEUE, requires("tmb/review")], { "mark.yml": MARK.replace("merge_group", "pull_request") });
    expect(said.map(({ summary }) => summary)).toEqual([expect.stringContaining("not on the queue's own"), expect.stringContaining("runs on pull_request")]);
  });

  test("a queue and a required check past the 30th rule are read", () => {
    const others = Array.from({ length: 30 }, () => ({ type: "required_signatures" }));
    const { said } = queued([...others, QUEUE, requires("test")], { "ci.yml": "on: push\njobs:\n  test:\n    runs-on: x\n" });
    expect(said.map(({ summary }) => summary)).toEqual([expect.stringContaining("requires test,")]);
  });

  const UNSURE = [
    ["an expression names", "jobs:\n  a:\n    name: tmb/${{ 'review' }}\n    runs-on: x\n"],
    ["a matrix makes", "jobs:\n  a:\n    name: tmb/review\n    strategy:\n      matrix:\n        os: [a]\n    runs-on: x\n"],
    ["a reusable workflow makes", "jobs:\n  a:\n    name: tmb/review\n    uses: ./.github/workflows/other.yml\n"],
  ] as const;
  test.each(UNSURE)("nothing is said of tmb/review when a job that %s may report it in the queue", (_what, jobs) => {
    expect(queued([QUEUE, requires("tmb/review")], { "mark.yml": `on: merge_group\n${jobs}` }).said).toEqual([]);
  });

  test.each(UNSURE)("a job that %s and does not run in the queue leaves tmb/review with none", (_what, jobs) => {
    const { said } = queued([QUEUE, requires("tmb/review")], { "mark.yml": `on: pull_request\n${jobs}` });
    expect(said.map(({ summary }) => summary)).toEqual([expect.stringContaining("not on the queue's own")]);
  });

  test("a tmb/review job that only others call is no job elsewhere, and none in the queue", () => {
    const called = MARK.replace("merge_group", "workflow_call");
    expect(queued([QUEUE, requires("tmb/review")], { "called.yml": called }).said.map(({ summary }) => summary)).toEqual([expect.stringContaining("not on the queue's own")]);
    expect(queued([QUEUE, requires("tmb/review")], { "called.yml": called, "mark.yml": MARK }).said).toEqual([]);
    expect(queued([QUEUE, requires("tmb/review")], { "mark.yml": MARK.replace("merge_group", "[merge_group, workflow_call]") }).said).toEqual([]);
  });

  test("a rule that takes tmb/review from one app only is told to take any source", () => {
    const { said } = queued([QUEUE, requires({ context: "tmb/review", integration_id: 15368 })], { "mark.yml": MARK });
    expect(said).toHaveLength(1);
    expect(said[0]!.status).toBe("warn");
    expect(said[0]!.fix!.say).toContain("any source");
  });

  test.each([
    ["GitHub refuses", { ok: false, why: "gh: Server Error (HTTP 500)", notFound: false }, "HTTP 500"],
    ["are not a list", json({}), "not a list of rules"],
    ["require checks in no list", json([QUEUE, { type: "required_status_checks" }]), "malformed required status checks"],
  ] as [string, GhResult, string][])("rules that %s are a could not check that names the merge queue", (_what, rules, why) => {
    const { said, asked } = queued([], {}, { [PROTECTION]: json({ required_pull_request_reviews: { required_approving_review_count: 1 } }), [RULES]: rules });
    expect(said.map(({ status }) => status)).toEqual(["ok"]);
    expect(said[0]!.summary).toContain("could not check");
    expect(said[0]!.summary).toContain("the merge queue's rulesets: ");
    expect(said[0]!.summary).toContain(why);
    expect(asked).not.toContain(WORKFLOWS);
  });

  test.each([
    ["no check is required", []],
    ["a required check runs in the queue", [requires("tmb/review")]],
  ])("a repo that does not allow auto-merge is warned of once when %s, with the setting to turn on", (_what, rules) => {
    const { said } = queued([QUEUE, ...rules], { "mark.yml": MARK }, { [REPO]: json({ allow_auto_merge: false }) });
    expect(said.map(({ status }) => status)).toEqual(["warn"]);
    expect(said[0]!.summary).toContain("`gh pr merge` cannot queue a pull request");
    expect(said[0]!.fix!.say).toContain("in acme/app's Settings > General > Pull Requests, turn on 'Allow auto-merge'");
    expect(said[0]!.fix!.say).toContain("tmb never changes this setting");
    expect(said[0]!.fix!.apply).toBeUndefined();
  });

  test("a repo that does not allow auto-merge is warned of beside the queue's other gaps", () => {
    const { said } = queued([QUEUE, requires("test")], { "ci.yml": "on: push\njobs:\n  test:\n    runs-on: x\n" }, { [REPO]: json({ allow_auto_merge: false }) });
    expect(said.map(({ summary }) => summary)).toEqual([expect.stringContaining("auto-merge"), expect.stringContaining("requires test,")]);
  });

  test.each([
    ["allows auto-merge", { allow_auto_merge: true }],
    ["does not show the setting", { name: "app" }],
  ])("nothing is said of a repo that %s", (_what, body) => {
    const { said, asked } = queued([QUEUE], {}, { [REPO]: json(body) });
    expect(said).toEqual([]);
    expect(asked).toContain(REPO);
  });

  test("with no queue the repo is not asked for its auto-merge setting", () => {
    const { said, asked } = queued([requires("tmb/review")], { "mark.yml": MARK }, { [REPO]: json({ allow_auto_merge: false }) });
    expect(said).toEqual([]);
    expect(asked).not.toContain(REPO);
  });

  test("a repo that cannot be read is a could not check that names the setting", () => {
    const { said } = queued([QUEUE], {}, { [REPO]: { ok: false, why: "gh: Server Error (HTTP 500)", notFound: false } });
    expect(said.map(({ status }) => status)).toEqual(["ok"]);
    expect(said[0]!.summary).toContain("could not check");
    expect(said[0]!.summary).toContain("auto-merge setting: gh: Server Error (HTTP 500)");
  });

  test("a workflow file or an answer that cannot be read is a plain could not check", () => {
    const offline: GhResult = { ok: false, why: "error connecting to api.github.com", notFound: false };
    const files = { "ci.yml": "on: push\njobs:\n  test:\n    runs-on: x\n", "bad.yml": "name: a: b\n\t- c" };
    const cases = [queued([QUEUE, requires("test")], files), queued([QUEUE, requires("test")], {}, { [WORKFLOWS]: offline })];
    for (const { said } of cases) {
      expect(said.map(({ status }) => status)).toEqual(["ok"]);
      expect(said[0]!.summary).toContain("could not check");
      expect(said[0]!.summary).toContain(".github/workflows");
    }
  });
});
