import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { BOTOB_MAX_EXPANDED_BYTES, BOTOB_MAX_JSON_BYTES, type BotobMacArchitecture, botobSha256, hasBotobArchitecture, isBotobBuildId, isBotobSha256, isBotobVersion } from "./botob-validation.ts";
import { type Channel, checksumOf, compareVersions } from "./release-channel.ts";

const REPO = "repos/trustmybot/botob-core";
const CHECKSUM_FILE = "SHA256SUMS";
const TAR_BLOCK = 512;
const MAX_RELEASE_LIST = 8 * 1024 * 1024;
const MAX_ARCHIVE = 16 * 1024 * 1024;
const GITHUB_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 5_000;
const GH_SIGN_IN_NEEDED = 4;
const ARCHIVE_MEMBERS = new Set(["btb", "LICENSE.md", "NOTICE"]);

type JsonObject = Record<string, unknown>;
type Asset = { id: number; size: number; digest: string | null };
type Release = { version: string; commit: string; archive: Asset; checksums: Asset };
type CommandOptions = {
  env: NodeJS.ProcessEnv;
  cwd?: string;
  timeout: number;
  maxBuffer: number;
};
export type RunCommand = (executable: string, args: readonly string[], options: CommandOptions) => Promise<Buffer>;

export type BotobTargetOptions = {
  channel: Channel;
  env?: NodeJS.ProcessEnv;
  disabled?: boolean;
  platform?: NodeJS.Platform;
  arch?: string;
};

export type BotobReleaseProblemCode = "gh_missing" | "gh_signed_out" | "release_unavailable" | "checksum_mismatch" | "program_unusable";

export type FoundBotobRelease = {
  status: "found";
  release: Release;
  arch: BotobMacArchitecture;
  archiveName: string;
  gh: string;
  env: NodeJS.ProcessEnv;
};

export class ReleaseProblem extends Error {
  constructor(message: string, readonly code: BotobReleaseProblemCode) {
    super(message);
  }
}

const execFileAsync = promisify(execFile);

export const runCommand: RunCommand = async (file, args, options) =>
  (await execFileAsync(file, args, { ...options, encoding: "buffer", killSignal: "SIGKILL" })).stdout;

function jsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  return value as JsonObject;
}

function taggedVersion(tag: unknown): string | null {
  const version = typeof tag === "string" && tag.startsWith("v") ? tag.slice(1) : null;
  return isBotobVersion(version) ? version : null;
}

export function compareReleaseVersions(left: string, right: string): number {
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
  if (!isBotobBuildId(commit)) throw new Error("Release commit is not pinned");
  return {
    version: match.version,
    commit,
    archive: matchingAsset(match.assets, archiveName, MAX_ARCHIVE),
    checksums: matchingAsset(match.assets, CHECKSUM_FILE, BOTOB_MAX_JSON_BYTES),
  };
}

function tarString(header: Buffer, start: number, end: number): string {
  return header.subarray(start, end).toString("latin1").split("\0", 1)[0] ?? "";
}

function unpackExecutable(compressed: Buffer): Buffer {
  const archive = gunzipSync(compressed, { maxOutputLength: BOTOB_MAX_EXPANDED_BYTES });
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
      cwd: probeHome, env, timeout: PROBE_TIMEOUT_MS, maxBuffer: BOTOB_MAX_JSON_BYTES,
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
    throw new ReleaseProblem("The archived BoToB client failed its isolated capability or runtime check.", "program_unusable");
  }
}

async function fetchAsset(gh: string, asset: Asset, env: NodeJS.ProcessEnv, name: string, run: RunCommand): Promise<Buffer> {
  const problem = "Could not download or verify BoToB release asset " + name + ".";
  let bytes: Buffer;
  try {
    bytes = await run(gh, ["api", REPO + "/releases/assets/" + asset.id,
      "--hostname", "github.com", "-H", "Accept: application/octet-stream"], {
      env, timeout: GITHUB_TIMEOUT_MS, maxBuffer: asset.size,
    });
  } catch {
    throw new ReleaseProblem(problem, "release_unavailable");
  }
  if (bytes.length !== asset.size || (asset.digest !== null && botobSha256(bytes) !== asset.digest)) {
    throw new ReleaseProblem(problem, "checksum_mismatch");
  }
  return bytes;
}

