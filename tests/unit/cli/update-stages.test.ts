// `tmb update` shows each stage as it starts, on stderr, and streams the build to disk while
// hashing it. These run against a local release server, never the real release repo.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyAtSessionEnd } from "../../../src/cli/commands/mcp.ts";
import { PlaceCodeGraphCommand } from "../../../src/cli/commands/place-code-graph.ts";
import { UpdateCommand } from "../../../src/cli/commands/update.ts";
import type { CodeGraphPorts } from "../../../src/cli/code-graph-command/index.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { assetName, type UpdateProgress } from "../../../src/cli/updates/release-channel.ts";
import { installedQuickChecks } from "../../../src/cli/updates/installed-checks.ts";
import { Updater } from "../../../src/cli/updates/updater.ts";
import { updateLeftovers } from "../../../src/cli/commands/doctor/update-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { CodeGraphReleases } from "../../lib/code-graph-release.ts";
import { openRecord } from "../../lib/record.ts";
import { partFiles } from "./update-fixtures.ts";

setDefaultTimeout(30_000);

/** The version this build is, as the commands under test name it. */
const { version } = new Runtime({ main: "/src/main.ts", env: {}, stderr: { isTTY: false } } as unknown as ProcessPorts);

let scratch: string;
let server: ReturnType<typeof Bun.serve> | undefined;
let codeGraphs: CodeGraphReleases;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-stages-")));
  codeGraphs = new CodeGraphReleases("0.1.2");
});

afterEach(() => {
  server?.stop(true);
  server = undefined;
  codeGraphs.stop();
  rmSync(scratch, { recursive: true, force: true });
});

const NEXT = { stable: "999.0.0", rc: "999.0.0-rc.1", dev: "999.0.0-dev.1" } as const;
type ChannelName = keyof typeof NEXT;
const PROGRAM: Record<ChannelName, string> = { stable: "tmb", rc: "tmb-rc", dev: "tmb-dev" };

/** What a build starts with, so the installed file runs: a script that answers its first argument by the variables of the test, and else does nothing. */
const RUNS = new TextEncoder().encode('#!/bin/sh\n[ -z "$PLACE_LOG" ] || echo "$* ${TMB_HANDED_OVER:-own}" >>"$PLACE_LOG"\n[ -z "$PLACE_SAYS" ] || echo "$PLACE_SAYS"\n[ -z "$PLACE_FAILS" ] || echo "$PLACE_FAILS" >&2\nexit ${PLACE_EXIT:-0}\n');

