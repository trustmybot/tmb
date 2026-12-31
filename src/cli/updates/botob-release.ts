import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { type Channel, checksumOf, compareVersions } from "./release-channel.ts";

const REPO = "repos/trustmybot/botob-core";
const CHECKSUM_FILE = "SHA256SUMS";
const TAR_BLOCK = 512;
const MAX_RELEASE_LIST = 8 * 1024 * 1024;
const MAX_ARCHIVE = 16 * 1024 * 1024;
const MAX_EXPANDED_ARCHIVE = 32 * 1024 * 1024;
const MAX_JSON = 64 * 1024;
const GITHUB_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;
const OBJECT_ID = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const MACH_CPU_TYPE = { arm64: 0x0100000c, x64: 0x01000007 };
const ARCHIVE_MEMBERS = new Set(["btb", "LICENSE.md", "NOTICE"]);

type MacArchitecture = keyof typeof MACH_CPU_TYPE;
type JsonObject = Record<string, unknown>;
type Asset = { id: number; size: number; digest: string | null };
type Release = { version: string; commit: string; archive: Asset; checksums: Asset };
type CommandOptions = {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeout: number;
  maxBuffer: number;
};
type RunCommand = (executable: string, args: readonly string[], options: CommandOptions) => Promise<Buffer>;

export type BotobReleaseOptions = {
  stateRoot: string;
  channel: Channel;
  env?: NodeJS.ProcessEnv;
  disabled?: boolean;
  checkOnly?: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
  version?: string;
  namedSelection?: { version: string; newestWhenChosen: string };
};

export type BotobReleaseResult =
  | { status: "available"; version: string }
  | { status: "staged"; version: string; executable: string; newestWhenChosen?: string }
  | { status: "held"; version: string }
  | { status: "skipped"; reason: string }
  | { status: "problem"; reason: string; version?: string };

class ReleaseProblem extends Error {}

const execFileAsync = promisify(execFile);

const runCommand: RunCommand = async (file, args, options) =>
  (await execFileAsync(file, args, { ...options, encoding: "buffer", killSignal: "SIGKILL" })).stdout;

function jsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as JsonObject;
}

function taggedVersion(tag: unknown): string | null {
  return typeof tag === "string" && tag.startsWith("v") ? botobVersionOf(tag) : null;
}

export function botobVersionOf(text: string): string | null {
  if (text.length > 120) return null;
  const version = text.startsWith("v") ? text.slice(1) : text;
  const parsed = SEMVER.exec(version);
  if (!parsed || parsed[0] !== version) return null;
  const prerelease = parsed[4]?.split(".") ?? [];
  if (prerelease.some(part => /^0\d+$/.test(part))) return null;
  return version;
}

function compareReleaseVersions(left: string, right: string): number {
  const numericParts = (version: string) => (version.split("+", 1)[0] ?? "").split(/[.-]/);
  const hasLargePart = (version: string) =>
    numericParts(version).some(part => /^\d+$/.test(part) && !Number.isSafeInteger(Number(part)));
  return hasLargePart(left) || hasLargePart(right) ? Bun.semver.order(left, right) : compareVersions(left, right);
}

function matchingAsset(assets: readonly JsonObject[], name: string, limit: number): Asset {
  const matches = assets.filter(asset => asset.name === name);
  const asset = matches[0];
  if (matches.length !== 1 || !asset || (asset.state !== undefined && asset.state !== "uploaded")
    || typeof asset.id !== "number" || !Number.isSafeInteger(asset.id) || asset.id < 1
    || typeof asset.size !== "number" || !Number.isSafeInteger(asset.size) || asset.size < 1 || asset.size > limit) {
    throw new Error("Invalid release asset");
  }
  const digest = asset.digest;
  if (digest != null && (typeof digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(digest))) {
    throw new Error("Invalid release asset digest");
  }
  return { id: asset.id, size: asset.size, digest: typeof digest === "string" ? digest.slice(7) : null };
}

