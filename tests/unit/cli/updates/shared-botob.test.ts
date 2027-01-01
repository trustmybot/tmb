import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { isProcessRunning, lastSharedBotobOutcome, rememberToldProblem, type SharedBotobOptions, type SharedBotobPorts, updateSharedBotob, wasProblemTold } from "../../../../src/cli/updates/index.ts";

setDefaultTimeout(30_000);

const OLD = "0.1.0-dev.21.gh21";
const NEW = "0.1.0-dev.22.gh22";
const COMMIT = "a".repeat(40);
const ARCHIVE = `btb-darwin-${process.arch === "arm64" ? "arm64" : "x64"}.tar.gz`;
const OUTPUT = "text that only BoToB says";

type ReleaseRun = NonNullable<SharedBotobPorts["release"]>;
type Client = NonNullable<SharedBotobPorts["client"]>;

let root: string;
let home: string;
let stateRoot: string;
let program: string;
let log: string;
let options: SharedBotobOptions;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-shared-botob-")));
  home = path.join(root, "home");
  stateRoot = path.join(root, "state", "botob-releases");
  program = path.join(home, ".local", "bin", "btb");
  log = path.join(root, "log");
  mkdirSync(path.join(root, "bin"));
  mkdirSync(home);
  writeFileSync(path.join(root, "bin", "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  options = {
    stateRoot, channel: "dev", platform: "darwin", arch: process.arch === "arm64" ? "arm64" : "x64", botobHome: path.join(root, "botob"),
    env: { HOME: home, PATH: `${path.join(root, "bin")}:/usr/bin:/bin`, GH_TOKEN: "not-a-real-token", HTTPS_PROXY: "http://proxy.test", SECRET: "no" },
  };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function nativeHeader(): Buffer {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(process.arch === "arm64" ? 0x0100000c : 0x01000007, 4);
  bytes.writeUInt32LE(2, 12);
  return bytes;
}

function archiveOf(bytes: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write("btb");
  header.write(bytes.length.toString(8).padStart(11, "0"), 124);
  header.fill(32, 148, 156);
  header.write("0", 156);
  header.write("ustar\0" + "00", 257);
  header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0") + "\0 ", 148);
  return gzipSync(Buffer.concat([header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512 + 1024)]));
}

const capabilitiesOf = (...capabilities: string[]) => JSON.stringify({ version: 1, result: "capabilities", capabilities });
const runtimeOf = (version: string, buildId: string | null = COMMIT) => JSON.stringify({
  version: 1, result: "runtime", client: { version, build_id: buildId, supported_schema: 14 }, store: { state: "absent" }, server: { state: "absent" },
  compatibility: { client_store: "not_applicable", server_store: "not_applicable" },
});

/** The published release, through a `gh` that is never started. */
function published(faults: { listing?: Error; download?: boolean; checksum?: boolean; probe?: boolean; bytes?: Buffer } = {}) {
  const archive = archiveOf(faults.bytes ?? nativeHeader());
  const sums = Buffer.from(`${faults.checksum ? "0".repeat(64) : sha256(archive)}  ${ARCHIVE}\n`);
  const pages = [[{
    tag_name: `v${NEW}`, target_commitish: COMMIT, draft: false, prerelease: true,
    assets: [{ name: "SHA256SUMS", id: 21, size: sums.length }, { name: ARCHIVE, id: 22, size: archive.length }],
  }]];
  const calls: string[][] = [];
  const run: ReleaseRun = async (_file, args) => {
    calls.push([...args]);
    if (args[0] === "capabilities") return Buffer.from(faults.probe ? OUTPUT : capabilitiesOf("self_update"));
    if (args[0] === "runtime") return Buffer.from(runtimeOf(NEW));
    if (args[1]!.includes("releases?")) {
      if (faults.listing) throw faults.listing;
      return Buffer.from(JSON.stringify(pages));
    }
    if (faults.download) throw new Error(OUTPUT);
    return args[1]!.endsWith("/21") ? sums : archive;
  };
  return { run, calls };
}

