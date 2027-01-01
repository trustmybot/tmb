import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobCheck } from "../../../../src/cli/commands/doctor/botob-checks.ts";
import { oldBotobCheck, updateCheck } from "../../../../src/cli/commands/doctor/update-checks.ts";
import { LEFT_OUT_OF_QUICK_CHECKS } from "../../../../src/cli/commands/doctor/types.ts";
import { BotobCommand } from "../../../../src/cli/commands/botob.ts";
import { LookForUpdateCommand } from "../../../../src/cli/commands/look-for-update.ts";
import { PlaceCodeGraphCommand } from "../../../../src/cli/commands/place-code-graph.ts";
import { UpdateCommand } from "../../../../src/cli/commands/update.ts";
import type { BotobUpdatePorts } from "../../../../src/cli/program/index.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { openRecord } from "../../../lib/record.ts";
import { isProcessRunning, isStateFolderEntry, type LookOutcome, PLACE_BOTOB_VARIABLE, readJson, setUpdateMode, type SharedBotobOptions, type SharedBotobOutcome, Updater, type UpdaterOptions, writeJson } from "../../../../src/cli/updates/index.ts";

setDefaultTimeout(30_000);

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-update-")));
});

afterEach(() => rmSync(root, { force: true, recursive: true }));

const version = "1.0.0-dev.1";
const botobVersion = "0.1.0-dev.22.gh22";

function fixture(options: {
  outcome?: LookOutcome;
  env?: NodeJS.ProcessEnv;
  name?: string;
  channel?: "dev" | "rc" | null;
  compiled?: boolean;
  platform?: NodeJS.Platform;
  botob?: SharedBotobOutcome;
} = {}) {
  const name = options.name ?? "tmb-dev";
  const target = path.join(root, name);
  const stateDir = path.join(root, "state");
  const env: NodeJS.ProcessEnv = {
    HOME: root,
    TMB_STATE_DIR: stateDir,
    TMB_RELEASES_URL: "https://unused.example",
    TMB_CODE_GRAPH_RELEASES_URL: path.join(root, "no-release-repository"),
    ...options.env,
  };
  const out: string[] = [];
  const err: string[] = [];
  const calls: SharedBotobOptions[] = [];
  const started: (readonly string[])[] = [];
  const ports = {
    env,
    stdin: { isTTY: false },
    stdout: { write: (value: string) => out.push(value) },
    stderr: { write: (value: string) => err.push(value) },
    execPath: target,
    cwd: () => root,
    platform: options.platform ?? "darwin",
    main: options.compiled === false ? "/src/main.ts" : "/$bunfs/root/tmb",
  } as unknown as ProcessPorts;
  const install: UpdaterOptions = {
    version,
    target,
    stateDir,
    releasesUrl: "https://unused.example",
    releasesApi: "https://unused.example",
    enabled: env.TMB_NO_UPDATE !== "1",
    handedOver: env.TMB_HANDED_OVER === "1",
    program: { name, channel: options.channel === undefined ? "dev" : options.channel },
  };
  class FixtureUpdater extends Updater {
    override async check(): Promise<LookOutcome> {
      return options.outcome ?? { outcome: "current", version };
    }
  }
  const updater = new FixtureUpdater(install);
  class FixtureRuntime extends Runtime {
    override updaterOptions() { return install; }
    override updater() { return updater; }
  }
  const runtime = new FixtureRuntime(ports);
  const graph = { env, check: async () => null };
  const botob: BotobUpdatePorts = {
    update: async (request) => {
      calls.push(request);
      const outcome = options.botob ?? { status: request.checkOnly ? "available" : "installed", version: botobVersion };
      if (!request.checkOnly) writeJson(path.join(request.stateRoot, "shared-btb.json"), { ...outcome, at: "2026-12-31T00:00:00.000Z" });
      return outcome;
    },
    run: async (command) => {
      started.push(command);
      return { out: "BoToB's own line", err: "" };
    },
  };
  return {
    calls, started, out, err, runtime, target, stateDir,
    update: (args: string[] = []) => new UpdateCommand(runtime, graph, botob).run(args),
    look: () => new LookForUpdateCommand(runtime, graph, botob).run([]),
    place: (args: string[] = []) => new PlaceCodeGraphCommand(runtime, graph, botob).run(args),
  };
}

