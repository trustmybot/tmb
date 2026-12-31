import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { stageBotobRelease, type BotobReleaseOptions } from "../../../../src/cli/updates/index.ts";

setDefaultTimeout(30_000);

const VERSION = "0.1.0-dev.22.gh22";
const COMMIT = "1804c7b987457991dd2594dacc9e2d98b8def1fb";
const ARCHIVE = "btb-darwin-arm64.tar.gz";
const TOKEN = "not-a-real-token";
const SHA256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function nativeHeader(cpu = 0x0100000c): Buffer {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(cpu, 4);
  bytes.writeUInt32LE(2, 12);
  return bytes;
}

function tarRecord(name: string, bytes: Buffer, type = "0"): Buffer {
  const header = Buffer.alloc(512);
  header.write(name);
  header.write(bytes.length.toString(8).padStart(11, "0"), 124);
  header.fill(32, 148, 156);
  header.write(type, 156);
  header.write("ustar\0" + "00", 257);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512)]);
}

function archiveOf(...entries: Buffer[]): Buffer {
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

function fixtureRelease(version = VERSION, options: {
  archive?: Buffer;
  checksum?: string;
  commit?: string;
  draft?: boolean;
  prerelease?: boolean;
  archiveName?: string;
  includeSums?: boolean;
  archiveDigest?: boolean;
} = {}) {
  const archive = options.archive ?? archiveOf(tarRecord("btb", nativeHeader()), tarRecord("LICENSE.md", Buffer.from("License")));
  const archiveName = options.archiveName ?? ARCHIVE;
  const sums = Buffer.from((options.checksum ?? SHA256(archive)) + "  " + archiveName + "\n");
  return {
    archive,
    sums,
    release: {
      tag_name: "v" + version,
      target_commitish: options.commit ?? COMMIT,
      draft: options.draft ?? false,
      prerelease: options.prerelease ?? true,
      assets: [
        {
          name: archiveName, id: 22, size: archive.length, state: "uploaded",
          digest: options.archiveDigest === false ? null : "sha256:" + SHA256(archive),
        },
        ...(options.includeSums === false ? [] : [
          { name: "SHA256SUMS", id: 21, size: sums.length, state: "uploaded", digest: "sha256:" + SHA256(sums) },
        ]),
      ],
    },
  };
}

type Runner = NonNullable<Parameters<typeof stageBotobRelease>[1]>;
type Command = Parameters<Runner>;
type FixtureOptions = {
  build?: ReturnType<typeof fixtureRelease>;
  pages?: unknown;
  failure?: "listing" | "download";
  runtime?: Record<string, unknown>;
  dirtyProbe?: boolean;
  afterProbe?: (file: string, operation: string) => Promise<void>;
  capabilities?: unknown;
  blockProbe?: () => Promise<void>;
};

let root: string;
let stateRoot: string;
let options: BotobReleaseOptions;
let fakeGh: string;
let standalone: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "tmb-botob-stage-test-"));
  stateRoot = path.join(root, "managed");
  fakeGh = path.join(root, "gh");
  standalone = path.join(root, "btb");
  await writeFile(fakeGh, "#!/bin/sh\nprintf '%s' \"$FAKE_RELEASE_PAGES\"\n", { mode: 0o700 });
  await writeFile(standalone, "standalone sentinel");
  await mkdir(path.join(root, "live"));
  await writeFile(path.join(root, "live", "btb.sqlite3"), "live sentinel");
  options = {
    stateRoot, channel: "dev", platform: "darwin", arch: "arm64",
    env: { PATH: root, GH_TOKEN: TOKEN, GH_DEBUG: "api", BTB_HOME: path.join(root, "live"), HOME: root },
  };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function harness(inputs: FixtureOptions = {}) {
  const build = inputs.build ?? fixtureRelease();
  const calls: Command[] = [];
  const run: Runner = async (file, args, settings) => {
    calls.push([file, args, settings]);
    if (file === fakeGh && args.some(arg => arg.includes("releases?"))) {
      if (inputs.failure === "listing") throw new Error("offline " + TOKEN);
      return Buffer.from(JSON.stringify(inputs.pages ?? [[build.release]]));
    }
    if (file === fakeGh) {
      if (inputs.failure === "download") throw new Error("auth denied " + TOKEN);
      return args.some(arg => arg.endsWith("/21")) ? build.sums : build.archive;
    }
    await inputs.afterProbe?.(file, args[0]!);
    if (args[0] === "capabilities") {
      if (inputs.dirtyProbe) await writeFile(path.join(settings.cwd!, "created"), "");
      await inputs.blockProbe?.();
      return Buffer.from(JSON.stringify({
        version: 1, result: "capabilities",
        capabilities: inputs.capabilities ?? ["binding", "service_receipts"],
      }));
    }
    return Buffer.from(JSON.stringify({
      version: 1, result: "runtime", store: { state: "absent" }, server: { state: "absent" },
      compatibility: { client_store: "not_applicable", server_store: "not_applicable" },
      client: { version: build.release.tag_name.slice(1), build_id: COMMIT, supported_schema: 14 },
      ...inputs.runtime,
    }));
  };
  return { run, calls };
}

