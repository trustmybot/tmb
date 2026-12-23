// A host entry that all projects share and two tmb programs, as the command line sees it, with a made-up
// host: an update leaves the entry, the project's own wiring names its program, and doctor names the host
// that runs another. Codex's real entry through init, the refresh and doctor is
// tests/integration/adapters/shared-entry-programs.test.ts.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { programTieCheck, hostFilesChecks } from "../../../src/cli/commands/doctor/wiring-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { wiredProgramAt } from "../../../src/cli/updates/index.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";
import { git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { wireProject } from "../../lib/wired-project.ts";
import { testHost } from "./doctor-host.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const OLD = "1.0.0";
const NEW = "1.1.0";
const commandOf = (program: string) => [`/opt/bin/${program}`];

let root: string;
let record: TestRecord;
/** The host whose wiring is the project's own, and the one whose entry every project shares. */
let own: HostAdapter;
let shared: HostAdapter;
/** The calls the shared host got, in order: a refresh leaves the entry, a setup writes it. */
let calls: string[];

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-shared-entry-")));
  git(root, "init", "-q", "project");
  own = testHost();
  const entry = testHost("codex", "Codex", path.join(root, "entry"));
  calls = [];
  shared = {
    ...entry,
    setup: (dir, command) => (calls.push("setup"), entry.setup(dir, command)),
    refresh: () => (calls.push("refresh"), []),
    // Codex's gaps say nothing of the program the entry names; the program findings do.
    wiringGaps: () => [],
  };
});

afterEach(() => {
  record?.close();
  rmSync(root, { recursive: true, force: true });
});

const project = () => path.join(root, "project");

/** What inits of `tmb` with these hosts leave, then another project's init of tmb-dev, which takes the shared entry. */
function setUp(hosts: HostAdapter[], named = true): HostAdapter[] {
  for (const host of hosts) host.setup(project(), commandOf("tmb"));
  record = openRecord(named ? { host_roles: Object.fromEntries(hosts.map((host) => [host.id, "planner"])) } : {}, project());
  wireProject(record, { program: "tmb", version: OLD, command: commandOf("tmb") });
  if (hosts.includes(shared)) shared.setup(path.join(root, "other"), commandOf("tmb-dev"));
  calls = [];
  return hosts;
}

const refresh = (hosts: HostAdapter[], program: string, version: string) =>
  refreshProject({ projectDir: project(), program: { name: program, version }, tmbCommand: commandOf(program), adapters: hosts });

const prePushHook = () => readFileSync(path.join(project(), ".git", "hooks", "pre-push"), "utf8");

/** What `<program> doctor` says of the project's host files and program tie, where it is not fine. */
function doctor(hosts: HostAdapter[], program: string) {
  const env = { program: { name: program, channel: "stable" }, version: OLD, stateDir: path.join(root, "state"), tmbCommand: commandOf(program), adapters: hosts, isRunning: () => false } as unknown as DoctorEnv;
  const state = { store: record.store, settings: record.settings() };
  return [...hostFilesChecks(env, project(), state), ...programTieCheck(env, project(), state.store, state.settings)].filter((finding) => finding.status !== "ok");
}

test("the project's own wiring names its program, ahead of an entry other projects share", () => {
  // With no host named in the settings, the hosts are asked in the order given: the shared one first.
  const hosts = setUp([shared, own], false);
  expect(wiredProgramAt(project(), hosts)?.program).toBe("tmb");
});

test("an update refreshes each host and never sets the shared entry up again; another program's session leaves the project", () => {
  const hosts = setUp([own, shared]);
  expect(refresh(hosts, "tmb", NEW)).toStartWith(`tmb refreshed this project's host files from tmb ${OLD} to ${NEW}:`);
  expect(calls).toEqual(["refresh"]);
  expect(shared.wiredCommand!(project())).toEqual(commandOf("tmb-dev"));
  expect(refresh(hosts, "tmb-dev", NEW)).toBeNull();
});

test("a project whose only host shares its entry follows it at its next session start, at the same version too", () => {
  const hosts = setUp([shared]);
  expect(wiredProgramAt(project(), hosts)?.program).toBe("tmb-dev");
  expect(refresh(hosts, "tmb", NEW)).toBeNull();
  expect(refresh(hosts, "tmb-dev", OLD)).toContain(`from tmb ${OLD} to tmb-dev ${OLD}`);
  expect(record.tied()?.program).toBe("tmb-dev");
  expect(prePushHook()).toContain(commandOf("tmb-dev")[0]!);
});

test("doctor says nothing while the shared entry runs the project's own program", () => {
  const hosts = setUp([own, shared]);
  shared.setup(project(), commandOf("tmb"));
  expect(doctor(hosts, "tmb")).toEqual([]);
});

test("doctor names the host that runs another program than the project is tied to, and what settles it, under either program", () => {
  const hosts = setUp([own, shared]);
  const difference = {
    summary: "Codex runs tmb-dev in this project, not tmb, the program the project is tied to",
    details: ["projects share Codex's entry, so the last init in any of them sets its program for all"],
    fix: { say: "`tmb init` to run tmb in Codex for every project on that entry, or `tmb-dev init` to move this project to tmb-dev" },
  };
  expect(doctor(hosts, "tmb")).toMatchObject([difference]);
  const underDev = doctor(hosts, "tmb-dev");
  expect(underDev).toMatchObject([difference, { check: "program tie" }]);
  expect(underDev[1]!.summary).toBe(`this project is tied to tmb ${OLD}, not to tmb-dev; its hooks and tools run tmb, except in Codex, which runs tmb-dev`);
});
