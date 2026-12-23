// Two tmb programs and Codex's one entry for all projects: only init changes the program that entry
// names, a refresh after an update never does, and doctor names a host that runs another program.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById, HOST_ADAPTERS, type HostAdapter } from "../../../src/adapters/index.ts";
import { hostFilesChecks, programTieCheck } from "../../../src/cli/commands/doctor/wiring-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";
import { wiredProgramAt } from "../../../src/cli/updates/index.ts";
import { openProjectStore, readSettings, type Store, tiedProgram } from "../../../src/engine/index.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
isolateCodexHome();

type Program = "tmb" | "tmb-dev";
type HostId = "claude-code" | "codex";

const OLD = "1.0.0";
const NEW = "1.1.0";
const BOTH: HostId[] = ["claude-code", "codex"];
const commandOf = (program: Program) => [`/opt/bin/${program}`];

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-shared-entry-")));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function newProject(name: string): string {
  const dir = path.join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  return dir;
}

function withStore<T>(dir: string, use: (store: Store) => T): T {
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** Runs `<program> init` in the project on a machine with these hosts, in this order. */
async function init(dir: string, program: Program, hosts: readonly HostId[], version = OLD): Promise<void> {
  const adapters = hosts.map((id) => Object.assign(Object.create(adapterById(id)!), { detect: () => ({ installed: true }) }) as HostAdapter);
  await runInit({ projectDir: dir, tmbCommand: commandOf(program), program: { name: program, version }, adapters, flags: {}, out: () => {} });
}

/** A session start answered by `program` at `version`: what its refresh says. */
const start = (dir: string, program: Program, version: string) => refreshProject({ projectDir: dir, program: { name: program, version }, tmbCommand: commandOf(program), adapters: HOST_ADAPTERS });

const configFile = () => path.join(process.env.CODEX_HOME!, "config.toml");
const hooksFile = () => path.join(process.env.CODEX_HOME!, "hooks.json");
const entry = () => [configFile(), hooksFile()].map((file) => readFileSync(file, "utf8"));
const programIn = (text: string) => [...new Set(text.match(/\/opt\/bin\/tmb[-\w]*/g))].map((file) => path.basename(file)).join();

/** The program each part of the project runs. */
function programs(dir: string) {
  return {
    claude: path.basename(adapterById("claude-code")!.wiredCommand!(dir)?.[0] ?? "none"),
    codex: entry().map(programIn).join("+"),
    tie: withStore(dir, tiedProgram)?.program,
    wired: wiredProgramAt(dir, HOST_ADAPTERS)?.program,
    push: programIn(readFileSync(path.join(dir, ".git", "hooks", "pre-push"), "utf8")),
  };
}

/** What `<program> doctor` says of the project's host files and program tie, where it is not fine. */
function doctor(dir: string, program: Program) {
  const env = { program: { name: program, channel: "stable" }, version: OLD, stateDir: path.join(root, "state"), tmbCommand: commandOf(program), adapters: HOST_ADAPTERS, isRunning: () => false } as unknown as DoctorEnv;
  return withStore(dir, (store) => {
    const settings = readSettings(store);
    return [...hostFilesChecks(env, dir, { store, settings }), ...programTieCheck(env, dir, store, settings)].filter((finding) => finding.status !== "ok");
  });
}

for (const order of [BOTH, [...BOTH].reverse()]) {
  test(`an update never takes the entry from the program another project's init set, with hosts in the order ${order.join(", ")}`, async () => {
    const [mixed, other] = [newProject("mixed"), newProject("other")];
    await init(mixed, "tmb", order);
    await init(other, "tmb-dev", ["codex"]);
    const mine = { claude: "tmb", codex: "tmb-dev+tmb-dev", tie: "tmb", wired: "tmb", push: "tmb" };
    expect(programs(mixed)).toEqual(mine);

    const before = entry();
    const line = start(mixed, "tmb", NEW);
    expect(line).toStartWith(`tmb refreshed this project's host files from tmb ${OLD} to ${NEW}:`);
    expect(entry()).toEqual(before);
    expect(programs(mixed)).toEqual(mine);
    // The mixed project's own Codex sessions run tmb-dev, whose refresh leaves the project to tmb.
    expect(start(mixed, "tmb-dev", NEW)).toBeNull();
    expect(programs(mixed)).toEqual(mine);

    await init(mixed, "tmb", order, NEW);
    expect(programs(mixed)).toEqual({ ...mine, codex: "tmb+tmb" });
  });
}

test("an update of the program the entry names refreshes it, once, from a project with one host or two", async () => {
  for (const hosts of [["codex"], BOTH] as HostId[][]) {
    const dir = newProject(`on-${hosts.length}`);
    await init(dir, "tmb-dev", hosts);
    const wired = entry();
    const hooks = JSON.parse(wired[1]!);
    delete hooks.hooks.SubagentStop;
    writeFileSync(hooksFile(), JSON.stringify(hooks));
    expect(start(dir, "tmb-dev", NEW)).toContain(`from tmb-dev ${OLD} to ${NEW}: `);
    expect(JSON.parse(entry()[1]!)).toEqual(JSON.parse(wired[1]!));
    const after = entry();
    expect(start(dir, "tmb-dev", NEW)).toBeNull();
    expect(entry()).toEqual(after);
  }
});

test("a project whose only host is Codex follows the entry at its next session start, at the same version too", async () => {
  const [dir, other] = [newProject("codex-only"), newProject("other")];
  await init(dir, "tmb", ["codex"]);
  await init(other, "tmb-dev", ["codex"]);
  expect(programs(dir)).toMatchObject({ codex: "tmb-dev+tmb-dev", tie: "tmb", wired: "tmb-dev", push: "tmb" });
  expect(start(dir, "tmb", NEW)).toBeNull();
  const before = entry();
  expect(start(dir, "tmb-dev", OLD)).toContain(`from tmb ${OLD} to tmb-dev ${OLD}`);
  expect(programs(dir)).toMatchObject({ tie: "tmb-dev", push: "tmb-dev" });
  expect(entry()).toEqual(before);
  expect(doctor(dir, "tmb-dev")).toEqual([]);
});

test("an entry whose server and hooks run two programs is left by the refresh, named by doctor and settled by a plain init", async () => {
  const dir = newProject("mixed");
  await init(dir, "tmb", BOTH);
  for (const file of [hooksFile(), configFile()]) {
    writeFileSync(file, readFileSync(file, "utf8").replaceAll("/opt/bin/tmb", "/opt/bin/tmb-dev"));
    const before = entry();
    expect(before.map(programIn)).toContain("tmb");
    start(dir, "tmb", file === configFile() ? "1.2.0" : NEW);
    expect(entry()).toEqual(before);
    expect(JSON.stringify(doctor(dir, "tmb"))).toContain("sets both, for every project that uses them");
    await init(dir, "tmb", BOTH);
    expect(entry().map(programIn)).toEqual(["tmb", "tmb"]);
    expect(doctor(dir, "tmb")).toEqual([]);
  }
});

test("doctor names the host that runs another program than the project is tied to, and what settles it, under either program", async () => {
  const [dir, other] = [newProject("mixed"), newProject("other")];
  await init(dir, "tmb", BOTH);
  expect(doctor(dir, "tmb")).toEqual([]);
  await init(other, "tmb-dev", ["codex"]);
  const difference = {
    summary: "Codex runs tmb-dev in this project, not tmb, the program the project is tied to",
    details: ["projects share Codex's entry, so the last init in any of them sets its program for all"],
    fix: { say: "`tmb init` to run tmb in Codex for every project on that entry, or `tmb-dev init` to move this project to tmb-dev" },
  };
  expect(doctor(dir, "tmb")).toMatchObject([difference]);
  const underDev = doctor(dir, "tmb-dev");
  expect(underDev).toMatchObject([difference, { check: "program tie" }]);
  expect(underDev[1]!.summary).toBe(`this project is tied to tmb ${OLD}, not to tmb-dev; its hooks and tools run tmb, except in Codex, which runs tmb-dev`);

  await init(dir, "tmb-dev", BOTH);
  expect(programs(dir)).toEqual({ claude: "tmb-dev", codex: "tmb-dev+tmb-dev", tie: "tmb-dev", wired: "tmb-dev", push: "tmb-dev" });
  expect(doctor(dir, "tmb-dev")).toEqual([]);
});
