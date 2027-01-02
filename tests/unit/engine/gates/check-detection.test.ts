// Check detection: the commands a repo's files and CI name and its languages' usual ones, one fixture per case.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { detectChecks, storableChecks, SUGGESTIONS_MAX } from "../../../../src/engine/index.ts";
import { git } from "../../../lib/git.ts";

setDefaultTimeout(30_000);

const ALL_TOOLS = ["bun", "cargo", "cargo-clippy", "cargo-fmt", "eslint", "go", "gofmt", "mypy", "npm", "npx", "pnpm", "pytest", "ruff", "uv", "yarn"];

let scratch: string;
let project: string;
let bin: string;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "tmb-checks-"));
  project = path.join(scratch, "repo");
  bin = path.join(scratch, "bin");
  mkdirSync(project);
  mkdirSync(bin);
  onMachine(...ALL_TOOLS);
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Puts only these tools on the PATH that detection looks in. */
function onMachine(...tools: string[]): void {
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin);
  for (const tool of tools) {
    writeFileSync(path.join(bin, tool), "#!/bin/sh\n");
    chmodSync(path.join(bin, tool), 0o755);
  }
}

function files(contents: Record<string, string>): void {
  for (const [name, text] of Object.entries(contents)) {
    mkdirSync(path.dirname(path.join(project, name)), { recursive: true });
    writeFileSync(path.join(project, name), text);
  }
}

/** Writes the files and has git track them. */
function tracked(contents: Record<string, string>): void {
  files(contents);
  git(project, "init", "-q");
  git(project, "add", "-A");
}

const packageJson = (scripts: Record<string, unknown>, more: object = {}) => JSON.stringify({ name: "fixture", scripts, ...more });
const detected = () => detectChecks(project, bin);
const commands = () => detected().suggestions.map(({ command }) => command);
/** The commands a file of the repo names, without the usual ones. */
const named = () => detected().suggestions.filter(({ proven }) => proven).map(({ command }) => command);

const RUST = ["cargo test", "cargo fmt --check", "cargo clippy"];
const GOFMT = 'files=$(gofmt -l .) && echo "$files" && test -z "$files"';
const WORKFLOW = ".github/workflows/ci.yml";
/** A workflow on pull requests whose one job has these steps, each a line of YAML flow. */
const workflow = (...steps: string[]) => `on: [push, pull_request]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n${steps.map((step) => `      - ${step}\n`).join("")}`;

