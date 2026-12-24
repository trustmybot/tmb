// trustmybot/tmb#160: `tmb doctor` on a healthy machine and project, and its checks of the machine. Each check here is broken once and found.
import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { exitCode, formatFindings, runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { answering, binDir, env, io, notOk, of, project, record, root, setUpEachTest, stateDir, VERSION } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

describe("a healthy machine and project", () => {
  test("every check is fine and doctor exits 0", async () => {
    const findings = runChecks(env());
    expect(notOk(findings)).toEqual([]);
    expect(exitCode(findings)).toBe(0);
    const text = formatFindings(findings);
    expect(text).toContain("This machine");
    expect(text).toContain("This project");
    expect(text).toContain("Everything is fine.");
    const { out, io: streams } = io(null);
    expect(await runDoctorCommand([], env(), streams)).toBe(0);
    expect(out.join("\n")).toContain("✓ record: readable");
  });

  test("--json prints the same findings as data", async () => {
    const { out, io: streams } = io(null);
    expect(await runDoctorCommand(["--json"], env(), streams)).toBe(0);
    const data = JSON.parse(out.join("\n")) as { check: string; status: string }[];
    expect(data.map((finding) => finding.check)).toContain("old builds");
    expect(data.filter((finding) => finding.status !== "ok")).toEqual([]);
  });

  test("doctor writes nothing to the record or the graph", () => {
    // The fixture keeps the record open, so a write stays in the write-ahead log beside the file. An empty log
    // is no log: Linux's SQLite deletes it when the writer closes, and a read-only open leaves an empty one.
    const contents = (file: string) => (existsSync(file) ? readFileSync(file) : Buffer.alloc(0));
    const held = () => [record.path, record.graphFile()].flatMap((file) => [Bun.hash(contents(file)), Bun.hash(contents(`${file}-wal`))]);
    const before = held();
    runChecks(env());
    expect(held()).toEqual(before);
  });
});

describe("the machine", () => {
  test("the installed program is not the one on the PATH", () => {
    const installed = path.join(root, "install", "tmb");
    mkdirSync(path.dirname(installed));
    writeFileSync(installed, "");
    writeFileSync(path.join(binDir, "tmb"), "#!/bin/sh\n");
    chmodSync(path.join(binDir, "tmb"), 0o755);
    const [program] = of(runChecks(env({ installed })), "program");
    expect(program!.status).toBe("warn");
    expect(program!.summary).toContain("another file");
    expect(program!.fix!.say).toContain("install.sh | TMB_CHANNEL=stable sh");
  });

  test("an unused old build is listed with its size and deleted only after a yes", async () => {
    const old = path.join(stateDir, "builds", "1.1.0");
    mkdirSync(old, { recursive: true });
    writeFileSync(path.join(old, "tmb"), "x".repeat(2048));
    const [build] = of(runChecks(env()), "old builds");
    expect(build!.status).toBe("warn");
    expect(build!.summary).toContain("tmb 1.1.0 (2.0 KB)");

    const no = answering("n");
    await runDoctorCommand(["--fix"], env(), io(no.ask).io);
    expect(no.asked.some((question) => question.includes("Delete the old build tmb 1.1.0"))).toBe(true);
    expect(existsSync(old)).toBe(true);

    const yes = answering("y");
    await runDoctorCommand(["--fix"], env(), io(yes.ask).io);
    expect(existsSync(old)).toBe(false);
  });

  test("an old build a running session uses is never offered", async () => {
    const old = path.join(stateDir, "builds", "1.1.0");
    mkdirSync(old, { recursive: true });
    writeFileSync(path.join(old, "tmb"), "x");
    mkdirSync(path.join(stateDir, "sessions"));
    writeFileSync(path.join(stateDir, "sessions", "4242.json"), JSON.stringify({ pid: 4242, project, startedAt: "2026-11-20T09:00:00Z", build: "1.1.0" }));
    const running = env({ isRunning: (pid) => pid === 4242 });
    const [build] = of(runChecks(running), "old builds");
    expect(build!.status).toBe("ok");
    expect(build!.summary).toContain("still uses it");
    expect(build!.fix).toBeUndefined();
    const asked = answering("y", "y", "y");
    await runDoctorCommand(["--fix"], running, io(asked.ask).io);
    expect(asked.asked.some((question) => question.includes("old build"))).toBe(false);
    expect(existsSync(old)).toBe(true);
  });

  function oldBuild(version: string, bytes = 1024): string {
    const dir = path.join(stateDir, "builds", version);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "tmb"), "x".repeat(bytes));
    return dir;
  }

  function sessionOn(pid: number, build: string): void {
    mkdirSync(path.join(stateDir, "sessions"), { recursive: true });
    writeFileSync(path.join(stateDir, "sessions", `${pid}.json`), JSON.stringify({ pid, project, startedAt: "2026-11-20T09:00:00Z", build }));
  }

  test("several unused old builds are asked about once and a yes deletes them all", async () => {
    const dirs = [oldBuild("1.0.0"), oldBuild("1.1.0"), oldBuild("1.1.5", 2048)];
    const found = of(runChecks(env()), "old builds");
    expect(found).toHaveLength(1);
    expect(found[0]!.summary).toContain("3 old builds (4.0 KB)");
    const yes = answering("y", "y", "y");
    await runDoctorCommand(["--fix"], env(), io(yes.ask).io);
    expect(yes.asked.filter((question) => question.includes("old build"))).toEqual(["Delete 3 old builds no session uses (4.0 KB): tmb 1.0.0, 1.1.0, 1.1.5? [y/N] "]);
    expect(dirs.some((dir) => existsSync(dir))).toBe(false);
  });

  test("a no to the one question deletes none of the old builds", async () => {
    const dirs = [oldBuild("1.0.0"), oldBuild("1.1.0")];
    const no = answering("n");
    await runDoctorCommand(["--fix"], env(), io(no.ask).io);
    expect(no.asked.filter((question) => question.includes("old build"))).toHaveLength(1);
    expect(dirs.every((dir) => existsSync(dir))).toBe(true);
  });

  test("a build a session uses is not in the question, and one a session starts on meanwhile is kept", async () => {
    const used = oldBuild("1.0.0");
    const late = oldBuild("1.1.0");
    const gone = oldBuild("1.1.5");
    const idle = oldBuild("1.1.6");
    sessionOn(4242, "1.0.0");
    const running = env({ isRunning: (pid) => pid === 4242 || pid === 4343 });
    const build = of(runChecks(running), "old builds").find((found) => found.status === "warn");
    const question = build!.fix!.ask!;
    sessionOn(4343, "1.1.0");
    const result = build!.fix!.apply!();
    expect(question).toContain("Delete 3 old builds");
    expect(question).not.toContain("1.0.0");
    expect(existsSync(used)).toBe(true);
    expect(existsSync(late)).toBe(true);
    expect(existsSync(gone)).toBe(false);
    expect(existsSync(idle)).toBe(false);
    expect(result).toMatch(/Deleted 2 old builds: 1\.1\.5, 1\.1\.6\. Kept 1\.1\.0 \(a session in .* started on it meanwhile\)/);
  });

  test("a single unused old build keeps its own question", async () => {
    const old = oldBuild("1.1.0");
    oldBuild("1.0.0");
    sessionOn(4242, "1.0.0");
    const asked = answering("y");
    await runDoctorCommand(["--fix"], env({ isRunning: (pid) => pid === 4242 }), io(asked.ask).io);
    expect(asked.asked.some((question) => question.includes("Delete the old build tmb 1.1.0"))).toBe(true);
    expect(existsSync(old)).toBe(false);
  });

  test("a downloaded update that has not applied names why, and `tmb update`", () => {
    const installed = path.join(binDir, "tmb");
    writeFileSync(installed, "#!/bin/sh\n");
    chmodSync(installed, 0o755);
    const file = path.join(stateDir, "staged", "tmb");
    mkdirSync(path.dirname(file));
    writeFileSync(file, "");
    writeFileSync(path.join(stateDir, "staged.json"), JSON.stringify({ version: "1.3.0", channel: "stable", from: VERSION, file, sha256: "x" }));
    const [update] = of(runChecks(env({ installed })), "update");
    expect(update!.status).toBe("warn");
    expect(update!.summary).toContain("tmb 1.3.0 is downloaded and not applied yet");
    expect(update!.fix!.say).toBe("`tmb update`");
  });

  test("a failed look for an update is named", () => {
    const installed = path.join(binDir, "tmb");
    writeFileSync(installed, "#!/bin/sh\n");
    chmodSync(installed, 0o755);
    writeFileSync(path.join(stateDir, "last-check.json"), JSON.stringify({ at: "2026-11-20T08:00:00Z", outcome: "failed", error: "offline" }));
    const [update] = of(runChecks(env({ installed })), "update");
    expect(update!.summary).toContain("failed: offline");
  });

  test("entries of sessions whose process ended are removed after a yes", async () => {
    mkdirSync(path.join(stateDir, "sessions"));
    const entry = path.join(stateDir, "sessions", "999999.json");
    writeFileSync(entry, JSON.stringify({ pid: 999999, project, startedAt: "2026-11-19T09:00:00Z" }));
    const [sessions] = of(runChecks(env()), "session entries");
    expect(sessions!.status).toBe("warn");
    expect(sessions!.details).toEqual([`process 999999, in ${project}, started 2026-11-19T09:00:00Z`]);
    await runDoctorCommand(["--fix"], env(), io(answering("yes").ask).io);
    expect(existsSync(entry)).toBe(false);
  });

  test("files an update left half-way are found and removed after a yes", async () => {
    const installed = path.join(binDir, "tmb");
    writeFileSync(installed, "");
    writeFileSync(`${installed}.old`, "");
    writeFileSync(`${installed}.31337.new`, "");
    // No system gives a process so high an id.
    writeFileSync(path.join(stateDir, "update.lock"), "999999999");
    writeFileSync(path.join(stateDir, "tmb-1.3.0.part"), "");
    const [left] = of(runChecks(env({ installed })), "update leftovers");
    expect(left!.status).toBe("warn");
    expect(left!.details).toHaveLength(4);
    await runDoctorCommand(["--fix"], env({ installed }), io(answering("y").ask).io);
    expect(existsSync(`${installed}.old`)).toBe(false);
    expect(existsSync(path.join(stateDir, "update.lock"))).toBe(false);
    expect(existsSync(installed)).toBe(true);
  });

  test("other channels' programs are shown, each with its version, and never fixed", () => {
    for (const name of ["tmb-rc", "tmb-1.0.0"]) {
      writeFileSync(path.join(binDir, name), "#!/bin/sh\n");
      chmodSync(path.join(binDir, name), 0o755);
    }
    const [others] = of(runChecks(env({ versionOf: (file) => `${path.basename(file)} 9.9.9 (x)` })), "other programs");
    expect(others!.status).toBe("ok");
    expect(others!.details).toEqual([`tmb-1.0.0 9.9.9 at ${path.join(binDir, "tmb-1.0.0")}`, `tmb-rc 9.9.9 at ${path.join(binDir, "tmb-rc")}`]);
  });

  test("a state folder a sandbox denies says so instead of asking for chmod", () => {
    const spy = spyOn(fs, "accessSync").mockImplementation(() => {
      throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    });
    try {
      const [state] = of(runChecks(env()), "state folder");
      expect(state!.status).toBe("fail");
      expect(state!.summary).toContain("such as a sandbox");
      expect(state!.fix!.say).not.toContain("chmod");
    } finally {
      spy.mockRestore();
    }
  });

  test("a state folder its own permissions deny asks for chmod", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    mkdirSync(stateDir, { recursive: true });
    chmodSync(stateDir, 0o500);
    try {
      const [state] = of(runChecks(env()), "state folder");
      expect(state!.status).toBe("fail");
      expect(state!.fix!.say).toContain("chmod u+rwx");
    } finally {
      chmodSync(stateDir, 0o700);
    }
  });

  test("a state folder that is a file fails", () => {
    const file = path.join(root, "state-file");
    writeFileSync(file, "");
    const [state] = of(runChecks(env({ stateDir: file })), "state folder");
    expect(state!.status).toBe("fail");
    expect(exitCode(runChecks(env({ stateDir: file })))).toBe(1);
  });
});
