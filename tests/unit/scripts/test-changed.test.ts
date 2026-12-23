// scripts/test-changed.ts, run in a small repo of its own: which test files a change runs.
// Each stub test prints RAN <its name>, so the output says which ran.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { git } from "../../lib/git.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const SCRIPT = path.join(REPO_ROOT, "scripts", "test-changed.ts");
let repo: string;

function write(file: string, text: string): void {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), text);
}

/** A test file that prints its name, after importing `imports`. */
function stub(file: string, name: string, imports = "", body = ""): void {
  write(file, `import { test } from "bun:test";\n${imports}\ntest("${name}", () => { console.log("RAN " + "${name}"); ${body} });\n`);
}

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), "tmb-test-changed-"));
  write("package.json", "{}\n");
  // Module b imports module a.
  write("src/a/a.ts", "export const a = 1;\n");
  write("src/a/other.ts", "export const other = 1;\n");
  write("src/b/b.ts", `import { a } from "../a/a.ts";\nexport const b = a;\n`);
  write("src/dashboard/page.ts", "export const page = 1;\n");
  write("scripts/tool.ts", "export const tool = 1;\n");
  write("prompts/greet/hello.md", "hello\n");
  write("tests/lib/helper.ts", "export const helper = 1;\n");
  stub("tests/lint/l.test.ts", "lint");
  stub("tests/unit/a/a.test.ts", "a", `import { a } from "../../../src/a/a.ts";`, "a;");
  stub("tests/unit/a/other.test.ts", "a-other", `import { other } from "../../../src/a/other.ts";`, "other;");
  stub("tests/unit/b/b.test.ts", "b", `import { b } from "../../../src/b/b.ts";`, "b;");
  stub("tests/unit/dashboard/d.test.ts", "dashboard");
  write("tests/unit/dashboard/d-render.ts", "export const render = 1;\n");
  stub("tests/unit/scripts/tool.test.ts", "script", `import { tool } from "../../../scripts/tool.ts";`, "tool;");
  stub("tests/integration/i.test.ts", "integration", `import { a } from "../../src/a/a.ts";`, "a;");
  stub("tests/workflow/w.test.ts", "workflow", `import { a } from "../../src/a/a.ts";`, "a;");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "base");
  git(repo, "branch", "base");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

/** Makes `change` on top of the base, runs the script, and puts the repo back. */
function changed(change: () => void, base = "base"): { code: number | null; ran: string[]; output: string } {
  change();
  const run = spawnSync(process.execPath, [SCRIPT, ...(base ? [base] : [])], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, TMB_TEST_PARALLEL: "2" },
  });
  git(repo, "reset", "-q", "--hard", "base");
  git(repo, "clean", "-qfd");
  const output = run.stdout + run.stderr;
  return { code: run.status, ran: [...output.matchAll(/^RAN (\S+)$/gm)].map((match) => match[1]!).sort(), output };
}

const EVERY_UNIT = ["a", "a-other", "b", "dashboard", "lint", "script"];

