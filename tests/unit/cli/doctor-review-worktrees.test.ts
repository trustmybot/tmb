// Finding 40: doctor knows the review worktree feature_brief hands the reviewer. One left by a branch
// that ended is a warning that --fix removes after a yes; one of an open branch is the reviewer's, not an unwired worktree.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { FeatureCommand } from "../../../src/cli/commands/feature.ts";
import { git } from "../../lib/git.ts";
import { answering, env, HUMAN, io, of, project, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const FEATURE = "feat/goal";

/** A feature branch whose brief, as `tmb feature brief` gives it, handed out a review worktree; returns the worktree. */
async function briefedFeature(): Promise<string> {
  git(project, "branch", FEATURE);
  withStore(project, (store) => store.createFeature(HUMAN, { name: FEATURE, baseBranch: "main", baseCommit: git(project, "rev-parse", "main") }));
  const out: string[] = [];
  const command = new FeatureCommand({ output: { out: (text) => out.push(text), err: (text) => out.push(text) }, cwd: () => project });
  expect(await command.run(["brief", FEATURE, "--json"])).toBe(0);
  return (JSON.parse(out.join("\n")) as { worktree: string }).worktree;
}

describe("review worktrees", () => {
  test("an open branch's review worktree is no finding, and not an unwired worktree", async () => {
    const worktree = await briefedFeature();
    expect(existsSync(worktree)).toBe(true);
    const findings = runChecks(env());
    expect(of(findings, "review worktrees").map((finding) => finding.status)).toEqual(["ok"]);
    expect(of(findings, "unwired sessions").flatMap((finding) => finding.details ?? []).some((line) => line.includes(worktree))).toBe(false);
  });

  test("a merged branch's review worktree is a warning, removed after a yes", async () => {
    const worktree = await briefedFeature();
    withStore(project, (store) => store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "merged" }));
    const [left] = of(runChecks(env()), "review worktrees");
    expect(left!.status).toBe("warn");
    expect(left!.summary).toContain(`the feature branch ${FEATURE} is merged and its review worktree ${worktree} is still on disk`);
    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(worktree)).toBe(false);
    expect(of(runChecks(env()), "review worktrees").map((finding) => finding.status)).toEqual(["ok"]);
  });

  test("a panel reviewer's own worktree is no unwired one while the branch is open, and a finding of its own once it ended", async () => {
    const worktree = await briefedFeature();
    const report = `${worktree}-host-b`;
    git(project, "worktree", "add", "-q", "--detach", report, "main");
    expect(of(runChecks(env()), "unwired sessions").flatMap((finding) => finding.details ?? []).some((line) => line.includes(report))).toBe(false);
    withStore(project, (store) => store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "merged" }));
    const left = of(runChecks(env()), "review worktrees").map((finding) => finding.summary);
    expect(left).toHaveLength(2);
    expect(left[1]).toContain(`its review worktree ${report} is still on disk`);
    await runDoctorCommand(["--fix"], env(), io(answering("y", "y").ask).io);
    expect([existsSync(worktree), existsSync(report)]).toEqual([false, false]);
  });
});