async function expectLiveFilesUntouched(): Promise<void> {
  expect(await readFile(standalone, "utf8")).toBe("standalone sentinel");
  expect(await readdir(path.join(root, "live"))).toEqual(["btb.sqlite3"]);
  expect(await readFile(path.join(root, "live", "btb.sqlite3"), "utf8")).toBe("live sentinel");
}

describe("managed BoToB release staging", () => {
  test("reports the highest published platform version across pages without downloading in check-only mode", async () => {
    const { run, calls } = harness({
      pages: [
        [
          fixtureRelease("0.1.0-dev.9.gh999").release,
          fixtureRelease("0.1.0-dev.010.gh101").release,
          fixtureRelease("0.2.0-dev.1.gh102", { archiveName: "btb-darwin-x64.tar.gz" }).release,
        ],
        [fixtureRelease("0.3.0-dev.1", { draft: true }).release, fixtureRelease().release],
      ],
    });
    expect(await stageBotobRelease({ ...options, checkOnly: true }, run)).toEqual({ status: "available", version: VERSION });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toEqual([
      "api", "repos/trustmybot/botob-core/releases?per_page=100", "--hostname", "github.com", "--paginate", "--slurp",
    ]);
    expect(calls[0]?.[2].env).toMatchObject({ GH_TOKEN: TOKEN, GH_DEBUG: "", GH_PROMPT_DISABLED: "1" });
    expect(await readdir(root)).not.toContain("managed");
  });

  test("selects the newest platform version across release channels", async () => {
    for (const [version, prerelease] of [["0.1.0", false], ["0.2.0-rc.1", true]] as const) {
      const { run } = harness({ pages: [[fixtureRelease().release, fixtureRelease(version, { prerelease }).release]] });
      expect(await stageBotobRelease({ ...options, checkOnly: true }, run)).toEqual({ status: "available", version });
    }
  });

  test("stages the named build from one listing and returns the latest platform version", async () => {
    const version = "0.1.0-dev.21.gh21";
    const build = fixtureRelease(version);
    const { run, calls } = harness({
      build,
      pages: [[build.release, fixtureRelease("0.2.0", { archiveName: "btb-darwin-x64.tar.gz" }).release], [fixtureRelease().release]],
    });
    expect(await stageBotobRelease({ ...options, version }, run)).toMatchObject({
      status: "staged", version, newestWhenChosen: VERSION,
    });
    expect(calls.filter(([, args]) => args.some(arg => arg.includes("releases?")))).toHaveLength(1);
    expect(await stageBotobRelease({ ...options, version: "0.0.1" }, run)).toMatchObject({
      status: "problem", reason: expect.stringContaining("not published"),
    });
    expect(calls.at(-1)?.[1][1]).toContain("releases?");
  });

  test("holds a named selection until a release strictly outranks its threshold", async () => {
    const version = "0.1.0-dev.21.gh21";
    const chosen = harness({ build: fixtureRelease(version) });
    expect(await stageBotobRelease({ ...options, version }, chosen.run)).toMatchObject({ status: "staged", version });
    const namedSelection = { version, newestWhenChosen: VERSION };
    const samePrecedence = fixtureRelease(VERSION + "+other");
    const held = harness({ build: samePrecedence });
    expect(await stageBotobRelease({ ...options, namedSelection }, held.run))
      .toEqual({ status: "held", version: VERSION + "+other" });
    expect(held.calls).toHaveLength(1);
    const latest = fixtureRelease("0.1.0");
    const available = harness({ build: latest });
    expect(await stageBotobRelease({ ...options, checkOnly: true, namedSelection }, available.run))
      .toEqual({ status: "available", version: "0.1.0" });
    expect(available.calls).toHaveLength(1);
  });

  test.each(["missing executable", "changed executable hash", "invalid metadata"])(
    "keeps other staged versions when the named selection has a %s", async fault => {
      const version = "0.1.0-dev.21.gh21";
      const namedSelection = { version, newestWhenChosen: VERSION };
      const chosen = await stageBotobRelease({ ...options, version }, harness({ build: fixtureRelease(version) }).run);
      const other = await stageBotobRelease(options, harness().run);
      if (chosen.status !== "staged" || other.status !== "staged") throw new Error("Could not stage fixture");
      if (fault === "missing executable") await rm(chosen.executable);
      if (fault === "changed executable hash") {
        const bytes = await readFile(chosen.executable);
        bytes[bytes.length - 1] = 1;
        await writeFile(chosen.executable, bytes);
      }
      if (fault === "invalid metadata") await writeFile(path.join(path.dirname(chosen.executable), "release.json"), "{}");

      const { run, calls } = harness({ build: fixtureRelease("0.1.0") });
      for (const checkOnly of [true, false]) {
        expect(await stageBotobRelease({ ...options, checkOnly, namedSelection }, run))
          .toMatchObject({ status: "problem", version, reason: expect.stringContaining("missing or damaged") });
      }
      expect(calls).toHaveLength(0);
      expect((await readFile(other.executable)).equals(nativeHeader())).toBe(true);
    },
  );

  test("a damaged latest copy must be moved aside before it can be restaged", async () => {
    const { run, calls } = harness();
    const chosen = await stageBotobRelease({ ...options, version: VERSION }, run);
    if (chosen.status !== "staged") throw new Error("Could not stage fixture");
    await rm(chosen.executable);

    const namedSelection = { version: VERSION, newestWhenChosen: VERSION };
    const namedCheck = await stageBotobRelease({ ...options, namedSelection }, run);
    const latestInstall = await stageBotobRelease(options, run);
    expect(latestInstall).toMatchObject({ status: "problem", version: VERSION });
    expect(calls.filter(([, args]) => args.some(arg => arg.includes("/assets/")))).toHaveLength(2);
    for (const result of [namedCheck, latestInstall]) {
      expect(result).toMatchObject({
        status: "problem", version: VERSION,
        reason: expect.stringContaining("move only the affected version-and-architecture directory outside managed BoToB state"),
      });
    }

    const moved = path.join(root, "damaged-copy");
    await rename(path.dirname(chosen.executable), moved);
    expect(await stageBotobRelease({ ...options, version: VERSION }, run))
      .toMatchObject({ status: "staged", version: VERSION, executable: chosen.executable });
    expect((await readFile(chosen.executable)).equals(nativeHeader())).toBe(true);
    expect(await readdir(moved)).toEqual(["release.json"]);
    await expectLiveFilesUntouched();
  });

  test("reads a paginated response from the configured GitHub CLI without invoking a shell on its inputs", async () => {
    expect(await stageBotobRelease({
      ...options,
      checkOnly: true,
      env: { ...options.env, FAKE_RELEASE_PAGES: JSON.stringify([[fixtureRelease().release]]) },
    })).toEqual({ status: "available", version: VERSION });
  });

  test("selects the Intel asset when asked for an Intel build", async () => {
    const { run } = harness({ pages: [[
      fixtureRelease("0.2.0", { archiveName: "btb-darwin-arm64.tar.gz" }).release,
      fixtureRelease("0.1.0-dev.21.gh21", { archiveName: "btb-darwin-x64.tar.gz" }).release,
    ]] });
    expect(await stageBotobRelease({ ...options, arch: "x64", checkOnly: true }, run))
      .toEqual({ status: "available", version: "0.1.0-dev.21.gh21" });
  });

  test("skips opt-out, disabled updates, and unsupported channels and platforms before touching disk or running gh", async () => {
    const { run, calls } = harness();
    for (const override of [
      { disabled: true }, { env: { ...options.env, TMB_NO_UPDATE: "1" } }, { channel: "rc" },
      { channel: "stable" }, { arch: "ia32" }, { platform: "linux" },
    ] satisfies Partial<BotobReleaseOptions>[]) {
      expect(await stageBotobRelease({ ...options, ...override }, run)).toMatchObject({ status: "skipped" });
    }
    expect(calls).toHaveLength(0);
    expect(await readdir(root)).not.toContain("managed");
  });

  test("skips direct staging and discovery when managed BoToB is opted out", async () => {
    const { run, calls } = harness();
    for (const checkOnly of [false, true]) {
      expect(await stageBotobRelease({
        ...options, checkOnly, env: { ...options.env, TMB_NO_BOTOB_INSTALL: "1" },
      }, run)).toMatchObject({ status: "skipped" });
    }
    expect(calls).toHaveLength(0);
    expect(await readdir(root)).not.toContain("managed");
  });

  test("reports missing GitHub CLI, offline release discovery and denied asset access without leaking subprocess details", async () => {
    expect(await stageBotobRelease({ ...options, env: {} })).toMatchObject({ status: "problem", reason: expect.stringContaining("GitHub CLI") });
    for (const failure of ["listing", "download"] as const) {
      const { run } = harness({ failure });
      const result = await stageBotobRelease(options, run);
      expect(result).toMatchObject({ status: "problem", reason: expect.stringContaining(failure === "listing" ? "network access" : "SHA256SUMS") });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    }
    expect(await readdir(root)).not.toContain("managed");
  });

  test("reports an invalid latest release without silently staging an older release", async () => {
    for (const latest of [
      fixtureRelease(VERSION, { commit: "dev" }),
      fixtureRelease(VERSION, { includeSums: false }),
    ]) {
      const { run, calls } = harness({ pages: [[fixtureRelease("0.1.0-dev.9").release, latest.release]] });
      expect(await stageBotobRelease(options, run)).toMatchObject({ status: "problem", reason: expect.stringContaining("metadata") });
      expect(calls).toHaveLength(1);
    }
    const { run } = harness({ pages: { releases: [] } });
    expect(await stageBotobRelease(options, run)).toMatchObject({ status: "problem", reason: expect.stringContaining("metadata") });
  });

  test("refuses a checksum mismatch, duplicate executable, nonregular member and mismatched architecture before probes", async () => {
    for (const [optionsForBuild, failure] of [
      [{ checksum: "0".repeat(64) }, "checksum does not match"],
      [{ archive: archiveOf(tarRecord("btb", nativeHeader()), tarRecord("btb", nativeHeader())) }, "invalid layout"],
      [{ archive: archiveOf(tarRecord("btb", Buffer.alloc(0), "2")) }, "invalid layout"],
      [{ archive: archiveOf(tarRecord("btb", nativeHeader(0x01000007))) }, "different platform"],
    ] as const) {
      const { run, calls } = harness({ build: fixtureRelease(VERSION, optionsForBuild) });
      expect(await stageBotobRelease(options, run)).toMatchObject({ status: "problem", version: VERSION, reason: expect.stringContaining(failure) });
      expect(calls).toHaveLength(3);
    }
    expect(await readdir(root)).not.toContain("managed");
  });

  test("preserves prior staged copies when candidate runtime identity, capabilities or isolation fails", async () => {
    const priorVersion = "0.1.0-dev.21.gh21";
    const prior = harness({ build: fixtureRelease(priorVersion) });
    const installed = await stageBotobRelease(options, prior.run);
    expect(installed).toMatchObject({ status: "staged", version: priorVersion });
    for (const invalid of [
      { runtime: { client: { version: VERSION, build_id: "a".repeat(40), supported_schema: 14 } } },
      { runtime: { client: { version: "0.1.0", build_id: COMMIT, supported_schema: 14 } } },
      { runtime: { server: { state: "active" } } },
      { runtime: { store: { state: "present" } } },
      { capabilities: "binding" },
      { dirtyProbe: true },
    ] satisfies FixtureOptions[]) {
      const { run } = harness(invalid);
      expect(await stageBotobRelease(options, run)).toMatchObject({ status: "problem", version: VERSION, reason: expect.stringContaining("isolated") });
      expect(await readdir(stateRoot)).toEqual([priorVersion + "-arm64"]);
    }
    await expectLiveFilesUntouched();
  });

  test("rejects a capabilities probe that writes beside the candidate and stops before runtime", async () => {
    const priorVersion = "0.1.0-dev.21.gh21";
    const prior = harness({ build: fixtureRelease(priorVersion) });
    const binary = path.join(stateRoot, priorVersion + "-arm64", "btb");
    expect(await stageBotobRelease(options, prior.run)).toMatchObject({ status: "staged", executable: binary });

    const { run, calls } = harness({ afterProbe: async (file, operation) => {
      if (operation === "capabilities") await writeFile(path.join(path.dirname(file), "cache"), "cache");
    } });
    expect(await stageBotobRelease(options, run)).toMatchObject({ status: "problem", reason: expect.stringContaining("isolated") });
    expect(calls.slice(3).map(([, args]) => args[0])).toEqual(["capabilities"]);
    expect(await readdir(stateRoot)).toEqual([priorVersion + "-arm64"]);
    expect((await readFile(binary)).equals(nativeHeader())).toBe(true);
    await expectLiveFilesUntouched();
  });

  test("rejects a runtime probe that changes or replaces the candidate", async () => {
    const changed = nativeHeader();
    changed[31] = 1;
    const mutations = [
      (file: string) => writeFile(file, changed),
      async (file: string) => {
        const replacement = path.join(path.dirname(file), "replacement");
        await writeFile(replacement, nativeHeader(), { mode: 0o700 });
        await rename(replacement, file);
      },
    ];
    for (const mutate of mutations) {
      const { run } = harness({ afterProbe: async (file, operation) => {
        if (operation === "runtime") await mutate(file);
      } });
      expect(await stageBotobRelease(options, run)).toMatchObject({ status: "problem", reason: expect.stringContaining("isolated") });
      expect(await readdir(stateRoot)).toEqual([]);
    }
    await expectLiveFilesUntouched();
  });

  test("publishes only the binary and release metadata after isolated probes and reuses the verified copy", async () => {
    const { run, calls } = harness();
    const destination = path.join(stateRoot, VERSION + "-arm64");
    const executable = path.join(destination, "btb");
    const staged = { status: "staged", version: VERSION, executable } as const;
    expect(await stageBotobRelease(options, run)).toEqual(staged);
    expect((await readdir(destination)).sort()).toEqual(["btb", "release.json"]);
    expect((await stat(destination)).mode & 0o777).toBe(0o700);
    expect((await readFile(executable)).equals(nativeHeader())).toBe(true);
    expect(JSON.parse(await readFile(path.join(destination, "release.json"), "utf8"))).toMatchObject({
      version: VERSION, commit: COMMIT, archiveId: 22, checksumId: 21, arch: "arm64",
    });

    expect(calls.slice(1, 3).map(([, args]) => args)).toEqual([21, 22].map(id => [
      "api", "repos/trustmybot/botob-core/releases/assets/" + id, "--hostname", "github.com", "-H", "Accept: application/octet-stream",
    ]));
    expect(calls.slice(3).map(([, args]) => args)).toEqual([["capabilities", "--json"], ["runtime", "--json"]]);
    for (const [file, , probe] of calls.slice(3)) {
      expect(path.isAbsolute(file)).toBe(true);
      expect(path.dirname(file)).toBe(path.dirname(probe.cwd!));
      expect(probe.env).toEqual({ HOME: probe.cwd, BTB_HOME: probe.cwd, TMPDIR: probe.cwd, PATH: "/usr/bin:/bin" });
      expect(probe.timeout).toBeGreaterThan(0);
      expect(probe.maxBuffer).toBeGreaterThan(0);
    }

    const repeat = harness();
    expect(await stageBotobRelease(options, repeat.run)).toEqual(staged);
    expect(repeat.calls).toHaveLength(1);
    await writeFile(executable, Buffer.concat([nativeHeader(), Buffer.from("changed")]));
    expect(await stageBotobRelease(options, repeat.run)).toMatchObject({ status: "problem", reason: expect.stringContaining("staged") });
    expect(repeat.calls).toHaveLength(2);
    await expectLiveFilesUntouched();
  });

  test("publishes one complete copy when two callers finish verification together", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    let reachedProbe = 0;
    const fixtures = harness({ blockProbe: async () => {
      if (++reachedProbe === 2) resolve();
      await promise;
    } });
    const results = await Promise.all([
      stageBotobRelease(options, fixtures.run), stageBotobRelease(options, fixtures.run),
    ]);
    expect(reachedProbe).toBe(2);
    const destination = path.join(stateRoot, VERSION + "-arm64");
    const staged = { status: "staged", version: VERSION, executable: path.join(destination, "btb") } as const;
    expect(results).toEqual([staged, staged]);
    expect(await readdir(stateRoot)).toEqual([VERSION + "-arm64"]);
    expect((await readdir(destination)).sort()).toEqual(["btb", "release.json"]);
    await expectLiveFilesUntouched();
  });
});
