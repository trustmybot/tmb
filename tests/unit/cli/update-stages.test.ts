// `tmb update` shows each stage as it starts, on stderr, and streams the build to disk while
// hashing it. These run against a local release server, never the real release repo.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { UpdateCommand } from "../../../src/cli/commands/update.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { assetName, type UpdateProgress } from "../../../src/cli/updates/release-channel.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";
import { version } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let scratch: string;
let server: ReturnType<typeof Bun.serve> | undefined;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-stages-")));
});

afterEach(() => {
  server?.stop(true);
  server = undefined;
  rmSync(scratch, { recursive: true, force: true });
});

const NEXT = { stable: "999.0.0", rc: "999.0.0-rc.1", dev: "999.0.0-dev.1" } as const;
type ChannelName = keyof typeof NEXT;
const PROGRAM: Record<ChannelName, string> = { stable: "tmb", rc: "tmb-rc", dev: "tmb-dev" };

/** A build's bytes: big enough to arrive in more than one read. */
function buildBytes(size = 3 * 1024 * 1024): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  return bytes;
}

type Release = {
  version: string;
  /** The bytes the checksum file names. */
  build: Uint8Array;
  /** The bytes the asset answers with, when not `build`. */
  served?: Uint8Array;
  /** Sends the asset in these pieces, with no Content-Length. */
  chunks?: Uint8Array[];
};

/** A local release repo for every channel; returns the requests it saw, in order. */
function serveRelease(release: Release): string[] {
  const asset = assetName();
  const seen: string[] = [];
  const sha = createHash("sha256").update(release.build).digest("hex");
  server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      seen.push(pathname);
      if (pathname === "/api/releases") return Response.json([{ tag_name: `v${release.version}`, draft: false }]);
      const name = pathname.split("/").at(-1);
      if (name === "VERSION") return new Response(`${release.version}\n`);
      if (name === "SHA256SUMS") return new Response(`${sha}  ${asset}\n`);
      if (name !== asset) return new Response("not found", { status: 404 });
      if (release.chunks) {
        const chunks = release.chunks;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            const next = chunks.shift();
            if (next === undefined) return controller.close();
            controller.enqueue(next);
            await Bun.sleep(30);
          },
        });
        return new Response(body);
      }
      return new Response(release.served ?? release.build);
    },
  });
  return seen;
}

function releaseUrls(): { releasesUrl: string; releasesApi: string } {
  const base = `http://127.0.0.1:${server!.port}`;
  return { releasesUrl: base, releasesApi: `${base}/api` };
}

function target(program: string): string {
  const file = path.join(scratch, "bin", program);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `build ${version}`);
  return file;
}

function updater(program = "tmb-dev"): Updater {
  return new Updater({ version, target: target(program), stateDir: path.join(scratch, "state"), ...releaseUrls(), enabled: true });
}

/** Runs `tmb update` as `program`; what it wrote to stdout and stderr, and the requests made when the first stderr line was written. */
async function runUpdate(program: string, args: string[], options: { tty: boolean; seen: string[]; keepTarget?: boolean }) {
  const file = options.keepTarget ? path.join(scratch, "bin", program) : target(program);
  const { releasesUrl, releasesApi } = releaseUrls();
  const env = { TMB_UPDATE_FILE: file, TMB_STATE_DIR: path.join(scratch, "state"), TMB_RELEASES_URL: releasesUrl, TMB_RELEASES_API: releasesApi, PATH: process.env.PATH };
  let stdout = "";
  let stderr = "";
  let requestsAtFirstLine = null as number | null;
  const out = { write: (text: string) => ((stdout += text), true), isTTY: options.tty };
  const err = {
    write: (text: string) => {
      requestsAtFirstLine ??= options.seen.length;
      stderr += text;
      return true;
    },
    isTTY: options.tty,
  };
  const ports = { env, stdout: out, stderr: err, stdin: { isTTY: false }, cwd: () => scratch, main: "/src/main.ts", pid: process.pid, ppid: process.ppid, platform: process.platform, execPath: process.execPath } as unknown as ProcessPorts;
  const status = await new UpdateCommand(new Runtime(ports)).run(args);
  return { status, stdout, stderr, requestsAtFirstLine, file };
}