function platformReleases(list: Buffer, archiveName: string) {
  const pages: unknown = JSON.parse(list.toString("utf8"));
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error("Invalid release listing");
  const matches = [];
  for (const entry of pages.flat()) {
    const release = jsonObject(entry);
    const version = taggedVersion(release.tag_name);
    if (release.draft === true || !version) continue;
    if (release.draft !== false || !Array.isArray(release.assets)) throw new Error("Invalid release metadata");
    const assets = release.assets.map(jsonObject);
    if (assets.some(asset => asset.name === archiveName)) matches.push({ version, release, assets });
  }
  matches.sort((left, right) => compareReleaseVersions(right.version, left.version)
    || right.version.localeCompare(left.version, "en"));
  return matches;
}

function releaseMetadata(match: ReturnType<typeof platformReleases>[number], archiveName: string): Release {
  const commit = match.release.target_commitish;
  if (typeof commit !== "string" || !OBJECT_ID.test(commit)) throw new Error("Release commit is not pinned");
  return {
    version: match.version,
    commit,
    archive: matchingAsset(match.assets, archiveName, MAX_ARCHIVE),
    checksums: matchingAsset(match.assets, CHECKSUM_FILE, MAX_JSON),
  };
}

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function tarString(header: Buffer, start: number, end: number): string {
  return header.subarray(start, end).toString("latin1").split("\0", 1)[0] ?? "";
}

function unpackExecutable(compressed: Buffer): Buffer {
  const archive = gunzipSync(compressed, { maxOutputLength: MAX_EXPANDED_ARCHIVE });
  const seen = new Set<string>();
  let executable: Buffer | undefined;
  for (let offset = 0; offset + TAR_BLOCK <= archive.length;) {
    const header = archive.subarray(offset, offset + TAR_BLOCK);
    if (header.every(byte => byte === 0)) {
      const padding = archive.subarray(offset);
      if (executable && padding.length >= 2 * TAR_BLOCK && padding.every(byte => byte === 0)) return executable;
      break;
    }
    const name = tarString(header, 0, 100);
    const sizeField = tarString(header, 124, 136).trim();
    const checksumField = tarString(header, 148, 156).trim();
    const checksum = header.reduce((sum, byte, index) => sum + (index >= 148 && index < 156 ? 32 : byte), 0);
    const type = header[156];
    if (tarString(header, 257, 263) !== "ustar" || !ARCHIVE_MEMBERS.has(name) || seen.has(name)
      || header.subarray(345, 500).some(byte => byte !== 0)
      || (type !== 0 && type !== 48) || !/^[0-7]+$/.test(sizeField)
      || !/^[0-7]+$/.test(checksumField) || Number.parseInt(checksumField, 8) !== checksum) {
      throw new Error("Unexpected tar entry");
    }
    const size = Number.parseInt(sizeField, 8);
    const contentStart = offset + TAR_BLOCK;
    offset = contentStart + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
    if (offset > archive.length) break;
    seen.add(name);
    if (name === "btb") executable = archive.subarray(contentStart, contentStart + size);
  }
  throw new Error("Missing or incomplete btb archive entry");
}

function hasArchitecture(bytes: Buffer, arch: MacArchitecture): boolean {
  return bytes.length >= 32 && bytes.readUInt32LE(0) === 0xfeedfacf
    && bytes.readUInt32LE(4) === MACH_CPU_TYPE[arch] && bytes.readUInt32LE(12) === 2;
}

