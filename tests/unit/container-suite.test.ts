// tests/container/suite.ts, the whole `bun test` suite in one Linux container: the argument list
// it hands the engine, and the refusal when no engine answers. No container starts here. The test
// sits at the layer's root: the runner is a test tool, of no component (tests/README.md).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";
import { CANNOT_RUN, containerScript, engineProblem, IMAGE, reportPath, reportRefusal, suiteRunArgs } from "../container/suite.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-container-suite-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs the runner with PATH holding only bun and, when given, a fake engine. */
function runWithPath(name: string, fakeEngine: string | null, report: string) {
  const bin = path.join(scratch, name);
  mkdirSync(bin);
  symlinkSync(process.execPath, path.join(bin, "bun"));
  const git = Bun.which("git");
  if (git !== null) symlinkSync(git, path.join(bin, "git"));
  if (fakeEngine !== null) {
    writeFileSync(path.join(bin, "docker"), fakeEngine);
    chmodSync(path.join(bin, "docker"), 0o755);
  }
  // HOME is the scratch folder, where the runner keeps its image context.
  const env: Record<string, string | undefined> = { ...process.env, PATH: bin, HOME: scratch, TMB_CONTAINER_ENGINE: undefined };
  return spawnSync(process.execPath, [path.join(REPO_ROOT, "tests/container/suite.ts"), "--report", report], { cwd: REPO_ROOT, env, encoding: "utf8" });
}

