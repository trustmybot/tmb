// trustmybot/tmb#447: tmb-local, a branch built on this machine, is a program of its own. It
// follows no channel, never looks for an update, keeps its own state folder, and tmb doctor
// knows it by name.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { installStep, programCheck } from "../../../src/cli/commands/doctor/program-checks.ts";
import { wiredCommand } from "../../../src/cli/commands/doctor/wiring-checks.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";
import { updaterOptions } from "../../../src/cli/updates/updater-options.ts";
import { channelOf, programName, programOf, programStateDir, readProjectSettings, tieProgram } from "../../../src/engine/index.ts";
import { describeProgram, runningProgramOf, upgradeAdvice } from "../../../src/engine/platform/program.ts";
import { binDir, env, HUMAN, of, project, setUpEachTest, withStore } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const LOCAL_VERSION = "0.1.0-local.abc1234";

describe("the local program", () => {
  test("programName names it tmb-local", () => {
    expect(programName("local")).toBe("tmb-local");
  });

  test("a file named tmb-local is tmb-local and follows no channel, whatever its version", () => {
    expect(programOf("/home/me/.local/bin/tmb-local", "0.1.0")).toEqual({ name: "tmb-local", channel: null });
    expect(programOf("C:\\Users\\me\\.local\\bin\\tmb-local.exe", LOCAL_VERSION)).toEqual({ name: "tmb-local", channel: null });
  });

  test("the running local build is tmb-local under any file name, dirty or not, and from source", () => {
    expect(runningProgramOf("/usr/local/bin/tmb", LOCAL_VERSION)).toEqual({ name: "tmb-local", channel: null });
    expect(runningProgramOf("/usr/local/bin/tmb-dev", `${LOCAL_VERSION}.dirty`)).toEqual({ name: "tmb-local", channel: null });
    expect(runningProgramOf(null, LOCAL_VERSION)).toEqual({ name: "tmb-local", channel: null });
    expect(programOf(null, LOCAL_VERSION)).toEqual({ name: "tmb-local", channel: null });
  });

  test("a local build's version never renames another file: a wired file is named by its file name", () => {
    // Review 01M8QM7JHDQM63ZYTRBVNEPEDR: while tmb-local runs, a project wired to tmb or tmb-dev is tied to that program.
    expect(programOf("/x/tmb-dev", "0.5.0-local.abc1234")).toEqual({ name: "tmb-dev", channel: "dev" });
    expect(programOf("/x/tmb", "0.5.0-local.abc1234").name).toBe("tmb");
    expect(programOf("/x/tmb-1.2.0", "0.5.0-local.abc1234")).toEqual({ name: "tmb-1.2.0", channel: null });
  });

  test("the updater of a local build names it tmb-local whatever its file is called", () => {
    const options = updaterOptions(LOCAL_VERSION, true, { HOME: "/home/me", TMB_UPDATE_FILE: "/home/me/.local/bin/tmb" });
    expect(options.program).toEqual({ name: "tmb-local", channel: null });
    expect(options.stateDir).toBe(programStateDir("tmb-local", { HOME: "/home/me" }));
    expect(new Updater({ ...options, program: undefined }).program).toEqual({ name: "tmb-local", channel: null });
  });

  test("channelOf never takes a local build for stable", () => {
    expect(channelOf(LOCAL_VERSION)).not.toBe("stable");
    expect(channelOf(`${LOCAL_VERSION}.dirty`)).not.toBe("stable");
    expect(channelOf("0.1.0")).toBe("stable");
  });

  test("its state folder is its own, not stable's", () => {
    const env = { HOME: "/home/me" };
    expect(programStateDir("tmb-local", env, "linux")).toBe(path.join("/home/me", ".local", "state", "tmb-local"));
    expect(programStateDir("tmb-local", env, "linux")).not.toBe(programStateDir(programName("stable"), env, "linux"));
  });

  test("the updater never looks for an update, and keeps its state in tmb-local's folder", async () => {
    const options = updaterOptions(LOCAL_VERSION, true, { HOME: "/home/me", TMB_UPDATE_FILE: "/home/me/.local/bin/tmb-local" });
    expect(options.program).toEqual({ name: "tmb-local", channel: null });
    expect(options.stateDir).toBe(programStateDir("tmb-local", { HOME: "/home/me" }));
    const updater = new Updater({ ...options, releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9" });
    expect(updater.active).toBe(false);
    expect(updater.tracksSessions).toBe(false);
    expect(await updater.check({ force: true })).toEqual({ outcome: "off" });
  });

  test("it describes itself as built on this machine, and is upgraded with install:local, not an installer", () => {
    const program = { name: "tmb-local", channel: null };
    expect(describeProgram(program, LOCAL_VERSION)).toBe(`tmb-local ${LOCAL_VERSION}, built on this machine: it never updates itself`);
    expect(upgradeAdvice(program, LOCAL_VERSION)).toContain("bun run install:local");
    expect(upgradeAdvice(program, LOCAL_VERSION)).not.toContain("install.sh");
  });
});

describe("tmb doctor and tmb-local", () => {
  test("a project tied to tmb-local is named as tied to it", () => {
    claudeCode.setup(project, ["/home/me/.local/bin/tmb-local"]);
    withStore(project, (store) => tieProgram(store, HUMAN, { program: "tmb-local", version: LOCAL_VERSION, command: ["/home/me/.local/bin/tmb-local"] }));
    const [tie] = of(runChecks(env()), "program tie");
    expect(tie!.summary).toContain(`tied to tmb-local ${LOCAL_VERSION}`);
    expect(tie!.fix!.say).toContain("`tmb-local doctor`");
  });

  test("tmb-local running reads a project wired to tmb or tmb-dev as tied to that program, and doctor --fix keeps its wiring", () => {
    const local = env({ program: { name: "tmb-local", channel: null }, version: "0.5.0-local.abc1234", tmbCommand: ["/home/me/.local/bin/tmb-local"] });
    for (const name of ["tmb", "tmb-dev"]) {
      const file = path.join("/x", name);
      claudeCode.setup(project, [file]);
      withStore(project, (store) => tieProgram(store, HUMAN, { program: name, version: "1.2.0", command: [file] }));
      const [tie] = of(runChecks(local), "program tie");
      expect(tie!.status).toBe("warn");
      expect(tie!.summary).toContain(`this project is tied to ${name} 1.2.0, not to tmb-local`);
      expect(wiredCommand(local, project, readProjectSettings(project))).toEqual([file]);
    }
  });

  test("tmb-local on the PATH is listed among the other programs", () => {
    writeFileSync(path.join(binDir, "tmb-local"), "#!/bin/sh\n");
    chmodSync(path.join(binDir, "tmb-local"), 0o755);
    const [others] = of(runChecks(env({ versionOf: (file) => `${path.basename(file)} ${LOCAL_VERSION} (x)` })), "other programs");
    expect(others!.details).toEqual([`tmb-local ${LOCAL_VERSION} at ${path.join(binDir, "tmb-local")}`]);
  });

  test("tmb-local running is named as built on this machine, and reinstalled with install:local", () => {
    const local = env({ program: { name: "tmb-local", channel: null }, version: LOCAL_VERSION, installed: path.join(binDir, "tmb-local"), platform: "linux" });
    expect(programCheck(local).summary).toContain("tmb-local 0.1.0-local.abc1234, built on this machine, on no channel");
    expect(installStep(local)).toContain("bun run install:local");
    expect(installStep(local)).not.toContain("TMB_CHANNEL");
  });
});