/** A build's bytes: big enough to arrive in more than one read. */
function buildBytes(size = 3 * 1024 * 1024): Uint8Array {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
  bytes.set(RUNS.subarray(0, size));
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
    // Bound to every address, it could share its port with another process's server on 127.0.0.1, which would answer instead.
    hostname: "127.0.0.1",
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
async function runUpdate(program: string, args: string[], options: { tty: boolean; seen: string[]; keepTarget?: boolean; env?: Record<string, string>; check?: CodeGraphPorts["check"] }) {
  const file = options.keepTarget ? path.join(scratch, "bin", program) : target(program);
  const { releasesUrl, releasesApi } = releaseUrls();
  const env = { TMB_UPDATE_FILE: file, TMB_STATE_DIR: path.join(scratch, "state"), TMB_RELEASES_URL: releasesUrl, TMB_RELEASES_API: releasesApi, ...codeGraphs.env(), PATH: process.env.PATH, ...options.env };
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
  const status = await new UpdateCommand(new Runtime(ports), { check: options.check ?? (async () => null) }).run(args);
  return { status, stdout, stderr, requestsAtFirstLine, file };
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
    expect(run.stdout).toBe(`tmb-dev ${NEXT.dev} is ready on the dev channel; this is ${version}.\ntmb-dev has no code-graph yet.\ncode-graph 0.1.2 is there; \`tmb-dev update\` installs it.\n`);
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
    expect(run.stdout).toStartWith(`tmb ${version} is the newest on the stable channel.\n`);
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

describe.skipIf(process.platform === "win32")("an update and the code-graph command", () => {
  const log = () => path.join(scratch, "place.log");
  const link = () => path.join(scratch, "bin", "code-graph");

  test("the program just installed puts its own in place, as no kept build, and tmb update says what it did", async () => {
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const run = await runUpdate("tmb-dev", [], { tty: false, seen, env: { PLACE_LOG: log(), PLACE_SAYS: "code-graph is in place", TMB_INSTALLED_FILE: "/x/tmb-dev" } });
    expect(run.status).toBe(0);
    expect(readFileSync(log(), "utf8")).toBe("place-code-graph --newest own\n");
    expect(run.stdout).toBe(`Updated tmb-dev from ${version} to ${NEXT.dev}.\ncode-graph is in place\n`);
  });

  test("a failure is told with its fix, and the update stands", async () => {
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const run = await runUpdate("tmb-dev", [], { tty: false, seen, env: { PLACE_FAILS: "the disk is full", PLACE_EXIT: "1" } });
    expect(run.status).toBe(0);
    expect(run.stdout).toBe(`Updated tmb-dev from ${version} to ${NEXT.dev}.\n`);
    expect(run.stderr).toEndWith("tmb-dev update: the code-graph command was not put in place: the disk is full. Run `tmb-dev update` to try again.\n");
  });

  test("an update to a build that has no such command says nothing of it", async () => {
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const run = await runUpdate("tmb-dev", [], { tty: false, seen, env: { PLACE_FAILS: "unrecognized command", PLACE_EXIT: "2" } });
    expect(run.status).toBe(0);
    expect(run.stderr).toEndWith("Installing…\n");
  });

  test("a session's end starts the same and never waits for it; a program that cannot start one leaves the update as it is", async () => {
    // Too short for its own shebang line, so the system cannot run it.
    serveRelease({ version: NEXT.dev, build: new Uint8Array([0, 1, 2, 3]) });
    const tmb = updater();
    await tmb.check();
    const lines: string[] = [];
    applyAtSessionEnd(tmb, process.env, (line) => lines.push(line));
    expect(lines).toEqual([`tmb: updated to ${NEXT.dev}; the next session runs it`]);
  });

  test("a session's end hands the program just installed the environment it was given", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const tmb = updater();
    await tmb.check();
    applyAtSessionEnd(tmb, { PATH: process.env.PATH, PLACE_LOG: log() }, () => {});
    // It runs on its own.
    for (const stop = Date.now() + 10_000; !existsSync(log()) && Date.now() < stop; ) await Bun.sleep(20);
    expect(readFileSync(log(), "utf8")).toBe("place-code-graph --newest own\n");
  });

  test("an exit of 0 with a line on stderr, why no newer code-graph is in use, is told too", async () => {
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const run = await runUpdate("tmb-dev", [], { tty: false, seen, env: { PLACE_FAILS: "0.1.2 stays in use" } });
    expect(run.stdout).toBe(`Updated tmb-dev from ${version} to ${NEXT.dev}.\n0.1.2 stays in use\n`);
  });

  test("with nothing newer, tmb update brings the newest code-graph and --check only says it is there", async () => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    const inState = () => (existsSync(path.join(scratch, "state", "code-graph")) ? readdirSync(path.join(scratch, "state", "code-graph")) : []).sort();
    const unused = await runUpdate("tmb", ["--check"], { tty: false, seen });
    expect(unused.stdout).toBe(`tmb ${version} is the newest on the stable channel.\ntmb has no code-graph yet.\ncode-graph 0.1.2 is there; \`tmb update\` installs it.\n`);
    expect(inState()).toEqual([]);
    const run = await runUpdate("tmb", [], { tty: false, seen });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(`${link()} now runs code-graph 0.1.2`);
    const again = await runUpdate("tmb", [], { tty: false, seen });
    expect(again.stdout).toBe(`tmb ${version} is the newest on the stable channel.\ntmb uses code-graph 0.1.2.\n`);
    codeGraphs.versions.push("0.1.3", "0.1.9");
    codeGraphs.bare.add("0.1.9");
    const before = inState();
    expect((await runUpdate("tmb", ["--check"], { tty: false, seen })).stdout).toContain("tmb uses code-graph 0.1.2.\ncode-graph 0.1.3 is there; `tmb update` installs it.\n");
    expect(inState()).toEqual(before);
    expect(codeGraphs.downloaded).not.toContain("0.1.3");
    expect((await runUpdate("tmb", [], { tty: false, seen })).stdout).toContain(`${link()} now runs code-graph 0.1.3`);
    const away = await runUpdate("tmb", ["--check"], { tty: false, seen, env: { TMB_CODE_GRAPH_RELEASES_URL: "http://127.0.0.1:9" } });
    expect(away).toMatchObject({ status: 0, stderr: expect.stringContaining("tmb update: could not look for a newer code-graph: could not read the versions") });
  });

  test("a newer code-graph a session start's look refused is named with the reason at each update and --check, and not downloaded again", async () => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    const { file } = await runUpdate("tmb", [], { tty: false, seen });
    codeGraphs.versions.push("0.1.3");
    // What a session start runs in the background, its output ignored.
    const env = { TMB_UPDATE_FILE: file, TMB_STATE_DIR: path.join(scratch, "state"), ...codeGraphs.env() };
    const silent = { write: () => true, isTTY: false };
    const background = new Runtime({ env, stdout: silent, stderr: silent, main: "/src/main.ts", platform: process.platform } as unknown as ProcessPorts);
    expect(await new PlaceCodeGraphCommand(background, { check: async () => "it lacks lookupSymbol" }).run(["--newest"])).toBe(0);
    for (const args of [[], ["--check"], [], ["--check"]]) {
      const run = await runUpdate("tmb", args, { tty: false, seen });
      expect(run).toMatchObject({ status: 0, stderr: "Checking the stable channel…\n" });
      expect(run.stdout).toBe(`tmb ${version} is the newest on the stable channel.\ntmb uses code-graph 0.1.2.\ncode-graph 0.1.3 is newer, but does not work with tmb ${version}: it lacks lookupSymbol\n`);
    }
    expect(codeGraphs.downloaded).toEqual(["0.1.2", "0.1.3"]);
  });

  test("one that update itself refuses is told once in that run", async () => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    await runUpdate("tmb", [], { tty: false, seen });
    codeGraphs.versions.push("0.1.3");
    const run = await runUpdate("tmb", [], { tty: false, seen, check: async () => "it is broken" });
    expect(`${run.stdout}${run.stderr}`.match(/it is broken/g)).toHaveLength(1);
  });

  test("a code-graph in use that is damaged is named with what is wrong by --check", async () => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    await runUpdate("tmb", [], { tty: false, seen });
    rmSync(path.join(scratch, "state", "code-graph", "0.1.2", "dist"), { recursive: true });
    const run = await runUpdate("tmb", ["--check"], { tty: false, seen });
    expect(run.stdout).toMatch(/\ntmb cannot use its code-graph 0\.1\.2: in .+ is missing or damaged\n/);
  });

  test("an update that waits for another tmb still names the code-graph in use", async () => {
    const current = serveRelease({ version, build: buildBytes(16) });
    await runUpdate("tmb-dev", [], { tty: false, seen: current });
    server!.stop(true);
    const seen = serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    await runUpdate("tmb-dev", ["--check"], { tty: false, seen });
    // Held by a running process, as another tmb that updates.
    writeFileSync(path.join(scratch, "state", "update.lock"), String(process.ppid));
    const run = await runUpdate("tmb-dev", [], { tty: false, seen });
    expect(run.stdout).toContain("is ready but not installed yet");
    expect(run.stdout).toEndWith("tmb-dev uses code-graph 0.1.2.\n");
  });

  test("with tmb's channel unreachable, update still brings code-graph, reports the channel and exits 1", async () => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    const env = { TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9" };
    const checked = await runUpdate("tmb", ["--check"], { tty: false, seen, env });
    expect(checked).toMatchObject({ status: 1, stdout: "tmb has no code-graph yet.\ncode-graph 0.1.2 is there; `tmb update` installs it.\n" });
    expect(codeGraphs.downloaded).toEqual([]);
    const run = await runUpdate("tmb", [], { tty: false, seen, env });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("tmb update: could not reach the stable channel: ");
    expect(run.stdout).toContain(`${link()} now runs code-graph 0.1.2`);
    expect(run.stdout).toEndWith("tmb uses code-graph 0.1.2.\n");
  });

  test.each<[string, string, Record<string, string>]>([
    ["with TMB_NO_UPDATE=1", "tmb-dev", { TMB_NO_UPDATE: "1" }],
    ["of a pinned program", "tmb-1.2.3", {}],
  ])("tmb update %s brings a code-graph when there is none, and looks for no newer one", async (_, program, env) => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    const update = (...args: string[]) => runUpdate(program, args, { tty: false, seen, env });
    await update();
    expect(codeGraphs.downloaded).toEqual(["0.1.2"]);
    codeGraphs.versions.push("0.1.3");
    codeGraphs.requests.length = 0;
    await update();
    await update("--check");
    expect(codeGraphs.requests).toEqual([]);
  });

  test("with nothing newer and a folder that cannot be written, it names the fix and exits 0", async () => {
    const seen = serveRelease({ version, build: buildBytes(16) });
    mkdirSync(path.join(scratch, "state"));
    writeFileSync(path.join(scratch, "state", "code-graph"), "a file in the folder's place");
    const run = await runUpdate("tmb", [], { tty: false, seen });
    expect(run.status).toBe(0);
    expect(run.stderr).toMatch(/tmb update: the code-graph command was not put in place: could not write .+ Run `tmb update` to try again\.\n$/);
  });
});

