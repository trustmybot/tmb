// trustmybot/tmb#447: tmb-local, a branch built on this machine, is a program of its own. It
// follows no channel, never looks for an update, keeps its own state folder, and tmb doctor
// knows it by name.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { installStep, programCheck } from "../../../src/cli/commands/doctor/program-checks.ts";
import { wiredCommand } from "../../../src/cli/commands/doctor/wiring-checks.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";
import { updaterOptions } from "../../../src/cli/updates/updater-options.ts";
import { wireProject } from "../../lib/wired-project.ts";
import { binDir, env, host, of, project, record, setUpEachTest } from "./doctor-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const LOCAL_VERSION = "0.1.0-local.abc1234";
/** tmb-local's state folder under a home of /home/me. */
const LOCAL_STATE = path.join("/home/me", ...(process.platform === "win32" ? ["AppData", "Local"] : [".local", "state"]), "tmb-local");

describe("the local program's updater", () => {
  test("the updater of a local build names it tmb-local whatever its file is called", () => {
    const options = updaterOptions(LOCAL_VERSION, true, { HOME: "/home/me", TMB_UPDATE_FILE: "/home/me/.local/bin/tmb" });
    expect(options.program).toEqual({ name: "tmb-local", channel: null });
    expect(options.stateDir).toBe(LOCAL_STATE);
    expect(new Updater({ ...options, program: undefined }).program).toEqual({ name: "tmb-local", channel: null });
  });

  test("the updater never looks for an update, and keeps its state in tmb-local's folder", async () => {
    const options = updaterOptions(LOCAL_VERSION, true, { HOME: "/home/me", TMB_UPDATE_FILE: "/home/me/.local/bin/tmb-local" });
    expect(options.program).toEqual({ name: "tmb-local", channel: null });
    expect(options.stateDir).toBe(LOCAL_STATE);
    const updater = new Updater({ ...options, releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9" });
    expect(updater.active).toBe(false);
    expect(updater.tracksSessions).toBe(false);
    expect(await updater.check({ force: true })).toEqual({ outcome: "off" });
  });
});

describe("tmb doctor and tmb-local", () => {
  test("a project tied to tmb-local is named as tied to it", () => {
    host.setup(project, ["/home/me/.local/bin/tmb-local"]);
    wireProject(record, { program: "tmb-local", version: LOCAL_VERSION, command: ["/home/me/.local/bin/tmb-local"] });
    const [tie] = of(runChecks(env()), "program tie");
    expect(tie!.summary).toContain(`tied to tmb-local ${LOCAL_VERSION}`);
    expect(tie!.fix!.say).toContain("`tmb-local doctor`");
  });

  test("tmb-local running reads a project wired to tmb or tmb-dev as tied to that program, and doctor --fix keeps its wiring", () => {
    const local = env({ program: { name: "tmb-local", channel: null }, version: "0.5.0-local.abc1234", tmbCommand: ["/home/me/.local/bin/tmb-local"] });
    for (const name of ["tmb", "tmb-dev"]) {
      const file = path.join("/x", name);
      host.setup(project, [file]);
      wireProject(record, { program: name, version: "1.2.0", command: [file] });
      const [tie] = of(runChecks(local), "program tie");
      expect(tie!.status).toBe("warn");
      expect(tie!.summary).toContain(`this project is tied to ${name} 1.2.0, not to tmb-local`);
      expect(wiredCommand(local, project, record.settings())).toEqual([file]);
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