async function probeCandidate(probeRoot: string, bytes: Buffer, release: Release, run: RunCommand): Promise<void> {
  const executable = path.join(probeRoot, "btb");
  const probeHome = path.join(probeRoot, "home");
  const env = { HOME: probeHome, BTB_HOME: probeHome, TMPDIR: probeHome, PATH: "/usr/bin:/bin" };
  const paths = [probeRoot, probeHome, executable];
  await mkdir(probeHome, { mode: 0o700 });
  await writeFile(executable, bytes, { mode: 0o700, flag: "wx" });
  const original = await Promise.all(paths.map(file => lstat(file)));
  const query = async (operation: string): Promise<JsonObject> => {
    const output = await run(executable, [operation, "--json"], {
      cwd: probeHome, env, timeout: PROBE_TIMEOUT_MS, maxBuffer: MAX_JSON,
    });
    const result = jsonObject(JSON.parse(output.toString("utf8")));
    if (result.version !== 1 || result.result !== operation) throw new Error("Invalid isolated probe response");

    const after = await Promise.all(paths.map(file => lstat(file)));
    const samePaths = after.every((entry, i) => {
      const before = original[i]!;
      return entry.dev === before.dev && entry.ino === before.ino && entry.mode === before.mode;
    });
    const entries = await readdir(probeRoot);
    if (!samePaths || after[2]!.size !== bytes.length || entries.length !== 2
      || !entries.includes("btb") || !entries.includes("home") || (await readdir(probeHome)).length !== 0
      || !(await readFile(executable)).equals(bytes)) {
      throw new Error("The isolated probe changed its files");
    }
    return result;
  };

  try {
    const { capabilities } = await query("capabilities");
    if (!Array.isArray(capabilities) || !capabilities.every(value => typeof value === "string" && value.length > 0)) {
      throw new Error("Invalid capabilities");
    }
    const runtime = await query("runtime");
    const client = jsonObject(runtime.client);
    const compatibility = jsonObject(runtime.compatibility);
    if (client.version !== release.version || client.build_id !== release.commit
      || typeof client.supported_schema !== "number" || !Number.isSafeInteger(client.supported_schema) || client.supported_schema < 1
      || jsonObject(runtime.store).state !== "absent" || jsonObject(runtime.server).state !== "absent"
      || compatibility.client_store !== "not_applicable" || compatibility.server_store !== "not_applicable") {
      throw new Error("Unexpected candidate identity or runtime");
    }
  } catch {
    throw new ReleaseProblem("The archived BoToB client failed its isolated capability or runtime check.");
  }
}

function fileErrorIs(error: unknown, ...codes: string[]): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && codes.includes(error.code);
}

function stagedDirectory(stateRoot: string, version: string, arch: MacArchitecture): string {
  return path.resolve(stateRoot, version + "-" + arch);
}

function readStagedExecutable(dir: string, version: string, arch: MacArchitecture, release?: Release): string | null {
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error("Invalid stage directory");
  } catch (error) {
    if (fileErrorIs(error, "ENOENT")) return null;
    throw new ReleaseProblem("The managed BoToB staging location is unavailable.");
  }

  const executable = path.join(dir, "btb");
  const metadata = path.join(dir, "release.json");
  try {
    const metadataStat = lstatSync(metadata);
    const executableStat = lstatSync(executable);
    if (!metadataStat.isFile() || metadataStat.size > MAX_JSON || !executableStat.isFile()
      || executableStat.size > MAX_EXPANDED_ARCHIVE || (executableStat.mode & 0o100) === 0) throw new Error("Invalid staged files");
    const saved = jsonObject(JSON.parse(readFileSync(metadata, "utf8")));
    if (saved.version !== version || saved.arch !== arch || !isStoredReleaseMetadata(saved)) {
      throw new Error("Invalid staged release metadata");
    }
    if (release && (saved.commit !== release.commit || saved.archiveId !== release.archive.id
      || saved.checksumId !== release.checksums.id || saved.archiveDigest !== release.archive.digest
      || saved.checksumDigest !== release.checksums.digest)) throw new Error("Staged release metadata changed");
    const file = readFileSync(executable);
    if (!hasArchitecture(file, arch) || hash(file) !== saved.executableSha256) throw new Error("Staged executable changed");
    return executable;
  } catch {
    throw new ReleaseProblem("The staged BoToB copy failed verification. " + restoreBotobSelection);
  }
}

