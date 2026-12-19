// trustmybot/tmb#447: `bun run build:local` makes tmb-local at X.Y.Z-local.<sha>[.dirty], and
// `bun run install:local` puts it where the installers put programs, replacing an earlier one.
// No installer or release workflow ever makes it. The install here goes into a temp folder.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pkg from "../../../package.json" with { type: "json" };
import { codeGraphExternals, LOCAL_OUTFILE, localVersion } from "../../../scripts/build.ts";
import { defaultBinDir, installBuilt } from "../../../scripts/install-local.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WINDOWS = process.platform === "win32";
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-local-build-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

describe("the local build's version", () => {
  const repo = path.join(scratch, "repo");

  test("is X.Y.Z-local.<short sha> on a clean tree", () => {
    mkdirSync(repo);
    git(repo, "init", "-q");
    writeFileSync(path.join(repo, "a.txt"), "a\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "first");
    expect(localVersion("1.2.3", repo)).toBe(`1.2.3-local.${git(repo, "rev-parse", "--short", "HEAD")}`);
  });

  test("ends in .dirty when the tree has uncommitted changes, an untracked file among them", () => {
    writeFileSync(path.join(repo, "new.txt"), "new\n");
    expect(localVersion("1.2.3", repo)).toBe(`1.2.3-local.${git(repo, "rev-parse", "--short", "HEAD")}.dirty`);
  });

  test("a folder that is no git checkout is refused, naming what failed", () => {
    const plain = path.join(scratch, "plain");
    mkdirSync(plain);
    expect(() => localVersion("1.2.3", plain)).toThrow(/needs a git checkout/);
  });

  test("the build writes tmb-local, not tmb", () => {
    expect(path.basename(LOCAL_OUTFILE)).toBe(WINDOWS ? "tmb-local.exe" : "tmb-local");
  });
});

describe("a release target's compile", () => {
  const ALL = ["darwin-arm64", "darwin-x64", "linux-x64-gnu", "linux-arm64-gnu", "win32-x64-msvc", "linux-x64-musl"].map((t) => `@trustmybot/code-graph-${t}`);
  const OWN: Record<string, string> = {
    "darwin-arm64": "darwin-arm64",
    "darwin-x64": "darwin-x64",
    "linux-x64": "linux-x64-gnu",
    "linux-arm64": "linux-arm64-gnu",
    "windows-x64": "win32-x64-msvc",
  };

  for (const [target, own] of Object.entries(OWN)) {
    test(`${target} marks every code-graph platform package external but ${own}`, () => {
      expect(codeGraphExternals(target).sort()).toEqual(ALL.filter((name) => name !== `@trustmybot/code-graph-${own}`).sort());
    });
  }

  test("linux-x64-musl is always external", () => {
    for (const target of Object.keys(OWN)) expect(codeGraphExternals(target)).toContain("@trustmybot/code-graph-linux-x64-musl");
  });

  test("an unknown target is refused", () => {
    expect(() => codeGraphExternals("plan9-x64")).toThrow(/unknown target: plan9-x64/);
  });
});

describe("install:local", () => {
  test("installs into ~/.local/bin by default, the installers' folder", () => {
    expect(defaultBinDir({ HOME: "/home/me" })).toBe(path.join("/home/me", ".local", "bin"));
    expect(defaultBinDir({ USERPROFILE: "C:\\Users\\me" })).toBe(path.join("C:\\Users\\me", ".local", "bin"));
    expect(readFileSync(path.join(REPO_ROOT, "scripts", "install.sh"), "utf8")).toContain('bin_dir="${HOME}/.local/bin"');
    expect(readFileSync(path.join(REPO_ROOT, "scripts", "install.ps1"), "utf8")).toContain("$binDir = Join-Path $env:USERPROFILE '.local\\bin'");
  });

  test("replaces an earlier file and leaves no temp file behind", () => {
    const bin = path.join(scratch, "replace-bin");
    const built = path.join(scratch, "tmb-local");
    writeFileSync(built, "new build");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "tmb-local"), "old build");
    expect(installBuilt(built, bin)).toBe(path.join(bin, "tmb-local"));
    expect(readFileSync(path.join(bin, "tmb-local"), "utf8")).toBe("new build");
    expect(readdirSync(bin).filter((name) => name.includes(".new"))).toEqual([]);
  });

  // The real build and install outlasts the 30s default; its spawn is capped at 170s.
  test("builds tmb-local and installs it over an earlier one; it reports its local version and its own program", () => {
    const bin = path.join(scratch, "bin");
    const file = path.join(bin, WINDOWS ? "tmb-local.exe" : "tmb-local");
    mkdirSync(bin);
    writeFileSync(file, "an earlier tmb-local");
    const expected = localVersion(pkg.version, REPO_ROOT);
    const install = spawnSync("bun", ["run", "install:local", "--bin-dir", bin], { cwd: REPO_ROOT, encoding: "utf8", timeout: 170_000 });
    expect(install.status, `${install.stdout}${install.stderr}`).toBe(0);
    expect(readdirSync(bin)).toEqual([path.basename(file)]);
    const state = path.join(scratch, "state");
    const run = spawnSync(file, ["--version"], { encoding: "utf8", timeout: 30_000, env: { ...process.env, TMB_STATE_DIR: state, TMB_NO_UPDATE: "1", TMB_NO_FEEDBACK: "1" } });
    expect(run.stdout).toMatch(new RegExp(`^tmb-local ${expected.replace(/\./g, "\\.")} \\(`));
    expect(expected).toMatch(new RegExp(`^${pkg.version.replace(/\./g, "\\.")}-local\\.[0-9a-f]+(\\.dirty)?$`));
    expect(existsSync(path.join(REPO_ROOT, LOCAL_OUTFILE))).toBe(true);
  }, 180_000);

  test("downloads and publishes nothing", () => {
    for (const script of ["install-local.ts", "build.ts"]) {
      const source = readFileSync(path.join(REPO_ROOT, "scripts", script), "utf8");
      expect(source).not.toMatch(/\bfetch\(|\bcurl\b|\bwget\b|https?:\/\/|\bgh\s+release\b|\bnpm\s+publish\b|\bgit\s+push\b|"push"/);
    }
  });
});

describe("no installer or release workflow makes tmb-local", () => {
  const RELEASE_FILES = ["scripts/install.sh", "scripts/install.ps1", ".github/workflows/release.yml", ".github/workflows/dev-release.yml"];

  for (const file of RELEASE_FILES) {
    test(`${file} never builds, names or ships tmb-local`, () => {
      const text = readFileSync(path.join(REPO_ROOT, file), "utf8");
      expect(text).not.toContain("tmb-local");
      expect(text).not.toMatch(/build\.ts\s+--local|build:local|install:local|install-local/);
    });
  }

  test("the release workflows build the release targets, never this machine's local build", () => {
    for (const file of RELEASE_FILES.filter((name) => name.endsWith(".yml"))) {
      const text = readFileSync(path.join(REPO_ROOT, file), "utf8");
      expect(text).toMatch(/bun (?:run build|scripts\/build\.ts)\b(?! *--local)/);
    }
  });
});