describe("container suite", () => {
  test("the engine gets the checkout read-only, the caller's uid and gid, HOME=/tmp, a private cache and the report's folder", () => {
    const args = suiteRunArgs({ engine: "docker", root: "/home/me/tmb", out: "/home/me/.cache/tmb-container/run-1", uid: 501, gid: 20 });
    expect(args.slice(0, 2)).toEqual(["run", "--rm"]);
    expect(args[args.indexOf("--user") + 1]).toBe("501:20");
    const envs = args.flatMap((arg, i) => (args[i - 1] === "--env" ? [arg] : []));
    expect(envs).toEqual(["HOME=/tmp", "XDG_CACHE_HOME=/out/cache", "GIT_CONFIG_COUNT=1", "GIT_CONFIG_KEY_0=safe.directory", "GIT_CONFIG_VALUE_0=/work"]);
    const volumes = args.flatMap((arg, i) => (args[i - 1] === "--volume" ? [arg] : []));
    expect(volumes).toEqual(["/home/me/tmb:/src:ro", "/home/me/.cache/tmb-container/run-1:/out"]);
    expect(args).toContain(IMAGE);
    expect(args).not.toContain("--userns=keep-id");
    expect(args.at(-1)).toBe(containerScript());
  });

  test("podman keeps the caller's ids in its user namespace", () => {
    const args = suiteRunArgs({ engine: "/usr/bin/podman", root: "/r", out: "/o", uid: 1000, gid: 1000 });
    expect(args).toContain("--userns=keep-id");
  });

  test("the container copies the checkout without node_modules and .git, installs frozen, and writes the JUnit report to /out", () => {
    const script = containerScript();
    expect(script).toContain("--exclude=node_modules --exclude=.git");
    expect(script).toContain("bun install --frozen-lockfile");
    expect(script).toContain("bun test --reporter=junit --reporter-outfile=/out/report.xml");
    expect(script.indexOf("bun install")).toBeLessThan(script.indexOf("bun test"));
  });

  test("an empty /src exits 2, not bun test's 1, and names the cause", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "empty-src-"));
    const guard = containerScript().split("\n").find((line) => line.includes("/src/package.json"))!;
    const run = spawnSync("sh", ["-c", guard.replaceAll("/src/package.json", `${empty}/package.json`)], { encoding: "utf8" });
    rmSync(empty, { recursive: true, force: true });
    expect(run.status).toBe(CANNOT_RUN);
    expect(run.stderr).toContain("no package.json");
  });

  test("the report must sit inside the checkout", () => {
    expect(reportPath("/r", ".tmb-pr-tests.xml")).toEqual({ path: "/r/.tmb-pr-tests.xml" });
    expect(reportPath("/r", "out/r.xml")).toEqual({ path: "/r/out/r.xml" });
    expect("error" in reportPath("/r", "../r.xml")).toBe(true);
    expect("error" in reportPath("/r", "/tmp/r.xml")).toBe(true);
  });

  test("a missing or silent engine is refused with a message naming colima start; an answering one is not", () => {
    for (const message of [engineProblem(undefined, false), engineProblem("docker", false)]) {
      expect(message).toContain("Docker or Podman");
      expect(message).toContain("colima start");
    }
    expect(engineProblem("docker", false)).toContain("docker does not answer");
    expect(engineProblem("docker", true)).toBeNull();
    expect(CANNOT_RUN).toBe(2);
  });

  test("with an engine that does not answer, the runner exits 2, writes no report and runs no test", () => {
    const report = `.tmb-container-suite-test-${process.pid}-a.xml`;
    const result = runWithPath("silent", "#!/bin/sh\nexit 1\n", report);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("colima start");
    expect(result.stdout).not.toContain("bun test");
    expect(existsSync(path.join(REPO_ROOT, report))).toBe(false);
  });

  test("with no engine on the PATH, the runner exits 2 and writes no report", () => {
    const report = `.tmb-container-suite-test-${process.pid}-b.xml`;
    const result = runWithPath("none", null, report);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("neither is on the PATH");
    expect(existsSync(path.join(REPO_ROOT, report))).toBe(false);
  });

  test("a report that git tracks is refused, naming it, and the file is left as it was", () => {
    const before = readFileSync(path.join(REPO_ROOT, "package.json"), "utf8");
    const result = runWithPath("tracked", "#!/bin/sh\nexit 0\n", "package.json");
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("package.json is tracked by git");
    expect(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")).toBe(before);
  });

  test("a report that a link takes outside the checkout is refused", () => {
    const link = `.tmb-container-suite-test-${process.pid}-link`;
    const outside = path.join(scratch, "outside");
    mkdirSync(outside);
    symlinkSync(outside, path.join(REPO_ROOT, link));
    try {
      expect(reportRefusal(REPO_ROOT, path.join(REPO_ROOT, link, "r.xml"))).toContain("outside the checkout");
      const result = runWithPath("linked", "#!/bin/sh\nexit 0\n", `${link}/r.xml`);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain("outside the checkout");
      expect(existsSync(path.join(outside, "r.xml"))).toBe(false);
    } finally {
      rmSync(path.join(REPO_ROOT, link), { force: true });
    }
  });

  test("an untracked report inside the checkout, new or not, is allowed", () => {
    expect(reportRefusal(REPO_ROOT, path.join(REPO_ROOT, ".tmb-pr-tests.xml"))).toBeNull();
    expect(reportRefusal(REPO_ROOT, path.join(REPO_ROOT, "not", "yet", "there.xml"))).toBeNull();
    expect(reportRefusal(REPO_ROOT, path.join(REPO_ROOT, "package.json"))).toContain("tracked by git");
  });

  test("outside a git checkout, whether a report is tracked is unknown, so it is refused", () => {
    expect(reportRefusal(scratch, path.join(scratch, "r.xml"))).toContain("cannot tell whether git tracks it");
  });

  test("an old report is removed before the run, so a run that writes none leaves none", () => {
    const report = `.tmb-container-suite-test-${process.pid}-c.xml`;
    writeFileSync(path.join(REPO_ROOT, report), "<testsuites/>");
    try {
      const result = runWithPath("stale", "#!/bin/sh\nexit 1\n", report);
      expect(result.status).toBe(2);
      expect(existsSync(path.join(REPO_ROOT, report))).toBe(false);
    } finally {
      rmSync(path.join(REPO_ROOT, report), { force: true });
    }
  });

  test("a failed image build exits 2, not the build's own code, and starts no container", () => {
    const report = `.tmb-container-suite-test-${process.pid}-d.xml`;
    const engine = '#!/bin/sh\ncase "$1" in\n  info) exit 0 ;;\n  build) exit 7 ;;\n  *) echo "ran $1"; exit 0 ;;\nesac\n';
    const result = runWithPath("build-fails", engine, report);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("image build failed");
    expect(result.stdout).not.toContain("ran run");
    expect(existsSync(path.join(REPO_ROOT, report))).toBe(false);
  });
});