test.each(["current", "failed"] as const)("manual updates bring BoToB when the TMB channel is %s", async (outcome) => {
  const run = fixture({ outcome: outcome === "failed" ? { outcome, error: "channel unreachable" } : { outcome, version } });
  expect(await run.update()).toBe(outcome === "failed" ? 1 : 0);
  expect(run.calls).toHaveLength(1);
  expect(run.out.join("")).toContain(`Installed BoToB ${botobVersion}`);
});

test("a typed update names another btb that the PATH finds first once it changed BoToB, and --check and a background look do not", async () => {
  const shared = path.join(root, ".local", "bin");
  const cargo = path.join(root, ".cargo", "bin");
  for (const folder of [shared, cargo]) {
    mkdirSync(folder, { recursive: true, mode: 0o755 });
    writeFileSync(path.join(folder, "btb"), "not a program", { mode: 0o755 });
  }
  const run = fixture({ env: { PATH: [cargo, shared].join(path.delimiter) } });
  await run.look();
  expect(run.calls).toHaveLength(1);
  expect([...run.out, ...run.err]).toEqual([]);
  await run.update(["--check"]);
  expect(run.out.join("")).not.toContain(cargo);
  await run.update();
  expect(run.out.join("").split(`But the first \`btb\` on the PATH is another file, \`${path.join(cargo, "btb")}\``)).toHaveLength(2);
});

test("--check tells that BoToB is newer and writes nothing", async () => {
  const run = fixture();
  expect(await run.update(["--check"])).toBe(0);
  expect(run.calls).toHaveLength(1);
  expect(run.calls[0]?.checkOnly).toBe(true);
  expect(run.out.join("")).toContain(`BoToB ${botobVersion} is available`);
  expect(existsSync(path.join(run.stateDir, "botob-releases"))).toBe(false);
});

test.each<[string, NonNullable<Parameters<typeof fixture>[0]>]>([
  ["opt-out", { env: { TMB_NO_BOTOB_INSTALL: "1" } }],
  ["updates disabled", { env: { TMB_NO_UPDATE: "1" } }],
  ["handed-over build", { env: { TMB_HANDED_OVER: "1" } }],
  ["pinned program", { channel: null }],
  ["RC", { channel: "rc" }],
  ["source with custom URLs", { compiled: false }],
  ["role's own process", { env: { TMB_START_ID: "role" } }],
  ["unsupported platform", { platform: "linux" }],
])("%s skips managed discovery and installation", async (_, options) => {
  const run = fixture({ ...options, env: { ...options.env, [PLACE_BOTOB_VARIABLE]: "1" } });
  await run.update(["--check"]);
  await run.place();
  await run.look();
  await run.update();
  expect(run.calls).toHaveLength(0);
  expect(run.started).toHaveLength(0);
  expect([...run.out, ...run.err].join("")).not.toContain("BoToB");
  expect(existsSync(path.join(run.stateDir, "botob-releases"))).toBe(false);
});

test.each(["off", "notify"] as const)("background %s mode leaves BoToB alone", async (mode) => {
  const run = fixture();
  setUpdateMode(run.stateDir, mode);
  expect(await run.look()).toBe(0);
  expect(run.calls).toHaveLength(0);
});

test.each(["current", "failed"] as const)("a due auto look reports a BoToB failure separately when the TMB channel is %s", async (outcome) => {
  const failure = "Sign in to GitHub CLI with release access.";
  const run = fixture({ botob: { status: "problem", code: "gh_signed_out", passes: true, reason: failure }, outcome: outcome === "failed" ? { outcome, error: "channel unreachable" } : { outcome, version } });
  expect(await run.look()).toBe(0);
  expect(await run.look()).toBe(0);
  expect(run.calls).toHaveLength(1);
  expect(run.out).toEqual([]);
  expect(run.err).toEqual([]);
  expect(readJson(path.join(run.stateDir, "last-check.json"))).toMatchObject({ outcome, codeGraphError: expect.any(String) });
  const findings = [...updateCheck(run.runtime.doctorEnvironment(root)), ...botobCheck(run.runtime.doctorEnvironment(root))];
  expect(findings).toContainEqual(expect.objectContaining({ check: "BoToB", status: "warn", summary: expect.stringContaining(failure) }));
});

