// code-graph's own releases: which versions there are, and one of them downloaded, checked against
// its checksums and unpacked into the flat folder a program uses (src/engine/graph/copy.ts says what
// is in it). Release layout: tag v<version>, assets trustmybot-code-graph[-<target>]-<version>.tgz and SHA256SUMS.
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { codeGraphAddonFile, codeGraphBinaryFile, codeGraphTarget, withoutHandOverVariables } from "../../engine/index.ts";
import { AnswerError, checksumOf, compareVersions, fetchBuild, fetchText, parseVersion, streamToFile } from "../updates/index.ts";

const DEFAULT_CODE_GRAPH_URL = "https://github.com/trustmybot/code-graph";
const TAGS_TIMEOUT_MS = 30_000;

/** The repo code-graph's tags and release files are read from: its own, or the one TMB_CODE_GRAPH_RELEASES_URL names. */
export function codeGraphUrl(env: NodeJS.ProcessEnv): string {
  return (env.TMB_CODE_GRAPH_RELEASES_URL || DEFAULT_CODE_GRAPH_URL).replace(/\/+$/, "");
}

/** The version `text` names, a release tag with or without its leading v; null when it is none. It goes into a URL and a folder's name, so nothing else passes. */
export function versionOfTag(text: string): string | null {
  return /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/.exec(text)?.[1] ?? null;
}

/** Every version the repo at `url` has a tag for, newest first. Read with git, since GitHub's API allows few unsigned calls. */
export async function taggedVersions(url: string): Promise<string[]> {
  let stdout: string;
  try {
    ({ stdout } = await promisify(execFile)("git", ["ls-remote", "--tags", url], { timeout: TAGS_TIMEOUT_MS, windowsHide: true, env: { ...withoutHandOverVariables(process.env), GIT_TERMINAL_PROMPT: "0" } }));
  } catch (error) {
    const { stderr, message } = error as Error & { stderr?: string };
    throw new Error(`could not read the versions at ${url}: ${(stderr || message).replace(/\s+/g, " ").trim()}`);
  }
  const versions = [...stdout.matchAll(/\trefs\/tags\/v(\S+)$/gm)].map((match) => match[1]!).filter((version) => parseVersion(version) !== null && !version.includes("+"));
  return versions.sort((a, b) => compareVersions(b, a));
}

/** The files of a downloaded version, by path in its folder, with their sizes. */
export type Files = Record<string, number>;

type Release = { base: string; sums: string; main: string; own: string };

/** The release of `version` with its files for this machine; null when it does not have them, or not yet: a tag is there before they are. */
export async function releaseOf(url: string, version: string, platform: NodeJS.Platform): Promise<Release | null> {
  const base = `${url}/releases/download/v${version}`;
  const main = `trustmybot-code-graph-${version}.tgz`;
  const own = `trustmybot-code-graph-${codeGraphTarget(platform)}-${version}.tgz`;
  try {
    const sums = await fetchText(`${base}/SHA256SUMS`);
    return checksumOf(sums, main) === null || checksumOf(sums, own) === null ? null : { base, sums, main, own };
  } catch (error) {
    if (error instanceof AnswerError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Downloads `version` into the folder `dir`, made new, both tarballs checked before either is unpacked.
 * Null when the release does not have its files for this machine.
 */
export async function download(url: string, version: string, dir: string, platform: NodeJS.Platform): Promise<Files | null> {
  const release = await releaseOf(url, version, platform);
  if (release === null) return null;
  const { base, sums, main, own } = release;
  try {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    for (const asset of [main, own]) await downloadChecked(base, asset, checksumOf(sums, asset)!, path.join(dir, asset));
  } catch (error) {
    if (error instanceof AnswerError && error.status === 404) return null;
    throw error;
  }
  const binary = codeGraphBinaryFile(platform);
  const addon = codeGraphAddonFile(codeGraphTarget(platform));
  const files: Files = {
    ...(await unpack(path.join(dir, main), dir, (name) => name === "package.json" || name.startsWith("dist/"))),
    ...(await unpack(path.join(dir, own), dir, (name) => [binary, addon, "typescript-process.js"].includes(name) || /^[^/]+\.wasm$/.test(name))),
  };
  const lacks = ["package.json", "dist/index.js", "dist/mcp/index.js", binary, addon, "typescript-process.js"].filter((name) => !(name in files));
  if (lacks.length > 0) throw new Error(`the release of code-graph ${version} at ${base} lacks ${lacks.join(", ")}`);
  chmodSync(path.join(dir, binary), 0o755);
  return files;
}

async function downloadChecked(base: string, asset: string, expected: string, file: string): Promise<void> {
  const { response } = await fetchBuild(base, asset, false);
  const actual = await streamToFile(response.body, file, () => {});
  if (actual !== expected) throw new Error(`checksum mismatch for ${base}/${asset}: expected ${expected}, got ${actual}`);
}

/** Whether `name` is a plain path below the folder it is written in, on every system. */
function isPlainPath(name: string): boolean {
  return !/[\\:\0]/.test(name) && name.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** Writes the entries of an npm tarball, which are all below `package/`, that `wanted` picks into `dir`, and deletes the tarball. Bun.Archive lists regular files only, so no link is ever made. */
async function unpack(tarball: string, dir: string, wanted: (name: string) => boolean): Promise<Files> {
  const entries = await new Bun.Archive(await Bun.file(tarball).bytes()).files();
  const unsafe = [...entries.keys()].find((name) => !isPlainPath(name));
  if (unsafe !== undefined) throw new Error(`${path.basename(tarball)} is refused: its entry ${JSON.stringify(unsafe)} is no plain path below its folder`);
  const files: Files = {};
  for (const [entry, file] of entries) {
    const name = entry.replace(/^package\//, "");
    if (name === entry || !wanted(name)) continue;
    const bytes = await file.bytes();
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), bytes);
    files[name] = bytes.byteLength;
  }
  rmSync(tarball);
  return files;
}
