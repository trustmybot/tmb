// tests/container/suite.ts, the whole `bun test` suite in one Linux container: the argument list
// it hands the engine, and the refusal when no engine answers. No container starts here. The test
// sits at the layer's root: the runner is a test tool, of no component (tests/README.md).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";
import { CANNOT_RUN, containerScript, engineProblem, IMAGE, reportPath, suiteRunArgs } from "../container/suite.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-container-suite-")));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Runs the runner with PATH holding only bun and, when given, a fake engine. */
function runWithPath(name: string, fakeEngine: string | null, report: string) {
  const bin = path.join(scratch, name);
  mkdirSync(bin);
  symlinkSync(process.execPath, path.join(bin, "bun"));
  if (fakeEngine !== null) {
    writeFileSync(path.join(bin, "docker"), fakeEngine);
    chmodSync(path.join(bin, "docker"), 0o755);
  }
  const env: Record<string, string | undefined> = { ...process.env, PATH: bin, TMB_CONTAINER_ENGINE: undefined };
  return spawnSync(process.execPath, [path.join(REPO_ROOT, "tests/container/suite.ts"), "--report", report], { cwd: REPO_ROOT, env, encoding: "utf8" });
}

describe("container suite", () => {
  test("the engine gets the checkout read-only, the caller's uid and gid, HOME=/tmp and the report's folder", () => {
    const args = suiteRunArgs({ engine: "docker", root: "/home/me/tmb", out: "/home/me/.cache/tmb-container/run-1", uid: 501, gid: 20 });
    expect(args.slice(0, 2)).toEqual(["run", "--rm"]);
    expect(args[args.indexOf("--user") + 1]).toBe("501:20");
    expect(args[args.indexOf("--env") + 1]).toBe("HOME=/tmp");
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
});
