// `tmb doctor` on the code-graph command that comes with tmb (trustmybot/tmb#922): whole, missing,
// damaged and put back; another tmb program's, the user's, and one earlier on the PATH, all left alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { placeCodeGraph } from "../../../src/cli/code-graph-command/index.ts";
import { runChecks, runDoctorCommand, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { embeddedCodeGraph } from "./code-graph-command/embedded.ts";
import { binDir, env, io, of, root, setUpEachTest, stateDir, VERSION } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const CHECK = "code-graph command";
const link = () => path.join(binDir, "code-graph");

/** Doctor's environment for a program installed in the folder on the PATH, which carries code-graph 0.2.0. */
function installed(overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  const program = path.join(binDir, "tmb");
  writeFileSync(program, "#!/bin/sh\n");
  chmodSync(program, 0o755);
  return env({ installed: program, codeGraph: { env: { HOME: root }, embedded: embeddedCodeGraph(root, "0.2.0", process.platform) }, ...overrides });
}

const place = (doctor: DoctorEnv) => placeCodeGraph({ version: VERSION, target: doctor.installed, stateDir, program: doctor.program }, doctor.codeGraph);
const check = (doctor: DoctorEnv) => of(runChecks(doctor), CHECK)[0]!;

/** A code-graph of the user's in `dir`, whose path names its version. */
function usersIn(dir: string): string {
  const real = path.join(root, "share", "code-graph-0.0.9", "code-graph");
  mkdirSync(path.dirname(real), { recursive: true });
  writeFileSync(real, "#!/bin/sh\necho theirs\n");
  chmodSync(real, 0o755);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "code-graph");
  symlinkSync(real, file);
  return file;
}

describe.skipIf(process.platform === "win32")("the code-graph command", () => {
  test("a run from source carries none, which is fine", () => {
    expect(check(env())).toMatchObject({ status: "ok", summary: "this tmb runs from source and carries no code-graph command" });
  });

  test("whole is fine, with its version and place", () => {
    const doctor = installed();
    place(doctor);
    expect(check(doctor)).toEqual({ check: CHECK, scope: "machine", status: "ok", summary: `code-graph 0.2.0 is in place at ${link()}` });
  });

  test.each<[string, string, () => void]>([
    ["missing", "missing", () => rmSync(link())],
    ["damaged", "damaged", () => truncateSync(path.join(stateDir, "code-graph", "0.2.0", "code-graph"), 3)],
  ])("%s is a warning, and --fix puts it back without asking", async (_, state, damage) => {
    const doctor = installed();
    place(doctor);
    damage();
    const found = check(doctor);
    expect(found.status).toBe("warn");
    expect(found.summary).toContain(`code-graph 0.2.0, which comes with tmb, is ${state}: `);
    expect(found.fix!.say).toBe("put it back with `tmb doctor --fix`");
    const { io: streams } = io(null);
    await runDoctorCommand(["--fix"], doctor, streams);
    expect(check(doctor).status).toBe("ok");
    expect(existsSync(link())).toBe(true);
  });

  test("a newer one of another tmb program is fine, with whose it is", () => {
    const binary = path.join(root, ".local", "state", "tmb-dev", "code-graph", "0.3.0", "code-graph");
    mkdirSync(path.dirname(binary), { recursive: true });
    writeFileSync(binary, "");
    symlinkSync(binary, link());
    const doctor = installed();
    place(doctor);
    expect(check(doctor)).toMatchObject({ status: "ok", summary: `${link()} runs code-graph 0.3.0 of tmb-dev, no older than this program's own` });
  });

  test("the user's own at the link's place is fine, named with its version beside tmb's", () => {
    usersIn(binDir);
    const { status, summary, details } = check(installed());
    expect(status).toBe("ok");
    expect(summary).toContain("is a code-graph you installed, version 0.0.9; tmb leaves it alone and did not link its own 0.2.0");
    expect(details).toBeUndefined();
  });

  test("the user's own earlier on the PATH is named with its version beside tmb's, and --fix changes nothing of it", async () => {
    const theirs = usersIn(path.join(root, "their-bin"));
    const doctor = installed({ path: [path.dirname(theirs), binDir].join(path.delimiter) });
    const line = `the code-graph on the PATH is another one, ${theirs}, version 0.0.9; tmb's is 0.2.0. tmb leaves it alone`;
    expect(check(doctor).details).toEqual([line]);
    const { io: streams } = io(null);
    await runDoctorCommand(["--fix"], doctor, streams);
    expect(check(doctor)).toMatchObject({ status: "ok", details: [line] });
    expect(readFileSync(theirs, "utf8")).toContain("theirs");
  });

  test("a session start does not count it: that start puts it in place", () => {
    const doctor = installed();
    expect(check(doctor).status).toBe("warn");
    expect(sessionStartLine(doctor)).toBeNull();
  });
});
