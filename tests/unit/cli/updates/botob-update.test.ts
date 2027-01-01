import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { updateCheck } from "../../../../src/cli/commands/doctor/update-checks.ts";
import { LookForUpdateCommand } from "../../../../src/cli/commands/look-for-update.ts";
import { PlaceCodeGraphCommand } from "../../../../src/cli/commands/place-code-graph.ts";
import { UpdateCommand } from "../../../../src/cli/commands/update.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { openRecord } from "../../../lib/record.ts";
import { type BotobReleaseOptions, type BotobReleaseResult, isStateFolderEntry, lastBotobUpdate, type LookOutcome, PLACE_BOTOB_VARIABLE, readJson, setUpdateMode, Updater, type UpdaterOptions } from "../../../../src/cli/updates/index.ts";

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
  botobProblem?: string;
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
  const calls: BotobReleaseOptions[] = [];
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
  const stage = async (request: BotobReleaseOptions): Promise<BotobReleaseResult> => {
    calls.push(request);
    if (options.botobProblem) return { status: "problem", version: botobVersion, reason: options.botobProblem };
    if (request.checkOnly) return { status: "available", version: botobVersion };
    const executable = path.join(request.stateRoot, botobVersion, "btb");
    mkdirSync(path.dirname(executable), { recursive: true });
    writeFileSync(executable, "staged candidate", { mode: 0o700 });
    return { status: "staged", version: botobVersion, executable };
  };
  return {
    calls, out, err, runtime, target, stateDir,
    update: (args: string[] = []) => new UpdateCommand(runtime, graph, stage).run(args),
    look: () => new LookForUpdateCommand(runtime, graph, stage).run([]),
    place: (args: string[] = []) => new PlaceCodeGraphCommand(runtime, graph, stage).run(args),
  };
}

test.each(["current", "failed"] as const)("manual updates check BoToB when the TMB channel is %s", async (outcome) => {
  const run = fixture({ outcome: outcome === "failed" ? { outcome, error: "channel unreachable" } : { outcome, version } });
  expect(await run.update()).toBe(outcome === "failed" ? 1 : 0);
  expect(run.calls).toHaveLength(1);
  expect(run.out.join("")).toContain(`BoToB ${botobVersion} is verified and staged`);
  expect(lastBotobUpdate(run.stateDir)).toMatchObject({ status: "staged", version: botobVersion });
});

test("manual discovery reports BoToB without downloading, probing or writing component state", async () => {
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
  ["unsupported platform", { platform: "linux" }],
])("%s skips managed discovery and installation", async (_, options) => {
  const run = fixture({ ...options, env: { ...options.env, [PLACE_BOTOB_VARIABLE]: "1" } });
  await run.update(["--check"]);
  await run.place();
  await run.look();
  expect(run.calls).toHaveLength(0);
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
  const run = fixture({ botobProblem: failure, outcome: outcome === "failed" ? { outcome, error: "channel unreachable" } : { outcome, version } });
  expect(await run.look()).toBe(0);
  expect(await run.look()).toBe(0);
  expect(run.calls).toHaveLength(1);
  expect(run.out).toEqual([]);
  expect(run.err).toEqual([]);
  expect(readJson(path.join(run.stateDir, "last-check.json"))).toMatchObject({ outcome, codeGraphError: expect.any(String) });
  const findings = updateCheck(run.runtime.doctorEnvironment(root));
  expect(findings).toContainEqual(expect.objectContaining({ summary: expect.stringContaining(failure) }));
});

test("a foreground BoToB failure leaves a successful update successful", async () => {
  const run = fixture({ botobProblem: "No GitHub release access." });
  expect(await run.update()).toBe(0);
  expect(run.err.join("")).toContain("Could not stage managed BoToB");
  expect(run.err.join("")).toContain("No GitHub release access.");
});

test("ordinary graph repairs skip BoToB", async () => {
  const run = fixture();
  await run.place();
  await run.place(["--newest"]);
  expect(run.calls).toHaveLength(0);
});

test("the graph sample check skips BoToB even during a component handoff", async () => {
  const run = fixture({ env: { [PLACE_BOTOB_VARIABLE]: "1" } });
  await run.place(["--check", path.join(root, "missing-graph"), root]);
  expect(run.calls).toHaveLength(0);
});

test.each([false, true])("installation stages independently with project integration set to %s", async (enabled) => {
  mkdirSync(path.join(root, ".tmb"));
  writeFileSync(path.join(root, ".tmb", "config.toml"), `[botob]\nenabled = ${enabled}\n`);
  const live = path.join(root, "standalone");
  mkdirSync(live);
  writeFileSync(path.join(live, "btb"), "standalone");
  writeFileSync(path.join(live, "btb.sqlite3"), "live store");
  const run = fixture({ env: { [PLACE_BOTOB_VARIABLE]: "1", BTB_HOME: live, PATH: live } });
  expect(await run.place()).toBe(1);
  expect(run.calls).toHaveLength(1);
  expect(run.calls[0]?.stateRoot).toBe(path.join(run.stateDir, "botob-releases"));
  expect(isStateFolderEntry("botob-releases")).toBe(true);
  expect(isStateFolderEntry(".btb")).toBe(false);
  expect(readFileSync(path.join(live, "btb"), "utf8")).toBe("standalone");
  expect(readFileSync(path.join(live, "btb.sqlite3"), "utf8")).toBe("live store");
  expect(lastBotobUpdate(run.stateDir)).toMatchObject({ status: "staged", version: botobVersion });
  expect(run.out.join("")).toContain("TMB activates it automatically");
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

test.skipIf(process.platform === "win32")("the installer requests managed staging without failing on a BoToB problem", async () => {
  const executable = '#!/bin/sh\ncase "$1" in\n  --version) echo "tmb-dev 1.0.0-dev.1";;\n  place-code-graph) [ "$TMB_PLACE_BOTOB" = 1 ] && echo "Could not stage managed BoToB" >&2; exit 0;;\nesac\n';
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
  expect(out).toContain("Could not stage managed BoToB");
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

test.each(["look", "update", "place"] as const)("%s only stages: it runs no BoToB, asks for no grant and remembers no folder", async (command) => {
  openRecord({ botob: { enabled: true } }, root).close();
  const shared = path.join(root, ".local", "bin", "btb");
  mkdirSync(path.dirname(shared), { recursive: true });
  writeFileSync(shared, `#!/bin/sh\ntouch '${root}/ran'\n`, { mode: 0o755 });
  const run = fixture({ env: { [PLACE_BOTOB_VARIABLE]: "1", TMB_UNATTENDED: "1" } });
  await run[command]();
  expect(lastBotobUpdate(run.stateDir)).toMatchObject({ status: "staged", version: botobVersion });
  expect(existsSync(path.join(root, "ran"))).toBe(false);
  expect(existsSync(path.join(root, ".btb.tmb-active.json"))).toBe(false);
  for (const name of ["services", "botob-home.json", "last-activation.json"]) expect(existsSync(path.join(run.stateDir, "botob-releases", name))).toBe(false);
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
