// Integration: git's pre-push hook, which init writes, asks tmb about every push from the
// project, one an agent runs or one the Human types. A push to the base branch is refused while
// it brings a commit no reviewed or waived feature branch tip holds,
// and the base branch is never deleted; every other push, a feature or task branch's backup, goes through. Each push here is a real git push
// to a bare origin, typed as the Human would. A project below its repo's top is in
// push-gate-subfolder.test.ts, and a hook that is another tool's in push-gate-foreign-hook.test.ts.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeSettings } from "../../lib/config.ts";
import { initLog } from "../../lib/init-log.ts";
import { BASE_BRANCH, callJson } from "../../lib/tmb-processes.ts";
import { pushGateProcesses } from "./push-gate-harness.ts";
import { closing, briefTicks } from "../../lib/checklist.ts";

setDefaultTimeout(30_000);

const { git, tmb, human, setUpProject, commitFile, startSubagent, hook, connect, cleanup, tool, push, hookFile, pushDecisions } = pushGateProcesses("tmb-push-gate-");
afterAll(cleanup);

describe("the push gate", () => {
  test("init writes git's pre-push hook, remove deletes it, and a hook that is not tmb's is left alone", () => {
    const project = setUpProject("true");
    const file = hookFile(project);
    expect(readFileSync(file, "utf8")).toContain("# tmb: the push gate.");
    expect(statSync(file).mode & 0o111).not.toBe(0);
    expect(human(["remove", path.basename(project)], project)).toContain("Removed git's pre-push hook");
    expect(existsSync(file)).toBe(false);

    writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    tmb(["init"], project);
    expect(initLog(project)).toContain("is not tmb's, so it was left alone");
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\nexit 0\n");
    human(["remove", path.basename(project)], project);
    expect(readFileSync(file, "utf8")).toBe("#!/bin/sh\nexit 0\n");
  });

  test("refuses a push typed by hand that brings unreviewed commits onto the base branch, and any delete of it", () => {
    const project = setUpProject("true", undefined, { origin: true });
    const remoteBase = git(project, "rev-parse", `origin/${BASE_BRANCH}`);
    const unreviewed = commitFile(project, "hotfix.txt", "fix\n", "a hotfix straight on main");

    const refused = push(project, "origin", BASE_BRANCH);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("tmb refused the push to origin");
    expect(refused.stderr).toContain(unreviewed.slice(0, 7));
    expect(refused.stderr).toContain("a hotfix straight on main");
    expect(git(project, "ls-remote", "origin", `refs/heads/${BASE_BRANCH}`)).toStartWith(remoteBase);

    const deleted = push(project, "origin", `:${BASE_BRANCH}`);
    expect(deleted.status).not.toBe(0);
    expect(deleted.stderr).toContain("tmb never lets the base branch go");

    // Any other branch goes through, and every push's decision is in the record.
    git(project, "checkout", "-q", "-b", "scratch");
    expect(push(project, "-q", "origin", "scratch").status).toBe(0);
    expect(pushDecisions(project).map((decision) => decision.decision)).toEqual(["deny", "deny", "allow"]);
    expect(pushDecisions(project)[0]!.createdBy).toEqual({ kind: "human" });
  });

  test("trusts only what the remote holds: not a feature's starting point, nor a remote-tracking ref set by hand", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    const unpushed = commitFile(project, "hotfix.txt", "fix\n", "an unpushed commit on main");
    // A feature cut now starts at the unpushed commit; that must not count it as on the remote.
    const client = await connect(project, "claude-code");
    try {
      await callJson(client, "feature_start", { name: "feat/later" });
    } finally {
      await client.close();
    }
    expect(push(project, "origin", BASE_BRANCH).stderr).toContain(unpushed.slice(0, 7));

    git(project, "update-ref", `refs/remotes/origin/${BASE_BRANCH}`, "HEAD");
    const forged = push(project, "origin", BASE_BRANCH);
    expect(forged.status).not.toBe(0);
    expect(forged.stderr).toContain("an unpushed commit on main");
  });

  test("lets the base branch take a feature branch once the reviewer passed its tip, and not before", async () => {
    const project = setUpProject("true", undefined, { origin: true });
    const issue = tool(project, "issue_create", { title: "Greet the user" });
    const client = await connect(project, "claude-code");
    try {
      await callJson(client, "feature_start", { name: "feat/greet" });
      const task = await callJson(client, "task_start", {
        issue_id: issue.id,
        kind: "code",
        intent: "Add the greeting",
        files: ["src"],
        criteria: ["SC1: greet() exists"],
      });
      const tip = commitFile(task.worktree, "src/greet.ts", "export const greet = () => 'hi';\n", "add greet");
      // The close pushes the feature branch to origin as a backup, through the same hook.
      expect((await callJson(client, "task_close", { ...closing(task), role: "worker" })).push).toMatchObject({ result: "pushed" });
      expect(git(project, "ls-remote", "origin", "refs/heads/feat/greet")).toStartWith(tip);

      git(project, "merge", "-q", "--ff-only", "feat/greet");
      expect(push(project, "origin", BASE_BRANCH).stderr).toContain("add greet");
      // The close's push is recorded as the worker's that closed the task; the push typed by hand stays the Human's (#134).
      expect(pushDecisions(project).map((decision) => [decision.decision, decision.createdBy])).toEqual([
        ["allow", { kind: "agent", role: "worker", host: "claude-code" }],
        ["deny", { kind: "human" }],
      ]);

      expect(startSubagent(project, "reviewer", "feature=feat/greet")).toBeNull();
      await callJson(client, "feature_review", { feature: "feat/greet", commit: tip, verdict: "pass", checklist: await briefTicks(client, "feat/greet"), role: "reviewer" });
      const allowed = push(project, "origin", BASE_BRANCH);
      expect(allowed.stderr).not.toContain("tmb refused");
      expect(allowed.status).toBe(0);
      expect(git(project, "ls-remote", "origin", `refs/heads/${BASE_BRANCH}`)).toStartWith(tip);
    } finally {
      await client.close();
    }
  });

  test("tmb reads no shell command: a push typed with --no-verify is not refused by tmb and reaches the remote", () => {
    const project = setUpProject("true", undefined, { origin: true });
    const bash = (command: string, agentType?: string) => {
      const out = hook(project, "pre-tool-use", {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command },
        ...(agentType === undefined ? {} : { agent_type: agentType }),
      });
      return out === "" ? "allow" : (JSON.parse(out).hookSpecificOutput.permissionDecisionReason as string);
    };
    for (const agentType of [undefined, "worker", "reviewer"]) {
      expect(bash("git push --no-verify origin main", agentType)).toBe("allow");
      expect(bash("git -c core.hooksPath=/dev/null push origin main", agentType)).toBe("allow");
      expect(bash("gh pr create --fill", agentType)).toBe("allow");
    }

    // The flag skips git's pre-push hook, so the unreviewed commit reaches the base branch on the remote.
    // Nothing stops it at that moment: a later sync is what finds it (trustmybot/tmb#98 Part E).
    const unreviewed = commitFile(project, "hotfix.txt", "fix\n", "a hotfix with the hook skipped");
    expect(push(project, "-q", "--no-verify", "origin", BASE_BRANCH).status).toBe(0);
    expect(git(project, "ls-remote", "origin", `refs/heads/${BASE_BRANCH}`)).toStartWith(unreviewed);
    expect(pushDecisions(project)).toHaveLength(0);
  });
});
