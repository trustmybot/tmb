// trustmybot/tmb#447: tmb-local, a branch built on this machine, is a program of its own. It follows
// no channel and keeps its own state folder.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { channelOf, programName, programOf, programStateDir } from "../../../../src/engine/index.ts";
import { describeProgram, runningProgramOf, upgradeAdvice } from "../../../../src/engine/platform/program.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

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

  test("it describes itself as built on this machine, and is upgraded with install:local, not an installer", () => {
    const program = { name: "tmb-local", channel: null };
    expect(describeProgram(program, LOCAL_VERSION)).toBe(`tmb-local ${LOCAL_VERSION}, built on this machine: it never updates itself`);
    expect(upgradeAdvice(program, LOCAL_VERSION)).toContain("bun run install:local");
    expect(upgradeAdvice(program, LOCAL_VERSION)).not.toContain("install.sh");
  });
});
