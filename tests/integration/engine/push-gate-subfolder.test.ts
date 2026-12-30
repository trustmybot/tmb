// Integration: the push gate of a tmb project in a subfolder of its repo, one package of a
// monorepo (trustmybot/tmb#178): git's pre-push hook names the project, a task's checks run in
// the project folder, and a second project in the repo is refused at init.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeSettings } from "../../lib/config.ts";
import { BASE_BRANCH, callJson } from "../../lib/tmb-processes.ts";
import { pushGateProcesses } from "./push-gate-harness.ts";
import { closing } from "../../lib/checklist.ts";

setDefaultTimeout(30_000);

const { scratch, git, run, tmb, human, commitFile, connect, cleanup, tool, push, hookFile, pushDecisions } = pushGateProcesses("tmb-push-gate-subfolder-");
afterAll(cleanup);

/**
 * A repo on a bare origin whose tmb project is the subfolder pkg, one package of a monorepo
 * (trustmybot/tmb#178). The check passes only in pkg, where pkg-marker is.
 */
function setUpSubfolderProject(): { repo: string; project: string } {
  const repo = mkdtempSync(path.join(scratch, "monorepo-"));
  const project = path.join(repo, "pkg");
  git(repo, "init", "-q", "-b", BASE_BRANCH);
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.com");
  mkdirSync(project);
  writeFileSync(path.join(repo, "README.md"), "the monorepo\n");
  writeFileSync(path.join(project, "pkg-marker"), "pkg\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "first");
  const origin = `${repo}-origin.git`;
  git(scratch, "init", "-q", "--bare", origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "-u", "origin", BASE_BRANCH);
  tmb(["init"], project);
  writeSettings(project, { base_branch: BASE_BRANCH, checks: ["test -f pkg-marker"] });
  return { repo, project };
}

describe("the push gate of a project below its repo's top", () => {
  test("the hook names the project, so an unreviewed push from the repo's top is refused", () => {
    const { repo, project } = setUpSubfolderProject();
    expect(readFileSync(hookFile(repo), "utf8")).toContain("'--project' 'pkg'");
    const unreviewed = commitFile(repo, "pkg/hotfix.txt", "fix\n", "a hotfix straight on main");
    const refused = push(repo, "origin", BASE_BRANCH);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain("tmb refused the push to origin");
    expect(refused.stderr).toContain(unreviewed.slice(0, 7));
    expect(pushDecisions(project).map((decision) => decision.decision)).toEqual(["deny"]);
  });

  test("a task's checks run in the project folder, and its spec's paths are the project's", async () => {
    const { project } = setUpSubfolderProject();
    const issue = tool(project, "issue_create", { title: "Greet the user" });
    const client = await connect(project, "claude-code");
    try {
      await callJson(client, "feature_start", { name: "feat/greet" });
      const task = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add the greeting", files: ["src"], criteria: ["SC1: greet() exists"] });
      // The brief names where the worker works: the project's folder inside the worktree (trustmybot/tmb#218).
      expect(task.brief.projectFolder).toBe(path.join(task.worktree, "pkg"));
      expect((await callJson(client, "task_brief", { id: task.id })).projectFolder).toBe(path.join(task.worktree, "pkg"));
      const sibling = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add a package guide", files: ["guide.md"], criteria: ["SC1: guide exists"] });
      commitFile(sibling.worktree, "pkg/guide.md", "A package guide.\n", "add guide");
      expect((await callJson(client, "task_close", { ...closing(sibling), role: "worker" })).outsideSpec).toEqual([]);
      git(task.worktree, "merge", "feat/greet");
      commitFile(task.worktree, "pkg/src/greet.ts", "export const greet = () => 'hi';\n", "add greet");
      commitFile(task.worktree, "README.md", "the monorepo, greeted\n", "touch the repo's top");
      const closed = await callJson(client, "task_close", { ...closing(task), role: "worker" });
      expect(closed.outsideSpec).toEqual(["../README.md"]);
    } finally {
      await client.close();
    }
  });

  test("a hook with no record behind it says so, and a second project in the repo is refused at init", () => {
    const { repo, project } = setUpSubfolderProject();
    const second = path.join(repo, "other");
    mkdirSync(second);
    const refused = run(["init"], second);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(`this repo already holds the tmb project in ${project}`);

    rmSync(path.join(project, ".tmb"), { recursive: true, force: true });
    commitFile(repo, "pkg/hotfix.txt", "fix\n", "a hotfix");
    const allowed = push(repo, "-q", "origin", BASE_BRANCH);
    expect(allowed.status).toBe(0);
    expect(allowed.stderr).toContain(`tmb found no project record in ${project}, so the push gate judged nothing`);
  });
});
