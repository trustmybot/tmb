// trustmybot/tmb#257: doctor finds tasks with no repo in a workspace, worktrees with none of tmb's wiring, how far behind the installed build is and the program a kept build runs as. Each is broken once here and found.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { PLUGIN_IMPORT } from "../../../src/adapters/claude-code/migrate-plugin/index.ts";
import { type HostAdapter } from "../../../src/adapters/index.ts";
import { programCheck } from "../../../src/cli/commands/doctor/program-checks.ts";
import { howFarBehind } from "../../../src/cli/commands/doctor/update-checks.ts";
import { unwiredWorktreesCheck } from "../../../src/cli/commands/doctor/unwired-check.ts";
import { repoOfTasksCheck } from "../../../src/cli/commands/doctor/whole-record-checks.ts";
import { readSettings, TMB_EVENT_TYPES, writeSetting } from "../../../src/engine/index.ts";
import { giveTasksTheirRepos } from "../../../src/engine/workspace/task-repos.ts";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { COMMAND, env, git, HUMAN, PLANNER, repo, root, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("tasks that name no repo once the project is a workspace", () => {
  let folder: string;
  beforeEach(() => {
    folder = path.join(root, "work");
    repo(path.join(folder, "api"), "main", "git@github.com:acme/api.git");
    repo(path.join(folder, "web"), "main", "https://github.com/acme/web.git");
    git(path.join(folder, "api"), ["branch", "tmb/task-b"]);
  });

  test("doctor names them; init's step gives each the repo its migration, branch or pull request shows", () => {
    const ids = withStore(folder, (store) => {
      const issue = store.createIssue(HUMAN, { title: "Old work" });
      const migrated = store.appendTask(PLANNER, { issueId: issue, title: "From the plugin" });
      const branched = store.appendTask(PLANNER, { issueId: issue, title: "On a branch", branch: "tmb/task-b" });
      const pulled = store.appendTask(PLANNER, { issueId: issue, title: "With a pull request" });
      store.updateTask(PLANNER, pulled, { prUrl: "https://github.com/acme/web/pull/3" });
      const unknown = store.appendTask(PLANNER, { issueId: issue, title: "Nothing shows" });
      store.recordImport(HUMAN, { source: PLUGIN_IMPORT, repo: "web", detail: { repo: "web", into: null, ids: { tasks: { "7": migrated } } } });
      writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" } });
      return { migrated, branched, pulled, unknown };
    });
    const before = withStore(folder, (store) => repoOfTasksCheck(env(folder), store, readSettings(store)));
    expect(before.status).toBe("warn");
    expect(before.summary).toBe("4 tasks name no repo, so their runs and checks name none either");
    expect(before.fix!.say).toContain("`tmb init` again");

    const result = withStore(folder, (store) => giveTasksTheirRepos(store, HUMAN, folder, readSettings(store).repos!));
    expect(result.given).toEqual([
      { task: ids.migrated, repo: "web", from: "it was migrated from the plugin's repo web" },
      { task: ids.branched, repo: "api", from: "its branch tmb/task-b is there" },
      { task: ids.pulled, repo: "web", from: "its pull request is in acme/web" },
    ]);
    expect(result.left.map((task) => task.id)).toEqual([ids.unknown]);
    const after = withStore(folder, (store) => {
      expect(store.getTask(ids.branched)!.repo).toBe("api");
      return repoOfTasksCheck(env(folder), store, readSettings(store));
    });
    expect(after.summary).toBe("1 task names no repo, so its runs and checks name none either");
    expect(after.details).toEqual([`task ${ids.unknown} "Nothing shows"`]);
  });

  test("init run again in the folder names the repos and gives the old tasks theirs, saying each", async () => {
    const id = withStore(folder, (store) => store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "Old" }), title: "On a branch", branch: "tmb/task-b" }));
    const host: HostAdapter = {
      id: "a",
      name: "Host A",
      command: "host-a",
      reconnectToolServer: "restart Host A",
      limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
      detect: () => ({ installed: true }),
      setup: () => ["wired a"],
      remove: () => [],
      answerHook: () => "",
    };
    const output: string[] = [];
    await runInit({ projectDir: folder, tmbCommand: COMMAND, adapters: [host], supportedHostIds: ["a"], flags: {}, ask: null, out: (line: string) => output.push(line) });
    expect(output).toContain("  Tasks made before this was a workspace: 1 given their repo, 0 left with none.");
    expect(output).toContain(`  Gave task ${id} its repo api: its branch tmb/task-b is there.`);
    expect(withStore(folder, (store) => store.getTask(id)!.repo)).toBe("api");
  });

  test("two proofs that name different repos give none: the task stays for doctor to list", () => {
    const repos = { api: { base_branch: "main" }, web: { base_branch: "main" } };
    const id = withStore(folder, (store) => {
      const task = store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "x" }), title: "Torn", branch: "tmb/task-b" });
      store.updateTask(PLANNER, task, { prUrl: "https://github.com/acme/web/pull/3" });
      writeSetting(store, HUMAN, "repos", repos);
      return task;
    });
    const result = withStore(folder, (store) => giveTasksTheirRepos(store, HUMAN, folder, repos));
    expect(result.given).toEqual([]);
    expect(result.left.map((task) => task.id)).toEqual([id]);
  });

  test("a project of one repo needs no repo named", () => {
    const project = path.join(root, "app");
    repo(project);
    const finding = withStore(project, (store) => {
      store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "x" }), title: "t" });
      return repoOfTasksCheck(env(project), store, readSettings(store));
    });
    expect(finding.status).toBe("ok");
  });
});

