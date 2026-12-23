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
  write("src/engine/a.ts", "export const a = 1;\n");
  write("src/engine/b.ts", "export const b = 1;\n");
  write("src/dashboard/page.ts", "export const page = 1;\n");
  write("prompts/greet/hello.md", "hello\n");
  write("docs/guide/start.md", "start\n");
  write("tests/lib/helper.ts", "export const helper = 1;\n");
  stub("tests/lint/l.test.ts", "lint");
  stub("tests/unit/engine/a.test.ts", "a", `import { a } from "../../../src/engine/a.ts";`, "a;");
  stub("tests/unit/engine/b.test.ts", "b", `import { b } from "../../../src/engine/b.ts";`, "b;");
  stub("tests/unit/dashboard/d.test.ts", "dashboard");
  write("tests/unit/dashboard/d-render.ts", "export const render = 1;\n");
  stub("tests/unit/prompts/reader.test.ts", "prompt-reader", `const file = ["prompts", "greet", "hello.md"];`);
  stub("tests/unit/prompts/guide.test.ts", "doc-reader", `const file = "docs/guide/start.md";`);
  stub("tests/unit/prompts/folder.test.ts", "folder-reader", `const all = () => path.join(ROOT, "docs");`);
  stub("tests/unit/prompts/word.test.ts", "word-only", `const kinds = () => expect(x).toBe(y, "docs");`);
  stub("tests/integration/i.test.ts", "integration", `import { a } from "../../src/engine/a.ts";`, "a;");
  stub("tests/workflow/w.test.ts", "workflow", `import { a } from "../../src/engine/a.ts";`, "a;");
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

const EVERY_UNIT = ["a", "b", "dashboard", "doc-reader", "folder-reader", "lint", "prompt-reader", "word-only"];

describe("test:changed", () => {
  test("with no change, runs the lint tests only and says no unit test is selected", () => {
    const run = changed(() => {});
    expect(run.code).toBe(0);
    expect(run.ran).toEqual(["lint"]);
    expect(run.output).toContain("no unit test is selected");
  });

  test("a change no unit test reaches runs the lint tests only and passes", () => {
    const run = changed(() => write("notes.txt", "note\n"));
    expect(run.code).toBe(0);
    expect(run.ran).toEqual(["lint"]);
  });

  test("an uncommitted change runs lint and the unit test that imports it, never integration or workflow", () => {
    const run = changed(() => write("src/engine/a.ts", "export const a = 2;\n"));
    expect(run.code).toBe(0);
    expect(run.ran).toEqual(["a", "lint"]);
  });

  test("a committed change since the merge base counts, though the base has moved on", () => {
    git(repo, "checkout", "-q", "base", "-b", "ahead");
    write("package.json", `{ "private": true }\n`);
    git(repo, "commit", "-qam", "the base moves");
    git(repo, "checkout", "-q", "main");
    const run = changed(() => {
      write("src/engine/b.ts", "export const b = 2;\n");
      git(repo, "commit", "-qam", "b");
    }, "ahead");
    expect(run.ran).toEqual(["b", "lint"]);
  });

  test("a dashboard source change runs all the dashboard unit tests and no engine one", () => {
    const run = changed(() => write("src/dashboard/page.ts", "export const page = 2;\n"));
    expect(run.ran).toEqual(["dashboard", "lint"]);
  });

  test("a helper under tests/unit runs the tests beside it", () => {
    const run = changed(() => write("tests/unit/dashboard/d-render.ts", "export const render = 2;\n"));
    expect(run.ran).toEqual(["dashboard", "lint"]);
  });

  test("a prompt runs the test that names it in path segments", () => {
    const run = changed(() => write("prompts/greet/hello.md", "hi\n"));
    expect(run.ran).toEqual(["lint", "prompt-reader"]);
  });

  test("a new doc runs the test that names its folder", () => {
    const run = changed(() => write("docs/guide/next.md", "next\n"));
    expect(run.ran).toEqual(["doc-reader", "folder-reader", "lint"]);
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

  test("a moved source file runs all unit tests and says why", () => {
    const run = changed(() => renameSync(path.join(repo, "src/engine/b.ts"), path.join(repo, "src/engine/c.ts")));
    expect(run.output).toContain("running all of tests/unit: src/engine/b.ts was deleted or moved");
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
    const run = changed(() => stub("tests/unit/engine/a.test.ts", "a", "", `throw new Error("broken");`));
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