describe.skipIf(process.platform === "win32")("an update inside a project", () => {
  const log = () => path.join(scratch, "calls.log");
  const FOUND = "1 thing needs a look:\\n  ! config keys: made up";
  /** A build that logs each call with its folder, and answers doctor as `answer` says. */
  const build = (answer: string) => new TextEncoder().encode(`#!/bin/sh\necho "$* $PWD \${TMB_HANDED_OVER:-own}" >>"${log()}"\n[ "$1" = doctor ] || exit 0\n${answer}\n`);
  const update = async (answer: string, project = true) => {
    if (project) openRecord({}, scratch).close();
    return runUpdate("tmb-dev", [], { tty: false, seen: serveRelease({ version: NEXT.dev, build: build(answer) }) });
  };
  const UPDATED = `Updated tmb-dev from ${version} to ${NEXT.dev}.\n`;

  test("prints what the quick checks of the new build find there", async () => {
    const run = await update(`printf '${FOUND}\\n'`);
    expect(run).toMatchObject({ status: 0, stdout: `${UPDATED}1 thing needs a look:\n  ! config keys: made up\n` });
    expect(readFileSync(log(), "utf8")).toEndWith(`doctor --quick ${scratch} own\n`);
  });

  test.each([["finds nothing", "exit 0"], ["does not know them", "echo usage; echo unknown option >&2; exit 2"], ["fails", "echo half; exit 1"]])("says nothing of a build that %s", async (_, answer) => {
    const run = await update(answer);
    expect(run).toMatchObject({ status: 0, stdout: UPDATED });
    expect(run.stderr).toEndWith("Installing…\n");
  });

  test("outside a project runs none", async () => {
    expect(await update("echo found", false)).toMatchObject({ status: 0, stdout: UPDATED });
    expect(readFileSync(log(), "utf8")).not.toContain("doctor");
  });

  test("a build that does not end in time, or cannot start, answers nothing", () => {
    const file = path.join(scratch, "slow");
    writeFileSync(file, "#!/bin/sh\necho half\nexec sleep 20\n", { mode: 0o755 });
    expect(installedQuickChecks(file, scratch, process.env, 200)).toBeNull();
    expect(installedQuickChecks(path.join(scratch, "gone"), scratch, process.env)).toBeNull();
  });
});

