// code-graph's builds come from its GitHub releases, checked against the release's checksums.
//   bun scripts/code-graph-release.ts pin <version>
//       rewrites package.json so `dependencies` names @trustmybot/code-graph and every platform
//       package it lists in its optionalDependencies by their release URLs, as regular dependencies:
//       bun fails on a changed tarball's integrity only for a regular dependency. Run `bun install` after it.
//   bun scripts/code-graph-release.ts verify
//       downloads the pinned release's SHA256SUMS and each pinned tarball, and fails naming the
//       file when a tarball's SHA-256 differs from SHA256SUMS, when SHA256SUMS lacks it, or when
//       its sha512 differs from the integrity bun.lock records for its URL. It also fails naming any
//       code-graph package bun.lock resolves that package.json does not pin.
// Release layout: tag v<version>, assets trustmybot-code-graph[-<target>]-<version>.tgz and SHA256SUMS.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const MAIN_PACKAGE = "@trustmybot/code-graph";
/**
 * The code-graph platform packages its main package lists in optionalDependencies, so bun installs
 * each one. tmb compiles for all but linux-x64-musl (scripts/build.ts); musl is pinned and verified
 * anyway, so no code-graph tarball installs from a URL that is not hash-checked.
 */
export const PLATFORM_TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64-gnu", "linux-x64-musl", "linux-arm64-gnu", "win32-x64-msvc"] as const;
export const RELEASE_BASE = "https://github.com/trustmybot/code-graph/releases/download";
export const CHECKSUMS_FILE = "SHA256SUMS";

export type Fetch = (url: string) => Promise<Response>;

/** The package name of a code-graph platform build. */
export function platformPackage(target: string): string {
  return `${MAIN_PACKAGE}-${target}`;
}

function assetName(version: string, target?: string): string {
  return `trustmybot-code-graph-${target ? `${target}-` : ""}${version}.tgz`;
}

function assetUrl(version: string, asset: string): string {
  return `${RELEASE_BASE}/v${version}/${asset}`;
}

/** The release's asset URLs: the main package, each platform package tmb compiles for, and SHA256SUMS. */
export function releaseUrls(version: string): { main: string; platforms: Record<string, string>; checksums: string } {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`code-graph version must look like X.Y.Z or X.Y.Z-pre, got '${version}'`);
  const platforms: Record<string, string> = {};
  for (const target of PLATFORM_TARGETS) platforms[platformPackage(target)] = assetUrl(version, assetName(version, target));
  return { main: assetUrl(version, assetName(version)), platforms, checksums: assetUrl(version, CHECKSUMS_FILE) };
}

type PackageJson = { dependencies?: Record<string, string>; [key: string]: unknown };

/** package.json with code-graph and its platform packages pinned to the release's URLs, as regular dependencies. */
export function pinPackageJson(pkg: PackageJson, version: string): PackageJson {
  const urls = releaseUrls(version);
  const dependencies: Record<string, string> = { ...(pkg.dependencies ?? {}), [MAIN_PACKAGE]: urls.main, ...urls.platforms };
  const sorted = Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { ...pkg, dependencies: sorted };
}

const RELEASE_URL = new RegExp(`^${RELEASE_BASE.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}/v([^/]+)/([^/]+)$`);

/** Whether `spec` is a code-graph release asset URL. */
export function isReleaseUrl(spec: string | undefined): boolean {
  return spec !== undefined && RELEASE_URL.test(spec);
}

/** The code-graph version package.json pins, read from the main package's release URL. */
export function pinnedVersion(pkg: PackageJson): string {
  const spec = pkg.dependencies?.[MAIN_PACKAGE];
  const match = spec === undefined ? null : RELEASE_URL.exec(spec);
  if (!match) {
    throw new Error(`${MAIN_PACKAGE} in package.json dependencies is ${spec === undefined ? "missing" : `'${spec}'`}, not a release URL under ${RELEASE_BASE}; run \`bun scripts/code-graph-release.ts pin <version>\``);
  }
  return match[1]!;
}

/** SHA256SUMS in `sha256sum` format (`<hex>  <file name>`, a `*` before the name in binary mode): file name to hex digest. */
export function parseChecksums(text: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line.trim());
    if (match) sums.set(match[2]!.trim(), match[1]!.toLowerCase());
  }
  return sums;
}

function parseLock(bunLock: string): { packages?: Record<string, unknown[]> } {
  // bun.lock is JSON with trailing commas.
  return JSON.parse(bunLock.replace(/,(\s*[}\]])/g, "$1")) as { packages?: Record<string, unknown[]> };
}

