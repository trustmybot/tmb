// Check detection: the commands a project's files suggest, one fixture per stack.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectChecks } from "../../../../src/engine/index.ts";
import { runCheck } from "../../../../src/engine/gates/checks.ts";

setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-checks-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function files(contents: Record<string, string>): void {
  for (const [name, text] of Object.entries(contents)) {
    const file = path.join(project, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

function packageJson(scripts: Record<string, unknown>): string {
  return JSON.stringify({ name: "fixture", scripts });
}

function inFolder(folder: string, command: string): string {
  return process.platform === "win32"
    ? `cd /d ".\\${folder.replaceAll("/", "\\")}" && ${command}`
    : `cd './${folder}' && ${command}`;
}

const ALL_SCRIPTS = { test: "x", build: "x", typecheck: "x", lint: "x" };

describe("detectChecks", () => {
  test("an empty folder suggests nothing", () => {
    expect(detectChecks(project)).toEqual([]);
  });

  test("a bun project runs lint, typecheck and test with bun, in that order, and skips other scripts", () => {
    files({ "package.json": packageJson(ALL_SCRIPTS), "bun.lock": "" });
    expect(detectChecks(project)).toEqual(["bun run lint", "bun run typecheck", "bun run test"]);
  });

  test("an older bun lockfile also means bun", () => {
    files({ "package.json": packageJson({ test: "x" }), "bun.lockb": "" });
    expect(detectChecks(project)).toEqual(["bun run test"]);
  });

  test("an npm project runs its scripts with npm, and only the ones it has", () => {
    files({ "package.json": packageJson({ test: "jest", build: "tsc" }), "package-lock.json": "{}" });
    expect(detectChecks(project)).toEqual(["npm run test"]);
  });

  test("pnpm and yarn lockfiles pick their tool, and no lockfile means npm", () => {
    files({ "package.json": packageJson({ lint: "eslint ." }), "pnpm-lock.yaml": "" });
    expect(detectChecks(project)).toEqual(["pnpm run lint"]);
    rmSync(path.join(project, "pnpm-lock.yaml"));
    files({ "yarn.lock": "" });
    expect(detectChecks(project)).toEqual(["yarn run lint"]);
    rmSync(path.join(project, "yarn.lock"));
    expect(detectChecks(project)).toEqual(["npm run lint"]);
  });

  test("an empty or non-text script, a package.json without scripts and one that does not parse suggest nothing", () => {
    files({ "package.json": packageJson({ test: "", lint: 3 }) });
    expect(detectChecks(project)).toEqual([]);
    files({ "package.json": JSON.stringify({ name: "x" }) });
    expect(detectChecks(project)).toEqual([]);
    files({ "package.json": "{ not json" });
    expect(detectChecks(project)).toEqual([]);
  });

  test("a Python project runs pytest, from pyproject.toml or setup.cfg", () => {
    files({ "pyproject.toml": "[project]\nname = 'x'\n" });
    expect(detectChecks(project)).toEqual(["pytest"]);
    rmSync(path.join(project, "pyproject.toml"));
    files({ "setup.cfg": "[metadata]\nname = x\n" });
    expect(detectChecks(project)).toEqual(["pytest"]);
  });

  test("a Rust project runs cargo test", () => {
    files({ "Cargo.toml": "[package]\nname = 'x'\n" });
    expect(detectChecks(project)).toEqual(["cargo test"]);
  });

  test("a Go project runs go test on every package", () => {
    files({ "go.mod": "module x\n" });
    expect(detectChecks(project)).toEqual(["go test ./..."]);
  });

  test("a project of several stacks gets package.json's checks first, then Python, Rust and Go", () => {
    files({ "go.mod": "", "Cargo.toml": "", "pyproject.toml": "", "package.json": packageJson({ test: "x" }) });
    expect(detectChecks(project)).toEqual(["npm run test", "pytest", "cargo test", "go test ./..."]);
  });

  test("root checks precede nested projects with commands relative to the project root", () => {
    files({
      "package.json": packageJson({ test: "x" }),
      "zeta/go.mod": "",
      "alpha/cli/Cargo.toml": "",
      "alpha/pyproject.toml": "",
    });
    expect(detectChecks(project)).toEqual([
      "npm run test",
      inFolder("alpha", "pytest"),
      inFolder("alpha/cli", "cargo test"),
      inFolder("zeta", "go test ./..."),
    ]);
  });

  test("discovery stops after eight levels below the root", () => {
    const withinLimit = "a/b/c/d/e/f/g/h";
    files({ [`${withinLimit}/Cargo.toml`]: "", [`${withinLimit}/i/go.mod`]: "" });
    expect(detectChecks(project)).toEqual([inFolder(withinLimit, "cargo test")]);
  });

  test("named scripts follow their base script in stable order and use the nearest lockfile", () => {
    files({
      "package.json": packageJson({
        "test:lint": "x", "lint:boundaries": "x", "lint:all": "x", lint: "x", "typecheck:app": "x",
        "lint:blank": " ", "test:array": ["x"],
      }),
      "pnpm-lock.yaml": "",
      "yarn.lock": "",
      "package-lock.json": "",
      "apps/one/package.json": packageJson({ "test:lint": "x" }),
      "apps/two/package.json": packageJson({ "lint:boundaries": "x" }),
      "apps/two/bun.lockb": "",
      "apps/two/pnpm-lock.yaml": "",
    });
    expect(detectChecks(project)).toEqual([
      "pnpm run lint",
      "pnpm run lint:all",
      "pnpm run lint:boundaries",
      "pnpm run typecheck:app",
      "pnpm run test:lint",
      inFolder("apps/one", "pnpm run test:lint"),
      inFolder("apps/two", "bun run lint:boundaries"),
    ]);
  });

  test("unsafe script names are skipped and a shell metacharacter in a path stays literal", async () => {
    const folder = process.platform === "win32" ? "a & b" : "a '& $" + "(printf redirected)";
    files({
      [`${folder}/package.json`]: packageJson({
        "test:lint": "pwd",
        "test:": "x",
        "test:bad; pwd": "x",
        "test:bad\n": "x",
        ["lint:$" + "(pwd)"]: "x",
      }),
      [`${folder}/bun.lock`]: "",
    });
    const commands = detectChecks(project);
    expect(commands).toHaveLength(1);
    const command = commands[0]!;
    expect(command).toEndWith(" && bun run test:lint");
    const result = await runCheck(command.replace("bun run test:lint", process.platform === "win32" ? "cd" : "pwd"), project);
    expect(result.status).toBe("passed");
    expect(result.outputTail.trim()).toBe(realpathSync(path.join(project, folder)));
  });

  test("repository metadata, dependencies, generated folders and other repositories are skipped", () => {
    const ignored = [".git", ".tmb/worktrees", ".github", "node_modules/dep", "vendor/lib", "dist", "build", "target", "coverage", "venv"];
    files({
      ...Object.fromEntries(ignored.map((dir) => [`${dir}/Cargo.toml`, ""])),
      "embedded/.git/config": "",
      "embedded/Cargo.toml": "",
      "submodule/.git": "gitdir: ../.git/modules/submodule",
      "submodule/Cargo.toml": "",
      "source/Cargo.toml": "",
    });
    expect(detectChecks(project)).toEqual([inFolder("source", "cargo test")]);
  });

  test("directory links and symlinked manifests or lockfiles are skipped", () => {
    files({
      ".hidden/Cargo.toml": "",
      ".hidden/bun.lock": "",
      ".hidden/package.json": packageJson({ test: "x" }),
      "source/package.json": packageJson({ lint: "x" }),
    });
    symlinkSync(path.join(project, ".hidden"), path.join(project, "linked"), process.platform === "win32" ? "junction" : "dir");
    symlinkSync(path.join(project, ".hidden/Cargo.toml"), path.join(project, "source/Cargo.toml"), "file");
    symlinkSync(path.join(project, ".hidden/bun.lock"), path.join(project, "source/bun.lock"), "file");
    symlinkSync(path.join(project, ".hidden/package.json"), path.join(project, "package.json"), "file");
    expect(detectChecks(project)).toEqual([inFolder("source", "npm run lint")]);
  });
});