describe("after a problem that does not pass", () => {
  const MINUTE = 60_000;
  const failed = (passes: boolean, minutesAgo: number) => {
    const run = fixture();
    writeJson(path.join(run.stateDir, "botob-releases", "shared-btb.json"), {
      status: "problem", code: passes ? "release_unavailable" : "data_upgrade_failed", passes, reason: "The reason.", at: new Date(Date.now() - minutesAgo * MINUTE).toISOString(),
    });
    return run;
  };

  test.each([
    ["is left alone within the hour", false, 59, 0],
    ["is tried again after the hour", false, 61, 1],
    ["is tried when the outcome is dated in the future", false, -5, 1],
    ["is tried at once when the problem can pass", true, 1, 1],
  ])("in a look BoToB %s", async (_, passes, minutesAgo, tries) => {
    const run = failed(passes, minutesAgo);
    await run.look();
    expect(run.calls).toHaveLength(tries);
  });

  test("a typed command and the step of an install try at once", async () => {
    const run = failed(false, 1);
    await run.update();
    expect(run.calls).toHaveLength(1);
    expect(run.out.join("")).toContain(`Installed BoToB ${botobVersion}`);
    expect(await new BotobCommand(run.runtime, { update: async (request) => (run.calls.push(request), { status: "current", version: botobVersion }) }).run(["install"])).toBe(0);
    expect(run.calls).toHaveLength(2);
  });
});

test("a foreground BoToB failure leaves a successful update successful", async () => {
  const run = fixture({ botob: { status: "problem", code: "release_unavailable", passes: true, reason: "No GitHub release access." } });
  expect(await run.update()).toBe(0);
  expect(run.err.join("")).toContain("Could not install or update BoToB");
  expect(run.err.join("")).toContain("No GitHub release access.");
});

test("ordinary graph repairs skip BoToB", async () => {
  const run = fixture();
  await run.place();
  await run.place(["--newest"]);
  expect(run.started).toHaveLength(0);
});

test("the graph sample check skips BoToB even during a component handoff", async () => {
  const run = fixture({ env: { [PLACE_BOTOB_VARIABLE]: "1" } });
  await run.place(["--check", path.join(root, "missing-graph"), root]);
  expect(run.started).toHaveLength(0);
});

test("the step of an installer or an update runs `botob install` of this program and passes its words on", async () => {
  const run = fixture({ env: { [PLACE_BOTOB_VARIABLE]: "1" } });
  await run.place();
  expect(run.started).toEqual([[run.target, "botob", "install"]]);
  expect(run.out.join("")).toContain("BoToB's own line\n");
  expect(run.calls).toHaveLength(0);
  expect(isStateFolderEntry("botob-releases")).toBe(true);
});