/** The names of the code-graph packages (the main package and its platform builds) bun.lock resolves. */
export function lockedCodeGraphPackages(bunLock: string): string[] {
  const names = new Set<string>();
  for (const entry of Object.values(parseLock(bunLock).packages ?? {})) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
    const name = entry[0].slice(0, entry[0].indexOf("@", 1));
    if (name === MAIN_PACKAGE || name.startsWith(`${MAIN_PACKAGE}-`)) names.add(name);
  }
  return [...names].sort();
}

/** The sha512 integrity bun.lock records for the package resolved from `url`, or undefined when it records none. */
export function lockIntegrity(bunLock: string, url: string): string | undefined {
  for (const entry of Object.values(parseLock(bunLock).packages ?? {})) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[0].endsWith(`@${url}`)) continue;
    const integrity = entry.find((item) => typeof item === "string" && item.startsWith("sha512-"));
    if (typeof integrity === "string") return integrity;
  }
  return undefined;
}

export type VerifyResult = { ok: boolean; messages: string[] };

async function download(fetchFn: Fetch, url: string): Promise<Uint8Array> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`download of ${url} failed: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Checks each code-graph tarball package.json pins against the release's SHA256SUMS and bun.lock,
 * and that bun.lock resolves no code-graph package package.json leaves unpinned.
 * Fails, downloading nothing, when package.json pins the main package by no release URL.
 */
export async function verify(pkg: PackageJson, bunLock: string, fetchFn: Fetch): Promise<VerifyResult> {
  let version: string;
  try {
    version = pinnedVersion(pkg);
  } catch (error) {
    return { ok: false, messages: [(error as Error).message] };
  }
  const sums = parseChecksums(new TextDecoder().decode(await download(fetchFn, releaseUrls(version).checksums)));
  const names = [MAIN_PACKAGE, ...PLATFORM_TARGETS.map(platformPackage)];
  const messages: string[] = [];
  let ok = true;
  for (const name of lockedCodeGraphPackages(bunLock)) {
    if (names.includes(name)) continue;
    ok = false;
    messages.push(`${name} is in bun.lock but not pinned and verified; add its target to PLATFORM_TARGETS in scripts/code-graph-release.ts and run \`bun scripts/code-graph-release.ts pin ${version}\``);
  }
  for (const name of names) {
    const url = pkg.dependencies?.[name];
    if (url === undefined || !isReleaseUrl(url)) {
      ok = false;
      messages.push(`${name} is not pinned to a release URL in package.json; run \`bun scripts/code-graph-release.ts pin ${version}\``);
      continue;
    }
    const file = url.slice(url.lastIndexOf("/") + 1);
    const bytes = await download(fetchFn, url);
    const expected = sums.get(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (expected === undefined) {
      ok = false;
      messages.push(`${file} is missing from the release's ${CHECKSUMS_FILE}`);
    } else if (expected !== sha256) {
      ok = false;
      messages.push(`${file}: SHA-256 ${sha256} differs from ${expected} in the release's ${CHECKSUMS_FILE}`);
    }
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    const locked = lockIntegrity(bunLock, url);
    if (locked === undefined) {
      ok = false;
      messages.push(`${file}: bun.lock records no integrity for ${url}; run \`bun install\``);
    } else if (locked !== integrity) {
      ok = false;
      messages.push(`${file}: sha512 ${integrity} differs from ${locked} in bun.lock`);
    }
    if (expected === sha256 && locked === integrity) messages.push(`${file}: ok`);
  }
  return { ok, messages };
}

export async function main(args: readonly string[], root: string, fetchFn: Fetch = fetch): Promise<number> {
  const packagePath = path.join(root, "package.json");
  const [command, version] = args;
  if (command === "pin" && version) {
    const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as PackageJson;
    writeFileSync(packagePath, `${JSON.stringify(pinPackageJson(pkg, version), null, 2)}\n`);
    console.log(`pinned ${MAIN_PACKAGE} and its platform packages to v${version}; run \`bun install\` to update bun.lock`);
    return 0;
  }
  if (command === "verify" && args.length === 1) {
    const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as PackageJson;
    const result = await verify(pkg, readFileSync(path.join(root, "bun.lock"), "utf8"), fetchFn);
    for (const message of result.messages) (result.ok ? console.log : console.error)(message);
    return result.ok ? 0 : 1;
  }
  console.error("usage: bun scripts/code-graph-release.ts pin <version> | verify");
  return 2;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), path.resolve(import.meta.dir, "..")));
