// Finding a newer build on a channel: the order of versions, the release file for this machine,
// how often tmb looks, the fetch that reads a channel's releases (trustmybot/tmb#159),
// and the stages an update reports while it runs.
import { createHash } from "node:crypto";
import { closeSync, openSync, rmSync, writeSync } from "node:fs";
import type { Channel } from "../../engine/index.ts";

export { type Channel, channelOf, CHANNELS, isCompiledEntry } from "../../engine/index.ts";

const HOUR_MS = 60 * 60 * 1000;
/**
 * How long after one look for an update started the next may start, by channel. The machine makes one look
 * per interval, however many sessions are open. rc's look reads GitHub's API, which answers one address 60 times an hour.
 */
export const LOOK_INTERVAL_MS: Readonly<Record<Channel, number>> = { dev: 2 * 60 * 1000, rc: HOUR_MS, stable: HOUR_MS };
/** Whether the interval of a look started at `startedAt` is over. A start in the future, as after the clock was put back, or one that is not a time holds nothing back. */
export function isLookIntervalOver(startedAt: number, now: number, channel: Channel): boolean {
  const age = now - startedAt;
  return !(age >= 0 && age < LOOK_INTERVAL_MS[channel]);
}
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

/** A server's answer that is no success, with its HTTP status. */
export class AnswerError extends Error {
  constructor(
    url: string,
    readonly status: number,
  ) {
    super(`${url} answered ${status}`);
  }
}

export async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: { "user-agent": "tmb-updater", accept: "application/vnd.github+json, text/plain, */*" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new AnswerError(url, response.status);
  return response.text();
}

/**
 * A stage of an update as it starts, or bytes of the download as they arrive. `tmb update` prints
 * them; an open session's look passes no hook and stays silent.
 */
export type UpdateProgress =
  | { stage: "checking"; channel: Channel }
  | { stage: "downloading"; version: string; totalBytes: number | null }
  | { stage: "bytes"; receivedBytes: number; totalBytes: number | null }
  | { stage: "downloaded"; version: string }
  | { stage: "verifying" }
  | { stage: "installing"; version: string };

export type OnUpdateProgress = (progress: UpdateProgress) => void;

/** The sha256 SHA256SUMS lists for `name`, in lower case; null when it lists none. */
export function checksumOf(sums: string, name: string): string | null {
  const line = sums
    .split("\n")
    .map((entry) => entry.trim().split(/\s+/))
    .find((parts) => parts[1]?.replace(/^\*/, "") === name);
  return line?.[0]?.toLowerCase() ?? null;
}

/**
 * The response for the build `asset` under `base`. When `gzipListed`, its `.gz` copy is asked for
 * first, and `gzip` says the body is that copy; a 404 there falls back to the raw asset, so a
 * release published before the `.gz` copies keeps working. Any other failure throws.
 */
export async function fetchBuild(base: string, asset: string, gzipListed: boolean): Promise<{ response: Response & { body: ReadableStream<Uint8Array> }; gzip: boolean }> {
  const get = (name: string) =>
    fetch(`${base}/${name}`, {
      headers: { "user-agent": "tmb-updater" },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  const usable = (response: Response, name: string) => {
    if (!response.ok || !response.body) throw new AnswerError(`${base}/${name}`, response.status);
    return response as Response & { body: ReadableStream<Uint8Array> };
  };
  if (gzipListed) {
    const compressed = await get(`${asset}.gz`);
    if (compressed.status !== 404) return { response: usable(compressed, `${asset}.gz`), gzip: true };
    await compressed.body?.cancel();
  }
  return { response: usable(await get(asset), asset), gzip: false };
}

/**
 * Writes `body` to `file` chunk by chunk while hashing it, so the whole build is never held in
 * memory; reports the bytes received so far after each chunk. With `gunzip`, `body` is a gzip
 * stream: the bytes reported are the compressed ones received, and the bytes written and hashed
 * are the decompressed ones. Returns the sha256 in hex. A read or write that fails, a corrupt
 * gzip stream among them, removes `file`.
 */
export async function streamToFile(body: ReadableStream<Uint8Array>, file: string, onBytes: (receivedBytes: number) => void, options: { gunzip?: boolean } = {}): Promise<string> {
  const hash = createHash("sha256");
  let received = 0;
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.byteLength;
        onBytes(received);
        controller.enqueue(chunk);
      },
    }),
  );
  // The DOM typings take any BufferSource in; the chunks here are all Uint8Array.
  const source = options.gunzip ? counted.pipeThrough(new DecompressionStream("gzip") as unknown as TransformStream<Uint8Array, Uint8Array>) : counted;
  const fd = openSync(file, "w");
  try {
    for await (const chunk of source) {
      for (let written = 0; written < chunk.byteLength; ) written += writeSync(fd, chunk, written);
      hash.update(chunk);
    }
  } catch (error) {
    closeSync(fd);
    rmSync(file, { force: true });
    throw error;
  }
  closeSync(fd);
  return hash.digest("hex");
}