describe("the updater streams the build to disk", () => {
  test("a chunked body arrives as several progress reports and is kept whole", async () => {
    const build = buildBytes(4096);
    const chunks = [build.slice(0, 1024), build.slice(1024, 2048), build.slice(2048, 3072), build.slice(3072)];
    serveRelease({ version: NEXT.dev, build, chunks });
    const reports: UpdateProgress[] = [];
    const tmb = updater();
    const checked = await tmb.check({ onProgress: (progress) => reports.push(progress) });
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
    const checked = await tmb.check();
    expect(checked.outcome).toBe("failed");
    expect(checked.error).toContain("checksum mismatch");
    expect(tmb.staged()).toBeNull();
    expect(partFiles(path.join(scratch, "state"))).toEqual([]);
  });
});

describe("apply() hashes a build unless tmb update says it just verified it", () => {
  test("with no options, a build this process just downloaded and verified is hashed again, and a changed one refused and dropped", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const tmb = updater();
    await tmb.check();
    // Changed behind the updater's back, as in the hours between a session's start and its end.
    writeFileSync(tmb.staged()!.file, "changed after the check");
    const applied = tmb.apply();
    expect(applied.outcome).toBe("failed");
    expect(applied.reason).toContain("no longer matches its checksum");
    expect(tmb.staged()).toBeNull();
    expect(existsSync(path.join(scratch, "state", "staged.json"))).toBe(false);
    expect(readFileSync(path.join(scratch, "bin", "tmb-dev"), "utf8")).toBe(`build ${version}`);
  });

  test("with trustVerified, a build this process just downloaded and verified is not hashed again", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const tmb = updater();
    await tmb.check();
    // Only a second hash would notice this change.
    writeFileSync(tmb.staged()!.file, "changed after the check");
    expect(tmb.apply({ trustVerified: true })).toEqual({ outcome: "applied", version: NEXT.dev });
    expect(readFileSync(path.join(scratch, "bin", "tmb-dev"), "utf8")).toBe("changed after the check");
  });

  test("tmb update installs the build it verified", async () => {
    const build = buildBytes(1024);
    const seen = serveRelease({ version: NEXT.dev, build });
    // The command builds its own Updater, so watch the options its apply call receives.
    const realApply = Updater.prototype.apply;
    const applyOptions: unknown[] = [];
    Updater.prototype.apply = function (this: Updater, options) {
      applyOptions.push(options);
      return realApply.call(this, options);
    };
    try {
      const run = await runUpdate("tmb-dev", [], { tty: false, seen });
      expect(run.status).toBe(0);
      expect(readFileSync(run.file)).toEqual(Buffer.from(build));
    } finally {
      Updater.prototype.apply = realApply;
    }
    expect(applyOptions).toHaveLength(1);
    expect(applyOptions[0]).toMatchObject({ trustVerified: true });
  });

  test("a build kept from an earlier run is still checked, even with trustVerified", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    await updater().check();
    const later = new Updater({ version, target: path.join(scratch, "bin", "tmb-dev"), stateDir: path.join(scratch, "state"), ...releaseUrls(), enabled: true });
    writeFileSync(later.staged()!.file, "changed after the check");
    const applied = later.apply({ trustVerified: true });
    expect(applied.outcome).toBe("failed");
    expect(applied.reason).toContain("no longer matches its checksum");
    expect(readFileSync(path.join(scratch, "bin", "tmb-dev"), "utf8")).toBe(`build ${version}`);
  });
});