function placeProgram(script: string, mode = 0o755): void {
  mkdirSync(path.dirname(program), { recursive: true });
  writeFileSync(program, `#!/bin/sh\necho "$*" >> '${log}'\n${script}\n`);
  chmodSync(program, mode);
}

/** A shared program that answers `btb update` with `answer`. */
const placeUpdating = (answer: string, exitCode = 0) => placeProgram(`
  case "$1" in
    capabilities) echo '${capabilitiesOf("agent_list", "self_update")}' ;;
    update) echo '${answer}'; exit ${exitCode} ;;
  esac`);

const placeOld = (version = OLD, buildId: string | null = COMMIT) => placeProgram(`
  case "$1" in
    capabilities) echo '${capabilitiesOf("agent_list")}' ;;
    runtime) echo '${runtimeOf(version, buildId)}' ;;
  esac`);

/** The release's own `btb install`; any other question goes to the program at the shared place. */
function installer(result: { exitCode?: number; timedOut?: boolean; places?: string | null } = {}) {
  const installs: { file: string; args: readonly string[]; options: Parameters<Client>[2] }[] = [];
  const client: Client = async (file, args, settings) => {
    if (file === program) {
      const { stdout, exitCode } = Bun.spawnSync([file, ...args], { cwd: settings.cwd, env: settings.env });
      return { stdout: stdout.toString(), exitCode, timedOut: false };
    }
    expect(readFileSync(file).equals(nativeHeader())).toBe(true);
    expect(lstatSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    installs.push({ file, args, options: settings });
    if (result.places !== null) placeOld(result.places ?? NEW);
    return { stdout: OUTPUT, exitCode: result.timedOut ? null : result.exitCode ?? 0, timedOut: result.timedOut ?? false };
  };
  return { client, installs };
}

const calls = () => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];

function treeOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).map(entry => {
    const file = path.join(entry.parentPath, entry.name);
    return `${file} ${lstatSync(file).mode} ${entry.isFile() ? sha256(readFileSync(file)) : ""}`;
  }).sort();
}

