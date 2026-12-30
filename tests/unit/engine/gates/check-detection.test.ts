// Check detection: the commands a project's files suggest, one fixture per stack.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectChecks, discoverChecks } from "../../../../src/engine/index.ts";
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

const discovery = () => discoverChecks(project, () => true);
const candidates = () => discovery().check_candidates.map(({ command }) => command);

const ALL_SCRIPTS = { test: "x", build: "x", typecheck: "x", lint: "x" };

describe("detectChecks", () => {
  test("only root test and typecheck scripts become defaults", () => {
    files({
      "bun.lock": "",
      "package.json": packageJson({ test: "x", typecheck: "x", lint: "x", "test:prompts": "x", "test:agent": "x", "test:container": "x" }),
      "apps/web/package.json": packageJson({ test: "x" }),
    });
    expect(detectChecks(project)).toEqual(["bun run typecheck", "bun run test"]);
  });

  test("an empty folder suggests nothing", () => {
    expect(detectChecks(project)).toEqual([]);
  });

  test("a bun project defaults to typecheck and test, with lint available for approval", () => {
    files({ "package.json": packageJson(ALL_SCRIPTS), "bun.lock": "" });
    expect(discovery().checks).toEqual(["bun run typecheck", "bun run test"]);
    expect(candidates()).toEqual(["bun run lint"]);
  });

  test("an older bun lockfile also means bun", () => {
    files({ "package.json": packageJson({ test: "x" }), "bun.lockb": "" });
    expect(detectChecks(project)).toEqual(["bun run test"]);
  });

  test("an npm project runs its scripts with npm, and only the ones it has", () => {
    files({ "package.json": packageJson({ test: "jest", build: "tsc" }), "package-lock.json": "{}" });
    expect(discovery().checks).toEqual(["npm run test"]);
  });

  test("pnpm and yarn lockfiles pick their tool, and no lockfile means npm", () => {
    files({ "package.json": packageJson({ lint: "eslint ." }), "pnpm-lock.yaml": "" });
    expect(candidates()).toEqual(["pnpm run lint"]);
    rmSync(path.join(project, "pnpm-lock.yaml"));
    files({ "yarn.lock": "" });
    expect(candidates()).toEqual(["yarn run lint"]);
    rmSync(path.join(project, "yarn.lock"));
    expect(candidates()).toEqual(["npm run lint"]);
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
    expect(discovery().checks).toEqual(["pytest"]);
    rmSync(path.join(project, "pyproject.toml"));
    files({ "setup.cfg": "[metadata]\nname = x\n" });
    expect(discovery().checks).toEqual(["pytest"]);
  });

  test("a Rust project runs cargo test", () => {
    files({ "Cargo.toml": "[package]\nname = 'x'\n" });
    expect(discovery().checks).toEqual(["cargo test"]);
  });

  test("a Go project runs go test on every package", () => {
    files({ "go.mod": "module x\n" });
    expect(discovery().checks).toEqual(["go test ./..."]);
  });

  test("a project of several stacks gets package.json's checks first, then Python, Rust and Go", () => {
    files({ "go.mod": "", "Cargo.toml": "", "pyproject.toml": "", "package.json": packageJson({ test: "x" }) });
    expect(discovery().checks).toEqual(["npm run test", "pytest", "cargo test", "go test ./..."]);
  });

  test("root checks precede nested projects with commands relative to the project root", () => {
    files({
      "package.json": packageJson({ test: "x" }),
      "zeta/go.mod": "",
      "alpha/cli/Cargo.toml": "",
      "alpha/pyproject.toml": "",
    });
    expect(discovery().checks).toEqual(["npm run test"]);
    expect(candidates()).toEqual([
      inFolder("alpha", "pytest"),
      inFolder("alpha", "ruff check ."),
      inFolder("alpha", "ruff format --check ."),
      inFolder("alpha/cli", "cargo test"),
      inFolder("alpha/cli", "cargo fmt --check"),
      inFolder("alpha/cli", "cargo clippy"),
      inFolder("zeta", "go test ./..."),
      inFolder("zeta", "go vet ./..."),
    ]);
  });

  test("discovery stops after eight levels below the root", () => {
    const withinLimit = "a/b/c/d/e/f/g/h";
    files({ [`${withinLimit}/Cargo.toml`]: "", [`${withinLimit}/i/go.mod`]: "" });
    expect(candidates()).toEqual([inFolder(withinLimit, "cargo test"), inFolder(withinLimit, "cargo fmt --check"), inFolder(withinLimit, "cargo clippy")]);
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
    expect(discovery().checks).toEqual([]);
    expect(candidates()).toEqual([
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
    const commands = candidates();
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
    expect(candidates()).toEqual([inFolder("source", "cargo test"), inFolder("source", "cargo fmt --check"), inFolder("source", "cargo clippy")]);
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
    expect(candidates()).toEqual([inFolder("source", "npm run lint")]);
  });
});

describe("PR workflow checks", () => {
  test("uses safe workflow, job and step directories and skips non-PR workflows", () => {
    files({
      "app/ui/readme.txt": "",
      "app/api/readme.txt": "",
      ".github/workflows/pr.yml": `on:
  pull_request:
jobs:
  lint:
    defaults:
      run:
        working-directory: ./app/ui/
    steps:
      - run: prettier --check .
      - run: ruff check .
        working-directory: app/api
      - run: go vet ./...
        working-directory: ./
  other:
    steps:
      - run: cargo fmt --check
defaults:
  run:
    working-directory: app
`,
      ".github/workflows/push.yaml": "on: [push, schedule]\njobs: {lint: {steps: [{run: cargo check}]}}",
      ".github/workflows/call.yml": "on: workflow_call\njobs: {lint: {steps: [{run: cargo test}]}}",
    });
    expect(discovery()).toEqual({
      checks: [],
      check_candidates: [
        { command: inFolder("app/ui", "prettier --check ."), source: ".github/workflows/pr.yml", missing_tools: [] },
        { command: inFolder("app/api", "ruff check ."), source: ".github/workflows/pr.yml", missing_tools: [] },
        { command: "go vet ./...", source: ".github/workflows/pr.yml", missing_tools: [] },
        { command: inFolder("app", "cargo fmt --check"), source: ".github/workflows/pr.yml", missing_tools: [] },
      ],
    });
  });

  test("rejects shell syntax, unrecognized commands, dynamic and unsafe paths, symlinks and container jobs", () => {
    const dynamic = "$" + "{{ matrix.folder }}";
    files({
      "app/package.json": packageJson({ lint: "touch executed", deploy: "false", "test:deploy": "false" }),
      "embedded/.git": "gitdir: nowhere",
      "embedded/readme.txt": "",
      ".hidden/pr.yml": "on: pull_request\njobs: {test: {steps: [{run: cargo test}]}}",
      ".github/workflows/pr.yaml": `on: [push, pull_request]
jobs:
  unsafe:
    steps:
      - run: bun run lint
        working-directory: app
      - run: npm install
      - run: npm run deploy
        working-directory: app
      - run: bun run test:deploy
        working-directory: app
      - run: npm run lint && touch executed
        working-directory: app
      - run: |
          pytest
          touch executed
      - run: go test ./... > result
      - run: bun run ${dynamic}
        working-directory: app
      - run: go test ./...
        working-directory: ${dynamic}
      - run: go test ./...
        working-directory: app/../app
      - run: go test ./...
        working-directory: /app
      - run: go test ./...
        working-directory: linked
      - run: go test ./...
        working-directory: embedded
      - run: go test ./...
        working-directory: "app; touch executed"
  container:
    container: example/image
    steps:
      - run: cargo test
`,
      ".github/workflows/malformed.yml": "on: [pull_request",
    });
    symlinkSync(path.join(project, "app"), path.join(project, "linked"), process.platform === "win32" ? "junction" : "dir");
    symlinkSync(path.join(project, ".hidden/pr.yml"), path.join(project, ".github/workflows/linked.yml"), "file");
    expect(discovery().checks).toEqual([]);
    expect(candidates()).toEqual([inFolder("app", "npm run lint"), inFolder("app", "npm run test:deploy"), inFolder("app", "bun run lint")]);
    expect(() => realpathSync(path.join(project, "app/executed"))).toThrow();
  });

  test("does not follow a linked workflow directory", () => {
    files({ ".hidden/pr.yml": "on: pull_request\njobs: {test: {steps: [{run: cargo test}]}}" });
    mkdirSync(path.join(project, ".github"));
    symlinkSync(path.join(project, ".hidden"), path.join(project, ".github/workflows"), process.platform === "win32" ? "junction" : "dir");
    expect(discovery()).toEqual({ checks: [], check_candidates: [] });
  });
});

test("missing executables leave checks as candidates and include tool-specific installation help", () => {
  files({ "Cargo.toml": "", "package.json": packageJson({ test: "x" }), "pnpm-lock.yaml": "", "pyproject.toml": "" });
  const result = discoverChecks(project, (tool) => tool === "cargo" || tool === "cargo-clippy");
  expect(result.checks).toEqual(["cargo test"]);
  expect(result.check_candidates).toContainEqual({
    command: "pnpm run test", source: "package.json",
    missing_tools: [{ tool: "pnpm", help: "Install this project's version of pnpm and add it to PATH." }],
  });
  expect(result.check_candidates).toContainEqual({
    command: "cargo fmt --check", source: "Cargo.toml",
    missing_tools: [{ tool: "cargo-fmt", help: "Install the rustfmt component with rustup component add rustfmt." }],
  });
  expect(result.check_candidates).toContainEqual({
    command: "ruff format --check .", source: "pyproject.toml",
    missing_tools: [{ tool: "ruff", help: "Install Ruff in the project's Python environment and activate it." }],
  });
});
