// The updater fetches `<asset>.gz` first, checks the decompressed bytes against the raw asset's
// SHA256SUMS line, and falls back to the raw asset when the release has no `.gz`. These run
// against a local release server, never the real release repo.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { assetName, type UpdateProgress } from "../../../src/cli/updates/release-channel.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The version the updater is told it runs: any dev build older than the release's. */
const OWN = "1.0.0-dev.1";
const NEXT = "999.0.0-dev.1";

let scratch: string;
let server: ReturnType<typeof Bun.serve> | undefined;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-compressed-")));
});

afterEach(() => {
  server?.stop(true);
  server = undefined;
  rmSync(scratch, { recursive: true, force: true });
});

/** A build's bytes: repetitive, so its gzip copy is much smaller. */
function buildBytes(size = 1024 * 1024): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

type Release = {
  /** The raw build, whose line SHA256SUMS holds. */
  build: Uint8Array;
  /** The `.gz` asset's bytes; none answers 404. */
  gz?: Uint8Array;
  /** Whether SHA256SUMS lists the `.gz`; true when it is served. */
  gzListed?: boolean;
};

/** A local dev release; returns the requests it saw, in order. */
function serveRelease(release: Release): string[] {
  const asset = assetName();
  const seen: string[] = [];
  const gzListed = release.gzListed ?? release.gz !== undefined;
  const sums = `${sha256(release.build)}  ${asset}\n${gzListed && release.gz ? `${sha256(release.gz)}  ${asset}.gz\n` : gzListed ? `${"0".repeat(64)}  ${asset}.gz\n` : ""}`;
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      seen.push(pathname);
      const name = pathname.split("/").at(-1);
      if (name === "VERSION") return new Response(`${NEXT}\n`);
      if (name === "SHA256SUMS") return new Response(sums);
      if (name === asset) return new Response(release.build);
      if (name === `${asset}.gz` && release.gz) return new Response(release.gz);
      return new Response("not found", { status: 404 });
    },
  });
  return seen;
}

function updater(): Updater {
  const file = path.join(scratch, "bin", "tmb-dev");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `build ${OWN}`);
  const base = `http://127.0.0.1:${server!.port}`;
  return new Updater({ version: OWN, target: file, stateDir: path.join(scratch, "state"), releasesUrl: base, releasesApi: `${base}/api`, enabled: true });
}

function partFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".part") || name.endsWith(".tmp"));
}

const asset = () => assetName();
const requested = (seen: string[], name: string) => seen.filter((pathname) => pathname.endsWith(`/${name}`)).length;

describe("a release with a .gz copy of the build", () => {
  test("the updater downloads the .gz, installs a build byte-identical to the raw one and counts compressed bytes", async () => {
    const build = buildBytes();
    const gz = gzipSync(build, { level: 9 });
    expect(gz.byteLength).toBeLessThan(build.byteLength / 4);
    const seen = serveRelease({ build, gz });
    const tmb = updater();
    const reports: UpdateProgress[] = [];
    expect(await tmb.check({ force: true, onProgress: (progress) => reports.push(progress) })).toEqual({ outcome: "staged", version: NEXT });
    expect(requested(seen, `${asset()}.gz`)).toBe(1);
    expect(requested(seen, asset())).toBe(0);
    expect(reports).toContainEqual({ stage: "downloading", version: NEXT, totalBytes: gz.byteLength });
    const bytes = reports.flatMap((report) => (report.stage === "bytes" ? [report] : []));
    expect(bytes.at(-1)).toEqual({ stage: "bytes", receivedBytes: gz.byteLength, totalBytes: gz.byteLength });
    expect(bytes.every((report) => report.receivedBytes <= gz.byteLength)).toBe(true);
    expect(tmb.apply()).toEqual({ outcome: "applied", version: NEXT });
    expect(readFileSync(path.join(scratch, "bin", "tmb-dev"))).toEqual(Buffer.from(build));
    expect(partFiles(path.join(scratch, "state"))).toEqual([]);
  });
});

describe("a release with no .gz falls back to the raw build", () => {
  test("a 404 on the .gz downloads and installs the raw build", async () => {
    const build = buildBytes(64 * 1024);
    const seen = serveRelease({ build, gzListed: true });
    const tmb = updater();
    const reports: UpdateProgress[] = [];
    expect(await tmb.check({ force: true, onProgress: (progress) => reports.push(progress) })).toEqual({ outcome: "staged", version: NEXT });
    expect(requested(seen, `${asset()}.gz`)).toBe(1);
    expect(requested(seen, asset())).toBe(1);
    expect(reports).toContainEqual({ stage: "downloading", version: NEXT, totalBytes: build.byteLength });
    expect(tmb.apply()).toEqual({ outcome: "applied", version: NEXT });
    expect(readFileSync(path.join(scratch, "bin", "tmb-dev"))).toEqual(Buffer.from(build));
  });

  test("a SHA256SUMS with no line for the .gz fetches the raw build only", async () => {
    const build = buildBytes(64 * 1024);
    const seen = serveRelease({ build, gz: gzipSync(build), gzListed: false });
    const tmb = updater();
    expect(await tmb.check({ force: true })).toEqual({ outcome: "staged", version: NEXT });
    expect(requested(seen, `${asset()}.gz`)).toBe(0);
    expect(requested(seen, asset())).toBe(1);
    expect(readFileSync(tmb.staged()!.file)).toEqual(Buffer.from(build));
  });
});

describe("a bad .gz is a failed download", () => {
  test("a .gz that decompresses to bytes not matching the checksum is rejected, nothing staged and no .part left", async () => {
    const build = buildBytes(64 * 1024);
    const other = buildBytes(64 * 1024);
    other[100] = other[100]! ^ 0xff;
    const seen = serveRelease({ build, gz: gzipSync(other) });
    const tmb = updater();
    const checked = await tmb.check({ force: true });
    expect(checked.outcome).toBe("failed");
    expect(checked.error).toContain("checksum mismatch");
    expect(tmb.staged()).toBeNull();
    expect(partFiles(path.join(scratch, "state"))).toEqual([]);
    // The checksum stays the trust anchor: no quiet retry of the raw build.
    expect(requested(seen, asset())).toBe(0);
  });

  test("a corrupt gzip stream fails without retrying the raw build", async () => {
    const build = buildBytes(64 * 1024);
    const gz = gzipSync(build);
    const corrupt = gz.slice(0, Math.floor(gz.byteLength / 2));
    corrupt.fill(0xaa, 20, 60);
    const seen = serveRelease({ build, gz: corrupt });
    const tmb = updater();
    const checked = await tmb.check({ force: true });
    expect(checked.outcome).toBe("failed");
    expect(tmb.staged()).toBeNull();
    expect(partFiles(path.join(scratch, "state"))).toEqual([]);
    expect(requested(seen, asset())).toBe(0);
  });
});
