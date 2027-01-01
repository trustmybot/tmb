import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { findBotobRelease, type RunCommand, runCommand, withVerifiedBotob } from "../../../../src/cli/updates/botob-release.ts";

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

type Command = Parameters<RunCommand>;
type FixtureOptions = {
  build?: ReturnType<typeof fixtureRelease>;
  pages?: unknown;
  failure?: "listing" | "download";
  runtime?: Record<string, unknown>;
  dirtyProbe?: boolean;
  afterProbe?: (file: string, operation: string) => Promise<void>;
  capabilities?: unknown;
};

let root: string;
let downloads: string;
let options: Parameters<typeof findBotobRelease>[0];
let fakeGh: string;
let standalone: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "tmb-botob-release-test-"));
  downloads = path.join(root, "downloads");
  fakeGh = path.join(root, "gh");
  standalone = path.join(root, "btb");
  await writeFile(fakeGh, "#!/bin/sh\nprintf '%s' \"$FAKE_RELEASE_PAGES\"\n", { mode: 0o700 });
  await writeFile(standalone, "standalone sentinel");
  await mkdir(path.join(root, "live"));
  await writeFile(path.join(root, "live", "btb.sqlite3"), "live sentinel");
  options = { arch: "arm64", env: { PATH: root, GH_TOKEN: TOKEN, GH_DEBUG: "api", BTB_HOME: path.join(root, "live"), HOME: root } };
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function harness(inputs: FixtureOptions = {}) {
  const build = inputs.build ?? fixtureRelease();
  const calls: Command[] = [];
  const run: RunCommand = async (file, args, settings) => {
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

/** Finds the newest release and runs `use` on its checked program. */
async function verify(run: RunCommand, use: (executable: string) => Promise<unknown> = async () => undefined) {
  const found = await findBotobRelease(options, run);
  if (found.status !== "found") throw new Error(`No release was found: ${found.code}`);
  return withVerifiedBotob(found, downloads, use, run);
}

describe("the newest BoToB release", () => {
  const versionFrom = async (run: RunCommand, arch = options.arch) => {
    const found = await findBotobRelease({ ...options, arch }, run);
    return found.status === "found" ? found.release.version : found.code;
  };

  test("is the highest published one for this Mac across pages, and finding it downloads nothing", async () => {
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
    expect(await versionFrom(run)).toBe(VERSION);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toEqual([
      "api", "repos/trustmybot/botob-core/releases?per_page=100", "--hostname", "github.com", "--paginate", "--slurp",
    ]);
    expect(calls[0]?.[2].env).toMatchObject({ GH_TOKEN: TOKEN, GH_DEBUG: "", GH_PROMPT_DISABLED: "1" });
  });

  test("may be of any release channel", async () => {
    for (const [version, prerelease] of [["0.1.0", false], ["0.2.0-rc.1", true]] as const) {
      expect(await versionFrom(harness({ pages: [[fixtureRelease().release, fixtureRelease(version, { prerelease }).release]] }).run)).toBe(version);
    }
  });

  test("is read from the GitHub CLI on the PATH, without a shell for its inputs", async () => {
    options.env = { ...options.env, FAKE_RELEASE_PAGES: JSON.stringify([[fixtureRelease().release]]) };
    expect(await versionFrom(runCommand)).toBe(VERSION);
  });

  test("is the Intel one for an Intel Mac", async () => {
    const { run } = harness({ pages: [[
      fixtureRelease("0.2.0", { archiveName: "btb-darwin-arm64.tar.gz" }).release,
      fixtureRelease("0.1.0-dev.21.gh21", { archiveName: "btb-darwin-x64.tar.gz" }).release,
    ]] });
    expect(await versionFrom(run, "x64")).toBe("0.1.0-dev.21.gh21");
  });

  test("is not replaced by an older one when its metadata is invalid", async () => {
    for (const latest of [fixtureRelease(VERSION, { commit: "dev" }), fixtureRelease(VERSION, { includeSums: false })]) {
      const { run, calls } = harness({ pages: [[fixtureRelease("0.1.0-dev.9").release, latest.release]] });
      expect(await versionFrom(run)).toBe("release_unavailable");
      expect(calls).toHaveLength(1);
    }
    for (const pages of [{ releases: [] }, [[]]]) expect(await versionFrom(harness({ pages }).run)).toBe("release_unavailable");
  });

  test("is not found without the GitHub CLI or a connection", async () => {
    expect(await versionFrom(harness({ failure: "listing" }).run)).toBe("release_unavailable");
    options.env = {};
    expect(await versionFrom(harness().run)).toBe("gh_missing");
  });
});

describe("the download of a release", () => {
  test("says nothing of a failed command", async () => {
    const error = await verify(harness({ failure: "download" }).run).catch((thrown: unknown) => thrown);
    expect(error).toMatchObject({ code: "release_unavailable" });
    expect(String(error)).not.toContain(TOKEN);
  });

  test("is refused before it runs with another checksum, a second program, a link or another architecture", async () => {
    for (const [optionsForBuild, message] of [
      [{ checksum: "0".repeat(64) }, "checksum does not match"],
      [{ archive: archiveOf(tarRecord("btb", nativeHeader()), tarRecord("btb", nativeHeader())) }, "invalid layout"],
      [{ archive: archiveOf(tarRecord("btb", Buffer.alloc(0), "2")) }, "invalid layout"],
      [{ archive: archiveOf(tarRecord("btb", nativeHeader(0x01000007))) }, "different platform"],
    ] as const) {
      const { run, calls } = harness({ build: fixtureRelease(VERSION, optionsForBuild) });
      await expect(verify(run)).rejects.toThrow(message);
      expect(calls).toHaveLength(3);
    }
    expect(await readdir(root)).not.toContain("downloads");
  });

  test("is refused, and gone, when its identity, capabilities or isolation is not as it must be", async () => {
    const changed = nativeHeader();
    changed[31] = 1;
    for (const invalid of [
      { runtime: { client: { version: VERSION, build_id: "a".repeat(40), supported_schema: 14 } } },
      { runtime: { client: { version: "0.1.0", build_id: COMMIT, supported_schema: 14 } } },
      { runtime: { server: { state: "active" } } },
      { runtime: { store: { state: "present" } } },
      { capabilities: "binding" },
      { dirtyProbe: true },
      { afterProbe: async (file, operation) => { if (operation === "runtime") await writeFile(file, changed); } },
      { afterProbe: async (file, operation) => {
        if (operation !== "runtime") return;
        const replacement = path.join(path.dirname(file), "replacement");
        await writeFile(replacement, nativeHeader(), { mode: 0o700 });
        await rename(replacement, file);
      } },
    ] satisfies FixtureOptions[]) {
      await expect(verify(harness(invalid).run)).rejects.toMatchObject({ code: "program_unusable" });
      expect(await readdir(downloads)).toEqual([]);
    }
    await expectLiveFilesUntouched();
  });

  test("that writes beside itself when asked for its capabilities is asked nothing more", async () => {
    const { run, calls } = harness({ afterProbe: async (file, operation) => {
      if (operation === "capabilities") await writeFile(path.join(path.dirname(file), "cache"), "cache");
    } });
    await expect(verify(run)).rejects.toThrow("isolated");
    expect(calls.slice(3).map(([, args]) => args[0])).toEqual(["capabilities"]);
  });

  test("is checked alone in a folder of its own and handed on, and is gone afterwards", async () => {
    const { run, calls } = harness();
    let used = "";
    await verify(run, async (executable) => {
      used = executable;
      expect((await readFile(executable)).equals(nativeHeader())).toBe(true);
    });
    expect(path.dirname(path.dirname(used))).toBe(downloads);
    expect(await readdir(downloads)).toEqual([]);
    expect(calls.slice(1, 3).map(([, args]) => args)).toEqual([21, 22].map(id => [
      "api", "repos/trustmybot/botob-core/releases/assets/" + id, "--hostname", "github.com", "-H", "Accept: application/octet-stream",
    ]));
    expect(calls.slice(3).map(([, args]) => args)).toEqual([["capabilities", "--json"], ["runtime", "--json"]]);
    for (const [file, , probe] of calls.slice(3)) {
      expect(path.dirname(file)).toBe(path.dirname(probe.cwd!));
      expect(probe.env).toEqual({ HOME: probe.cwd, BTB_HOME: probe.cwd, TMPDIR: probe.cwd, PATH: "/usr/bin:/bin" });
      expect(probe.timeout).toBeGreaterThan(0);
      expect(probe.maxBuffer).toBeGreaterThan(0);
    }
    await expectLiveFilesUntouched();
  });
});