async function downloadExecutable({ gh, release, arch, archiveName, env }: FoundBotobRelease, run: RunCommand): Promise<Buffer> {
  const sums = await fetchAsset(gh, release.checksums, env, CHECKSUM_FILE, run);
  const expected = checksumOf(sums.toString("utf8"), archiveName);
  if (!expected || !isBotobSha256(expected)) {
    throw new ReleaseProblem("BoToB SHA256SUMS is missing the platform checksum.", "checksum_mismatch");
  }
  const archive = await fetchAsset(gh, release.archive, env, archiveName, run);
  if (botobSha256(archive) !== expected) {
    throw new ReleaseProblem("BoToB archive checksum does not match SHA256SUMS.", "checksum_mismatch");
  }

  let bytes: Buffer;
  try {
    bytes = unpackExecutable(archive);
  } catch {
    throw new ReleaseProblem("BoToB archive has an invalid layout or no regular root btb executable.", "program_unusable");
  }
  if (!hasBotobArchitecture(bytes, arch)) {
    throw new ReleaseProblem("BoToB archive contains an executable for a different platform.", "program_unusable");
  }
  return bytes;
}

/** Downloads and checks the release in a private folder below `parent`, which is gone once `use` has ended. */
export async function withVerifiedBotob<T>(
  found: FoundBotobRelease, parent: string, use: (executable: string) => Promise<T>, run: RunCommand,
): Promise<T> {
  const bytes = await downloadExecutable(found, run);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const probeRoot = await mkdtemp(path.join(parent, ".probe-"));
  try {
    await probeCandidate(probeRoot, bytes, found.release, run);
    return await use(path.join(probeRoot, "btb"));
  } finally {
    await rm(probeRoot, { recursive: true, force: true });
  }
}

/** The architecture to get BoToB for, or why this tmb leaves BoToB alone. */
export function botobTarget(options: BotobTargetOptions): { arch: BotobMacArchitecture } | { skipped: string } {
  const env = options.env ?? process.env;
  if (options.disabled || env.TMB_NO_UPDATE === "1" || env.TMB_NO_BOTOB_INSTALL === "1") return { skipped: "BoToB updates are disabled." };
  if (options.channel !== "dev") return { skipped: "Managed BoToB releases are available on tmb-dev." };
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (platform !== "darwin" || (arch !== "arm64" && arch !== "x64")) return { skipped: "No managed BoToB release for this platform." };
  return { arch };
}

/** Finds the newest published release for this Mac. */
export async function findBotobRelease(
  { env, arch }: { env: NodeJS.ProcessEnv; arch: BotobMacArchitecture }, run: RunCommand,
): Promise<FoundBotobRelease | { status: "problem"; code: BotobReleaseProblemCode }> {
  const gh = env.PATH ? Bun.which("gh", { PATH: env.PATH }) : null;
  if (!gh) return { status: "problem", code: "gh_missing" };

  const archiveName = "btb-darwin-" + arch + ".tar.gz";
  const githubEnv = { ...env, GH_PROMPT_DISABLED: "1", GH_DEBUG: "", GIT_TERMINAL_PROMPT: "0" };
  let list: Buffer;
  try {
    list = await run(gh, ["api", REPO + "/releases?per_page=100", "--hostname", "github.com", "--paginate", "--slurp"],
      { env: githubEnv, timeout: GITHUB_TIMEOUT_MS, maxBuffer: MAX_RELEASE_LIST });
  } catch (error) {
    const signedOut = error instanceof Error && "code" in error && error.code === GH_SIGN_IN_NEEDED;
    return { status: "problem", code: signedOut ? "gh_signed_out" : "release_unavailable" };
  }

  try {
    const [newest] = platformReleases(list, archiveName);
    if (!newest) return { status: "problem", code: "release_unavailable" };
    return { status: "found", release: releaseMetadata(newest, archiveName), arch, archiveName, gh, env: githubEnv };
  } catch {
    return { status: "problem", code: "release_unavailable" };
  }
}