describe("without a program at the shared place", () => {
  test("the verified newest release installs itself and its download is removed", async () => {
    const release = published();
    const { client, installs } = installer();
    expect(await updateSharedBotob(options, { release: release.run, client })).toEqual({ status: "installed", version: NEW });
    expect(release.calls.slice(-2)).toEqual([["capabilities", "--json"], ["runtime", "--json"]]);
    expect(installs).toHaveLength(1);
    expect(installs[0]!.args).toEqual(["install"]);
    expect(installs[0]!.file.startsWith(stateRoot + path.sep)).toBe(true);
    expect(installs[0]!.options).toEqual({ cwd: home, env: { HOME: home, BTB_HOME: options.botobHome, PATH: options.env!.PATH! }, timeout: 600_000 });
    expect(readdirSync(stateRoot)).toEqual(["shared-btb.json"]);
    expect(lastSharedBotobOutcome(stateRoot)).toMatchObject({ status: "installed", version: NEW, at: expect.any(String) });
  });

  test.each([
    ["an older program is still there", { places: OLD }, { code: "program_unusable", passes: false }],
    ["the install fails", { exitCode: 1, places: null }, { code: "unavailable", passes: false }],
    ["the install takes too long", { timedOut: true, places: null }, { code: "timeout", passes: true }],
    ["nothing answers afterwards", { places: null }, { code: "answer_unreadable", passes: false }],
  ] as const)("%s: a problem, and no download stays", async (_, result, expected) => {
    const outcome = await updateSharedBotob(options, { release: published().run, client: installer(result).client });
    expect(outcome).toMatchObject({ status: "problem", version: NEW, ...expected });
    expect(JSON.stringify(outcome)).not.toContain(OUTPUT);
    expect(readdirSync(stateRoot)).toEqual(["shared-btb.json"]);
    expect(lastSharedBotobOutcome(stateRoot)).toMatchObject({ status: "problem", ...expected });
  });

  test.each([
    ["no connection", { listing: new Error(OUTPUT) }, { code: "release_unavailable", passes: true }],
    ["no sign-in", { listing: Object.assign(new Error(OUTPUT), { code: 4 }) }, { code: "gh_signed_out", passes: true }],
    ["a failed download", { download: true }, { code: "release_unavailable", passes: true }],
    ["another checksum", { checksum: true }, { code: "checksum_mismatch", passes: false }],
    ["an archive without a program for this Mac", { bytes: Buffer.alloc(32) }, { code: "program_unusable", passes: false }],
    ["a failed isolated check", { probe: true }, { code: "program_unusable", passes: false }],
  ])("%s installs nothing and leaves no download", async (_, faults, expected) => {
    const { client, installs } = installer();
    const outcome = await updateSharedBotob(options, { release: published(faults).run, client });
    expect(outcome).toMatchObject({ status: "problem", ...expected });
    expect(JSON.stringify(outcome)).not.toContain(OUTPUT);
    expect(installs).toHaveLength(0);
    expect(existsSync(program)).toBe(false);
    expect(readdirSync(stateRoot)).toEqual(["shared-btb.json"]);
  });

  test("a problem the owner was told of stays told while it lasts, and is a new one after a success", async () => {
    const told = { code: "unavailable", version: NEW } as const;
    const fails = { exitCode: 1, places: null };
    await updateSharedBotob(options, { release: published().run, client: installer(fails).client });
    rememberToldProblem(stateRoot, told);
    await updateSharedBotob(options, { release: published().run, client: installer(fails).client });
    expect(wasProblemTold(stateRoot, told)).toBe(true);
    expect(await updateSharedBotob(options, { release: published().run, client: installer().client })).toMatchObject({ status: "installed" });
    expect(wasProblemTold(stateRoot, told)).toBe(false);
  });

  test("a missing GitHub CLI passes by itself", async () => {
    expect(await updateSharedBotob({ ...options, env: { HOME: home, PATH: path.join(root, "empty") } }))
      .toMatchObject({ status: "problem", code: "gh_missing", passes: true });
  });

  test("a download that a killed run left is removed", async () => {
    const left = path.join(stateRoot, ".shared-btb-download", ".probe-left");
    mkdirSync(left, { recursive: true });
    await updateSharedBotob(options, { release: published().run, client: installer().client });
    expect(readdirSync(stateRoot)).toEqual(["shared-btb.json"]);
  });

  test.skipIf(process.platform !== "darwin")("a compiled stand-in goes from download to installation", async () => {
    const source = path.join(root, "client.c");
    const built = path.join(root, "client");
    const script = path.join(root, "client.sh");
    writeFileSync(script, `
      case "$2" in
        capabilities) echo '${capabilitiesOf("self_update")}' ;;
        runtime) echo '${runtimeOf(NEW)}' ;;
        install) mkdir -p "$HOME/.local/bin" && cp "$1" "$HOME/.local/bin/btb" && chmod 755 "$HOME/.local/bin/btb" && echo '${OUTPUT}' ;;
        *) exit 1 ;;
      esac`);
    writeFileSync(source, `
      #include <unistd.h>
      int main(int argc, char **argv) { return execl("/bin/sh", "sh", "${script}", argv[0], argv[1], (char *)0); }
    `);
    const compiled = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-arch", process.arch === "arm64" ? "arm64" : "x86_64", source, "-o", built]);
    expect(compiled.stderr.toString()).toBe("");
    const release = published({ bytes: readFileSync(built) });
    const run: ReleaseRun = async (file, args, settings) => args[0] === "api" ? release.run(file, args, settings)
      : Buffer.from(Bun.spawnSync([file, ...args], { cwd: settings.cwd, env: settings.env }).stdout);
    expect(await updateSharedBotob(options, { release: run })).toEqual({ status: "installed", version: NEW });
    expect(readFileSync(program).equals(readFileSync(built))).toBe(true);
    expect(readdirSync(stateRoot)).toEqual(["shared-btb.json"]);
  });
});

