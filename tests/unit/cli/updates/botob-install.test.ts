import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BotobCommand } from "../../../../src/cli/commands/botob.ts";
import { updateCheck } from "../../../../src/cli/commands/doctor/update-checks.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { BOTOB_RELEASES_DIR, type BotobReleaseOptions, type BotobReleaseResult, compareVersions, readBotobSelection, type stageBotobRelease, updateBotob, Updater, type UpdaterOptions } from "../../../../src/cli/updates/index.ts";

setDefaultTimeout(30_000);

const earlier = "0.1.0-dev.21.gh21";
const latest = "0.1.0-dev.22.gh22";
const next = "0.1.0";
let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-botob-install-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function stagedFiles(managedRoot: string, version: string) {
  const arch = process.arch;
  const directory = path.join(managedRoot, `${version}-${arch}`);
  const executable = path.join(directory, "btb");
  const metadata = path.join(directory, "release.json");
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(arch === "arm64" ? 0x0100000c : 0x01000007, 4);
  bytes.writeUInt32LE(2, 12);
  mkdirSync(directory, { recursive: true });
  writeFileSync(executable, bytes, { mode: 0o700 });
  writeFileSync(metadata, JSON.stringify({
    version, arch, commit: "a".repeat(40), archiveId: 22, checksumId: 21,
    archiveDigest: null, checksumDigest: null,
    executableSha256: createHash("sha256").update(bytes).digest("hex"),
  }));
  return { executable, metadata };
}

function fixture({
  env = {},
  reported = latest,
  beforeStage,
}: {
  env?: NodeJS.ProcessEnv;
  reported?: string;
  beforeStage?: () => Promise<void>;
} = {}) {
  const stateDir = path.join(root, "state");
  const managedRoot = path.join(stateDir, BOTOB_RELEASES_DIR);
  const target = path.join(root, "tmb-dev");
  const out: string[] = [];
  const err: string[] = [];
  const requests: BotobReleaseOptions[] = [];
  const ports = {
    env: { HOME: root, ...env },
    stdout: { write: (value: string) => out.push(value) },
    stderr: { write: (value: string) => err.push(value) },
    execPath: target,
    cwd: () => root,
    platform: "darwin",
    main: "/$bunfs/root/tmb",
  } as unknown as ProcessPorts;
  const install: UpdaterOptions = {
    version: "1.0.0-dev.1", target, stateDir, releasesUrl: "https://unused.example",
    releasesApi: "https://unused.example", enabled: true, program: { name: "tmb-dev", channel: "dev" },
  };
  class FixtureRuntime extends Runtime {
    override updaterOptions() { return install; }
    override updater() { return new Updater(install); }
  }
  const runtime = new FixtureRuntime(ports);
  const stage: typeof stageBotobRelease = async (request): Promise<BotobReleaseResult> => {
    requests.push(request);
    await beforeStage?.();
    const version = request.version ?? reported;
    if (request.version !== undefined && ![earlier, latest, reported].includes(version)) {
      return { status: "problem", version, reason: "Missing fixture release" };
    }
    if (request.namedSelection && compareVersions(version, request.namedSelection.newestWhenChosen) <= 0) {
      return { status: "held", version };
    }
    if (request.checkOnly) return { status: "available", version };
    const { executable } = stagedFiles(request.stateRoot, version);
    return {
      status: "staged", version, executable,
      ...(request.version === undefined ? {} : { newestWhenChosen: reported }),
    };
  };
  return {
    out, err, requests, managedRoot,
    run: (...args: string[]) => new BotobCommand(runtime, stage).run(args),
    update: (checkOnly = false) => updateBotob(runtime.updater(), runtime, { checkOnly }, stage),
    selection: () => readBotobSelection(managedRoot),
    doctor: () => updateCheck(runtime.doctorEnvironment(root)),
  };
}

test("a named install accepts a v-prefixed version and holds it across update processes", async () => {
  const install = fixture();
  expect(await install.run("install", "v" + earlier)).toBe(0);
  expect(install.requests[0]?.version).toBe(earlier);
  expect(install.selection()).toEqual({ version: earlier, newestWhenChosen: latest });
  const restarted = fixture();
  expect(await restarted.update(true)).toBe(0);
  expect(restarted.requests[0]).toMatchObject({ checkOnly: true, namedSelection: { version: earlier, newestWhenChosen: latest } });
  expect(restarted.out.join("")).toContain(`BoToB ${earlier} was chosen by name`);
  expect(restarted.out.join("")).toContain(`BoToB ${latest} is the latest published`);
  expect(await restarted.update()).toBe(0);
  expect(restarted.selection()).toEqual({ version: earlier, newestWhenChosen: latest });
  expect(restarted.doctor()).toContainEqual(expect.objectContaining({
    summary: expect.stringContaining(`BoToB ${earlier} was chosen by name`),
  }));
});

