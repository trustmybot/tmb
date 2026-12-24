// trustmybot/tmb#257: doctor finds tasks with no repo in a workspace, worktrees with none of tmb's wiring, how far behind the installed build is and the program a kept build runs as. Each is broken once here and found.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { programCheck } from "../../../src/cli/commands/doctor/program-checks.ts";
import { howFarBehind } from "../../../src/cli/commands/doctor/update-checks.ts";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { COMMAND, env, git, HUMAN, newRecord, PLANNER, repo, root, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";
import { testHost } from "./doctor-host.ts";
import type { TestRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

/** Names the workspace's two repos in the folder's settings. */
const writeRepos = (folder: string) => records.get(folder)!.set("repos", { api: { base_branch: "main" }, web: { base_branch: "main" } });
const records = new Map<string, TestRecord>();

const check = (project: string, name: string) => runChecks(env(project)).find((finding) => finding.check === name)!;

describe("tasks that name no repo once the project is a workspace", () => {
  let folder: string;
  beforeEach(() => {
    const made = newRecord();
    folder = made.dir;
    records.set(folder, made);
    repo(path.join(folder, "api"), "main", "git@github.com:acme/api.git");
    repo(path.join(folder, "web"), "main", "https://github.com/acme/web.git");
    git(path.join(folder, "api"), ["branch", "tmb/task-b"]);
  });

  test("doctor names them, with init as the fix", () => {
    const [first] = withStore(folder, (store) => {
      const issue = store.createIssue(HUMAN, { title: "Old work" });
      const ids = [store.appendTask(PLANNER, { issueId: issue, title: "From the plugin" })];
      writeRepos(folder);
      return ids;
    });
    const found = check(folder, "task repos");
    expect(found.status).toBe("warn");
    expect(found.summary).toBe("1 task names no repo, so its runs and checks name none either");
    expect(found.details).toEqual([`task ${first} "From the plugin"`]);
    expect(found.fix!.say).toContain("`tmb init` again");
  });

  test("init run again in the folder names the repos and gives the old tasks theirs, saying each", async () => {
    const id = withStore(folder, (store) => store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "Old" }), title: "On a branch", branch: "tmb/task-b" }));
    const host: HostAdapter = {
      id: "a",
      name: "Host A",
      command: "host-a",
      restartHost: "restart Host A",
      reloadTools: "A new session",
      limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: [] },
      detect: () => ({ installed: true }),
      setup: () => ["wired a"],
      remove: () => [],
      roleCommand: (role, startLine) => ({ argv: ["host-a", role.name, startLine] }),
      runReader: () => { throw new Error("this host runs no role in this test"); },
      answerHook: () => "",
    };
    const output: string[] = [];
    await runInit({ projectDir: folder, tmbCommand: COMMAND, adapters: [host], supportedHostIds: ["a"], flags: {}, out: (line: string) => output.push(line) });
    expect(output).toContain("  Tasks made before this was a workspace: 1 given their repo, 0 left with none.");
    expect(output).toContain(`  Gave task ${id} its repo api: its branch tmb/task-b is there.`);
    expect(withStore(folder, (store) => store.getTask(id)!.repo)).toBe("api");
  });

  test("a project of one repo needs no repo named", () => {
    const project = newRecord().dir;
    repo(project);
    withStore(project, (store) => store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "x" }), title: "t" }));
    expect(check(project, "task repos").status).toBe("ok");
  });
});

describe("worktrees with none of tmb's wiring", () => {
  test("every worktree, inside the project folder or not, is named; the main folder and the record's task worktree are not", () => {
    const project = newRecord({ host_roles: { "claude-code": "planner" } }).dir;
    repo(project);
    testHost().setup(project, COMMAND);
    const unwired = () => check(project, "unwired sessions");
    expect(unwired().status).toBe("ok");
    const outside = path.join(root, "app-side");
    const inside = path.join(project, "lane-1");
    const tasks = path.join(root, "app-task");
    git(project, ["worktree", "add", "-q", "-b", "side", outside]);
    git(project, ["worktree", "add", "-q", "-b", "lane", inside]);
    git(project, ["worktree", "add", "-q", "-b", "tmb/t", tasks]);
    withStore(project, (store) => store.appendTask(PLANNER, { issueId: store.createIssue(HUMAN, { title: "x" }), title: "t", worktree: tasks }));
    const finding = unwired();
    expect(finding.status).toBe("warn");
    expect(finding.summary).toBe("2 worktrees of the project's repos lack some or all of tmb's wiring: a session started there works without tmb's hooks, its tool server or both");
    expect(finding.details!.map((line) => line.split(":")[0]).sort()).toEqual([inside, outside].map((dir) => realpathSync(dir)).sort());
  });

  test("many are counted, and only the first few listed", () => {
    const project = newRecord({ host_roles: { "claude-code": "planner" } }).dir;
    repo(project);
    testHost().setup(project, COMMAND);
    for (let i = 0; i < 8; i++) git(project, ["worktree", "add", "-q", "-b", `lane-${i}`, path.join(root, `lane-${i}`)]);
    const finding = check(project, "unwired sessions");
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

describe("the program that is not the one on the PATH", () => {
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