function isStoredReleaseMetadata(saved: JsonObject): boolean {
  const isAssetId = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const isSha256 = (value: unknown) => typeof value === "string" && SHA256.test(value);
  const isAssetDigest = (value: unknown) => value === null || isSha256(value);
  return typeof saved.commit === "string" && OBJECT_ID.test(saved.commit)
    && isAssetId(saved.archiveId) && isAssetId(saved.checksumId)
    && isAssetDigest(saved.archiveDigest) && isAssetDigest(saved.checksumDigest)
    && isSha256(saved.executableSha256);
}

export const restoreBotobSelection = "Restore the verified files or move only the affected version-and-architecture directory outside managed BoToB state. Then run `tmb-dev botob install <version>` to verify and stage that release. Omit the version to select the latest. Either command refuses to overwrite a damaged copy.";

export function stagedBotobProblem(stateRoot: string, version: string, arch: string = process.arch): string | null {
  const problem = "The selected staged BoToB copy is missing or damaged.";
  if (botobVersionOf(version) !== version || (arch !== "arm64" && arch !== "x64")) return problem;
  try {
    return readStagedExecutable(stagedDirectory(stateRoot, version, arch), version, arch) ? null : problem;
  } catch {
    return problem;
  }
}

async function fetchAsset(gh: string, asset: Asset, env: NodeJS.ProcessEnv, name: string, run: RunCommand): Promise<Buffer> {
  try {
    const bytes = await run(gh, ["api", REPO + "/releases/assets/" + asset.id,
      "--hostname", "github.com", "-H", "Accept: application/octet-stream"], {
      env, timeout: GITHUB_TIMEOUT_MS, maxBuffer: asset.size,
    });
    if (bytes.length !== asset.size || (asset.digest !== null && hash(bytes) !== asset.digest)) {
      throw new Error("Unexpected release asset");
    }
    return bytes;
  } catch {
    throw new ReleaseProblem("Could not download or verify BoToB release asset " + name + ".");
  }
}