describe("with a program at the shared place", () => {
  test("it updates itself, and tmb downloads nothing", async () => {
    placeUpdating(`{"version":1,"result":"update","state":"updated","from":"${OLD}","to":"${NEW}"}`);
    const release = published();
    expect(await updateSharedBotob(options, { release: release.run })).toEqual({ status: "updated", from: OLD, version: NEW });
    expect(calls()).toEqual(["capabilities --json", "update --json"]);
    expect(release.calls).toHaveLength(0);
    expect(lastSharedBotobOutcome(stateRoot)).toMatchObject({ status: "updated", from: OLD, version: NEW });
  });

  test("the newest one is current", async () => {
    placeUpdating(`{"version":1,"result":"update","state":"current","from":"${NEW}","to":"${NEW}"}`);
    expect(await updateSharedBotob(options)).toEqual({ status: "current", version: NEW });
  });

  test("the update gets only what it needs: no other variable, no input and a process group of its own", async () => {
    const env = path.join(root, "env");
    placeProgram(`
      if [ "$1" = capabilities ]; then echo '${capabilitiesOf("self_update")}'; exit; fi
      /usr/bin/env > '${env}'
      if read -r line; then exit 1; fi
      kill -0 -$$ || exit 1
      echo '{"version":1,"result":"update","state":"current","from":"${NEW}","to":"${NEW}"}'`);
    expect(await updateSharedBotob(options)).toEqual({ status: "current", version: NEW });
    const given = Object.fromEntries(readFileSync(env, "utf8").trim().split("\n").map(line => line.split(/=(.*)/s).slice(0, 2)));
    for (const added of ["PWD", "SHLVL", "_", "OLDPWD", "__CF_USER_TEXT_ENCODING"]) delete given[added];
    expect(given).toEqual({
      HOME: home, BTB_HOME: options.botobHome, PATH: options.env!.PATH, GH_TOKEN: "not-a-real-token", HTTPS_PROXY: "http://proxy.test",
      GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0",
    });
  });

  test("a release from before self_update is replaced by the newest release's own install", async () => {
    placeOld();
    const { client, installs } = installer();
    expect(await updateSharedBotob(options, { release: published().run, client })).toEqual({ status: "installed", from: OLD, version: NEW });
    expect(installs).toHaveLength(1);
  });

  test("a release from before self_update that is not older than the newest one stays", async () => {
    placeOld("0.1.0-dev.23.gh23");
    const release = published();
    const { client, installs } = installer();
    expect(await updateSharedBotob(options, { release: release.run, client })).toEqual({ status: "current", version: "0.1.0-dev.23.gh23" });
    expect(release.calls).toHaveLength(1);
    expect(installs).toHaveLength(0);
  });

  test.each(["link", "folder", "writable by the group", "writable by others", "not executable", "another user's", "in a folder that the group can write", "in a folder that others can write"])(
    "what is %s is refused and left as it is", async kind => {
      placeUpdating("{}");
      let user: number | undefined;
      if (kind === "link") {
        const target = path.join(root, "elsewhere");
        writeFileSync(target, readFileSync(program), { mode: 0o755 });
        rmSync(program);
        symlinkSync(target, program);
      }
      if (kind === "folder") {
        rmSync(program);
        mkdirSync(program);
      }
      if (kind === "writable by the group") chmodSync(program, 0o775);
      if (kind === "writable by others") chmodSync(program, 0o757);
      if (kind === "not executable") chmodSync(program, 0o644);
      if (kind === "in a folder that the group can write") chmodSync(path.dirname(program), 0o775);
      if (kind === "in a folder that others can write") chmodSync(path.dirname(program), 0o757);
      if (kind === "another user's") user = process.getuid!() + 1;
      const before = treeOf(home);
      const release = published();
      for (const checkOnly of [true, false]) {
        expect(await updateSharedBotob({ ...options, checkOnly }, { release: release.run, ...(user === undefined ? {} : { user }) }))
          .toMatchObject({ status: "problem", code: "place_unusable", passes: false, reason: expect.stringContaining("in a folder of yours") });
      }
      expect(treeOf(home)).toEqual(before);
      expect(calls()).toEqual([]);
      expect(release.calls).toHaveLength(0);
    },
  );
});