test.each(["missing executable", "damaged executable", "invalid metadata"])("doctor warns about a named selection with %s", async fault => {
  const install = fixture();
  expect(await install.run("install", earlier)).toBe(0);
  const { executable, metadata } = stagedFiles(install.managedRoot, earlier);
  if (fault === "missing executable") rmSync(executable);
  if (fault === "damaged executable") writeFileSync(executable, "damaged");
  if (fault === "invalid metadata") writeFileSync(metadata, "{}");

  const findings = install.doctor();
  expect(findings).toContainEqual(expect.objectContaining({
    status: "warn", summary: expect.stringContaining(earlier),
    fix: expect.objectContaining({
      say: expect.stringContaining("move only the affected version-and-architecture directory outside managed BoToB state"),
    }),
  }));
  expect(findings.filter(finding => finding.status === "ok").map(finding => finding.summary).join("\n")).not.toContain(earlier);
  expect(install.selection()).toEqual({ version: earlier, newestWhenChosen: latest });
});

test("a newer release is reported before it replaces the named selection", async () => {
  expect(await fixture().run("install", earlier)).toBe(0);
  const update = fixture({ reported: next });
  expect(await update.update(true)).toBe(0);
  expect(update.out.join("")).toContain(`BoToB ${next} is available`);
  expect(update.selection()).toEqual({ version: earlier, newestWhenChosen: latest });
  expect(await update.update()).toBe(0);
  expect(update.selection()).toEqual({ version: next });
});

test("naming the selected version records a new threshold and unversioned install returns to latest", async () => {
  expect(await fixture().run("install", earlier)).toBe(0);
  const manage = fixture({ reported: next });
  expect(await manage.run("install", earlier)).toBe(0);
  expect(manage.selection()).toEqual({ version: earlier, newestWhenChosen: next });
  expect(await manage.run("install")).toBe(0);
  expect(manage.requests.at(-1)?.namedSelection).toBeUndefined();
  expect(manage.selection()).toEqual({ version: next });
});

test("a failed or busy install preserves the prior selection", async () => {
  expect(await fixture().run("install", earlier)).toBe(0);
  const missing = fixture();
  expect(await missing.run("install", "0.0.1")).toBe(1);
  expect(missing.err.join("")).toContain("Missing fixture release");
  expect(missing.selection()).toEqual({ version: earlier, newestWhenChosen: latest });

  const stageGate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const automatic = fixture({
    reported: next,
    beforeStage: async () => {
      entered.resolve();
      await stageGate.promise;
    },
  });
  const pending = automatic.update();
  await entered.promise;
  try {
    const concurrent = fixture();
    expect(await concurrent.run("install", earlier)).toBe(1);
    expect(concurrent.err.join("")).toContain("Another process");
    expect(concurrent.requests).toHaveLength(0);
    expect(concurrent.selection()).toEqual({ version: earlier, newestWhenChosen: latest });
  } finally {
    stageGate.resolve();
    await pending;
  }
  expect(automatic.selection()).toEqual({ version: next });
});

test.each(["TMB_NO_BOTOB_INSTALL", "TMB_NO_UPDATE"])("named commands respect %s", async key => {
  const disabled = fixture({ env: { [key]: "1" } });
  expect(await disabled.run("install", earlier)).toBe(1);
  expect(await disabled.run("install")).toBe(1);
  expect(disabled.requests).toHaveLength(0);
  expect(existsSync(disabled.managedRoot)).toBe(false);
});

test("invalid versions and extra arguments fail before staging", async () => {
  const invalid = fixture();
  for (const version of ["../../btb", "0.1.0-dev.021", "00.1.0", "vv0.1.0", "0.1.0\n"]) {
    await expect(invalid.run("install", version)).rejects.toThrow("Name a published BoToB version");
  }
  await expect(invalid.run("install", earlier, latest)).rejects.toThrow("takes one version");
  expect(invalid.requests).toHaveLength(0);
  expect(existsSync(invalid.managedRoot)).toBe(false);
});