describe("worktrees with none of tmb's wiring", () => {
  test("every worktree, inside the project folder or not, is named; the main folder and the record's task worktree are not", () => {
    const project = path.join(root, "app");
    repo(project);
    claudeCode.setup(project, COMMAND);
    withStore(project, (store) => {
      writeSetting(store, HUMAN, "host", "claude-code");
      writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
    });
    const check = () => withStore(project, (store) => unwiredWorktreesCheck(env(project), project, store, readSettings(store), COMMAND));
    expect(check().status).toBe("ok");
    const outside = path.join(root, "app-side");
    const inside = path.join(project, "lane-1");
    const tasks = path.join(root, "app-task");
    git(project, ["worktree", "add", "-q", "-b", "side", outside]);
    git(project, ["worktree", "add", "-q", "-b", "lane", inside]);
    git(project, ["worktree", "add", "-q", "-b", "tmb/t", tasks]);
    withStore(project, (store) => store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "x" }), title: "t", worktree: tasks }));
    const finding = check();
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe("2 worktrees of the project's repos have none of tmb's wiring: a session started there works without tmb's hooks or tool server");
    expect(finding.details!.map((line) => line.split(":")[0]).sort()).toEqual([inside, outside].map((dir) => realpathSync(dir)).sort());
  });

  test("many are counted, and only the first few listed", () => {
    const project = path.join(root, "app");
    repo(project);
    claudeCode.setup(project, COMMAND);
    withStore(project, (store) => writeSetting(store, HUMAN, "host", "claude-code"));
    for (let i = 0; i < 8; i++) git(project, ["worktree", "add", "-q", "-b", `lane-${i}`, path.join(root, `lane-${i}`)]);
    const finding = withStore(project, (store) => unwiredWorktreesCheck(env(project), project, store, readSettings(store), COMMAND));
    expect(finding.summary).toStartWith("8 worktrees");
    expect(finding.details).toHaveLength(6);
    expect(finding.details![5]).toBe("and 3 more");
  });
});

describe("how far behind the installed build is", () => {
  test("in builds on one line, and in days between the two files", () => {
    const installed = path.join(root, "tmb-dev");
    const newer = path.join(root, "staged");
    writeFileSync(installed, "");
    writeFileSync(newer, "");
    const day = 24 * 60 * 60;
    const now = Date.now() / 1000;
    utimesSync(installed, now - 12 * day, now - 12 * day);
    utimesSync(newer, now, now);
    expect(howFarBehind("0.1.0-dev.78", "0.1.0-dev.128", installed, newer)).toBe("50 builds and 12 days behind");
    expect(howFarBehind("1.0.0", "1.1.0", installed, newer)).toBe("12 days behind");
    utimesSync(installed, now, now);
    expect(howFarBehind("1.0.0", "1.1.0", installed, newer)).toBeNull();
  });
});

describe("the program a kept build runs as", () => {
  test("a build kept for a project's running sessions is not called a second install", () => {
    const bin = path.join(root, "bin");
    const kept = path.join(root, "state", "builds", "1.1.0");
    mkdirSync(bin, { recursive: true });
    mkdirSync(kept, { recursive: true });
    writeFileSync(path.join(bin, "tmb"), "", { mode: 0o755 });
    writeFileSync(path.join(kept, "tmb"), "", { mode: 0o755 });
    const finding = programCheck(env(root, { version: "1.1.0", installed: path.join(kept, "tmb"), path: bin, platform: "linux", versionOf: () => "1.2.0" }));
    expect(finding.status).toBe("ok");
    expect(finding.summary).toBe("tmb 1.1.0, on the stable channel: the build kept for this project's running sessions; the tmb on the PATH is 1.2.0, and hands over to it until they move");
  });

  test("an installed file that is neither on the PATH nor a kept build is still named", () => {
    const bin = path.join(root, "bin");
    const other = path.join(root, "other");
    mkdirSync(bin, { recursive: true });
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(bin, "tmb"), "", { mode: 0o755 });
    writeFileSync(path.join(other, "tmb"), "", { mode: 0o755 });
    const finding = programCheck(env(root, { installed: path.join(other, "tmb"), path: bin, platform: "linux" }));
    expect(finding.status).toBe("warn");
    expect(finding.summary).toContain("is another file");
  });
});