/** Every `.part` file left under `dir`. */
function partFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".part"));
}

describe("tmb update prints each stage to stderr", () => {
  for (const channel of ["stable", "rc", "dev"] as const) {
    test(`on the ${channel} channel, it names that channel before any request, then downloads, verifies and installs`, async () => {
      const build = buildBytes(64 * 1024);
      const seen = serveRelease({ version: NEXT[channel], build });
      const program = PROGRAM[channel];
      const run = await runUpdate(program, [], { tty: false, seen });
      expect(run.status).toBe(0);
      expect(run.requestsAtFirstLine).toBe(0);
      const lines = run.stderr.split("\n").filter(Boolean);
      expect(lines[0]).toBe(`Checking the ${channel} channel…`);
      expect(lines[1]).toStartWith(`Downloading ${NEXT[channel]}`);
      expect(lines[1]).toBe(`Downloading ${NEXT[channel]} (64 KB)`);
      expect(lines.slice(2)).toEqual(["Verifying…", "Installing…"]);
      // The final lines stay on stdout, as before.
      expect(run.stdout).toBe(`Updated ${program} from ${version} to ${NEXT[channel]}.\n`);
      expect(readFileSync(run.file)).toEqual(Buffer.from(build));
    });
  }

  test("with --check, it stops after verifying and installs nothing", async () => {
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const run = await runUpdate("tmb-dev", ["--check"], { tty: false, seen });
    expect(run.stderr).not.toContain("Installing…");
    expect(run.stderr).toContain("Verifying…");
    expect(run.stdout).toBe(`tmb-dev ${NEXT.dev} is ready on the dev channel; this is ${version}.\n`);
  });

  test("a build already kept and matching its checksum is not downloaded again", async () => {
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    await runUpdate("tmb-dev", ["--check"], { tty: false, seen });
    const assetRequests = () => seen.filter((pathname) => pathname.endsWith(`/${assetName()}`)).length;
    expect(assetRequests()).toBe(1);
    const run = await runUpdate("tmb-dev", [], { tty: false, seen, keepTarget: true });
    expect(assetRequests()).toBe(1);
    expect(run.stderr).not.toContain("Downloading");
    expect(run.stderr).toContain(`${NEXT.dev} is already downloaded`);
    expect(run.stdout).toBe(`Updated tmb-dev from ${version} to ${NEXT.dev}.\n`);
  });

  test("the newest build already installed prints only the check line", async () => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    const run = await runUpdate("tmb", [], { tty: false, seen });
    expect(run.stderr).toBe("Checking the stable channel…\n");
    expect(run.stdout).toBe(`tmb ${version} is the newest on the stable channel.\n`);
  });
});

describe("the download's progress", () => {
  test("off a terminal, the output holds no carriage return and no bar", async () => {
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes() });
    const run = await runUpdate("tmb-dev", [], { tty: false, seen });
    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain("\r");
    expect(run.stderr).not.toContain("MB /");
  });

  test("on a terminal, a byte bar is redrawn in place on one line and ended with a newline", async () => {
    const build = buildBytes();
    const seen = serveRelease({ version: NEXT.dev, build });
    const run = await runUpdate("tmb-dev", [], { tty: true, seen });
    expect(run.status).toBe(0);
    expect(run.stderr).toContain("\r");
    const barLine = run.stderr.split("\n").find((line) => line.includes("\r"))!;
    const draws = barLine.split("\r").filter(Boolean);
    expect(draws.at(-1)).toContain("3.0 / 3.0 MB");
    // The line after the bar starts clean.
    expect(run.stderr).toContain("3.0 / 3.0 MB\nVerifying…\n");
  });

  test("on a terminal with no known size, the lines stay plain", async () => {
    const build = buildBytes(4096);
    const chunks = [build.slice(0, 1024), build.slice(1024, 2048), build.slice(2048, 3072), build.slice(3072)];
    const seen = serveRelease({ version: NEXT.dev, build, chunks });
    const run = await runUpdate("tmb-dev", [], { tty: true, seen });
    expect(run.status).toBe(0);
    expect(run.stderr).not.toContain("\r");
    expect(run.stderr.split("\n")[1]).toBe(`Downloading ${NEXT.dev}`);
  });
});

