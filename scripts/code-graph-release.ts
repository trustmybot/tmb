// code-graph's builds come from its GitHub releases, checked against the release's checksums.
//   bun scripts/code-graph-release.ts pin <version>|newest
//       rewrites package.json so `dependencies` names @trustmybot/code-graph and every platform
//       package it lists in its optionalDependencies by their release URLs, as regular dependencies:
//       bun fails on a changed tarball's integrity only for a regular dependency. `newest` is the newest
//       release that has all these files. Run `bun install` after it.
//   bun scripts/code-graph-release.ts verify
//       downloads the pinned release's SHA256SUMS and each pinned tarball, and fails naming the
//       file when a tarball's SHA-256 differs from SHA256SUMS, when SHA256SUMS lacks it, or when
//       its sha512 differs from the integrity of any bun.lock entry for it. It also fails naming the
//       package when package.json does not name the package's own file of the release, or when a
//       bun.lock entry resolves a code-graph package from anywhere but there.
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
const CODE_GRAPH_REPO = "https://github.com/trustmybot/code-graph";
export const RELEASE_BASE = `${CODE_GRAPH_REPO}/releases/download`;
export const CHECKSUMS_FILE = "SHA256SUMS";

export type Fetch = (url: string, init?: { method: "HEAD" }) => Promise<Response>;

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

type LockedPackage = { name: string; spec: string; integrity: string | undefined };

/** Every entry bun.lock holds for a code-graph package, the main one or a platform build: a dependency's own copy has an entry beside the project's. */
export function lockedCodeGraphPackages(bunLock: string): LockedPackage[] {
  // bun.lock is JSON with trailing commas.
  const { packages = {} } = JSON.parse(bunLock.replace(/,(\s*[}\]])/g, "$1")) as { packages?: Record<string, unknown[]> };
  return Object.values(packages).flatMap((entry) => {
    const [, name, spec] = /^(.[^@]*)@(.*)$/.exec(String(entry[0])) ?? [];
    if (name === undefined || spec === undefined || !(name === MAIN_PACKAGE || name.startsWith(`${MAIN_PACKAGE}-`))) return [];
    return [{ name, spec, integrity: entry.find((item): item is string => typeof item === "string" && item.startsWith("sha512-")) }];
  });
}

export type VerifyResult = { ok: boolean; messages: string[] };

async function download(fetchFn: Fetch, url: string): Promise<Uint8Array> {
  const response = await fetchFn(url);
  if (!response.ok) throw new Error(`download of ${url} failed: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * Checks that package.json pins each code-graph package to its own file of one release, that every
 * bun.lock entry for one resolves there, and each file against the release's SHA256SUMS and bun.lock.
 * Fails, downloading nothing, when package.json pins the main package by no release URL.
 */
export async function verify(pkg: PackageJson, bunLock: string, fetchFn: Fetch): Promise<VerifyResult> {
  let version: string;
  try {
    version = pinnedVersion(pkg);
  } catch (error) {
    return { ok: false, messages: [(error as Error).message] };
  }
  const urls = releaseUrls(version);
  const sums = parseChecksums(new TextDecoder().decode(await download(fetchFn, urls.checksums)));
  const pins: Record<string, string> = { [MAIN_PACKAGE]: urls.main, ...urls.platforms };
  const locked = lockedCodeGraphPackages(bunLock);
  const messages: string[] = [];
  let ok = true;
  const fail = (message: string) => {
    ok = false;
    messages.push(message);
  };
  for (const { name, spec } of locked) {
    const url = pins[name];
    if (url === undefined) fail(`${name} is in bun.lock but not pinned and verified; add its target to PLATFORM_TARGETS in scripts/code-graph-release.ts and run \`bun scripts/code-graph-release.ts pin ${version}\``);
    else if (spec !== url) fail(`${name} resolves to ${spec} in bun.lock, not to ${url}; run \`bun install\`, and when it stays, remove the dependency that brings it`);
  }
  for (const [name, url] of Object.entries(pins)) {
    if (pkg.dependencies?.[name] !== url) {
      fail(`${name} is not pinned to ${url} in package.json; run \`bun scripts/code-graph-release.ts pin ${version}\``);
      continue;
    }
    const file = url.slice(url.lastIndexOf("/") + 1);
    const bytes = await download(fetchFn, url);
    const expected = sums.get(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (expected === undefined) fail(`${file} is missing from the release's ${CHECKSUMS_FILE}`);
    else if (expected !== sha256) fail(`${file}: SHA-256 ${sha256} differs from ${expected} in the release's ${CHECKSUMS_FILE}`);
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    const recorded = locked.filter((entry) => entry.name === name && entry.spec === url).map((entry) => entry.integrity);
    if (recorded.length === 0 || recorded.includes(undefined)) fail(`${file}: bun.lock records no integrity for ${url}; run \`bun install\``);
    const others = recorded.filter((other) => other !== undefined && other !== integrity);
    for (const other of others) fail(`${file}: sha512 ${integrity} differs from ${other} in bun.lock`);
    if (expected === sha256 && recorded.length > 0 && recorded.every((other) => other === integrity)) messages.push(`${file}: ok`);
  }
  return { ok, messages };
}

/**
 * The newest version tagged in the repo at `repo` whose release has every file a pin names: a tag is there
 * before its files are, so one that lacks any is passed over for the next older one.
 */
export async function newestRelease(repo: string, fetchFn: Fetch): Promise<string> {
  // Imported only here: it loads the installed code-graph, which `verify` judges before anything runs it.
  const { taggedVersions } = await import("../src/cli/code-graph-command/releases.ts");
  for (const version of await taggedVersions(repo)) {
    const { main, platforms, checksums } = releaseUrls(version);
    if (await hasAll(fetchFn, [checksums, main, ...Object.values(platforms)])) return version;
  }
  throw new Error(`${repo} has no code-graph release with all its files`);
}

async function hasAll(fetchFn: Fetch, urls: readonly string[]): Promise<boolean> {
  for (const url of urls) {
    const { ok, status } = await fetchFn(url, { method: "HEAD" });
    if (status === 404) return false;
    if (!ok) throw new Error(`looking for ${url} failed: HTTP ${status}`);
  }
  return true;
}

export async function main(args: readonly string[], root: string, fetchFn: Fetch = fetch): Promise<number> {
  const packagePath = path.join(root, "package.json");
  const [command, wanted] = args;
  if (command === "pin" && wanted) {
    const version = wanted === "newest" ? await newestRelease(CODE_GRAPH_REPO, fetchFn) : wanted;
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
  console.error("usage: bun scripts/code-graph-release.ts pin <version>|newest | verify");
  return 2;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), path.resolve(import.meta.dir, "..")));