describe("package.json's scripts", () => {
  test("an empty folder suggests nothing", () => {
    expect(detected()).toEqual({ suggestions: [], notes: [] });
  });

  test("lint, typecheck and test run in that order with the lockfile's tool, and other scripts are skipped", () => {
    const scripts = packageJson({ test: "x", build: "x", typecheck: "x", lint: "x" });
    for (const [lockfile, tool] of [["bun.lock", "bun"], ["bun.lockb", "bun"], ["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["package-lock.json", "npm"]] as const) {
      files({ "package.json": scripts, [lockfile]: "" });
      expect(commands()).toEqual([`${tool} run lint`, `${tool} run typecheck`, `${tool} run test`]);
      rmSync(path.join(project, lockfile));
    }
    expect(commands()).toEqual(["npm run lint", "npm run typecheck", "npm run test"]);
  });

  test("the scripts that check under a longer name are suggested too, each with the file that names it", () => {
    files({ "package.json": packageJson({ "test:lint": "x", "format:check": "prettier --check .", "fmt:check": "x", check: "x", "check:links": "x", "typecheck:web": "x", "lint:boundaries": "x", "type-check": "x" }) });
    expect(commands().sort()).toEqual(["check", "check:links", "fmt:check", "format:check", "lint:boundaries", "test:lint", "type-check", "typecheck:web"].map((name) => `npm run ${name}`));
    expect(detected().suggestions[0]).toEqual({ command: "npm run lint:boundaries", from: "package.json", proven: true });
  });

  test("a script that writes, watches, releases or needs more than the files is left out, by its name or by what it runs", () => {
    const unsafe = {
      "lint:fix": "x", "check:write": "x", format: "x", "check:watch": "x", "check:release": "x", "test:e2e": "x", "test:integration": "x", "lint:docker": "x", "check:deploy": "x", publish: "x", "test:unit": "x",
      lint: "eslint . --fix", "lint:css": "prettier -w .", "lint:rust": "cargo fmt", "check:types": "tsc --watch", "check:ui": "npx playwright test", "check:image": "docker run x", "check:all": "npm run lint:fix && tsc", typecheck: "tsc",
      pretypecheck: "npm run format && biome check --write .",
    };
    files({ "package.json": packageJson(unsafe) });
    expect(commands()).toEqual([]);
  });

  test("an empty or non-text script, npm's placeholder, and a package.json that does not parse suggest nothing", () => {
    for (const text of [packageJson({ test: "", lint: 3 }), packageJson({ test: 'echo "Error: no test specified" && exit 1' }), JSON.stringify({ name: "x" }), "{ not json", "[]"]) {
      files({ "package.json": text });
      expect(commands()).toEqual([]);
    }
  });
});

describe("the usual commands of a language", () => {
  test("come with the language and are not proven", () => {
    files({ "Cargo.toml": "" });
    expect(detected().suggestions).toEqual(RUST.map((command) => ({ command, from: "usual for Rust", proven: false })));
    files({ "go.mod": "module x\n" });
    expect(commands()).toEqual([...RUST, "go test ./...", GOFMT, "go vet ./..."]);
  });

  test("the gofmt command fails when gofmt lists a file, and when gofmt fails", () => {
    const run = () => Bun.spawnSync(["/bin/sh", "-c", GOFMT], { env: { PATH: bin } }).exitCode;
    expect(run()).toBe(0);
    writeFileSync(path.join(bin, "gofmt"), "#!/bin/sh\necho main.go\n");
    expect(run()).not.toBe(0);
    writeFileSync(path.join(bin, "gofmt"), "#!/bin/sh\nexit 2\n");
    expect(run()).not.toBe(0);
  });

  test("Python's ruff and mypy are suggested only when the project's config names them", () => {
    files({ "setup.cfg": "[metadata]\nname = x\n" });
    expect(commands()).toEqual(["pytest"]);
    files({ "pyproject.toml": "[tool.ruff]\nline-length = 100\n" });
    expect(commands()).toEqual(["pytest", "ruff check", "ruff format --check"]);
    files({ "pyproject.toml": "[tool.mypy]\nstrict = true\n" });
    expect(commands()).toEqual(["pytest", "mypy ."]);
    files({ "pyproject.toml": "", "setup.cfg": "[mypy]\nfiles = src\n" });
    expect(commands()).toEqual(["pytest", "mypy"]);
  });
});

describe("projects in subfolders", () => {
  test("a command runs in its project's folder, from the files git tracks up to three folders down", () => {
    tracked({
      ".gitignore": "ignored/\n", "rust/Cargo.toml": "", "a/b/c/go.mod": "", "a/b/c/d/go.mod": "", "ignored/Cargo.toml": "", "tests/fixtures/Cargo.toml": "", "examples/go.mod": "", "x/testdata/pyproject.toml": "", "my app/pyproject.toml": "",
      "web/package.json": packageJson({ lint: "x" }), "web/yarn.lock": "", "docs/package.json": packageJson({ check: "x" }), "bun.lock": "",
    });
    files({ "untracked/Cargo.toml": "" });
    expect(commands()).toEqual([
      "cd docs && bun run check", "cd web && yarn run lint", "cd 'my app' && pytest", ...RUST.map((command) => `cd rust && ${command}`),
      "cd a/b/c && go test ./...", `cd a/b/c && ${GOFMT}`, "cd a/b/c && go vet ./...",
    ]);
    expect(detected().suggestions[0]!.from).toBe("docs/package.json");
  });

  test("a Cargo workspace is suggested at its root only, but for a crate it excludes", () => {
    tracked({ "rust/Cargo.toml": '[workspace]\nmembers = ["crates/*"]\nexclude = ["fuzz"]\n', "rust/crates/a/Cargo.toml": "", "rust/fuzz/Cargo.toml": "", "tool/Cargo.toml": "" });
    expect(commands()).toEqual(["rust", "tool", "rust/fuzz"].flatMap((dir) => RUST.map((command) => `cd ${dir} && ${command}`)));
    files({ "rust/Cargo.toml": '[package]\nname = "x"\n[workspace]\n' });
    expect(commands()).toContain("cd rust && cargo test --workspace");
  });

  test("a JavaScript workspace is suggested at its root only, whichever file lists its members", () => {
    const member = packageJson({ test: "x" });
    tracked({ "package.json": packageJson({ test: "x" }, { workspaces: ["./packages/*", "!packages/own"] }), "packages/a/package.json": member, "packages/own/package.json": member });
    expect(commands()).toEqual(["npm run test", "cd packages/own && npm run test"]);
    files({ "package.json": packageJson({ test: "x" }, { workspaces: { packages: ["packages/**"] } }) });
    expect(commands()).toEqual(["npm run test"]);
    files({ "package.json": packageJson({ test: "x" }), "pnpm-workspace.yaml": "packages:\n  - packages/*\n", "pnpm-lock.yaml": "" });
    expect(commands()).toEqual(["pnpm run test"]);
  });

  test("the list is capped, and what is cut is said", () => {
    const names = Array.from({ length: SUGGESTIONS_MAX + 2 }, (_, at) => [`lint:${at}`, "x"]);
    files({ "package.json": packageJson(Object.fromEntries(names)) });
    const { suggestions, notes } = detected();
    expect(suggestions).toHaveLength(SUGGESTIONS_MAX);
    expect(notes).toEqual([expect.stringContaining("2 more commands were found and left out")]);
  });
});

describe("the repo's CI", () => {
  test("a workflow's checks on pull requests are suggested, each in its working directory", () => {
    tracked({
      "rust/Cargo.toml": "",
      "package.json": packageJson({ "lint:boundaries": "x", "test:lint": "x" }),
      [WORKFLOW]: `on:\n  pull_request:\ndefaults:\n  run:\n    working-directory: rust\njobs:\n  test:\n    steps:\n      - uses: actions/checkout@v4\n      - run: cargo fmt --all -- --check\n      - run: |\n          cargo clippy --all-targets -- -D warnings\n      - run: npm run lint:boundaries\n        working-directory: .\n      - run: npx eslint . && uv run pytest -q\n        working-directory: ./web/\n`,
    });
    expect(detected().suggestions.map(({ command, from }) => [command, from])).toEqual([
      ["npm run lint:boundaries", "package.json"],
      ["npm run test:lint", "package.json"],
      ["cd rust && cargo fmt --all -- --check", WORKFLOW],
      ["cd rust && cargo clippy --all-targets -- -D warnings", WORKFLOW],
      ["cd web && npx eslint .", WORKFLOW],
      ["cd web && uv run pytest -q", WORKFLOW],
      // CI names its own format and lint commands there, so the usual ones are not added.
      ["cd rust && cargo test", "usual for Rust"],
    ]);
  });

  test("a step that is no plain check is left out", () => {
    const steps = [
      "run: cargo test ${{ matrix.flags }}", 'run: pytest --token "$TOKEN"', "run: cargo test > out.txt", "run: cargo test | tee log", "run: npm publish", "run: docker run x", "run: cargo build", "run: cargo fmt", "run: eslint --fix .", "run: prettier .",
      "run: pytest tests/e2e", "run: cargo test --test integration", "run: npx playwright test", "run: npm run missing", "run: npm run build", "run: npm run test -w web", 'run: "cargo test\\ncargo clippy"',
      "{ run: cargo test, env: { TOKEN: '${{ secrets.TOKEN }}' } }", "{ run: cargo test, shell: pwsh }", "{ run: cargo test, working-directory: ../other }", "{ run: cargo test, if: github.event_name == 'push' }", "{ run: cargo test, if: false }", "run: cd $DIR && cargo test",
    ];
    files({ "package.json": packageJson({ build: "x" }), [WORKFLOW]: workflow(...steps) });
    expect(named()).toEqual([]);
    files({ [WORKFLOW]: workflow("{ run: cargo test, if: github.event_name != 'push' }", "{ run: go vet ./..., if: \"${{ success() && matrix.os == 'linux' }}\" }") });
    expect(named()).toEqual(["cargo test", "go vet ./..."]);
  });

  test("a workflow or a job that does not run on pull requests is left out", () => {
    const job = "jobs:\n  a:\n    steps:\n      - run: cargo test\n";
    for (const text of [`on: push\n${job}`, `on:\n  pull_request:\n    types: [closed]\n${job}`, `on: pull_request\n${job.replace("a:\n", "a:\n    if: startsWith(github.ref, 'refs/tags/')\n")}`, `on: pull_request\n${job.replace("a:\n", "a:\n    services: { db: { image: postgres } }\n")}`]) {
      files({ [WORKFLOW]: text });
      expect(named()).toEqual([]);
    }
    files({ [WORKFLOW]: `on: pull_request\n${job}` });
    expect(named()).toEqual(["cargo test"]);
  });

  test("GitLab's jobs on merge requests are read, with what they extend and the folder their script moves to", () => {
    files({
      ".gitlab-ci.yml": [
        "stages: [test]", ".rust:", "  before_script: [cd rust]", "lint:", "  extends: .rust", "  script:", "    - cargo clippy", "    - cargo fmt --check",
        "review:", "  rules:", "    - if: $CI_PIPELINE_SOURCE == 'merge_request_event'", "  script: pytest -q",
        "main-only:", "  rules:", "    - if: $CI_COMMIT_BRANCH == 'main'", "  script: go vet ./...", "by-hand:", "  when: manual", "  script: go test ./...", "tags:", "  only: [tags]", "  script: ruff check", "",
      ].join("\n"),
    });
    expect(detected().suggestions.map(({ command, from }) => [command, from])).toEqual([["cd rust && cargo clippy", ".gitlab-ci.yml"], ["cd rust && cargo fmt --check", ".gitlab-ci.yml"], ["pytest -q", ".gitlab-ci.yml"]]);
  });

  test("CI of another kind, a file that does not parse and a workflow called are named as not read", () => {
    files({ Jenkinsfile: "pipeline {}", ".circleci/config.yml": "version: 2", ".github/workflows/bad.yml": "on: [pull_request\n  x: : y", [WORKFLOW]: "on: pull_request\njobs:\n  call:\n    uses: ./.github/workflows/shared.yml\n" });
    const { suggestions, notes } = detected();
    expect(suggestions).toEqual([]);
    expect(notes).toHaveLength(4);
    for (const file of ["bad.yml", "shared.yml", "Jenkinsfile", ".circleci/config.yml"]) expect(notes.filter((note) => note.startsWith("CI not read: ") && note.includes(file))).toHaveLength(1);
  });

  test("a command found twice is suggested once, the repo's own naming first", () => {
    files({ "package.json": packageJson({ test: "x", lint: "x" }), "Cargo.toml": "", [WORKFLOW]: workflow("run: npm test", "run: npm run lint", "run: cargo test", "run: cargo test") });
    expect(detected().suggestions.map(({ command, from }) => [command, from])).toEqual([
      ["npm run lint", "package.json"], ["npm run test", "package.json"], ["cargo test", WORKFLOW], ["cargo fmt --check", "usual for Rust"], ["cargo clippy", "usual for Rust"],
    ]);
  });
});

describe("a tool that is not on the machine", () => {
  test("is named with how to install it, in a subfolder too", () => {
    onMachine("cargo", "cargo-fmt", "npm");
    tracked({ "rust/Cargo.toml": "", "go.mod": "", "bun.lock": "", "package.json": packageJson({ lint: "x" }) });
    const missing = Object.fromEntries(detected().suggestions.map(({ command, missing: lacks }) => [command, lacks]));
    expect(missing["bun run lint"]).toEqual({ tool: "bun", install: "install Bun from https://bun.sh" });
    expect(missing[GOFMT]!.tool).toBe("gofmt");
    expect(missing["cd rust && cargo test"]).toBeUndefined();
    expect(missing["cd rust && cargo clippy"]).toEqual({ tool: "cargo-clippy", install: "rustup component add clippy" });
  });

  test("only a check that the repo names and whose tool is there is stored unasked, and each other one is named with why", () => {
    onMachine("npm", "cargo", "cargo-fmt", "cargo-clippy");
    files({ "package.json": packageJson({ lint: "x" }), "Cargo.toml": "", [WORKFLOW]: workflow("run: pytest -q") });
    const { checks, leftOut } = storableChecks(detected());
    expect(checks).toEqual(["npm run lint"]);
    expect(leftOut).toEqual(["pytest -q (pytest is not on this machine: pip install pytest)", ...RUST.map((command) => `${command} (usual for Rust, not tried on the base branch)`)]);
  });
});
