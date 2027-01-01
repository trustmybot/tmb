// scripts/test-changed.ts, run in a small repo of its own: which test files a change runs.
// Each stub test prints RAN <its name>, so the output says which ran.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseJunit } from "../../../src/engine/gates/index.ts";
import { git } from "../../lib/git.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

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

  describe("the tests that try every order of kept changes", () => {
    const ORDERS = ["pending-changes-orders", "pending-posts-orders", "close-random-orders"];
    /** A syncer module with those three, one more test, a helper all use and one that only the first uses. */
    function syncing(): void {
      write("src/syncer/writer.ts", "export const writer = 1;\n");
      write("src/engine/graph/find.ts", "export const find = 1;\n");
      write("tests/lib/shared.ts", "export const shared = 1;\n");
      write("tests/lib/own.ts", "export const own = 1;\n");
      write("tests/unit/syncer/setup.ts", "export const setup = 1;\n");
      const imports = `import { writer } from "../../../src/syncer/writer.ts";\nimport { shared } from "../../lib/shared.ts";\nimport { setup } from "./setup.ts";`;
      for (const name of ORDERS) {
        const isFirst = name === ORDERS[0];
        stub(`tests/unit/syncer/${name}.test.ts`, name, `${imports}${isFirst ? `\nimport { own } from "../../lib/own.ts";` : ""}`, `writer; shared; setup;${isFirst ? " own;" : ""}`);
      }
      stub("tests/unit/syncer/sync.test.ts", "sync", imports, "writer; shared; setup;");
      stub("tests/unit/engine/graph/find.test.ts", "find", `import { find } from "../../../../src/engine/graph/find.ts";`, "find;");
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "syncing");
    }
    /** What `change` runs of the working folder, and between two commits, which must be the same. */
    function both(change: () => void): ReturnType<typeof changed> {
      const working = changed(() => (syncing(), change()), "HEAD");
      syncing();
      change();
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "change");
      const run = spawnSync(process.execPath, [SCRIPT, "HEAD~1", "HEAD"], { cwd: repo, encoding: "utf8", env: { ...process.env, TMB_TEST_PARALLEL: "2" } });
      git(repo, "reset", "-q", "--hard", "base");
      const output = run.stdout + run.stderr;
      expect({ code: run.status, ran: [...output.matchAll(/^RAN (\S+)$/gm)].map((match) => match[1]!).sort() }).toEqual({ code: working.code, ran: working.ran });
      expect(leftOut(output)).toEqual(leftOut(working.output));
      return working;
    }
    /** The order tests each line that names some left out names. */
    const leftOut = (output: string): string[][] => [...output.matchAll(/^test:changed: left out (.*): neither src\/syncer/gm)].map(([, files]) => ORDERS.filter((name) => files!.includes(`/${name}.test.ts`)));

    test.each<[string, string, string[]]>([
      ["a source file of another module", "src/a/a.ts", ["a", "lint"]],
      ["an engine file", "src/engine/graph/find.ts", ["find", "lint"]],
      ["a helper that other tests use too", "tests/lib/shared.ts", ["lint"]],
      ["a setup file beside them that other tests use too", "tests/unit/syncer/setup.ts", ["lint", "sync"]],
      ["another test of syncing", "tests/unit/syncer/sync.test.ts", ["lint", "sync"]],
      ["a file any test can depend on", "package.json", [...EVERY_UNIT, "find", "sync"].sort()],
    ])("are left out, in one line that names them, when only %s changed", (_what, file, ran) => {
      const run = both(() => write(file, `${readFileSync(path.join(repo, file), "utf8")}\n`));
      expect({ code: run.code, ran: run.ran, leftOut: leftOut(run.output) }).toEqual({ code: 0, ran, leftOut: [ORDERS] });
    });

    test("all run, once each, when a file of the syncer changed", () => {
      const run = both(() => write("src/syncer/writer.ts", "export const writer = 2;\n"));
      expect({ code: run.code, ran: run.ran, leftOut: leftOut(run.output) }).toEqual({ code: 0, ran: [...ORDERS, "lint", "sync"].sort(), leftOut: [] });
    });

    test.each([
      ["itself", `tests/unit/syncer/${ORDERS[0]}.test.ts`],
      ["a helper only it uses", "tests/lib/own.ts"],
    ])("one runs alone when %s changed, and the other two are named", (_what, file) => {
      const run = both(() => write(file, `${readFileSync(path.join(repo, file), "utf8")}\n`));
      expect({ code: run.code, ran: run.ran, leftOut: leftOut(run.output) }).toEqual({ code: 0, ran: ["lint", ORDERS[0]!], leftOut: [ORDERS.slice(1)] });
    });

    test("are in this repo", () => {
      expect(ORDERS.filter((name) => !existsSync(path.join(REPO_ROOT, `tests/unit/syncer/${name}.test.ts`)))).toEqual([]);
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

  test.each(["package.json", "bun.lock", "bunfig.toml", "tsconfig.json", "src/dashboard/web/tsconfig.json"])(
    "%s changed runs all unit tests and says why",
    (file) => {
      const run = changed(() => write(file, file.endsWith(".toml") ? "[test]\n" : "{}\n\n"));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(EVERY_UNIT);
      expect(run.output).toContain(`running all of tests/unit: ${file} changed`);
    },
  );

  describe("a helper under tests/lib", () => {
    // Helpers, a preload, and tests of several modules that use them in each way, or only seem to.
    function helpers(): void {
      write("bunfig.toml", `[test]\npreload = ["./tests/lib/preload.ts"]\n`);
      write("tests/lib/preload.ts", `import { state } from "./state.ts";\nstate;\n`);
      write("tests/lib/state.ts", "export const state = 1;\n");
      write("tests/lib/base.ts", "export const base = 1;\n");
      write("tests/lib/wraps.ts", `export { base } from "./base.ts";\n`);
      write("tests/lib/spawned.ts", "export {};\n");
      write("tests/lib/starts.ts", `export const starts = import.meta.dir + "/spawned.ts";\nexport const at = \`\${import.meta.dir}/spawned.ts\`;\n`);
      write("tests/lib/table.json", "{}\n");
      write("tests/unit/b/fixture.ts", `export { base } from "../../lib/wraps.ts";\n`);
      stub("tests/unit/a/imports.test.ts", "imports", `import { base } from "../../lib/base.ts";`, "base;");
      stub("tests/unit/b/through.test.ts", "through", `import { base } from "./fixture.ts";`, "base;");
      stub("tests/unit/b/names.test.ts", "names", "", `Bun.file("tests/lib/base.ts");`);
      stub("tests/unit/dashboard/joins.test.ts", "joins", `import path from "node:path";`, `path.join("tests", "lib", "spawned.ts");`);
      stub("tests/unit/a/starter.test.ts", "starter", `import { starts } from "../../lib/starts.ts";`, "starts;");
      stub("tests/unit/a/mentions.test.ts", "mentions", `// Not "tests/lib/base.ts", nor \`spawned.ts\`.`, `Bun.file("src/a/base.ts"); ({ spawned: { ts: 1 } }).spawned.ts;`);
      stub("tests/unit/lib/base.test.ts", "own", `import { base } from "../../lib/base.ts";`, "base;");
      stub("tests/unit/a/types.test.ts", "types", `import type { base } from "../../lib/base.ts";`);
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "helpers");
    }
    const since = (change: () => void) =>
      changed(() => {
        helpers();
        change();
      }, "HEAD");
    const touch = (name: string) => write(`tests/lib/${name}.ts`, `${name === "base" ? "export const base = 2;" : "export {};"}\n// changed\n`);
    const ALL = [...EVERY_UNIT, "imports", "joins", "mentions", "names", "own", "starter", "through", "types"].sort();

    const editA = () => write("src/a/other.ts", "export const other = 2;\n");
    // What editA runs with no helper changed: the test of that file, and those that import nothing of module a.
    const A_ALONE = ["a-other", "imports", "lint", "mentions", "starter", "types"];
    const counts = (run: number, leftOut: number) => `changed: ${run} test files under tests/unit that use it run, and ${leftOut} in other modules are left out.`;

    test("changed with no module, runs its users in tests/unit/lib alone, and one line counts the others", () => {
      const run = since(() => touch("base"));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(["lint", "own"]);
      expect(run.output).toContain(`tests/lib/base.ts ${counts(1, 3)}`);
    });

    test("with no user in tests/unit/lib, runs none, and counts those that only name its path", () => {
      const run = since(() => touch("spawned"));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(["lint"]);
      expect(run.output).toContain(`tests/lib/spawned.ts ${counts(0, 2)}`);
    });

    test("changed with one module, runs its users there, one the module's change alone does not select included, and no others", () => {
      const run = since(() => {
        stub("tests/unit/a/both.test.ts", "both", `import { a } from "../../../src/a/a.ts";\nimport { base } from "../../lib/base.ts";`, "a; base;");
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "both");
        editA();
        touch("base");
      });
      expect(run.code).toBe(0);
      expect(run.ran).toEqual([...A_ALONE, "both"].sort());
      expect(run.output).toContain(`tests/lib/base.ts ${counts(2, 3)}`);
    });

    test("runs each test once when a module and a test file change with it", () => {
      const run = since(() => {
        touch("base");
        touch("spawned");
        write("src/a/a.ts", "export const a = 2;\n");
        write("src/b/b.ts", "export const b = 2;\n");
        stub("tests/unit/a/imports.test.ts", "imports", `import { base } from "../../lib/base.ts";`, "base; void 0;");
      });
      expect(run.code).toBe(0);
      // names, mentions, starter and types import no file of their module, so a change to it runs them too.
      expect(run.ran).toEqual(["a", "b", "imports", "lint", "mentions", "names", "starter", "through", "types"]);
      expect(run.output).toContain(`tests/lib/base.ts, tests/lib/spawned.ts ${counts(4, 2)}`);
    });

    test("that no unit test uses selects none", () => {
      const run = since(() => write("tests/lib/helper.ts", "export const helper = 2;\n"));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(["lint"]);
      expect(run.output).toContain(`tests/lib/helper.ts ${counts(0, 0)}`);
    });

    test.each(["preload", "state"])("%s.ts, which the preload loads, runs all unit tests and says why", (name) => {
      const run = since(() => write(`tests/lib/${name}.ts`, `${name === "state" ? "export const state = 2;" : `import "./state.ts";`}\n`));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(ALL);
      expect(run.output).toContain(`running all of tests/unit: tests/lib/${name}.ts changed, which bunfig.toml's preload loads`);
    });

    test.each<[string, () => void]>([
      ["deleted", () => rmSync(path.join(repo, "tests/lib/base.ts"))],
      ["moved", () => renameSync(path.join(repo, "tests/lib/base.ts"), path.join(repo, "tests/lib/moved.ts"))],
    ])("that was %s picks the tests that still import or name it by the same rule", (_what, change) => {
      const alone = since(change);
      // The picked test imports a file that is gone, so it fails.
      expect(alone.code).toBe(1);
      expect(alone.output).toContain("tests/unit/lib/base.test.ts");
      expect(alone.ran).toEqual(["lint"]);
      expect(alone.output).toContain(counts(1, 3));
      const withB = since(() => {
        change();
        write("src/b/b.ts", "export const b = 2;\n");
      });
      expect(withB.ran).toEqual(["b", "lint", "names"]);
      expect(withB.output).toContain(counts(2, 2));
    });

    test("that the preload loads and was deleted runs all unit tests", () => {
      const run = since(() => rmSync(path.join(repo, "tests/lib/state.ts")));
      expect(run.output).toContain("running all of tests/unit: tests/lib/state.ts changed, which bunfig.toml's preload loads");
    });

    test("that is not code counts as used with a file beside it", () => {
      const run = since(() => {
        write("tests/lib/runs/index.ts", "export const read = (name: string) => import.meta.dir + `/${name}.json`;\n");
        write("tests/lib/runs/one.json", "{}\n");
        for (const module of ["a", "b"]) stub(`tests/unit/${module}/reads.test.ts`, `${module}-reads`, `import { read } from "../../lib/runs/index.ts";`, "read;");
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "runs");
        write("tests/lib/runs/one.json", "[]\n");
        editA();
      });
      expect(run.code).toBe(0);
      expect(run.ran).toEqual([...A_ALONE, "a-reads"].sort());
      expect(run.output).toContain(counts(1, 1));
    });
  });

  describe("a changed file that is not code", () => {
    // Tests of several modules that name docs/guide.md in each way, or only seem to.
    function names(): void {
      write("docs/guide.md", "guide\n");
      write("tests/unit/b/guide.ts", `export const guide = "docs/guide.md";\n`);
      stub("tests/unit/a/joined.test.ts", "joined", `import path from "node:path";`, `path.join(process.cwd(), "docs/guide.md");`);
      stub("tests/unit/a/climbs.test.ts", "climbs", "", `new URL("../../../docs/guide.md", import.meta.url);`);
      stub("tests/unit/b/template.test.ts", "template", "", "`${import.meta.dir}/../../../docs/guide.md`;");
      stub("tests/unit/b/in-command.test.ts", "in-command", "", `String("cat docs/guide.md");`);
      stub("tests/unit/dashboard/through.test.ts", "through", `import { guide } from "../b/guide.ts";`, "guide;");
      stub("tests/unit/a/comment.test.ts", "comment", `// Reads "docs/guide.md".`, `/* "docs/guide.md" */`);
      stub("tests/unit/a/others.test.ts", "others", "", `String(["old/docs/guide.md", "docs/guide.md.bak", "docs/guide.md/x", "docs/guideXmd", "my-docs/guide.md"]);`);
      stub("tests/unit/a/parts.test.ts", "parts", `import path from "node:path";`, `path.join("docs", "guide.md");`);
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "names");
    }
    const since = (change: () => void) =>
      changed(() => {
        names();
        change();
      }, "HEAD");
    const NAMING = ["climbs", "in-command", "joined", "lint", "parts", "template", "through"];

    test("runs the tests of any module that name its path in a string, themselves or through a file under tests/, and none that do in a comment", () => {
      const run = since(() => write("docs/guide.md", "changed\n"));
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(NAMING);
      expect(run.output).toContain("6 test files under tests/unit name a changed file that is not code");
    });

    test("runs the tests that join its path from several strings, one middle segment a variable included", () => {
      const run = since(() => {
        const joins = {
          strings: `"prompts", "people", "greeter", "HELLO.md"`,
          partly: `"prompts/people", "greeter/HELLO.md"`,
          "after-dots": `"../..", "prompts", "people/greeter", "HELLO.md"`,
          lines: `process.cwd(),\n  'prompts', // The folder.\n  \`people\`,\n  'greeter',\n  'HELLO.md',\n`,
          variable: `process.cwd(), "prompts", "people", host, "HELLO.md"`,
          property: `"prompts/people", entry.name, "HELLO.md"`,
          "in-template": "`prompts/people/${host}/HELLO.md`, \"utf8\"",
          "template-part": "\"prompts\", `people/${host}`, \"HELLO.md\"",
          "not-two-variables": `"prompts", host, host, "HELLO.md"`,
          "not-first": `host, "people", "greeter", "HELLO.md"`,
          "not-last": `"prompts", "people", "greeter", host`,
          "not-in-folder": `"old", "prompts", "people", "greeter", "HELLO.md"`,
          "not-below": `"prompts", "people", "greeter", "HELLO.md", "more"`,
          "not-another": `"prompts", "people", "worker", "HELLO.md"`,
        };
        for (const [name, args] of Object.entries(joins)) {
          stub(`tests/unit/a/${name}.test.ts`, name, `const host = String(process.pid);\nconst entry = { name: host };`, `String([entry, ${args}]);`);
        }
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "joins");
        write("prompts/people/greeter/HELLO.md", "changed\n");
      });
      expect(run.code).toBe(0);
      expect(run.ran).toEqual(["after-dots", "in-template", "lines", "lint", "partly", "property", "strings", "template-part", "variable"]);
    });

    test("runs them when it was deleted", () => {
      const run = since(() => rmSync(path.join(repo, "docs/guide.md")));
      expect(run.ran).toEqual(NAMING);
    });

    test("selects none by its bare name at the repo's top, while one in a folder still does", () => {
      const nameTop = () => {
        stub("tests/unit/b/top.test.ts", "top", "", `new URL("../../../README.md", import.meta.url); Bun.file("README.md");`);
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "names a top-level file");
        write("README.md", "changed\n");
      };
      const alone = since(nameTop);
      expect(alone.code).toBe(0);
      expect(alone.ran).toEqual(["lint"]);
      const both = since(() => {
        nameTop();
        write("docs/guide.md", "changed\n");
      });
      expect(both.ran).toEqual(NAMING);
    });

    describe("that a file under src/ imports", () => {
      // hello.md, then GREETING and GREETER in module a, a constant of its own and WELCOME in module b, two constants away.
      function built(): void {
        write("src/a/greet.ts", `import hello from "../../prompts/greet/hello.md" with { type: "text" };\nexport const GREETING = hello.trim();\nexport function greet() { return hello; }\n`);
        write(
          "src/b/welcome.ts",
          `import { GREETING } from "../a/greet.ts";
const PARTS: string[] = [
  GREETING,
];
export const WELCOME = PARTS.join(" ");
export const LATE = () => WELCOME;
export const LATER = async (to = String(1), { by } = { by: 1 }) => [WELCOME, to, by];
export function speak() {
  const SPOKEN = WELCOME;
  return SPOKEN;
}
export const PLAIN = "plain"; // Not WELCOME.
`,
        );
        write("tests/unit/dashboard/welcomes.ts", `export { WELCOME as welcome } from "../../../src/b/welcome.ts";\n`);
        const uses = (test: string, name: string, module = "b/welcome") => stub(`tests/unit/b/${test}.test.ts`, test, `import { ${name} } from "../../../src/${module}.ts";`, `${name};`);
        uses("first", "GREETING", "a/greet");
        uses("export-of-importer", "greet", "a/greet");
        uses("two-away", "WELCOME");
        uses("only-imports", "PLAIN");
        uses("arrow", "LATE");
        uses("arrow-with-defaults", "LATER");
        uses("function", "speak");
        stub("tests/unit/dashboard/by-helper.test.ts", "by-helper", `import { welcome } from "./welcomes.ts";`, "welcome;");
        stub("tests/unit/a/own-names.test.ts", "own-names", "", `const PARTS = 1, SPOKEN = 2; PARTS + SPOKEN; /* WELCOME */`);
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "built from a prompt");
      }
      const after = (change: () => void) =>
        changed(() => {
          built();
          change();
        }, "HEAD");

      test("runs the tests that name a value built from it, two constants away too, and not one that only imports the same module or names a function", () => {
        const run = after(() => write("prompts/greet/hello.md", "changed\n"));
        expect(run.code).toBe(0);
        expect(run.ran).toEqual(["by-helper", "export-of-importer", "first", "lint", "two-away"]);
        expect(run.output).toContain("4 test files under tests/unit name a changed file that is not code, or a value built from it");
      });

      test("selects none of them when another text file changes", () => {
        const run = after(() => write("prompts/greet/other.md", "changed\n"));
        expect(run.ran).toEqual(["lint"]);
      });
    });

    test("does not widen a change to a code file, which keeps to its module", () => {
      const run = since(() => {
        stub("tests/unit/b/names-code.test.ts", "names-code", "", `String("src/a/a.ts");`);
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "names code");
        write("src/a/a.ts", "export const a = 2;\n");
      });
      expect(run.ran).not.toContain("names-code");
      expect(run.ran).toContain("a");
    });
  });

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

  describe("--cli, on the local tree and the combined merge group", () => {
    const guidance = "prompts/roles/planner/ROLE.md";
    const goodGuidance = "Use the following tmb Planner guidance.";
    const brokenGuidance = () => write(guidance, "Missing the Planner supersession notice.\n");
    const docs = () => write("docs/page.md", "text\n");
    const unrelated = () => write("src/a/other.ts", "export const other = 2;\n");

    function group(first: () => void, second: () => void) {
      write(guidance, goodGuidance + "\n");
      write("docs/page.md", "original\n");
      write("src/engine/hooks/planner-guidance.ts", 'export const guidance = () => Bun.file("prompts/roles/planner/ROLE.md").text();');
      write("src/cli/index.ts", 'export { guidance } from "../engine/hooks/planner-guidance.ts";\nexport { a } from "../a/a.ts";');
      write("src/adapters/codex/hook.ts", "export {};\n");
      write("tests/unit/cli/updates/stall-engine.ts", "export {};\n");
      write("tests/lib/hook-fixture.ts", "export const project = 'fixture';\n");
      write("tests/integration/cli/botob-hook.test.ts", `
import { expect, test } from "bun:test";
import { guidance } from "../../../src/cli/index.ts";
import { project } from "../../lib/hook-fixture.ts";
test(project, async () => {
  console.log("RAN botob-hook");
  expect(await guidance()).toStartWith(${JSON.stringify(goodGuidance)});
});
`);
      git(repo, "add", "-A");
      git(repo, "commit", "-qm", "group base");
      const from = git(repo, "rev-parse", "HEAD");
      const run = () => {
        const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, from, "--cli"], { cwd: repo, encoding: "utf8" });
        const output = stdout + stderr;
        return { code: status, ran: [...new Set([...output.matchAll(/^RAN (\S+)$/gm)].map((match) => match[1]!))].sort(), output };
      };
      try {
        first();
        const local = run();
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "first queued change");
        second();
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "second queued change");
        return { local, queue: run() };
      } finally {
        git(repo, "reset", "-q", "--hard", "base");
        git(repo, "clean", "-qfd");
      }
    }

    test("skips CLI for an unrelated unit module and docs, even combined in a group", () => {
      const { local, queue } = group(unrelated, docs);
      for (const run of [local, queue]) {
        expect(run).toMatchObject({ code: 0, ran: ["a-other", "lint"] });
      }
    });

    test("a non-imported Planner guidance change fails the required queue command through the BoToB hook test", () => {
      const { local, queue } = group(brokenGuidance, docs);
      for (const run of [local, queue]) {
        expect(run.ran).toContain("botob-hook");
        expect(run.code).toBe(1);
        expect(run.output).toContain("Use the following tmb Planner guidance.");
        expect(run.output).toContain("Missing the Planner supersession notice.");
        expect(run.output).toContain("--parallel=4 --timeout 60000 --retry=1 ./tests/integration/cli");
      }
    });

    test.each<[string, () => void]>([
      ["a CLI change", () => write("src/cli/command.ts", "export {};\n")],
      ["a source dependency the entry re-exports", () => write("src/a/a.ts", "export const a = 2;\n")],
      ["an adapter", () => write("src/adapters/codex/hook.ts", "export const edit = 2;\n")],
      ["a shared helper", () => write("tests/lib/hook-fixture.ts", "export const project = 'changed';\n")],
      ["a CLI fixture moved outside its folder", () => renameSync(path.join(repo, "tests/unit/cli/updates/stall-engine.ts"), path.join(repo, "docs/stall-engine.ts"))],
    ])("runs the CLI suite for %s", (_, change) => {
      const { local, queue } = group(docs, change);
      expect(local).toMatchObject({ code: 0, ran: ["lint"] });
      expect(queue).toMatchObject({ code: 0, ran: expect.arrayContaining(["botob-hook", "lint"]) });
    });

    const fixture = "tests/integration/cli/fixtures/engine.js";
    const helper = "tests/lib/fixture-value.ts";
    test.each<[string, () => void, boolean]>([
      ["edit", () => write(helper, "export const value = 2;\n"), false],
      ["deletion", () => rmSync(path.join(repo, helper)), false],
      ["rename", () => renameSync(path.join(repo, helper), path.join(repo, "tests/lib/renamed-value.ts")), false],
      ["edit behind an unparseable dependency", () => write(helper, "export const value = 2;\n"), true],
    ])("selects CLI in both modes for a spawned fixture dependency %s", (_, change, malformed) => {
      const chain = "tests/lib/fixture-chain.ts";
      try {
        write(helper, "export const value = 1;\n");
        write(chain, malformed ? "export const value = ;\n" : 'export { value } from "./fixture-value";\n');
        write(fixture, '#!/usr/bin/env bun\nimport { value } from "../../../lib/fixture-chain.ts";\nconsole.log(value);\n');
        stub("tests/integration/cli/front.test.ts", "front", 'import path from "node:path";',
          'Bun.spawnSync([process.execPath, path.join(import.meta.dir, "fixtures", "engine.js")]);');
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "spawned fixture");
        const from = git(repo, "rev-parse", "HEAD");
        change();
        const queue = spawnSync(process.execPath, [SCRIPT, from, "--cli"], { cwd: repo, encoding: "utf8" });
        git(repo, "add", "-A");
        git(repo, "commit", "-qm", "change fixture dependency");
        const deep = spawnSync(process.execPath, [SCRIPT, from, "HEAD", "--deep"], { cwd: repo, encoding: "utf8" });
        for (const run of [queue, deep]) {
          expect(run.status).toBe(0);
          expect(run.stdout).toContain(`running tests/integration/cli: ${malformed ? `${chain} could not be read` : helper}`);
          expect(run.stdout + run.stderr).toContain("RAN front");
        }
      } finally {
        git(repo, "reset", "-q", "--hard", "base");
        git(repo, "clean", "-qfd");
      }
    });
  });

  describe("given both commits", () => {
    /** Commits `change` on the base, then runs the script with both commits in a checkout of each. */
    function compared(change: () => void, before: () => void = () => {}, { flags = [], bun = [], onReport }: { flags?: string[]; bun?: string[]; onReport?: (xml: string) => void } = {}) {
      before();
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "--allow-empty", "-m", "before");
      const from = git(repo, "rev-parse", "HEAD");
      change();
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "--allow-empty", "-m", "change");
      const to = git(repo, "rev-parse", "HEAD");
      const at = (commit: string) => {
        git(repo, "checkout", "-q", "--detach", commit);
        const run = spawnSync(process.execPath, [...bun, SCRIPT, from, to, ...flags, "--report", "out.xml"], { cwd: repo, encoding: "utf8", env: { ...process.env, TMB_TEST_PARALLEL: "2" } });
        const report = path.join(repo, "out.xml");
        if (existsSync(report)) onReport?.(readFileSync(report, "utf8"));
        const outcomes = existsSync(report) ? parseJunit(readFileSync(report, "utf8")).outcomes : null;
        const tests = outcomes && Object.keys(outcomes).sort();
        const failed = Object.entries(outcomes ?? {}).flatMap(([key, outcome]) => (outcome === "failed" ? [key] : [])).sort();
        rmSync(report, { force: true });
        return { code: run.status, tests, failed, output: run.stdout + run.stderr };
      };
      try {
        return { tip: at(to), base: at(from) };
      } finally {
        git(repo, "checkout", "-q", "main");
        git(repo, "reset", "-q", "--hard", "base");
        git(repo, "clean", "-qfd");
      }
    }
    const A = "tests/unit/a/a.test.ts > a";
    const LINT = "tests/lint/l.test.ts > lint";

    test("reports the same tests from either checkout: those the change reaches", () => {
      const { tip, base } = compared(() => write("src/a/a.ts", "export const a = 2;\n"));
      expect(tip).toMatchObject({ code: 0, tests: [LINT, A].sort() });
      expect(base).toMatchObject({ code: 0, tests: tip.tests });
    });

    test("follows an import through other files of the module, past one that is missing", () => {
      const { tip, base } = compared(
        () => write("src/a/deep.ts", "export const deep = 2;\n"),
        () => {
          write("src/a/deep.ts", "export const deep = 1;\n");
          write("src/a/mid.ts", `export { deep } from "./deep.ts";\nexport const built = () => import("./not-built.js");\n`);
          stub("tests/unit/a/mid.test.ts", "mid", `import { deep } from "../../../src/a/mid.ts";`, "deep;");
        },
      );
      expect(tip.tests).toEqual([LINT, "tests/unit/a/mid.test.ts > mid"].sort());
      expect(base.tests).toEqual(tip.tests);
    });

    test("a test file the change added is left out at the base, and one it deleted at both", () => {
      const { tip, base } = compared(() => {
        write("src/a/a.ts", "export const a = 2;\n");
        stub("tests/unit/a/new.test.ts", "new");
        rmSync(path.join(repo, "tests/unit/a/other.test.ts"));
      });
      expect(tip.tests).toEqual([LINT, A, "tests/unit/a/new.test.ts > new"].sort());
      expect(base.tests).toEqual([LINT, A].sort());
    });

    test("a failing lint test stops no other test, so both reports still hold the same ones", () => {
      const { tip, base } = compared(() => {
        write("src/a/a.ts", "export const a = 2;\n");
        stub("tests/lint/l.test.ts", "lint", "", `throw new Error("broken");`);
      });
      expect(tip).toMatchObject({ code: 1, tests: [LINT, A].sort() });
      expect(base).toMatchObject({ code: 0, tests: tip.tests });
    });

    const notLoaded = (file: string) => `${file} > the test file did not load`;

    test("a test file that crashes on load is a failing test, and one whose tests are all skipped is not", () => {
      const { tip, base } = compared(() => {
        stub("tests/unit/a/a.test.ts", "a", `import "./missing.ts";`);
        write("tests/unit/a/late&new.test.ts", `import { test } from "bun:test";\ntest("late", () => {});\nthrow new Error("late");\n`);
        write("tests/unit/a/skipped.test.ts", `import { describe, test } from "bun:test";\ndescribe.skip("all", () => test("skipped", () => {}));\n`);
      });
      expect(tip).toMatchObject({ code: 1, failed: [notLoaded("tests/unit/a/a.test.ts"), notLoaded("tests/unit/a/late&new.test.ts")] });
      expect(tip.tests).toContain("tests/unit/a/skipped.test.ts > all > skipped");
      expect(tip.tests).toContain(LINT);
      expect(base).toMatchObject({ code: 0, tests: [LINT, A].sort(), failed: [] });
    });

    test("is named once, the same way, when bun's report already names it, and a file that loaded keeps bun's name", () => {
      const tools = mkdtempSync(path.join(tmpdir(), "tmb-test-changed-bun-"));
      try {
        // Stands in for bun 1.5: runs the real one, then adds to its report what 1.5 writes for an error outside of any test.
        const shim = path.join(tools, "bun.ts");
        writeFileSync(
          shim,
          `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const { status } = spawnSync(${JSON.stringify(process.execPath)}, args, { stdio: "inherit" });
const report = args.find((arg) => arg.startsWith("--reporter-outfile="))!.slice("--reporter-outfile=".length);
const named = (file: string) => args.includes("./" + file);
const error = (file: string) => \`<testcase name="(unhandled error)" file="\${file}"><failure message="a &gt; b">at load</failure></testcase>\`;
const suite = (file: string, cases: string) => \`<testsuite name="\${file}" file="\${file}">\${cases}</testsuite>\`;
const late = "tests/unit/a/late&amp;new.test.ts";
const a = "tests/unit/a/a.test.ts";
const added = (named("tests/unit/a/late&new.test.ts") ? suite(late, error(late) + error(late)) : "") + (named(a) ? suite(a, error(a)) : "");
const xml = existsSync(report) ? readFileSync(report, "utf8") : "<testsuites></testsuites>";
writeFileSync(report, xml.replace("</testsuites>", added + "</testsuites>"));
process.exit(added ? 1 : (status ?? 1));
`,
          { mode: 0o755 },
        );
        const preload = path.join(tools, "preload.ts");
        writeFileSync(preload, `Object.defineProperty(process, "execPath", { value: ${JSON.stringify(shim)} });\n`);
        let xml = "";
        const { tip } = compared(
          () => {
            write("src/a/a.ts", "export const a = 2;\n");
            write("tests/unit/a/late&new.test.ts", `throw new Error("late");\n`);
          },
          () => {},
          { bun: ["--preload", preload], onReport: (text) => (xml ||= text) },
        );
        expect(tip.failed).toEqual(["tests/unit/a/a.test.ts > (unhandled error)", notLoaded("tests/unit/a/late&new.test.ts")]);
        expect(tip.tests).toContain(A);
        expect(xml.match(/<testcase [^>]*late&amp;new/g)).toHaveLength(1);
      } finally {
        rmSync(tools, { recursive: true, force: true });
      }
    });

    describe("a test file that failed is tried again alone", () => {
      const BUSY = "tests/unit/a/busy.test.ts";
      const BROKEN = "tests/unit/a/broken.test.ts";
      const PASSED_ALONE = "failed beside other test files and passed only alone:";
      /** Code that throws in its first run only, as a test does that a busy machine fails. */
      const failsOnce = (marker: string) => `if (!existsSync("${marker}")) { writeFileSync("${marker}", ""); throw new Error("busy"); }`;
      const FS = `import { existsSync, writeFileSync } from "node:fs";`;
      const occurrences = (text: string, part: string) => text.split(part).length - 1;

      test("and passes: the report holds no failure, the run passes and the output names it", () => {
        const reports: string[] = [];
        const { tip } = compared(
          () => {
            stub(BUSY, "busy", FS, failsOnce("busy.ran"));
            stub("tests/unit/a/load.test.ts", "load", `${FS}\n${failsOnce("load.ran")}`);
          },
          () => {},
          { onReport: (xml) => reports.push(xml) },
        );
        expect(tip).toMatchObject({ code: 0, failed: [], tests: [LINT, `${BUSY} > busy`, "tests/unit/a/load.test.ts > load"].sort() });
        expect(occurrences(reports[0]!, `<testcase name="busy"`)).toBe(1);
        expect(tip.output).toContain(`${PASSED_ALONE} ${BUSY}, tests/unit/a/load.test.ts.`);
        const alone = tip.output.split("\n").filter((line) => line.startsWith("$ bun test") && !line.includes("--parallel"));
        expect(alone.map((line) => line.split(" ").at(-1))).toEqual([`./${BUSY}`, "./tests/unit/a/load.test.ts"]);
      });

      test("and fails again, or never loads: the run fails, each stands once in the report, and the end of its output shows", () => {
        const reports: string[] = [];
        const { tip } = compared(
          () => {
            stub(BUSY, "busy", FS, failsOnce("busy.ran"));
            stub(BROKEN, "broken", "", `throw new Error("really broken");`);
            write("tests/unit/a/crash.test.ts", `throw new Error("at load");\n`);
            stub("tests/unit/a/exit.test.ts", "exit", "", "process.exit(0);");
          },
          () => {},
          { onReport: (xml) => reports.push(xml) },
        );
        expect(tip.code).toBe(1);
        expect(tip.failed).toEqual([`${BROKEN} > broken`, notLoaded("tests/unit/a/crash.test.ts"), notLoaded("tests/unit/a/exit.test.ts")]);
        expect(tip.tests).toEqual([...tip.failed, `${BUSY} > busy`, LINT].sort());
        expect(occurrences(reports[0]!, `<testcase name="broken"`)).toBe(1);
        expect(occurrences(reports[0]!, `<testcase name="the test file did not load" file="tests/unit/a/crash.test.ts"`)).toBe(1);
        expect(tip.output.split(`${BROKEN} failed alone too. The end of its output:`)[1]).toContain("really broken");
        expect(tip.output).toContain(`${PASSED_ALONE} ${BUSY}.`);
      });

      describe("with an error outside any test, which bun's report leaves out", () => {
        const TIMER = "tests/unit/a/timer.test.ts";
        /** Code that throws after the file's tests, in no test, once `when` holds. */
        const throwsBetween = (when = "") => `import { afterAll } from "bun:test";\n${FS}\nafterAll(async () => { setTimeout(() => { ${when} throw new Error("between"); }, 0); await Bun.sleep(50); });`;
        const outside = (file: string) => `${file} > (unhandled error)`;

        test("every time, in a file whose tests pass, still fails the run when another file passes alone", () => {
          const { tip } = compared(() => {
            stub(BUSY, "busy", FS, failsOnce("busy.ran"));
            stub(TIMER, "timer", throwsBetween());
          });
          expect(tip).toMatchObject({ code: 1, failed: [outside(TIMER)], tests: [LINT, `${BUSY} > busy`, `${TIMER} > timer`, outside(TIMER)].sort() });
          expect(tip.output).toContain(`${PASSED_ALONE} ${BUSY}.`);
        });

        test("every time, in a file whose test fails once, leaves a failing test in the report", () => {
          const { tip } = compared(() => stub(TIMER, "timer", throwsBetween(), failsOnce("timer.ran")));
          expect(tip).toMatchObject({ code: 1, failed: [outside(TIMER)], tests: [LINT, `${TIMER} > timer`, outside(TIMER)].sort() });
        });

        test("as the only fault, leaves a failing test in the report", () => {
          const { tip } = compared(() => stub(TIMER, "timer", throwsBetween()));
          expect(tip).toMatchObject({ code: 1, failed: [outside(TIMER)] });
        });

        test("once, passes alone like any file that failed", () => {
          const { tip } = compared(() => stub(TIMER, "timer", throwsBetween(`if (existsSync("timer.ran")) return; writeFileSync("timer.ran", "");`)));
          expect(tip).toMatchObject({ code: 0, failed: [] });
          expect(tip.output).toContain(`${PASSED_ALONE} ${TIMER}.`);
        });

        test("in no file that the output names, fails the run though every file tried again passes", () => {
          const tools = mkdtempSync(path.join(tmpdir(), "tmb-test-changed-bun-"));
          try {
            // Stands in for a bun that counts an error in its first run and names no file.
            const shim = path.join(tools, "bun.ts");
            writeFileSync(
              shim,
              `#!${process.execPath}
import { spawnSync } from "node:child_process";
const args = process.argv.slice(2);
const { status, stdout, stderr } = spawnSync(${JSON.stringify(process.execPath)}, args, { encoding: "utf8" });
const first = args.some((arg) => arg.startsWith("--parallel"));
console.log(stdout + (first ? stderr.replace(/^Ran /m, " 1 error\\nRan ") : stderr));
process.exit(first ? 1 : status!);
`,
              { mode: 0o755 },
            );
            const preload = path.join(tools, "preload.ts");
            writeFileSync(preload, `Object.defineProperty(process, "execPath", { value: ${JSON.stringify(shim)} });\n`);
            const { tip } = compared(() => stub(BUSY, "busy", FS, failsOnce("busy.ran")), () => {}, { bun: ["--preload", preload] });
            expect(tip).toMatchObject({ code: 1, failed: [outside("an unknown test file")] });
            expect(tip.output).toContain(`${PASSED_ALONE} ${BUSY}.`);
          } finally {
            rmSync(tools, { recursive: true, force: true });
          }
        });
      });

      test.each([
        [20, 0],
        [21, 1],
      ])("up to the limit of 20 files: with %i, the run exits %i", (count, code) => {
        const { tip } = compared(() => {
          for (let n = 0; n < count; n++) stub(`tests/unit/a/busy${n}.test.ts`, `busy${n}`, FS, failsOnce(`busy${n}.ran`));
        });
        expect(tip.code).toBe(code);
        expect(tip.failed).toHaveLength(code === 0 ? 0 : count);
        expect(tip.output.includes("21 test files failed, more than 20, so none is tried again alone")).toBe(code === 1);
        expect(tip.output.includes(PASSED_ALONE)).toBe(code === 0);
      });
    });

    test("with every test file crashing on load, the report still names each", () => {
      const { tip } = compared(() => write("tests/lint/l.test.ts", `throw new Error("broken");\n`));
      expect(tip).toMatchObject({ code: 1, failed: [notLoaded("tests/lint/l.test.ts")] });
    });

    test("a file with no test in a run that passes is no failure", () => {
      const { tip } = compared(() => write("tests/unit/a/empty.test.ts", "export {};\n"));
      expect(tip).toMatchObject({ code: 0, tests: [LINT] });
    });

    test("with no test there to run, writes an empty report and runs none", () => {
      const { base } = compared(() => stub("tests/lint/m.test.ts", "m"), () => rmSync(path.join(repo, "tests/lint/l.test.ts")));
      expect(base).toMatchObject({ code: 0, tests: [] });
      expect(base.output).not.toContain("RAN");
    });

    describe("in a later review round, whose base is a commit of the branch", () => {
      const DEV = "refs/remotes/origin/dev";
      const NARROW = "test:changed: narrow pick:";
      /** What the change from one branch commit to the next picks; `dev` sets origin/dev, before the branch's first commit. */
      function fixed(change: () => void, { before = () => {}, dev = () => void git(repo, "update-ref", DEV, "base"), flags = [] }: { before?: () => void; dev?: () => void; flags?: string[] } = {}) {
        dev();
        try {
          const { tip, base } = compared(change, before, { flags });
          expect(base.tests).toEqual(tip.tests!.filter((test) => base.tests!.includes(test)));
          return { ran: tip.tests!.map((test) => test.split(" > ").at(-1)!).sort(), output: tip.output, code: tip.code };
        } finally {
          git(repo, "update-ref", "-d", DEV);
          git(repo, "checkout", "-q", "main");
        }
      }
      const editA = () => write("src/a/a.ts", "export const a = 2;\n");
      /** Tests of module a that the wide pick takes for a change to a.ts, and some of module b. */
      function around(): void {
        write("src/a/mid.ts", `export { a } from "./a.ts";\n`);
        stub("tests/unit/a/mid.test.ts", "mid", `import { a } from "../../../src/a/mid.ts";`, "a;");
        stub("tests/unit/a/by-path.test.ts", "by-path");
        stub("tests/unit/a/a-named.test.ts", "named");
        stub("tests/unit/a/deeper/a.test.ts", "deeper");
        stub("tests/unit/b/types.test.ts", "types", `import type { a } from "../../../src/a/a.ts";`);
        stub("tests/unit/b/direct.test.ts", "direct", `import { a } from "../../../src/a/a.ts";`, "a;");
      }

      test("runs the tests that import the changed file themselves or are named after it, and says so in one line", () => {
        const run = fixed(editA, { before: around });
        expect(run).toMatchObject({ code: 0, ran: ["a", "direct", "lint", "named"] });
        const lines = run.output.split("\n").filter((line) => line.startsWith(NARROW));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/narrow pick: [0-9a-f]{40} is not in origin\/dev.*The merge queue runs all those of the changed modules and engine parts, and the run after a merge runs the affected unit tests across modules\./);
      });

      test.each<[string, () => void]>([
        // HEAD is the round's base when this runs.
        ["the base is in origin/dev", () => void git(repo, "update-ref", DEV, "HEAD")],
        ["there is no origin/dev", () => {}],
      ])("takes the wide pick when %s", (_what, setDev) => {
        const run = fixed(() => (setDev(), editA()), { before: around, dev: () => {} });
        expect(run.ran).toEqual(["a", "by-path", "deeper", "lint", "mid", "named"]);
        expect(run.output).not.toContain(NARROW);
      });

      test("runs a changed test file, and those named after a script or a deleted file", () => {
        const run = fixed(
          () => {
            stub("tests/unit/b/b.test.ts", "b");
            write("scripts/tool.ts", "export const tool = 2;\n");
            rmSync(path.join(repo, "src/a/gone.ts"));
          },
          {
            dev: () => {
              write("src/a/gone.ts", "export const gone = 1;\n");
              stub("tests/unit/a/gone-late.test.ts", "gone");
              stub("tests/unit/scripts/other.test.ts", "other");
              git(repo, "add", "-A");
              git(repo, "commit", "-qm", "on dev");
              git(repo, "update-ref", DEV, "HEAD");
            },
          },
        );
        expect(run.ran).toEqual(["b", "gone", "lint", "script"]);
      });

      test("runs the tests that name a changed text file themselves, not through a helper or a value built from it", () => {
        const run = fixed(() => write("prompts/greet/hello.md", "changed\n"), {
          before: () => {
            write("src/a/prompt.ts", `import text from "../../prompts/greet/hello.md" with { type: "text" };\nexport const prompt = text;\n`);
            write("tests/unit/b/hello.ts", `export const hello = "prompts/greet/hello.md";\n`);
            stub("tests/unit/b/value.test.ts", "value", `import { prompt } from "../../../src/a/prompt.ts";`, "prompt;");
            stub("tests/unit/b/through.test.ts", "through", `import { hello } from "./hello.ts";`, "hello;");
            stub("tests/unit/b/joins.test.ts", "joins", "", `String(["prompts", "greet", "hello.md"]);`);
          },
        });
        expect(run.ran).toEqual(["joins", "lint"]);
      });

      describe("in a folder whose tests load their file by a computed path", () => {
        const PANEL = "src/dashboard/web/shared/Panel.tsx";
        const loads = () => {
          write(PANEL, "export const Panel = 1;\n");
          write("src/dashboard/web/shared/Card.tsx", "export const Card = 1;\n");
          stub("tests/unit/dashboard/pins.test.ts", "pins", `import path from "node:path";\nconst PANEL = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "Panel.tsx");`, "import(PANEL);");
        };

        test("runs the test that names the changed code file by its path, and no other", () => {
          expect(fixed(() => write(PANEL, "export const Panel = 2;\n"), { before: loads }).ran).toEqual(["lint", "pins"]);
        });

        /** Tests that join a path from a constant: to Panel.tsx, to its bare name, and to a name that only ends in it. */
        const joins = () => {
          loads();
          const constant = `import path from "node:path";\nconst WEB = path.join(import.meta.dir, "web");`;
          stub("tests/unit/dashboard/joined.test.ts", "joined", constant, `path.join(WEB, "shared", "Panel.tsx");`);
          stub("tests/unit/b/bare.test.ts", "bare", constant, `path.join(WEB, "Panel.tsx");`);
          stub("tests/unit/b/in-one.test.ts", "in-one", constant, `path.join(WEB, "shared/Panel.tsx");`);
          stub("tests/unit/b/longer.test.ts", "longer", constant, `path.join(WEB, "SidePanel.tsx");`);
        };

        test("runs the tests that join its path from a constant", () => {
          expect(fixed(() => write(PANEL, "export const Panel = 2;\n"), { before: joins }).ran).toEqual(["bare", "in-one", "joined", "lint", "pins"]);
        });

        test("runs none by a file name that another file of the tip shares", () => {
          const before = () => (joins(), write("src/b/Panel.tsx", "export const Panel = 1;\n"));
          expect(fixed(() => write(PANEL, "export const Panel = 2;\n"), { before }).ran).toEqual(["lint", "pins"]);
        });

        test("runs the wide pick for the changed file that no test touches directly, and says so", () => {
          const run = fixed(() => (write("src/dashboard/web/shared/Card.tsx", "export const Card = 2;\n"), editA()), { before: () => (loads(), around()) });
          expect(run.ran).toEqual(["a", "dashboard", "direct", "lint", "named", "pins"]);
          expect(run.output).toContain("no unit test touches src/dashboard/web/shared/Card.tsx directly");
        });
      });

      describe("for a changed code file that no unit test touches directly", () => {
        const editDeep = () => write("src/a/deep.ts", "export const deep = 2;\n");
        const said = (output: string) => output.split("\n").filter((line) => line.includes("no unit test touches src/a/deep.ts directly"));
        /** deep.ts, which mid.ts imports, which outer.ts imports, and a file that imports only its type. */
        function chain(): void {
          around();
          write("src/a/deep.ts", "export const deep = 1;\n");
          write("src/a/mid.ts", `export const a = 1;\nexport const load = () => import("./deep.ts");\n`);
          write("src/b/outer.ts", `export { a } from "../a/mid.ts";\n`);
          stub("tests/unit/b/outer.test.ts", "outer", `import { a } from "../../../src/b/outer.ts";`, "a;");
          write("src/b/typed.ts", `import type { deep } from "../a/deep.ts";\nexport const typed: typeof deep | 0 = 0;\n`);
          stub("tests/unit/b/typed.test.ts", "typed", `import { typed } from "../../../src/b/typed.ts";`, "typed;");
        }

        test("runs the tests of the nearest files that import it, none from further out, and says how many", () => {
          const run = fixed(editDeep, { before: chain });
          expect(run.ran).toEqual(["lint", "mid"]);
          expect(said(run.output)).toEqual([expect.stringMatching(/nearest tests run.*: 1 test files\.$/)]);
        });

        test("goes outwards past an importer with no test, one in a circle included", () => {
          const run = fixed(editDeep, {
            before: () => {
              chain();
              rmSync(path.join(repo, "tests/unit/a/mid.test.ts"));
              write("src/a/deep.ts", `export const deep = 1;\nexport const back = () => import("./mid.ts");\n`);
            },
          });
          expect(run.ran).toEqual(["lint", "outer"]);
        });

        test("runs the wide pick when no importer's test reaches it, beside the nearest tests of another file", () => {
          const run = fixed(() => (editDeep(), write("src/b/far.ts", "export const far = 2;\n")), {
            before: () => {
              around();
              write("src/a/deep.ts", "export const deep = 1;\n");
              write("src/a/lonely.ts", `export { deep } from "./deep.ts";\n`);
              write("src/b/far.ts", "export const far = 1;\n");
              write("src/b/near.ts", `export { far } from "./far.ts";\n`);
              stub("tests/unit/b/near.test.ts", "near", `import { far } from "../../../src/b/near.ts";`, "far;");
            },
          });
          expect(run.ran).toEqual(["by-path", "deeper", "lint", "named", "near"]);
          expect(said(run.output)).toEqual([expect.stringMatching(/wide pick runs: 3 test files\.$/)]);
        });

        test("runs the wide pick when it was deleted, though a file still imports it", () => {
          const run = fixed(() => rmSync(path.join(repo, "src/a/deep.ts")), {
            // In dev, as a file that only the branch had counts for nothing once it is gone.
            dev: () => {
              chain();
              git(repo, "add", "-A");
              git(repo, "commit", "-qm", "on dev");
              git(repo, "update-ref", DEV, "HEAD");
            },
          });
          expect(run.ran).toEqual(["a", "a-other", "by-path", "deeper", "lint", "mid", "named"]);
        });
      });

      test("runs the tests that use a changed helper through another when none uses it itself", () => {
        const run = fixed(() => (write("tests/lib/helper.ts", "export const helper = 2;\n"), editA()), {
          before: () => {
            write("tests/lib/wraps.ts", `export { helper } from "./helper.ts";\n`);
            stub("tests/unit/a/wrapped.test.ts", "wrapped", `import { helper } from "../../lib/wraps.ts";`, "helper;");
          },
        });
        expect(run.ran).toEqual(["a", "lint", "wrapped"]);
      });

      test("runs the tests that use a changed helper themselves, one under tests/lib in the changed modules only", () => {
        const run = fixed(
          () => {
            write("tests/lib/helper.ts", "export const helper = 2;\n");
            write("tests/unit/b/setup.ts", "export const setup = 2;\n");
            write("src/a/other.ts", "export const other = 2;\n");
          },
          {
            before: () => {
              write("tests/lib/wraps.ts", `export { helper } from "./helper.ts";\n`);
              write("tests/unit/b/setup.ts", "export const setup = 1;\n");
              stub("tests/unit/a/uses.test.ts", "uses", `import { helper } from "../../lib/helper.ts";`, "helper;");
              stub("tests/unit/a/wrapped.test.ts", "wrapped", `import { helper } from "../../lib/wraps.ts";`, "helper;");
              stub("tests/unit/b/elsewhere.test.ts", "elsewhere", `import { helper } from "../../lib/helper.ts";`, "helper;");
              stub("tests/unit/b/set-up.test.ts", "set-up", `import { setup } from "./setup.ts";`, "setup;");
            },
          },
        );
        expect(run.ran).toEqual(["a-other", "lint", "set-up", "uses"]);
      });

      test("counts no file that only a merge of dev changed, not even one that reaches every test", () => {
        const run = fixed(
          () => {
            git(repo, "merge", "-q", "--no-edit", DEV);
            write("src/a/other.ts", "export const other = 2;\n");
          },
          {
            before: () => write("src/b/own.ts", "export const own = 1;\n"),
            dev: () => {
              git(repo, "checkout", "-q", "--detach", "base");
              editA();
              write("package.json", "{}\n\n");
              git(repo, "commit", "-qam", "dev moves");
              git(repo, "update-ref", DEV, "HEAD");
              git(repo, "checkout", "-q", "main");
            },
          },
        );
        expect(run.ran).toEqual(["a-other", "lint"]);
      });

      test("still runs every unit test for the branch's own change to a file that reaches them all", () => {
        expect(fixed(() => write("package.json", "{}\n\n")).ran).toEqual(EVERY_UNIT);
      });

      test("picks the same deep tests as from any base", () => {
        const run = fixed(editA, { flags: ["--deep"] });
        expect(run.ran).toEqual(["integration", "workflow"]);
        expect(run.output).not.toContain(NARROW);
      });
    });

    test("a change that reaches every test runs them all", () => {
      const { tip, base } = compared(() => write("package.json", "{}\n\n"));
      expect(tip.tests).toHaveLength(EVERY_UNIT.length);
      expect(base.tests).toEqual(tip.tests);
    });

    describe("--deep", () => {
      const INTEGRATION = "tests/integration/i.test.ts > integration";
      const WORKFLOW = "tests/workflow/w.test.ts > workflow";
      // Module a imports a prompt as text. One test of module b names a function that uses it, another its value, and a third joins its path.
      function readsPrompt(): void {
        write("src/a/prompt.ts", `import text from "../../prompts/greet/hello.md" with { type: "text" };\nexport const prompt = text;\n`);
        write("src/b/reads.ts", `import { prompt } from "../a/prompt.ts";\nexport { prompt };\nexport function speak() { return prompt; }\n`);
        stub("tests/unit/b/reads.test.ts", "reads", `import { prompt } from "../../../src/b/reads.ts";`, "prompt;");
        stub("tests/unit/b/speaks.test.ts", "speaks", `import { speak } from "../../../src/b/reads.ts";`, "speak();");
        stub("tests/unit/b/joins.test.ts", "joins", "", `String(["prompts", "greet", "hello.md"]);`);
      }
      const B_JOINS = "tests/unit/b/joins.test.ts > joins";
      const B_READS = "tests/unit/b/reads.test.ts > reads";
      const editPrompt = () => write("prompts/greet/hello.md", "changed\n");

      const editModule = () => write("src/a/a.ts", "export const a = 2;\n");
      const editShared = () => write("package.json", "{}\n\n");

      test("runs the integration and workflow tests alone, from either checkout", () => {
        const { tip, base } = compared(editPrompt, readsPrompt, { flags: ["--deep"] });
        expect(tip).toMatchObject({ code: 0, tests: [INTEGRATION, WORKFLOW] });
        expect(base).toMatchObject({ code: 0, tests: tip.tests });
      });

      test("left out, none of them runs, nor a unit test that sees a changed text file only through a function", () => {
        const { tip, base } = compared(editPrompt, readsPrompt);
        expect(tip).toMatchObject({ code: 0, tests: [LINT, B_JOINS, B_READS].sort() });
        expect(base.tests).toEqual(tip.tests);
      });

      const EVERY = [LINT, A, "tests/unit/a/other.test.ts > a-other", "tests/unit/b/b.test.ts > b", "tests/unit/dashboard/d.test.ts > dashboard", "tests/unit/scripts/tool.test.ts > script"];
      test.each([
        ["a text file", editPrompt, [LINT, B_JOINS, B_READS]],
        ["a code file", editModule, [LINT, A]],
        ["a file every test depends on", editShared, [...EVERY, B_JOINS, B_READS, "tests/unit/b/speaks.test.ts > speaks"]],
      ])("after the run without it, runs no test twice, and the two hold all a deep review needs: %s changed", (_, change, standard) => {
        const without = compared(change, readsPrompt).tip.tests!;
        const deep = compared(change, readsPrompt, { flags: ["--deep"] }).tip.tests!;
        // Sorted lists, not sets: a test in both runs would stand twice.
        expect([...without, ...deep].sort()).toEqual([...standard, INTEGRATION, WORKFLOW].sort());
      });
    });

    describe("--deep, in a repo with integration tests of several modules", () => {
      const ALWAYS = ["integration", "workflow"];
      const EVERY_DEEP = ["a-deep", "b-deep", "cli", ...ALWAYS];
      function layers(): void {
        write("scripts/part.ts", "export const part = 1;\n");
        write("scripts/bundle.ts", `import { part } from "./part.ts";\nexport const bundle = part;\n`);
        write("scripts/seed.sql", "SELECT 1;\n");
        write("bunfig.toml", `[test]\npreload = ["./tests/lib/preload.ts"]\n`);
        write("tests/lib/preload.ts", "export {};\n");
        write("tests/integration/a/setup.ts", "export const setup = 1;\n");
        write("tests/integration/shared.ts", "export const shared = 1;\n");
        stub("tests/integration/a/a.test.ts", "a-deep");
        stub("tests/integration/b/b.test.ts", "b-deep", `import { helper } from "../../lib/helper.ts";\nimport { shared } from "../shared.ts";`, `helper; shared; String("scripts/seed.sql");`);
        stub("tests/integration/cli/c.test.ts", "cli", `import { bundle } from "../../../scripts/bundle.ts";`, "bundle;");
      }
      /** The names of the tests that ran at the tip, and the line on the folders left out. */
      function deep(change: () => void) {
        const { tip, base } = compared(change, layers, { flags: ["--deep"] });
        expect(base.tests).toEqual(tip.tests);
        return { code: tip.code, ran: tip.tests!.map((key) => key.split(" > ")[1]!).sort(), leftOut: /^test:changed: left out (.*): .* They run at the rc tag\.$/m.exec(tip.output)?.[1], output: tip.output };
      }
      const [A_FOLDER, B_FOLDER, CLI_FOLDER] = ["tests/integration/a", "tests/integration/b", "tests/integration/cli"];

      test.each<[string, () => void, string[], string]>([
        ["a module", () => write("src/a/a.ts", "export const a = 2;\n"), ["a-deep"], `${B_FOLDER}, ${CLI_FOLDER}`],
        ["a helper in a module's own folder", () => write("tests/integration/a/setup.ts", "export const setup = 2;\n"), ["a-deep"], `${B_FOLDER}, ${CLI_FOLDER}`],
        ["a module with no integration tests", () => write("src/dashboard/page.ts", "export const page = 2;\n"), [], `${A_FOLDER}, ${B_FOLDER}, ${CLI_FOLDER}`],
        ["no module", () => write("docs/page.md", "text\n"), [], `${A_FOLDER}, ${B_FOLDER}, ${CLI_FOLDER}`],
        ["a script no deep test uses", () => write("scripts/tool.ts", "export const tool = 2;\n"), [], `${A_FOLDER}, ${B_FOLDER}, ${CLI_FOLDER}`],
        ["a shared helper that another module's test uses", () => write("tests/lib/helper.ts", "export const helper = 2;\n"), [], `${A_FOLDER}, ${B_FOLDER}, ${CLI_FOLDER}`],
        ["a helper directly under tests/integration and module b", () => (write("tests/integration/shared.ts", "export const shared = 2;\n"), write("src/b/b.ts", "export const b = 2;\n")), ["b-deep"], `${A_FOLDER}, ${CLI_FOLDER}`],
      ])("runs the changed modules' folders and those that always run, and names the others: %s changed", (_, change, own, leftOut) => {
        expect(deep(change)).toMatchObject({ code: 0, ran: [...own, ...ALWAYS].sort(), leftOut });
      });

      test.each<[string, () => void, string]>([
        ["package.json", () => write("package.json", "{}\n\n"), "package.json changed"],
        ["a file directly under src", () => write("src/loose.ts", "export const loose = 1;\n"), "src/loose.ts changed"],
        ["a helper the preload loads", () => write("tests/lib/preload.ts", "export {};\n\n"), "tests/lib/preload.ts changed"],
      ])("runs all of them and says why: %s changed", (_, change, why) => {
        const run = deep(change);
        expect(run).toMatchObject({ code: 0, ran: [...EVERY_DEEP].sort(), leftOut: undefined });
        expect(run.output).toContain(`running all of tests/integration and tests/workflow: ${why}`);
      });

      test.each<[string, () => void]>([
        ["a script used only by CLI tests", () => write("scripts/part.ts", "export const part = 2;\n")],
        ["shared Planner guidance", () => write("prompts/roles/planner/ROLE.md", "changed guidance\n")],
      ])("adds CLI once to a deep review for %s", (_, change) => {
        const first = compared(change, layers).tip.tests!;
        const run = deep(change);
        expect(first.some((test) => test.startsWith(CLI_FOLDER))).toBe(false);
        expect(run).toMatchObject({ code: 0, ran: ["cli", ...ALWAYS], leftOut: `${A_FOLDER}, ${B_FOLDER}` });
      });

      test("a script named by a non-CLI deep test keeps its deep coverage", () => {
        const run = deep(() => write("scripts/seed.sql", "SELECT 2;\n"));
        expect(run).toMatchObject({ code: 0, ran: ["a-deep", "b-deep", ...ALWAYS], leftOut: CLI_FOLDER });
        expect(run.output).toContain("tests/integration/b/b.test.ts uses a changed file under scripts/");
      });
    });

    describe("in the engine, whose folders are modules of their own", () => {
      /** Part record, which part tools imports, which module cli imports; a part with no tests, and one test beside the parts. */
      function parts(): void {
        write("src/engine/index.ts", `export { call } from "./tools/call.ts";\n`);
        write("src/engine/record/store.ts", "export const store = 1;\n");
        write("src/engine/record/alone.ts", "export const alone = 1;\n");
        write("src/engine/tools/call.ts", `import { store } from "../record/store.ts";\nexport const call = store;\n`);
        write("src/engine/explain/text.ts", "export const text = 1;\n");
        write("src/cli/main.ts", `import { call } from "../engine/index.ts";\nexport const main = call;\n`);
        write("tests/unit/engine/explain/notes.md", "no test here\n");
        const engine = (test: string, name: string, file: string, value: string) => stub(`tests/unit/engine/${test}.test.ts`, name, `import { ${value} } from "${"../".repeat(test.split("/").length + 2)}src/engine/${file}.ts";`, `${value};`);
        engine("record/store", "record", "record/store", "store");
        engine("record/alone", "record-alone", "record/alone", "alone");
        engine("tools/call", "tools", "tools/call", "call");
        engine("tools/entry", "tools-entry", "index", "call");
        engine("beside", "beside", "record/alone", "alone");
        stub("tests/unit/engine/record/by-path.test.ts", "record-by-path");
        stub("tests/unit/engine/tools/by-path.test.ts", "tools-by-path");
        stub("tests/unit/engine/tools/helped.test.ts", "tools-helped", `import { text } from "../../../../src/engine/explain/text.ts";\nimport { helper } from "../../../lib/helper.ts";`, "text; helper;");
        stub("tests/unit/engine/record/helped.test.ts", "record-helped", `import { alone } from "../../../../src/engine/record/alone.ts";\nimport { helper } from "../../../lib/helper.ts";`, "alone; helper;");
        stub("tests/unit/cli/main.test.ts", "cli-unit", `import { main } from "../../../src/cli/main.ts";`, "main;");
        stub("tests/unit/cli/other.test.ts", "cli-other");
        stub("tests/unit/cli/helped.test.ts", "cli-helped", `import { helper } from "../../lib/helper.ts";`, "helper;");
      }
      const edit = (file: string) => write(file, `${readFileSync(path.join(repo, file), "utf8")}// changed\n`);
      const editStore = () => edit("src/engine/record/store.ts");
      const editCall = () => edit("src/engine/tools/call.ts");
      const DEEP = ["integration", "workflow"];
      const TOOLS = ["beside", "lint", "tools", "tools-by-path", "tools-entry"];
      const RECORD = ["beside", "lint", "record", "record-by-path"];

      function picked(change: () => void, ...flags: string[]) {
        const { tip } = compared(change, parts, { flags });
        return { ran: tip.tests!.map((key) => key.split(" > ")[1]!).sort(), output: tip.output };
      }

      test.each<[string, () => void, string[]]>([
        ["one file of a part: that part and the tests beside the parts", editCall, TOOLS],
        ["a part that another imports: that part, not the other", editStore, RECORD],
        ["a deleted file of a part: all of that part", () => rmSync(path.join(repo, "src/engine/record/alone.ts")), ["lint", "record", "record-by-path"]],
        ["a file directly under src/engine: the whole engine", () => edit("src/engine/index.ts"), ["lint", "record-by-path", "tools-by-path", "tools-entry"]],
        ["a part with no tests: the whole engine", () => edit("src/engine/explain/text.ts"), ["lint", "record-by-path", "tools-by-path", "tools-helped"]],
        ["a shared helper and a part: its users in that part", () => (editCall(), edit("tests/lib/helper.ts")), [...TOOLS, "tools-helped"].sort()],
        ["a part and a file directly under src/engine: each test once", () => (editCall(), edit("src/engine/index.ts")), ["beside", "lint", "record-by-path", "tools", "tools-by-path", "tools-entry"]],
      ])("the first pick runs, for %s", (_what, change, ran) => {
        // Each run sorts what bun printed, so a test that ran twice stands twice.
        const working = changed(() => {
          parts();
          git(repo, "add", "-A");
          git(repo, "commit", "-qm", "parts");
          change();
        }, "HEAD");
        expect(working.ran).toEqual(ran);
        const between = picked(change);
        expect(between.ran.filter((name) => !name.includes("did not load"))).toEqual(ran);
      });

      test("a part whose file was deleted runs once beside the whole engine", () => {
        const run = changed(() => {
          parts();
          write("src/engine/tools/old.ts", "export const old = 1;\n");
          git(repo, "add", "-A");
          git(repo, "commit", "-qm", "parts");
          rmSync(path.join(repo, "src/engine/tools/old.ts"));
          edit("src/engine/index.ts");
        }, "HEAD");
        expect(run.ran).toEqual(["beside", "lint", "record-by-path", "tools", "tools-by-path", "tools-entry", "tools-helped"]);
      });

      test("--deep adds the engine's other parts that the change reaches, none of the first pick and no other module's, and counts them", () => {
        const { ran, output } = picked(editStore, "--deep");
        expect(ran).toEqual([...DEEP, "tools", "tools-by-path", "tools-entry"].sort());
        expect(output).toContain("the other parts of src/engine that the change reaches add 3 unit test files.");
        expect(output).not.toContain("the other modules");
      });

      test("--deep adds the other parts' tests of a deleted file, and their users of a changed helper", () => {
        const { ran } = picked(() => (rmSync(path.join(repo, "src/engine/tools/call.ts")), edit("tests/lib/helper.ts")), "--deep");
        expect(ran).toEqual([...DEEP, "record", "record-alone", "record-by-path", "record-helped"].sort());
      });

      test("--after-merge runs affected unit tests across modules and counts what it adds", () => {
        const { ran, output } = picked(editStore, "--deep", "--after-merge");
        expect(ran).toEqual([...DEEP, "beside", "cli-unit", "record", "record-by-path", "tools", "tools-by-path", "tools-entry"].sort());
        expect(output).toContain("the other parts of src/engine that the change reaches add 3 unit test files.");
        expect(output).toContain("the wide pick adds 3 unit test files after the merge");
        expect(output).toContain("transitive imports add 1 more unit test files.");
      });

      test("--after-merge runs affected tests for both changes in a single push", () => {
        const twoMerges = () => {
          editCall();
          git(repo, "commit", "-qam", "tools");
          editStore();
        };
        const { ran, output } = picked(twoMerges, "--deep", "--after-merge");
        expect(ran).toEqual([...DEEP, "beside", "cli-unit", "record", "record-by-path", "tools", "tools-by-path", "tools-entry"].sort());
        expect(output).toContain("the wide pick adds 6 unit test files after the merge");
      });

      test.each([false, true])("after-merge covers tools omitted by a cumulative queue build (separate pushes: %s)", (separatePushes) => {
        const restoreToolsAndEditRecord = () => {
          git(repo, "restore", "--source=HEAD^", "--", "src/engine/tools/call.ts");
          editStore();
        };
        const addBothChanges = () => {
          editCall();
          git(repo, "commit", "-qam", "tools");
          restoreToolsAndEditRecord();
        };
        const tools = "tests/unit/engine/tools/call.test.ts > tools";
        const queue = compared(addBothChanges, parts).tip;
        expect(queue.code).toBe(0);
        expect(queue.tests!.map((key) => key.split(" > ")[1]!).sort()).toEqual(RECORD);
        expect(queue.tests).not.toContain(tools);

        const partsThenTools = () => {
          parts();
          git(repo, "add", "-A");
          git(repo, "commit", "-qm", "parts");
          editCall();
        };
        const options = { flags: ["--deep", "--after-merge"] };
        const { tip } = separatePushes
          ? compared(restoreToolsAndEditRecord, partsThenTools, options)
          : compared(addBothChanges, parts, options);
        expect(tip.code).toBe(0);
        expect(tip.tests).toContain(tools);
      });

      test("--after-merge adds the users of a changed helper in every module", () => {
        expect(picked(() => edit("tests/lib/helper.ts"), "--deep", "--after-merge").ran).toEqual([...DEEP, "cli-helped", "record-helped", "tools-helped"].sort());
      });

      test("--after-merge leaves out order tests reached by import unless the order-test rules select them", () => {
        const before = () => {
          parts();
          stub("tests/unit/syncer/pending-changes-orders.test.ts", "orders", `import { store } from "../../../src/engine/record/store.ts";`, "store;");
        };
        const options = { flags: ["--deep", "--after-merge"] };
        const orders = "tests/unit/syncer/pending-changes-orders.test.ts > orders";
        const importer = compared(editStore, before, options).tip;
        expect(importer.code).toBe(0);
        expect(importer.tests).not.toContain(orders);
        const syncerChanged = compared(() => write("src/syncer/store.ts", "export {};\n"), before, options).tip;
        expect(syncerChanged.code).toBe(0);
        expect(syncerChanged.tests).toContain(orders);
      });

      test("a later review round's --deep adds only what its narrow pick leaves to the other parts", () => {
        git(repo, "update-ref", "refs/remotes/origin/dev", "base");
        try {
          expect(picked(editStore).ran).toEqual(["lint", "record"]);
          expect(picked(editStore, "--deep").ran).toEqual(DEEP);
          expect(picked(editStore, "--deep", "--after-merge").ran).toEqual([...DEEP, "beside", "cli-unit", "record", "record-by-path", "tools", "tools-by-path", "tools-entry"].sort());
        } finally {
          git(repo, "update-ref", "-d", "refs/remotes/origin/dev");
        }
      });
    });

    test("a report takes both commits, and an unknown option or tip is an error", () => {
      const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: "utf8" });
      for (const [args, says] of [
        [["base", "--report", "out.xml"], "--report takes both commits"],
        [["base", "main", "--report"], "--report"],
        [["base", "--deep"], "--deep takes both commits, such as: bun run test:changed <base> <tip> --deep"],
        [["base", "main", "--after-merge"], "--after-merge goes with --deep"],
        [["base", "main", "--cli"], "--cli takes one base ref"],
        [["base", "main", "main"], "at most two commits"],
        [["base", "no-such-ref"], "the tip ref 'no-such-ref' does not resolve"],
        [["base", "--wrong"], "--wrong"],
      ] as const) {
        const { status, stderr, stdout } = run(...args);
        expect(status).toBe(1);
        expect(stderr).toContain(says);
        expect(stdout).not.toContain("RAN");
      }
    });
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
