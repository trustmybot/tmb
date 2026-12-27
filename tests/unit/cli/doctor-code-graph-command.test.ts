// `tmb doctor` on the code-graph command that comes with tmb (trustmybot/tmb#922): whole, missing,
// damaged and put back; another tmb program's, the user's, and one earlier on the PATH, all left alone.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installCodeGraph, placeCodeGraph } from "../../../src/cli/code-graph-command/index.ts";
import { runChecks, runDoctorCommand, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { CodeGraphReleases } from "../../lib/code-graph-release.ts";
import { binDir, env, io, lineAfterChecks, of, root, setUpEachTest, stateDir, VERSION } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

let releases: CodeGraphReleases;
beforeEach(() => {
  releases = new CodeGraphReleases("0.1.2");
});
afterEach(() => releases.stop());

const CHECK = "code-graph command";
const link = () => path.join(binDir, "code-graph");

/** Doctor's environment for a program installed in the folder on the PATH, for which code-graph 0.1.2 is the newest. */
function installed(overrides: Partial<DoctorEnv> = {}): DoctorEnv {
  const program = path.join(binDir, "tmb");
  writeFileSync(program, "#!/bin/sh\n");
  chmodSync(program, 0o755);
  return env({ installed: program, codeGraph: { env: { HOME: root, ...releases.env() }, check: async () => null }, ...overrides });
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
  test("a run from source installs none, which is fine", () => {
    expect(check(env())).toMatchObject({ status: "ok", summary: "this tmb runs from source and installs no code-graph command" });
  });

  test("whole is fine, with its version and place", async () => {
    const doctor = installed();
    await place(doctor);
    expect(check(doctor)).toEqual({ check: CHECK, scope: "machine", status: "ok", summary: `code-graph 0.1.2 is in place at ${link()}` });
  });

  test.each<[string, string, () => void]>([
    ["missing", "missing", () => rmSync(link())],
    ["damaged", "damaged", () => truncateSync(path.join(stateDir, "code-graph", "0.1.2", "code-graph"), 3)],
  ])("%s is a warning, and --fix puts it back without asking", async (_, state, damage) => {
    const doctor = installed();
    await place(doctor);
    damage();
    const found = check(doctor);
    expect(found.status).toBe("warn");
    expect(found.summary).toContain(`code-graph 0.1.2, which comes with tmb, is ${state}: `);
    expect(found.fix!.say).toBe("put it back with `tmb doctor --fix`");
    const { io: streams } = io(null);
    await runDoctorCommand(["--fix"], doctor, streams);
    expect(check(doctor).status).toBe("ok");
    expect(existsSync(link())).toBe(true);
  });

  test("none yet is a warning without a version, and --fix downloads it", async () => {
    const doctor = installed();
    expect(check(doctor).summary).toStartWith("code-graph, which comes with tmb, is missing: ");
    await runDoctorCommand(["--fix"], doctor, io(null).io);
    expect(check(doctor)).toMatchObject({ status: "ok", summary: `code-graph 0.1.2 is in place at ${link()}` });
  });

  test("when --fix cannot bring one, it says why and which command tries again", async () => {
    releases.wrongSums.add("0.1.2");
    const { io: streams, err } = io(null);
    await runDoctorCommand(["--fix"], installed(), streams);
    expect(err.join("\n")).toMatch(/The fix failed: checksum mismatch for .+\. Run `tmb update` to try again\./);
  });

  test("a newer one of another tmb program is fine, with whose it is", async () => {
    const binary = path.join(root, ".local", "state", "tmb-dev", "code-graph", "0.1.3", "code-graph");
    mkdirSync(path.dirname(binary), { recursive: true });
    writeFileSync(binary, "");
    symlinkSync(binary, link());
    const doctor = installed();
    await place(doctor);
    expect(check(doctor)).toMatchObject({ status: "ok", summary: `${link()} runs code-graph 0.1.3 of tmb-dev, no older than 0.1.2, which this program uses` });
  });

  test("the user's own at the link's place is fine, named with its version beside tmb's", async () => {
    usersIn(binDir);
    const doctor = installed();
    await place(doctor);
    const { status, summary, details } = check(doctor);
    expect(status).toBe("ok");
    expect(summary).toContain("is a code-graph you installed, version 0.0.9; tmb leaves it alone and did not link its own 0.1.2");
    expect(details).toBeUndefined();
  });

  test("the user's own earlier on the PATH is named with its version beside tmb's, and --fix changes nothing of it", async () => {
    const theirs = usersIn(path.join(root, "their-bin"));
    const doctor = installed({ path: [path.dirname(theirs), binDir].join(path.delimiter) });
    await place(doctor);
    const line = `the code-graph on the PATH is another one, ${theirs}, version 0.0.9; tmb's is 0.1.2. tmb leaves it alone`;
    expect(check(doctor).details).toEqual([line]);
    const { io: streams } = io(null);
    await runDoctorCommand(["--fix"], doctor, streams);
    expect(check(doctor)).toMatchObject({ status: "ok", details: [line] });
    expect(readFileSync(theirs, "utf8")).toContain("theirs");
  });

  test("a newer one this tmb refused is named with the reason, and each session that could not move to the one in use", async () => {
    const doctor = installed();
    await place(doctor);
    releases.versions.push("0.1.3");
    await placeCodeGraph({ version: VERSION, target: doctor.installed, stateDir, program: doctor.program }, { ...doctor.codeGraph, check: async () => "it lacks lookupSymbol" }, { newest: true });
    mkdirSync(path.join(stateDir, "sessions"), { recursive: true });
    const entry = (pid: number, fields: object) => writeFileSync(path.join(stateDir, "sessions", `${pid}.json`), JSON.stringify({ pid, project: `/p/${pid}`, build: VERSION, front: VERSION, moveError: "it exited (1); to move it, restart the host", ...fields }));
    entry(1, { codeGraph: "0.1.1" });
    // It moved since, or its build did not.
    entry(2, { codeGraph: "0.1.2" });
    entry(3, { codeGraph: "0.1.1", moveError: null });
    entry(4, { codeGraph: "0.1.1", build: "0.0.1" });
    const { status, details, fix } = check({ ...doctor, isRunning: () => true });
    expect({ status, details, fix }).toEqual({
      status: "warn",
      fix: { say: "a newer tmb or code-graph; `tmb update` brings both" },
      details: [
        `code-graph 0.1.3 is newer, but does not work with tmb ${VERSION}: it lacks lookupSymbol`,
        "the session in /p/1 (process 1) stays on code-graph 0.1.1: it could not move to 0.1.2: it exited (1); to move it, restart the host",
      ],
    });
    expect(check({ ...doctor, isRunning: () => false }).details).toHaveLength(1);
  });

  test("one chosen by name is said in a detail, with the newer one passed over, and is no warning", async () => {
    const doctor = installed();
    releases.versions.push("0.1.3");
    await place(doctor);
    await installCodeGraph({ version: VERSION, target: doctor.installed, stateDir, program: doctor.program }, doctor.codeGraph!, "0.1.2");
    expect(check(doctor)).toMatchObject({ status: "ok", details: ["code-graph 0.1.2 was chosen by name, so the newer 0.1.3 is passed over; `tmb code-graph install` returns to the newest"] });
    expect(lineAfterChecks(doctor)).toBeNull();
  });

  test("a session start's line names a refused newer one with the reason and counts it", async () => {
    const doctor = installed();
    await place(doctor);
    expect(lineAfterChecks(doctor)).toBeNull();
    releases.versions.push("0.1.3");
    await placeCodeGraph({ version: VERSION, target: doctor.installed, stateDir, program: doctor.program }, { ...doctor.codeGraph, check: async () => "it lacks lookupSymbol" }, { newest: true });
    const refused = `code-graph 0.1.3 is newer, but does not work with tmb ${VERSION}: it lacks lookupSymbol`;
    // Said at once, before any check counted it.
    expect(sessionStartLine(doctor)).toBe(refused);
    expect(lineAfterChecks(doctor)).toBe(`${refused}; 1 thing needs a look: \`tmb doctor\` (checked 2026-11-20T10:00:00.000Z)`);
    // Another tmb version checks it anew, so the refusal is not its own.
    expect(sessionStartLine({ ...doctor, version: "1.3.0" }) ?? "").not.toContain("0.1.3");
  });

  test("a session start does not count it: that start puts it in place", () => {
    const doctor = installed();
    expect(check(doctor).status).toBe("warn");
    expect(lineAfterChecks(doctor)).toBeNull();
  });
});