async function stageRelease(gh: string, release: Release, options: {
  stateRoot: string;
  arch: MacArchitecture;
  archiveName: string;
  env: NodeJS.ProcessEnv;
}, run: RunCommand): Promise<string> {
  const { stateRoot, arch, archiveName, env } = options;
  const staging = path.resolve(stateRoot);
  const destination = stagedDirectory(staging, release.version, arch);
  const existing = readStagedExecutable(destination, release.version, arch, release);
  if (existing) return existing;

  const sums = await fetchAsset(gh, release.checksums, env, CHECKSUM_FILE, run);
  const expected = checksumOf(sums.toString("utf8"), archiveName);
  if (!expected || !SHA256.test(expected)) throw new ReleaseProblem("BoToB SHA256SUMS is missing the platform checksum.");
  const archive = await fetchAsset(gh, release.archive, env, archiveName, run);
  if (hash(archive) !== expected) throw new ReleaseProblem("BoToB archive checksum does not match SHA256SUMS.");

  let bytes: Buffer;
  try {
    bytes = unpackExecutable(archive);
  } catch {
    throw new ReleaseProblem("BoToB archive has an invalid layout or no regular root btb executable.");
  }
  if (!hasArchitecture(bytes, arch)) throw new ReleaseProblem("BoToB archive contains an executable for a different platform.");

  await mkdir(staging, { recursive: true, mode: 0o700 });
  const probeRoot = await mkdtemp(path.join(staging, ".probe-"));
  try {
    await probeCandidate(probeRoot, bytes, release, run);
  } finally {
    await rm(probeRoot, { recursive: true, force: true });
  }

  const temporary = await mkdtemp(path.join(staging, ".stage-"));
  try {
    const executable = path.join(temporary, "btb");
    await writeFile(executable, bytes, { mode: 0o700, flag: "wx" });
    await writeFile(path.join(temporary, "release.json"), JSON.stringify({
      version: release.version,
      commit: release.commit,
      archiveId: release.archive.id,
      checksumId: release.checksums.id,
      archiveDigest: release.archive.digest,
      checksumDigest: release.checksums.digest,
      arch,
      executableSha256: hash(bytes),
    }) + "\n", { mode: 0o600, flag: "wx" });

    try {
      await rename(temporary, destination);
    } catch (error) {
      if (!fileErrorIs(error, "ENOTEMPTY", "EEXIST")) throw error;
      const concurrent = readStagedExecutable(destination, release.version, arch, release);
      if (!concurrent) throw error;
      return concurrent;
    }
    return path.join(destination, "btb");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function stageBotobRelease(options: BotobReleaseOptions, run: RunCommand = runCommand): Promise<BotobReleaseResult> {
  const env = options.env ?? process.env;
  if (options.disabled || env.TMB_NO_UPDATE === "1" || env.TMB_NO_BOTOB_INSTALL === "1") return { status: "skipped", reason: "BoToB updates are disabled." };
  if (options.channel !== "dev") return { status: "skipped", reason: "Managed BoToB releases are available on tmb-dev." };
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (platform !== "darwin" || (arch !== "arm64" && arch !== "x64")) {
    return { status: "skipped", reason: "No managed BoToB release for this platform." };
  }
  const namedSelection = options.version === undefined ? options.namedSelection : undefined;
  if (namedSelection) {
    const problem = stagedBotobProblem(options.stateRoot, namedSelection.version, arch);
    if (problem) return { status: "problem", version: namedSelection.version, reason: problem + " " + restoreBotobSelection };
  }
  const gh = env.PATH ? Bun.which("gh", { PATH: env.PATH }) : null;
  if (!gh) return { status: "problem", reason: "Install GitHub CLI and sign in with access to BoToB releases." };

  const archiveName = "btb-darwin-" + arch + ".tar.gz";
  const githubEnv = { ...env, GH_PROMPT_DISABLED: "1", GH_DEBUG: "", GIT_TERMINAL_PROMPT: "0" };
  let list: Buffer;
  try {
    list = await run(gh, ["api", REPO + "/releases?per_page=100", "--hostname", "github.com", "--paginate", "--slurp"],
      { env: githubEnv, timeout: GITHUB_TIMEOUT_MS, maxBuffer: MAX_RELEASE_LIST });
  } catch {
    return { status: "problem", reason: "Could not list BoToB releases. Check network access and GitHub CLI sign-in for the release repository." };
  }

  let release: Release;
  let newestWhenChosen: string | undefined;
  try {
    const matches = platformReleases(list, archiveName);
    const newest = matches[0];
    const match = options.version === undefined ? newest : matches.find(release => release.version === options.version);
    if (!match) {
      const reason = options.version === undefined
        ? "No published BoToB release includes this platform's archive."
        : "The requested BoToB release is not published for this platform.";
      return { status: "problem", reason, version: options.version };
    }
    release = releaseMetadata(match, archiveName);
    if (options.version !== undefined) newestWhenChosen = newest?.version;
  } catch {
    return { status: "problem", reason: "BoToB release metadata could not be verified. Check the published release and its assets." };
  }
  if (namedSelection && compareReleaseVersions(release.version, namedSelection.newestWhenChosen) <= 0) {
    return { status: "held", version: release.version };
  }
  if (options.checkOnly) return { status: "available", version: release.version };
  try {
    const executable = await stageRelease(gh, release, { stateRoot: options.stateRoot, arch, archiveName, env: githubEnv }, run);
    return { status: "staged", version: release.version, executable, ...(newestWhenChosen === undefined ? {} : { newestWhenChosen }) };
  } catch (error) {
    return {
      status: "problem",
      version: release.version,
      reason: error instanceof ReleaseProblem ? error.message : "Could not stage BoToB. Check access to the managed staging directory.",
    };
  }
}
