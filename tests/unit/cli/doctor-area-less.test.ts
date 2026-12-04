setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// `tmb doctor` lists the open feature branches with no code graph area in a Feature branch repo
// (decision 01M8ZM09EFGR7EFPDXQRCV1MXR, item 5). It only reports: a warning, never a failure.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { exitCode, runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { env, HUMAN, of, project, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setUpEachTest();

const CHECK = "area-less branches";

/** Records a feature branch in `state`, with `area` when given. */
function branch(name: string, state: string, area?: string): void {
  withStore(project, (store) => {
    const id = store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: git(project, "rev-parse", "HEAD"), ...(area === undefined ? {} : { area }) });
    if (state !== "open") store.updateFeature(HUMAN, id, { state, ...(state === "abandoned" ? { abandonReason: "dropped" } : {}) });
  });
}

describe("the open feature branches with no area", () => {
  test("each open, pr_open or approved branch with no area is listed by name as a warning; doctor still exits 0", () => {
    branch("feat/open", "open");
    branch("feat/pr", "pr_open");
    branch("feat/ready", "approved");
    branch("feat/login", "open", "login");
    const findings = runChecks(env());
    const found = of(findings, CHECK);
    expect(found).toHaveLength(1);
    expect(found[0]!.status).toBe("warn");
    const text = [found[0]!.summary, ...(found[0]!.details ?? [])].join("\n");
    for (const name of ["feat/open", "feat/pr", "feat/ready"]) expect(text).toContain(name);
    expect(text).not.toContain("feat/login");
    expect(found[0]!.fix!.say).toContain("feature_start");
    expect(exitCode(findings)).toBe(0);
  });

  test("a merged, closed or abandoned branch with no area is not listed, and none left is ok", () => {
    branch("feat/merged", "merged");
    branch("feat/closed", "closed");
    branch("feat/abandoned", "abandoned");
    const found = of(runChecks(env()), CHECK);
    expect(found).toHaveLength(1);
    expect(found[0]!.status).toBe("ok");
    expect(found[0]!.summary).not.toContain("feat/");
  });

  test("a repo on another branching strategy is not checked", () => {
    branch("feat/open", "open");
    withStore(project, (store) => writeSetting(store, HUMAN, "branching_strategy", "github-flow"));
    const found = of(runChecks(env()), CHECK);
    expect(found.every((finding) => finding.status === "ok")).toBe(true);
    expect(found.map((finding) => finding.summary).join("\n")).not.toContain("feat/open");
  });
});
