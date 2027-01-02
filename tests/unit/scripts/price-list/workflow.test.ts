import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { SOURCE_NAMES } from "../../../../scripts/price-list/sources.ts";

setDefaultTimeout(30_000);

const FILE = path.join(import.meta.dir, "..", "..", "..", "..", ".github", "workflows", "price-list.yml");
const text = readFileSync(FILE, "utf8");
type Step = { name?: string; uses?: string; run?: string; id?: string; if?: string; env?: Record<string, string>; with?: Record<string, unknown>; "continue-on-error"?: boolean };
const workflow = Bun.YAML.parse(text) as {
  on: { schedule: { cron: string }[]; workflow_dispatch: { inputs: { accept: { type: string; options: string[] }; history_since: { type: string; default: string } } } };
  permissions: Record<string, string>;
  concurrency: { group: string };
  jobs: { update: { steps: Step[] } };
};
const steps = workflow.jobs.update.steps;

describe("the price-list workflow", () => {
  test("runs daily at 17:17 UTC and by hand with a choice of exactly the sources to accept", () => {
    expect(workflow.on.schedule).toEqual([{ cron: "17 17 * * *" }]);
    expect(workflow.on.workflow_dispatch.inputs.accept).toMatchObject({ type: "choice", options: ["none", ...SOURCE_NAMES] });
  });

  test("may only write contents, in one concurrency group, and checks out without keeping the token", () => {
    expect(workflow.permissions).toEqual({ contents: "write" });
    expect(workflow.concurrency.group).toBe("price-list");
    expect(steps[0]).toMatchObject({ uses: "actions/checkout@v4", with: { "persist-credentials": false } });
    expect(steps[1]).toMatchObject({ uses: "oven-sh/setup-bun@v2", with: { "bun-version-file": ".bun-version" } });
  });

  test("publishes to the prices branch without force, never to dev or main", () => {
    const pushes = text.split("\n").filter((l) => /git push/.test(l));
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toContain("HEAD:refs/heads/prices");
    expect(pushes[0]).not.toMatch(/--force|\s-f\s|\+HEAD|refs\/heads\/(dev|main)/);
    expect(text).not.toMatch(/--force|--force-with-lease/);
  });

  test("starts a new history only when ls-remote succeeds and shows the branch missing", () => {
    const clone = steps.find((s) => s.name === "Get the prices branch")!.run!;
    expect(clone).toContain('if ! heads=$(git ls-remote --heads "$url" refs/heads/prices)');
    expect(clone.indexOf("git ls-remote")).toBeLessThan(clone.indexOf("git init -b prices"));
    expect(clone).toMatch(/if \[ -n "\$heads" \]; then[\s\S]*exit 1/);
    expect(clone.match(/git init/g)).toHaveLength(1);
  });

  test("clones only the prices branch, one commit deep", () => {
    const clone = steps.find((s) => s.name === "Get the prices branch")!.run!;
    expect(clone).toMatch(/git clone --branch prices --single-branch --depth 1 /);
  });

  test("runs the script with continue-on-error and a last step turns its failure into a red job", () => {
    const run = steps.find((s) => s.id === "update")!;
    expect(run["continue-on-error"]).toBe(true);
    expect(run.run).toContain("scripts/price-list/index.ts");
    const last = steps.at(-1)!;
    expect(last.if).toBe("steps.update.outcome == 'failure' || steps.history.outcome == 'failure'");
    expect(last.run).toContain("exit 1");
  });

  test("commits held.json with prices.json, in a red run too, before it looks for a change", () => {
    const commit = steps.find((s) => s.name === "Commit and push when something changed")!;
    expect(commit.if).toBeUndefined();
    expect(commit.run).toContain("if [ -f held.json ]; then git add held.json; fi");
    expect(commit.run!.indexOf("git add held.json")).toBeLessThan(commit.run!.indexOf("git diff --cached --quiet"));
    expect(steps.indexOf(commit)).toBeLessThan(steps.length - 1);
  });

  test("reads the archived pages before the sources, only when asked, and goes on when that fails", () => {
    expect(workflow.on.workflow_dispatch.inputs.history_since).toMatchObject({ type: "string", default: "" });
    const history = steps.find((s) => s.id === "history")!;
    expect(history).toMatchObject({ if: "inputs.history_since != ''", "continue-on-error": true, env: { HISTORY_SINCE: "${{ inputs.history_since }}" } });
    expect(history.run).toContain('--history-since "$HISTORY_SINCE"');
    expect(steps.indexOf(history)).toBeLessThan(steps.findIndex((s) => s.id === "update"));
  });

  test("the token is only in the env of the steps that need it, and the choice reaches the shell through env", () => {
    const withToken = steps.filter((s) => JSON.stringify(s).includes("secrets.GITHUB_TOKEN")).map((s) => s.name);
    expect(withToken).toEqual(["Get the prices branch", "Commit and push when something changed"]);
    for (const s of steps) expect(s.run ?? "").not.toContain("${{");
    expect(steps.find((s) => s.id === "update")!.env).toEqual({ ACCEPT: "${{ inputs.accept }}" });
  });
});
