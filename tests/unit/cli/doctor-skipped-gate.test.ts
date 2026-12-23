// trustmybot/tmb#70: the health check names a pull request the record holds as merged into a base
// branch with no passing review and no waiver on its head. Which pull requests those are is the
// engine's answer (unit/engine/session/skipped-gates.test.ts); these cases check what doctor prints.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { env, newRecord, repo, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/acme/app";

/** A pull request the syncer brought in, with the base branch it named and its head commit. */
function mirroredPull(store: Store, number: number, fields: { state: string; head: string | null; base: string }): string {
  const repoId = store.mirror.repoId(SYNCER, ".");
  return store.mirror.createMirrored(SYNCER, "pull_request", {
    url: `https://${REMOTE}/pull/${number}`,
    repo_id: repoId,
    state: fields.state,
    head_commit: fields.head,
    base_branch: fields.base,
    remote: REMOTE,
    remote_id: `PR${number}`,
  });
}

const sha = (c: string) => c.repeat(40);

describe("a skipped review gate", () => {
  let project: string;
  beforeEach(() => {
    project = newRecord({ base_branch: "main" }).dir;
    repo(project, "main", "https://github.com/acme/app.git");
  });

  const check = () => runChecks(env(project)).find((finding) => finding.check === "skipped review gate")!;

  test("no merged pull request: fine", () => {
    withStore(project, (store) => mirroredPull(store, 1, { state: "open", head: sha("a"), base: "main" }));
    expect(check().status).toBe("ok");
  });

  test("a pull request merged into the base with no review or waiver on its head is named with its url and head", () => {
    withStore(project, (store) => mirroredPull(store, 2, { state: "merged", head: sha("b"), base: "main" }));
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.check).toBe("skipped review gate");
    expect(finding.summary).toBe("1 pull request merged into a base branch with no passing review or waiver on its head");
    expect(finding.details).toHaveLength(1);
    expect(finding.details![0]).toContain(`https://${REMOTE}/pull/2`);
    expect(finding.details![0]).toContain(sha("b"));
    expect(finding.details![0]).toContain("merged into main");
  });

  /** `count` pull requests merged into main with no review, numbered 1 up, so the newest has the highest number. */
  const mergeUngated = (count: number) =>
    withStore(project, (store) => {
      for (let number = 1; number <= count; number++) mirroredPull(store, number, { state: "merged", head: number.toString(16).padStart(40, "0"), base: "main" });
    });

  test("with 25 skipped gates, the details name the 10 newest and count the 15 older ones; the summary counts all 25", () => {
    mergeUngated(25);
    const finding = check();
    expect(finding.summary).toBe("25 pull requests merged into a base branch with no passing review or waiver on their head");
    expect(finding.details).toHaveLength(11);
    const named = finding.details!.slice(0, 10).map((line) => Number(line.match(/\/pull\/(\d+) /)![1]));
    expect(named).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
    expect(finding.details![10]).toBe("…and 15 older ones");
  });

  test("with 10 skipped gates, the details name all of them and count none left out", () => {
    mergeUngated(10);
    const finding = check();
    expect(finding.details).toHaveLength(10);
    expect(finding.details!.every((line) => line.includes("a skipped review gate"))).toBe(true);
  });

  test("with 11 skipped gates, the one older gate left out is counted as one", () => {
    mergeUngated(11);
    expect(check().details!.at(-1)).toBe("…and 1 older one");
  });
});
