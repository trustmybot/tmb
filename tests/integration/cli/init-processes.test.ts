// `tmb init` and `tmb remove` as separate processes, the way the Human runs them: init writes the
// roles' agent files and takes only the host and its role, and remove takes back what init added.
// The settings are the planner's onboarding (settings_answer, settings_set) or the Human's own edit
// of .tmb/config.toml. Init's ideal case is flow 1.1's test and the first session's is flow 2.1's
// (tests/workflow).
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { graphDbPath } from "../../../src/engine/index.ts";
import { excludeLines } from "../../lib/git.ts";
import { tmbProcesses } from "../../lib/tmb-processes.ts";
import { installPinnedTools } from "../../lib/pinned-tools.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// A machine with tmb's pinned tools installed: init then names no missing tool.
beforeAll(installPinnedTools);

const { scratch, git, run, tmb, human, newProject, cleanup } = tmbProcesses("tmb-init-processes-");

afterAll(cleanup);

/** Every file under `dir` but git's objects, logs and index, with its content; folders end in /. */
function snapshot(dir: string, base = dir): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    const relative = path.relative(base, file);
    if (["objects", "logs", "index", "ORIG_HEAD"].includes(name) && relative.startsWith(".git")) continue;
    if (statSync(file).isDirectory()) {
      files[`${relative}/`] = "";
      Object.assign(files, snapshot(file, base));
    } else {
      files[relative] = readFileSync(file, "utf8");
    }
  }
  return files;
}

describe("tmb init", () => {
  test("the reviewer's agent file takes away exactly the three editing tools, and the worker's takes away none; both take away only tmb's tools they may not call, by the project server's names", () => {
    const project = newProject();
    expect(run(["init"], project).status).toBe(0);
    const frontmatter = (role: string) => readFileSync(path.join(project, ".claude", "agents", `${role}.md`), "utf8").split(/^---$/m)[1]!;
    const denied = (role: string) => {
      const line = /^disallowedTools: (.*)$/m.exec(frontmatter(role));
      return line ? (JSON.parse(line[1]!) as string).split(", ") : [];
    };
    const hostTools = (role: string) => denied(role).filter((name) => !name.startsWith("mcp__"));
    expect(hostTools("reviewer")).toEqual(["Edit", "Write", "NotebookEdit"]);
    expect(hostTools("worker")).toEqual([]);
    expect(denied("worker")).toContain("mcp__tmb__task_start");
    expect(denied("worker")).not.toContain("mcp__tmb__task_close");
    expect(denied("reviewer")).toContain("mcp__tmb__task_close");
    expect(denied("reviewer")).not.toContain("mcp__tmb__feature_review");
    for (const role of ["reviewer", "worker"]) expect(denied(role).some((name) => name.startsWith("mcp__plugin_"))).toBe(false);
    for (const role of ["reviewer", "worker"]) expect(frontmatter(role)).not.toMatch(/^tools:/m);
  });

  test("in a folder with no repo, runs git init first, so its own files are ignored on the first run (trustmybot/tmb#180)", () => {
    const project = mkdtempSync(path.join(scratch, "bare-"));
    writeFileSync(path.join(project, "notes.md"), "# notes\n");
    expect(tmb(["init"], project)).toContain("so tmb ran git init in it");
    const status = git(project, "status", "--porcelain", "--untracked-files=all");
    expect(status).toContain("notes.md");
    expect(status).not.toContain(".tmb/");
    expect(status).not.toContain(".mcp.json");
    expect(status).not.toContain("settings.local.json");
  });

  test("takes only the host and its role", () => {
    for (const flag of ["--yes", "--base"]) {
      const result = run(["init", flag, ...(flag === "--base" ? ["main"] : [])], newProject());
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(flag);
    }
  });
});

describe("tmb remove", () => {
  test("undoes what init added, keeping the record, its exclude line and the code graph", () => {
    const project = newProject();
    const before = snapshot(project);
    tmb(["init"], project);
    expect(snapshot(project)).not.toEqual(before);
    human(["remove", path.basename(project)], project);
    const after = snapshot(project);
    // The record is the Human's data; init and remove never edit .gitignore.
    for (const kept of Object.keys(after).filter((file) => file.startsWith(".tmb"))) delete after[kept];
    // The code-graph command shares the graph file, so remove keeps it and its folder.
    expect(existsSync(graphDbPath(project))).toBe(true);
    for (const kept of Object.keys(after).filter((file) => file.startsWith(".code-graph/"))) delete after[kept];
    expect(excludeLines(project)).toEqual(["/.tmb/"]);
    delete after[".git/info/exclude"];
    delete before[".git/info/exclude"];
    expect(after).toEqual(before);
  });
});

describe("the removed setup commands", () => {
  for (const command of ["setup", "onboard"]) {
    test(`tmb ${command} is gone: it is refused as an unknown command, and writes nothing`, () => {
      const project = newProject();
      tmb(["init"], project);
      const before = snapshot(project);
      const result = run([command, "--yes"], project);
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(`unrecognized command '${command}'`);
      expect(snapshot(project)).toEqual(before);
    });
  }
});