test("an empty folder that others can write gets no program, and one behind a link is judged itself", async () => {
  const elsewhere = path.join(root, "elsewhere");
  mkdirSync(elsewhere);
  mkdirSync(path.join(home, ".local"));
  symlinkSync(elsewhere, path.dirname(program));
  chmodSync(elsewhere, 0o777);
  const { client, installs } = installer();
  expect(await updateSharedBotob(options, { release: published().run, client })).toMatchObject({ status: "problem", code: "place_unusable" });
  expect(installs).toHaveLength(0);
  chmodSync(elsewhere, 0o755);
  expect(await updateSharedBotob(options, { release: published().run, client })).toEqual({ status: "installed", version: NEW });
});

describe("problems of an update", () => {
  test.each([
    ["update_running", true], ["gh_missing", true], ["gh_signed_out", true], ["release_unavailable", true],
    ["place_unusable", false], ["source_build", false], ["checksum_mismatch", false], ["program_unusable", false],
    ["data_upgrade_failed", false], ["unavailable", false], ["not_shared_program", false], ["invalid_arguments", false],
  ])("%s passes by itself: %p", async (code, passes) => {
    placeUpdating(`{"version":1,"result":"error","error":"${code}"}`, 1);
    const outcome = await updateSharedBotob(options);
    expect(outcome).toMatchObject({ status: "problem", code, passes, reason: expect.stringMatching(/^[^\n]+\.$/) });
    expect(lastSharedBotobOutcome(stateRoot)).toMatchObject({ code, passes });
  });

  test.each(["new_code", "timeout", "toString"])("the unknown code %s is for the owner and is not passed on", async code => {
    placeUpdating(`{"version":1,"result":"error","error":"${code}"}`, 1);
    expect(await updateSharedBotob(options)).toMatchObject({ status: "problem", code: "unknown_code", passes: false });
  });

  test.each([
    ["text", OUTPUT, 0],
    ["another version", `{"version":2,"result":"update","state":"current","from":"${NEW}","to":"${NEW}"}`, 0],
    ["another state", `{"version":1,"result":"update","state":"other","from":"${OLD}","to":"${NEW}"}`, 0],
    ["a check's state", `{"version":1,"result":"update","state":"available","from":"${OLD}","to":"${NEW}"}`, 0],
    ["no versions", `{"version":1,"result":"update","state":"current"}`, 0],
    ["a success that failed", `{"version":1,"result":"update","state":"current","from":"${NEW}","to":"${NEW}"}`, 1],
    ["too much", `{"version":1,"result":"update","state":"current","from":"${NEW}","to":"${NEW}","more":"${"x".repeat(70_000)}"}`, 0],
  ])("an answer with %s cannot be read and is for the owner", async (_, answer, exitCode) => {
    placeUpdating(answer, exitCode);
    const outcome = await updateSharedBotob(options);
    expect(outcome).toMatchObject({ status: "problem", code: "answer_unreadable", passes: false });
    expect(JSON.stringify(outcome)).not.toContain(OUTPUT);
  });

  test("a program that does not say what it can do is left as it is", async () => {
    placeProgram(`echo '{"version":1,"result":"capabilities","status":"problem","reason":"${OUTPUT}"}'`);
    const release = published();
    const outcome = await updateSharedBotob(options, { release: release.run });
    expect(outcome).toMatchObject({
      status: "problem", code: "answer_unreadable", passes: false,
      reason: "The BoToB at `~/.local/bin/btb` gave no answer that tmb can read, so try again, and if it still gives none, move `~/.local/bin/btb` away to let tmb install the newest release.",
    });
    expect(JSON.stringify(outcome)).not.toContain(OUTPUT);
    expect(release.calls).toHaveLength(0);
  });

  test("an update and a question over the limit are stopped and pass by themselves", async () => {
    const pids = path.join(root, "pids");
    placeProgram(`
      if [ "$1" = capabilities ]; then echo '${capabilitiesOf("self_update")}'; exit; fi
      sleep 60 &
      echo "$$ $!" > '${pids}'
      wait`);
    expect(await updateSharedBotob(options, { limits: { change: 2_000 } })).toMatchObject({ status: "problem", code: "timeout", passes: true });
    const started = readFileSync(pids, "utf8").trim().split(" ").map(Number);
    expect(started).toHaveLength(2);
    while (started.some(isProcessRunning)) await Bun.sleep(10);
    placeProgram("sleep 60");
    expect(await updateSharedBotob(options, { limits: { question: 100 } })).toMatchObject({ status: "problem", code: "timeout", passes: true });
  });
});

