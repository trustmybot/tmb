// Flow 3.9, Agile mode (docs/flows/FLOWS.md): this file is its scenario test.
// Workflow simulation: the review of a whole feature branch, scripted as the calls a planner, a
// reviewer and the Human make, with no model. The reviewer fails the branch, the planner reworks
// it in a task, the reviewer passes the new tip, and the pull request opens; on a second branch
// the Human waives the review instead. A fake `gh` on PATH stands in for GitHub.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";
import { pointGithubOrigin } from "../lib/github-stand-in.ts";
import { fakeGh } from "../lib/fake-gh.ts";
import { closing, doneMarks } from "../lib/checklist.ts";

setDefaultTimeout(30_000);

const { scratch, env, git, tmb, human, tmbJson, setUpProject, commitFile, startSubagent, stopSubagent, connect, cleanup, tool } = tmbProcesses("tmb-workflow-review-");
afterAll(cleanup);

// A fake gh: it logs its arguments and prints a pull request address, as `gh pr create` does.
const { bin: fakeBin, log: ghLog } = fakeGh(scratch);
env.PATH = `${fakeBin}${path.delimiter}${env.PATH}`;

describe("the review of a feature branch", () => {
  test("review, fail, rework, pass, then the pull request; and a waiver on a second branch", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    pointGithubOrigin(project, git);
    const issue = tool(project, "issue_create", { title: "Greet the user" });
    const client = await connect(project, "claude-code");
    const startTask = async (intent: string) =>
      callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent, files: ["src"], criteria: ["SC1: it works"] });
    try {
      // 1. A feature branch with one landed task.
      await callJson(client, "feature_start", { name: "feat/greet" });
      const first = await startTask("Add the greeting");
      const firstTip = commitFile(first.worktree, "src/greet.ts", "export const greet = (name) => 'hi ' + name;\n", "add greet");
      await callJson(client, "task_close", { ...closing(first), role: "worker" });

      let brief = await callJson(client, "feature_brief", { feature: "feat/greet" });
      expect(brief).toMatchObject({ tip: firstTip, covered: false, coveredBy: null, reviewLine: "feature=feat/greet", reviews: [] });
      expect(brief.groups).toMatchObject([{ task: first.id, to: firstTip }]);

      // Only a reviewer the host started records the verdict of an ordinary review; the planner rules on a panel alone.
      const verdict = { feature: "feat/greet", commit: firstTip, verdict: "fail", blocking: ["src/greet.ts:1 greet(undefined) says 'hi undefined'"] };
      expect(await callRefused(client, "feature_review", { ...verdict, role: "reviewer" })).toContain("no reviewer run is open");
      expect(await callRefused(client, "feature_review", { ...verdict, role: "planner" })).toContain("any other review is recorded by the reviewer");
      const shownBrief = tmb(["feature", "brief", "feat/greet"], project);
      expect(shownBrief).toContain("Covered at the tip: not yet");

      // 2. The reviewer fails the tip.
      expect(startSubagent(project, "reviewer", `${brief.reviewLine}\nReview the branch.`)).toBeNull();
      expect(await callRefused(client, "feature_review", { feature: "feat/greet", commit: firstTip, verdict: "fail", checklist: doneMarks(brief.checklist), role: "reviewer" })).toContain(
        "at least one blocking finding",
      );
      expect(
        await callRefused(client, "feature_review", { feature: "feat/greet", commit: firstTip, verdict: "pass", blocking: ["x"], checklist: doneMarks(brief.checklist), role: "reviewer" }),
      ).toContain("names no blocking finding");
      const failed = await callJson(client, "feature_review", { ...verdict, notes: ["consider a default name"], checklist: doneMarks(brief.checklist), role: "reviewer" });
      expect(failed).toMatchObject({ covered: false, review: { verdict: "fail", commit: firstTip } });
      expect(failed.review.findings).toEqual([
        { text: verdict.blocking[0], blocking: true },
        { text: "consider a default name", blocking: false },
      ]);
      stopSubagent(project, "reviewer");

      // 3. Rework lands as a task; the old verdict no longer names the tip.
      const rework = await startTask("Fix greet(undefined)");
      const reworkTip = commitFile(rework.worktree, "src/greet.ts", "export const greet = (name = 'there') => 'hi ' + name;\n", "default the name");
      await callJson(client, "task_close", { ...closing(rework), role: "worker" });
      brief = await callJson(client, "feature_brief", { feature: "feat/greet" });
      expect(brief).toMatchObject({ tip: reworkTip, covered: false });
      expect(brief.groups.map((group: { task: string }) => group.task)).toEqual([first.id, rework.id]);

      // 4. A new reviewer passes the new tip; a verdict on the old one is refused.
      expect(startSubagent(project, "reviewer", brief.reviewLine)).toBeNull();
      expect(await callRefused(client, "feature_review", { feature: "feat/greet", commit: firstTip, verdict: "pass", role: "reviewer" })).toContain(
        `is at ${reworkTip}`,
      );
      const passed = await callJson(client, "feature_review", { feature: "feat/greet", commit: reworkTip.slice(0, 10), verdict: "pass", checklist: doneMarks(brief.checklist), role: "reviewer" });
      expect(passed).toMatchObject({ covered: true, review: { verdict: "pass", commit: reworkTip } });
      stopSubagent(project, "reviewer");
      expect(await callJson(client, "feature_brief", { feature: "feat/greet" })).toMatchObject({ covered: true, coveredBy: "review" });

      // 5. The passed tip is on origin, where any tool opens its pull request.
      expect(passed.next).toContain("push feat/greet");
      git(project, "push", "-q", "origin", "feat/greet");
      expect(git(project, "ls-remote", "origin", "refs/heads/feat/greet")).toStartWith(reworkTip);

      // 6. A second branch: the Human waives its review, and the worker cannot.
      await callJson(client, "feature_start", { name: "feat/wave" });
      const wave = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", feature: "feat/wave", intent: "Add a wave", files: ["src"], criteria: ["SC1: it works"] });
      const waveTip = commitFile(wave.worktree, "src/wave.ts", "export const wave = () => 'o/';\n", "add wave");
      await callJson(client, "task_close", { ...closing(wave), role: "worker" });
      expect(await callRefused(client, "feature_waive", { feature: "feat/wave", reason: "tiny", role: "worker" })).toContain("the worker may not waive a feature branch's review (feature.waive)");
      expect(human(["feature", "waive", "feat/wave", "--reason", "A one-line change the Human read"], project)).toContain(`at ${waveTip}`);
      expect(await callJson(client, "feature_brief", { feature: "feat/wave" })).toMatchObject({
        covered: true,
        coveredBy: "waiver",
        waivers: [{ commit: waveTip, reason: "A one-line change the Human read" }],
      });
    } finally {
      await client.close();
    }
  }, 30_000);
});
