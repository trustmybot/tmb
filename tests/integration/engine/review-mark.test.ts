// The mark on GitHub, against a stand-in for GitHub: a pass, a fail and a waiver each set the
// commit status tmb/review on the reviewed commit; a mark that could not be sent is recorded and
// sent at the next occasion. The project's origin has a GitHub address that git rewrites to a bare
// repository.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { writeSettings } from "../../lib/config.ts";
import { githubStandIn } from "../../lib/github-stand-in.ts";
import { callJson, tmbProcesses } from "../../lib/tmb-processes.ts";
import { closing, briefTicks } from "../../lib/checklist.ts";

setDefaultTimeout(30_000);

const { scratch, env, git, human, tmbJson, setUpProject, commitFile, startSubagent, stopSubagent, connect, cleanup, tool } = tmbProcesses("tmb-review-mark-");
afterAll(cleanup);
const github = githubStandIn(scratch, env, git);

const PASSED = { state: "success", context: "tmb/review", description: "Passed tmb's review" };

describe("the mark on GitHub, in agile mode", () => {
  test("a pass of the feature branch marks its tip; a mark unsent while GitHub was down goes at the next verdict", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    github.point(project);
    const issue = tool(project, "issue_create", { title: "Agile" }).id as string;
    const client = await connect(project, "claude-code");
    try {
      await callJson(client, "feature_start", { name: "feat/mark" });
      const task = await callJson(client, "task_start", { issue_id: issue, kind: "code", intent: "Add a file", files: ["src"], criteria: ["SC1: it is there"] });
      const tip = commitFile(task.worktree, "src/a.txt", "a\n", "add a");
      await callJson(client, "task_close", { ...closing(task), role: "worker" });
      expect(startSubagent(project, "reviewer", "feature=feat/mark")).toBeNull();
      const passed = await callJson(client, "feature_review", { feature: "feat/mark", commit: tip, verdict: "pass", checklist: await briefTicks(client, "feat/mark"), role: "reviewer" });
      stopSubagent(project, "reviewer");
      expect(passed.mark).toMatchObject({ commit: tip, state: "success", sent: true });
      expect(github.statuses(tip)).toEqual([PASSED]);

      // With GitHub down, a fail and then the Human's waiver on the same tip are both unsent: only the newest is ever sent.
      await callJson(client, "feature_start", { name: "feat/late" });
      const late = await callJson(client, "task_start", { issue_id: issue, kind: "code", feature: "feat/late", intent: "Add b", files: ["lib"], criteria: ["SC1: it is there"] });
      const lateTip = commitFile(late.worktree, "lib/b.txt", "b\n", "add b");
      await callJson(client, "task_close", { ...closing(late), role: "worker" });
      github.down(true);
      expect(startSubagent(project, "reviewer", "feature=feat/late")).toBeNull();
      const failed = await callJson(client, "feature_review", { feature: "feat/late", commit: lateTip, verdict: "fail", blocking: ["lib/b.txt:1 b"], checklist: await briefTicks(client, "feat/late"), role: "reviewer" });
      stopSubagent(project, "reviewer");
      expect(failed.mark).toMatchObject({ state: "failure", sent: false });
      expect(human(["feature", "waive", "feat/late", "--reason", "The Human read it"], project)).toContain("The mark on GitHub was not sent");
      github.down(false);
      expect(startSubagent(project, "reviewer", "feature=feat/mark")).toBeNull();
      await callJson(client, "feature_review", { feature: "feat/mark", commit: tip, verdict: "pass", checklist: await briefTicks(client, "feat/mark"), role: "reviewer" });
      stopSubagent(project, "reviewer");
      expect(github.statuses(lateTip)).toEqual([{ state: "success", context: "tmb/review", description: "Passed: review waived by the Human: The Human read it" }]);
    } finally {
      await client.close();
    }
  }, 60_000);
});
