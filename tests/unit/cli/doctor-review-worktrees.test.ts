// Finding 40: doctor knows the review worktree feature_brief hands the reviewer. One left by a branch
// that ended is a warning that --fix removes after a yes; one of an open branch is the reviewer's, not an unwired worktree.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { featureBrief, featureStart } from "../../../src/engine/tools/handlers/index.ts";
import { answering, env, HUMAN, io, of, project, setUpEachTest, withStore } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const FEATURE = "feat/goal";

/** A feature branch whose brief handed out a review worktree; returns the worktree. */
function briefedFeature(): string {
  return withStore(project, (store) => {
    featureStart(store, HUMAN, { name: FEATURE }, { projectDir: project });
    return featureBrief(store, HUMAN, { feature: FEATURE }, { projectDir: project }).worktree!;
  });
}

describe("review worktrees", () => {
  test("an open branch's review worktree is no finding, and not an unwired worktree", () => {
    const worktree = briefedFeature();
    expect(existsSync(worktree)).toBe(true);
    const findings = runChecks(env());
    expect(of(findings, "review worktrees").map((finding) => finding.status)).toEqual(["ok"]);
    expect(of(findings, "unwired sessions").flatMap((finding) => finding.details ?? []).some((line) => line.includes(worktree))).toBe(false);
  });

  test("a merged branch's review worktree is a warning, removed after a yes", async () => {
    const worktree = briefedFeature();
    withStore(project, (store) => store.updateFeature(HUMAN, store.findFeature(FEATURE)!.id, { state: "merged" }));
    const [left] = of(runChecks(env()), "review worktrees");
    expect(left!.status).toBe("warn");
    expect(left!.summary).toContain(`the feature branch ${FEATURE} is merged and its review worktree ${worktree} is still on disk`);
    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(worktree)).toBe(false);
    expect(of(runChecks(env()), "review worktrees").map((finding) => finding.status)).toEqual(["ok"]);
  });
});