test.skipIf(process.platform === "win32")("that step ends also when the process that waits for it is stopped", async () => {
  const pid = path.join(root, "pid");
  const done = path.join(root, "done");
  const target = path.join(root, "tmb-dev");
  writeFileSync(target, `#!/bin/sh\necho $$ > '${pid}.next'; mv '${pid}.next' '${pid}'\nwhile [ ! -e '${root}/go' ]; do sleep 0.05; done\necho "$* $TMB_PLACE_BOTOB" > '${done}'\n`, { mode: 0o755 });
  const program = path.resolve(import.meta.dir, "../../../../src/cli");
  const waiting = path.join(root, "waiting.ts");
  writeFileSync(waiting, `
    import { updateBotobAlone } from ${JSON.stringify(path.join(program, "program/index.ts"))};
    const runtime = { env: process.env, compiled: true, ports: { platform: "darwin" }, ownCommand: () => [${JSON.stringify(target)}], out() {}, err() {} };
    await updateBotobAlone({ active: true, channel: "dev", program: { name: "tmb-dev" } } as never, runtime as never);
  `);
  const caller = Bun.spawn([process.execPath, waiting], { env: { HOME: root, TMB_STATE_DIR: path.join(root, "state"), PATH: "/usr/bin:/bin", [PLACE_BOTOB_VARIABLE]: "1" }, detached: true });
  while (!existsSync(pid)) await Bun.sleep(10);
  process.kill(-caller.pid, "SIGTERM");
  await caller.exited;
  const step = Number(readFileSync(pid, "utf8"));
  expect(isProcessRunning(step)).toBe(true);
  writeFileSync(path.join(root, "go"), "");
  while (!existsSync(done) || readFileSync(done, "utf8") === "") await Bun.sleep(10);
  expect(readFileSync(done, "utf8")).toBe("botob install \n");
});

test.skipIf(process.platform === "win32")("self-replacement hands off the check once to the newly installed program", async () => {
  const newer = "1.0.0-dev.2";
  const run = fixture({ outcome: { outcome: "staged", version: newer } });
  const file = path.join(root, "downloaded");
  const executable = '#!/bin/sh\n[ "$1" = place-code-graph ] && [ "$2" = --newest ] && [ "$TMB_PLACE_BOTOB" = 1 ] || exit 1\nprintf "new install handles BoToB\\n"\n';
  writeFileSync(file, executable);
  mkdirSync(run.stateDir);
  writeFileSync(path.join(run.stateDir, "staged.json"), JSON.stringify({
    file, version: newer, from: version, channel: "dev", sha256: createHash("sha256").update(executable).digest("hex"),
  }));
  expect(await run.update()).toBe(0);
  expect(run.calls).toHaveLength(0);
  expect(run.out.join("").match(/new install handles BoToB/g)).toHaveLength(1);
  expect(readFileSync(run.target, "utf8")).toBe(executable);
});