describe("apply() says it installs only once it holds the lock", () => {
  test("while another running tmb holds update.lock, it reports no installing stage and waits", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const tmb = updater();
    await tmb.check();
    // This test's own process is running, so the lock counts as held by another live tmb.
    writeFileSync(path.join(scratch, "state", "update.lock"), String(process.ppid));
    const reports: UpdateProgress[] = [];
    const applied = tmb.apply({ onProgress: (progress) => reports.push(progress) });
    expect(applied).toEqual({ outcome: "waiting", version: NEXT.dev, reason: "another tmb is updating" });
    expect(reports).toEqual([]);
  });

  test("when it takes the lock and installs, it reports installing once", async () => {
    serveRelease({ version: NEXT.dev, build: buildBytes(1024) });
    const tmb = updater();
    await tmb.check();
    const reports: UpdateProgress[] = [];
    expect(tmb.apply({ onProgress: (progress) => reports.push(progress) })).toEqual({ outcome: "applied", version: NEXT.dev });
    expect(reports).toEqual([{ stage: "installing", version: NEXT.dev }]);
  });
});

describe("doctor and a download under way", () => {
  test("the download's file is not left over while its process runs, and is once that process is gone", async () => {
    const build = buildBytes(4096);
    const chunks = [build.slice(0, 1024), build.slice(1024, 2048), build.slice(2048, 3072), build.slice(3072)];
    serveRelease({ version: NEXT.dev, build, chunks });
    const stateDir = path.join(scratch, "state");
    const leftovers = (isRunning: (pid: number) => boolean) => updateLeftovers({ installed: null, stateDir, isRunning } as unknown as DoctorEnv);
    const seen: { file: string[]; whileRunning: string[]; onceGone: string[] }[] = [];
    const tmb = updater();
    const checked = await tmb.check({
      onProgress: (progress) => {
        if (progress.stage !== "bytes" || seen.length > 0) return;
        seen.push({ file: partFiles(stateDir).map((name) => path.join(stateDir, name)), whileRunning: leftovers((pid) => pid === process.pid), onceGone: leftovers(() => false) });
      },
    });
    expect(checked).toEqual({ outcome: "staged", version: NEXT.dev });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.file).toHaveLength(1);
    expect(seen[0]!.whileRunning).toEqual([]);
    expect(seen[0]!.onceGone).toEqual(seen[0]!.file);
  });
});
