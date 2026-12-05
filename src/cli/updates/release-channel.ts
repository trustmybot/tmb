// Finding a newer build on a channel: the order of versions, the release file for this machine,
// how often a session start looks, the fetch that reads a channel's releases (trustmybot/tmb#159),
// and the stages an update reports while it runs.
import { createHash } from "node:crypto";
import { closeSync, openSync, rmSync, writeSync } from "node:fs";
import type { Channel } from "../../engine/index.ts";

export { type Channel, channelOf, CHANNELS, isCompiledEntry } from "../../engine/index.ts";

/** A session start looks for an update at most this often. */
export const CHECK_INTERVAL_MS = 60 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 15_000;
export const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
export const RC_TAG = /^v(\d+\.\d+\.\d+-rc\.\d+)$/;

type Parsed = { core: number[]; pre: (number | string)[] };

export function parseVersion(version: string): Parsed | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(version.trim());
  if (!match) return null;
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] === undefined ? [] : match[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part)),
  };
}

/** Semantic-version order: negative when a is older than b. A version that does not parse sorts oldest. */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return (pa ? 1 : 0) - (pb ? 1 : 0);
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i]! - pb.core[i]!;
  // A release sorts after its prereleases.
  if (pa.pre.length === 0 || pb.pre.length === 0) return pb.pre.length - pa.pre.length;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** The release file for this machine, as the release repo names it. */
export function assetName(platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === "win32" ? "windows" : platform;
  // Only an x64 Windows build is published; Windows on Arm runs it under emulation.
  const cpu = os === "windows" ? "x64" : arch;
  return `tmb-${os}-${cpu}${os === "windows" ? ".exe" : ""}`;
}

export type Release = { version: string; base: string };

export async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const response = await fetch(url, {
    headers: { "user-agent": "tmb-updater", accept: "application/vnd.github+json, text/plain, */*" },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]) : AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

/**
 * A stage of an update as it starts, or bytes of the download as they arrive. `tmb update` prints
 * them; the session-start check passes no hook and stays silent.
 */
export type UpdateProgress =
  | { stage: "checking"; channel: Channel }
  | { stage: "downloading"; version: string; totalBytes: number | null }
  | { stage: "bytes"; receivedBytes: number; totalBytes: number | null }
  | { stage: "downloaded"; version: string }
  | { stage: "verifying" }
  | { stage: "installing"; version: string };

export type OnUpdateProgress = (progress: UpdateProgress) => void;

/**
 * Writes `body` to `file` chunk by chunk while hashing it, so the whole build is never held in
 * memory; reports the bytes received so far after each chunk. Returns the sha256 in hex. A read
 * or write that fails removes `file`.
 */
export async function streamToFile(body: ReadableStream<Uint8Array>, file: string, onBytes: (receivedBytes: number) => void): Promise<string> {
  const hash = createHash("sha256");
  const fd = openSync(file, "w");
  let received = 0;
  try {
    for await (const chunk of body) {
      for (let written = 0; written < chunk.byteLength; ) written += writeSync(fd, chunk, written);
      hash.update(chunk);
      received += chunk.byteLength;
      onBytes(received);
    }
  } catch (error) {
    closeSync(fd);
    rmSync(file, { force: true });
    throw error;
  }
  closeSync(fd);
  return hash.digest("hex");
}