test.skipIf(process.platform === "win32")("the installer asks for BoToB without failing on a BoToB problem", async () => {
  const executable = '#!/bin/sh\ncase "$1" in\n  --version) echo "tmb-dev 1.0.0-dev.1";;\n  place-code-graph) [ "$TMB_PLACE_BOTOB" = 1 ] && echo "Could not install or update BoToB" >&2; exit 0;;\nesac\n';
  const sha = createHash("sha256").update(executable).digest("hex");
  const downloads = path.join(root, "fixtures");
  mkdirSync(downloads);
  writeFileSync(path.join(downloads, "build"), executable);
  writeFileSync(path.join(downloads, "sums"), ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"].map((platform) => `${sha}  tmb-${platform}\n`).join(""));
  writeFileSync(path.join(downloads, "curl"), '#!/bin/sh\ncase "$2" in\n  */SHA256SUMS) cp "$TMB_TEST_DOWNLOADS/sums" "$4";;\n  */tmb-*) cp "$TMB_TEST_DOWNLOADS/build" "$4";;\n  *) exit 1;;\nesac\n', { mode: 0o700 });
  const installer = path.resolve(import.meta.dir, "../../../../scripts/install.sh");
  const child = Bun.spawn(["sh", installer], {
    env: {
      HOME: root, TMPDIR: root, PATH: downloads + ":/usr/bin:/bin",
      TMB_CHANNEL: "dev", TMB_NO_MODIFY_PATH: "1", TMB_TEST_DOWNLOADS: downloads,
      TMB_RELEASES_URL: "https://unused.example",
    },
    stdout: "pipe", stderr: "pipe",
  });
  const [out, err, status] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  expect(status).toBe(0);
  expect(out).toContain("Could not install or update BoToB");
  expect(err).toBe("");
  expect(existsSync(path.join(root, ".local", "bin", "tmb-dev"))).toBe(true);
});

test.each<[string, (folder: string) => void]>([
  ["cannot be entered", folder => { mkdirSync(folder, { recursive: true }); chmodSync(folder, 0); }],
  ["is a file", folder => { mkdirSync(path.dirname(folder), { recursive: true }); writeFileSync(folder, ""); }],
  ["is a link loop", folder => { mkdirSync(path.dirname(folder), { recursive: true }); symlinkSync(folder, folder); }],
])("doctor adds the BoToB folder to its other update findings when the managed folder %s", (_name, spoil) => {
  const run = fixture();
  const folder = path.join(run.stateDir, "botob-releases");
  const check = () => updateCheck(run.runtime.doctorEnvironment(root));
  mkdirSync(run.stateDir);
  writeFileSync(path.join(run.stateDir, "last-check.json"), JSON.stringify({ outcome: "failed", at: new Date().toISOString(), error: "channel unreachable" }));
  const others = check();
  expect(others).toHaveLength(2);
  spoil(folder);
  try {
    const found = check();
    expect(found.filter(({ check: name }) => name !== "BoToB folder")).toEqual(others);
    expect(found.filter(({ check: name }) => name === "BoToB folder")).toEqual([
      expect.objectContaining({ status: "warn", summary: expect.stringContaining(folder), fix: expect.objectContaining({ say: expect.stringContaining(`Repair ${JSON.stringify(folder)}`) }) }),
    ]);
  } finally {
    if (existsSync(folder)) chmodSync(folder, 0o700);
  }
});

test.each(["look", "update"] as const)("%s asks for no grant and remembers no folder, whatever a project's file still says of BoToB", async (command) => {
  openRecord({}, root).close();
  writeFileSync(path.join(root, ".tmb", "config.toml"), "[botob]\nenabled = false\n");
  const run = fixture({ env: { TMB_UNATTENDED: "1" } });
  await run[command]();
  expect(run.calls).toEqual([expect.objectContaining({ botobHome: path.join(root, ".btb"), stateRoot: path.join(run.stateDir, "botob-releases") })]);
  for (const name of ["services", "botob-home.json", "last-activation.json"]) expect(existsSync(path.join(run.stateDir, "botob-releases", name))).toBe(false);
});

describe("doctor", () => {
  test("names an old pin and build that are left, with what stands in the way", () => {
    const run = fixture();
    const env = () => run.runtime.doctorEnvironment(root);
    const found = (over: Partial<ReturnType<typeof env>> = {}) => oldBotobCheck({ ...env(), ...over }, { arch: "arm64" });
    expect(found()).toEqual([]);
    const pin = path.join(root, ".btb.tmb-active.json");
    const build = path.join(run.stateDir, "botob-releases", `${botobVersion}-arm64`);
    mkdirSync(build, { recursive: true, mode: 0o700 });
    writeFileSync(pin, "{}");
    expect(found()).toEqual([expect.objectContaining({
      status: "warn", details: [pin, build], summary: expect.stringContaining("~/.local/bin/btb"), fix: { say: expect.stringContaining("`tmb-dev update` removes them") },
    })]);
    expect(found({ platform: "linux" })).toEqual([]);
    expect(LEFT_OUT_OF_QUICK_CHECKS.has(found()[0]!.check)).toBe(true);
  });
});

test.each(["botob-home.json", "last-activation.json"])("doctor names both BoToB folders and the way to move when %s names another one", (record) => {
  const run = fixture({ platform: "darwin" });
  const folder = path.join(run.stateDir, "botob-releases");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const write = (botobHome: string) => writeFileSync(path.join(folder, record), JSON.stringify({ status: "activated", version: botobVersion, botobHome, at: new Date().toISOString() }), { mode: 0o600 });
  const found = () => updateCheck(run.runtime.doctorEnvironment(root)).filter(({ check }) => check.startsWith("BoToB"));
  write(path.join(root, ".btb"));
  expect(found()).toEqual([]);
  write(path.join(root, "separate"));
  expect(found()).toEqual([expect.objectContaining({ check: "BoToB folder", status: "warn" })]);
  for (const part of [path.join(root, "separate"), path.join(root, ".btb"), "BTB_HOME", path.join(folder, record)]) expect(JSON.stringify(found())).toContain(part);
});