describe("the updater streams the build to disk", () => {
  test("a chunked body arrives as several progress reports and is kept whole", async () => {
    const build = buildBytes(4096);
    const chunks = [build.slice(0, 1024), build.slice(1024, 2048), build.slice(2048, 3072), build.slice(3072)];
    serveRelease({ version: NEXT.dev, build, chunks });
    const reports: UpdateProgress[] = [];
    const tmb = updater();
    const checked = await tmb.check({ force: true, onProgress: (progress) => reports.push(progress) });
    expect(checked).toEqual({ outcome: "staged", version: NEXT.dev });
    expect(reports[0]).toEqual({ stage: "checking", channel: "dev" });
    expect(reports[1]).toEqual({ stage: "downloading", version: NEXT.dev, totalBytes: null });
    const bytes = reports.filter((report) => report.stage === "bytes");
    expect(bytes.length).toBeGreaterThanOrEqual(2);
    const received = bytes.map((report) => (report.stage === "bytes" ? report.receivedBytes : 0));
    expect(received).toEqual([...received].sort((a, b) => a - b));
    expect(received.at(-1)).toBe(4096);
    expect(reports.at(-1)).toEqual({ stage: "verifying" });
    expect(readFileSync(tmb.staged()!.file)).toEqual(Buffer.from(build));
    expect(partFiles(path.join(scratch, "state"))).toEqual([]);
  });

  test("a corrupted body is rejected and its .part file removed", async () => {
    const build = buildBytes(8192);
    const served = buildBytes(8192);
    served[100] = served[100]! ^ 0xff;
    serveRelease({ version: NEXT.dev, build, served });
    const tmb = updater();
    const checked = await tmb.check({ force: true });
    expect(checked.outcome).toBe("failed");
    expect(checked.error).toContain("checksum mismatch");
    expect(tmb.staged()).toBeNull();
    expect(partFiles(path.join(scratch, "state"))).toEqual([]);
  });

  test("the session-start check passes no hook and stays silent", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const tmb = updater();
    expect(await tmb.check({ force: true })).toEqual({ outcome: "staged", version: NEXT.dev });
    expect(tmb.apply()).toEqual({ outcome: "applied", version: NEXT.dev });
  });
});

describe("apply() hashes a build only when this process did not just verify it", () => {
  test("after a download in this process, the copy is not hashed again", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const tmb = updater();
    await tmb.check({ force: true });
    // Changed behind the updater's back: only a second hash would notice.
    writeFileSync(tmb.staged()!.file, "changed after the check");
    const reports: UpdateProgress[] = [];
    expect(tmb.apply({ onProgress: (progress) => reports.push(progress) })).toEqual({ outcome: "applied", version: NEXT.dev });
    expect(reports).toEqual([{ stage: "installing", version: NEXT.dev }]);
    expect(readFileSync(path.join(scratch, "bin", "tmb-dev"), "utf8")).toBe("changed after the check");
  });

  test("a build kept from an earlier run is still checked", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    await updater().check({ force: true });
    const later = new Updater({ version, target: path.join(scratch, "bin", "tmb-dev"), stateDir: path.join(scratch, "state"), ...releaseUrls(), enabled: true });
    writeFileSync(later.staged()!.file, "changed after the check");
    const applied = later.apply();
    expect(applied.outcome).toBe("failed");
    expect(applied.reason).toContain("no longer matches its checksum");
    expect(readFileSync(path.join(scratch, "bin", "tmb-dev"), "utf8")).toBe(`build ${version}`);
  });
});