describe("a check", () => {
  const check = (ports: SharedBotobPorts = {}) => updateSharedBotob({ ...options, checkOnly: true }, ports);

  test("tells which release would be installed and writes nothing", async () => {
    const before = treeOf(root);
    const release = published();
    expect(await check({ release: release.run })).toEqual({ status: "available", version: NEW });
    expect(release.calls).toHaveLength(1);
    expect(treeOf(root)).toEqual(before);

    placeOld();
    const withOld = treeOf(root);
    expect(await check({ release: release.run })).toEqual({ status: "available", from: OLD, version: NEW });
    rmSync(log);
    expect(treeOf(root)).toEqual(withOld);
  });

  test.each([
    ["available", OLD, { status: "available", from: OLD, version: NEW }],
    ["unfinished", NEW, { status: "available", from: NEW, version: NEW }],
    ["current", NEW, { status: "current", version: NEW }],
  ])("passes on the state %s of the program there and writes nothing", async (state, from, expected) => {
    placeUpdating(`{"version":1,"result":"update","state":"${state}","from":"${from}","to":"${NEW}"}`);
    const before = treeOf(root);
    expect(await check()).toEqual(expected as Awaited<ReturnType<typeof check>>);
    expect(calls()).toEqual(["capabilities --json", "update --check --json"]);
    rmSync(log);
    expect(treeOf(root)).toEqual(before);
  });
});

test("of two runs at once, one works and the other gives up", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const release = published();
  const { client, installs } = installer();
  const first = updateSharedBotob(options, { release: async (...call) => { await promise; return release.run(...call); }, client });
  expect(await updateSharedBotob(options, { release: release.run, client })).toMatchObject({ status: "problem", code: "update_running", passes: true });
  expect(lastSharedBotobOutcome(stateRoot)).toBeNull();
  resolve();
  expect(await first).toEqual({ status: "installed", version: NEW });
  expect(installs).toHaveLength(1);
  expect(lastSharedBotobOutcome(stateRoot)).toMatchObject({ status: "installed" });
});

test("what skips managed BoToB skips the shared one, without touching anything", async () => {
  placeUpdating("{}");
  const before = treeOf(root);
  for (const override of [
    { env: { ...options.env, TMB_NO_UPDATE: "1" } }, { env: { ...options.env, TMB_NO_BOTOB_INSTALL: "1" } }, { disabled: true },
    { channel: "rc" }, { channel: "stable" }, { platform: "linux" }, { arch: "ia32" },
  ] satisfies Partial<SharedBotobOptions>[]) {
    expect(await updateSharedBotob({ ...options, ...override })).toMatchObject({ status: "skipped", reason: expect.any(String) });
  }
  expect(treeOf(root)).toEqual(before);
});

test("a state folder that cannot be written is for the owner", async () => {
  writeFileSync(path.join(root, "state"), "");
  expect(await updateSharedBotob(options)).toMatchObject({ status: "problem", code: "state_unwritable", passes: false });
});