describe("test:changed", () => {
  describe("a test that imports no file of its module", () => {
    // Tests of module a that reach it by path, and the helpers some of them import.
    function byPath(): void {
      write("tests/unit/a/starts.ts", `export const start = "src/a/a.ts";\n`);
      write("tests/unit/a/reads.ts", `export { a } from "../../../src/a/a.ts";\n`);
      stub("tests/unit/a/by-path.test.ts", "by-path");
      stub("tests/unit/a/by-helper.test.ts", "by-helper", `import { start } from "./starts.ts";`, "start;");
      stub("tests/unit/a/through-helper.test.ts", "through-helper", `import { a } from "./reads.ts";`, "a;");
      stub("tests/unit/a/type-only.test.ts", "type-only", `import type { a } from "../../../src/a/a.ts";\nimport { b } from "../../../src/b/b.ts";`, "b;");
      stub("tests/unit/a/unused.test.ts", "unused", `import { a } from "../../../src/a/a.ts";`);
      stub("tests/unit/b/b-by-path.test.ts", "b-by-path");
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "by path");
    }
    /** Runs `change` against a commit that holds those tests. */
    const since = (change: () => void) =>
      changed(() => {
        byPath();
        change();
      }, "HEAD");
    const BY_PATH = ["by-helper", "by-path", "type-only", "unused"];

    test("runs on any change to its module, and no other module's does", () => {
      const run = since(() => write("src/a/other.ts", "export const other = 2;\n"));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(["a-other", ...BY_PATH, "lint"].sort());
    });

    test("runs once when `--changed` would also select it", () => {
      // by-path changed itself, and type-only imports module b, which changed too.
      const run = since(() => {
        write("src/a/a.ts", "export const a = 2;\n");
        write("src/b/b.ts", "export const b = 2;\n");
        stub("tests/unit/a/by-path.test.ts", "by-path", "", "void 0;");
      });
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(["a", "b", "b-by-path", ...BY_PATH, "lint", "through-helper"].sort());
    });

    test("is all that runs when the module has no other test", () => {
      const run = changed(() => {
        write("scripts/tool.ts", "export const tool = 2;\n");
        rmSync(path.join(repo, "tests/unit/scripts/tool.test.ts"));
        stub("tests/unit/scripts/install.test.ts", "install");
      });
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(["install", "lint"]);
    });
  });

  test("with no change, runs the lint tests only and says no unit test is selected", () => {
    const run = changed(() => {});
    expect(run.code).toBe(0);
    expect(run.ran).toEqual(["lint"]);
    expect(run.output).toContain("no unit test is selected");
  });

  test.each(["notes.txt", "prompts/greet/hello.md", "docs/guide.md"])("%s, in no tested module, runs the lint tests only and passes", (file) => {
    const run = changed(() => write(file, "changed\n"));
    expect(run.code).toBe(0);
    expect(run.ran).toEqual(["lint"]);
  });

  test("a change in a module runs its own tests that import it, not those of a module that imports it", () => {
    const run = changed(() => write("src/a/a.ts", "export const a = 2;\n"));
    expect(run.code).toBe(0);
    expect(run.ran).toEqual(["a", "lint"]);
  });

  test("a change in scripts/ runs the tests of tests/unit/scripts", () => {
    const run = changed(() => write("scripts/tool.ts", "export const tool = 2;\n"));
    expect(run.ran).toEqual(["lint", "script"]);
  });

  test.each(["install.sh", "install.ps1"])("a change to scripts/%s, which no test imports, runs all the scripts tests and says why", (file) => {
    const run = changed(() => write(`scripts/${file}`, "exit 0\n"));
    expect(run.code).toBe(0);
    expect(run.ran).toEqual(["lint", "script"]);
    expect(run.output).toContain(`running all of tests/unit/scripts: scripts/${file} is a shell script`);
  });

  test("a changed test file always runs", () => {
    const run = changed(() => {
      write("src/a/a.ts", "export const a = 2;\n");
      stub("tests/unit/b/new.test.ts", "new-b");
    });
    expect(run.ran).toEqual(["a", "lint", "new-b"]);
  });

  test("a committed change since the merge base counts, though the base has moved on", () => {
    git(repo, "checkout", "-q", "base", "-b", "ahead");
    write("package.json", `{ "private": true }\n`);
    git(repo, "commit", "-qam", "the base moves");
    git(repo, "checkout", "-q", "main");
    const run = changed(() => {
      write("src/b/b.ts", "export const b = 2;\n");
      git(repo, "commit", "-qam", "b");
    }, "ahead");
    expect(run.ran).toEqual(["b", "lint"]);
  });

  test("a dashboard source change runs all the dashboard unit tests and no other module's", () => {
    const run = changed(() => write("src/dashboard/page.ts", "export const page = 2;\n"));
    expect(run.ran).toEqual(["dashboard", "lint"]);
  });

  test("a helper under tests/unit runs the tests beside it", () => {
    const run = changed(() => write("tests/unit/dashboard/d-render.ts", "export const render = 2;\n"));
    expect(run.ran).toEqual(["dashboard", "lint"]);
  });

  test.each(["package.json", "bun.lock", "bunfig.toml", "tsconfig.json", "src/dashboard/web/tsconfig.json", "tests/lib/helper.ts"])(
    "%s changed runs all unit tests and says why",
    (file) => {
      const run = changed(() => write(file, file.endsWith(".toml") ? "[test]\n" : file.endsWith(".ts") ? "export const helper = 2;\n" : "{}\n\n"));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(EVERY_UNIT);
      expect(run.output).toContain(`running all of tests/unit: ${file} changed`);
    },
  );

  test("a moved source file runs all its module's tests and says why", () => {
    const run = changed(() => renameSync(path.join(repo, "src/a/other.ts"), path.join(repo, "src/a/moved.ts")));
    // The test still importing the old path runs, and fails.
    expect(run.code).toBe(1);
    expect(run.output).toContain("running all of tests/unit/a: src/a/other.ts was deleted or moved");
    expect(run.output).toContain("tests/unit/a/other.test.ts");
    expect(run.ran).toEqual(["a", "lint"]);
  });

  test("a file directly under src, in no module, runs all unit tests", () => {
    const run = changed(() => write("src/loose.ts", "export const loose = 1;\n"));
    expect(run.ran).toEqual(EVERY_UNIT);
    expect(run.output).toContain("src/loose.ts changed, which is in no module");
  });

  test("a failing lint test fails the run and stops it", () => {
    const run = changed(() => {
      write("src/dashboard/page.ts", "export const page = 2;\n");
      stub("tests/lint/l.test.ts", "lint", "", `throw new Error("broken");`);
    });
    expect(run.code).toBe(1);
    expect(run.ran).toEqual(["lint"]);
  });

  test("a failing unit test fails the run", () => {
    const run = changed(() => stub("tests/unit/a/a.test.ts", "a", "", `throw new Error("broken");`));
    expect(run.code).toBe(1);
    expect(run.ran).toEqual(["a", "lint"]);
  });

  test("a base ref that does not resolve is an error, and nothing runs", () => {
    const run = changed(() => {}, "no-such-ref");
    expect(run.code).toBe(1);
    expect(run.ran).toEqual([]);
    expect(run.output).toContain("the base ref 'no-such-ref' does not resolve");
  });

  test("no base ref is an error", () => {
    const run = changed(() => {}, "");
    expect(run.code).toBe(1);
    expect(run.output).toContain("name the base ref");
  });
});
