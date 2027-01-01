import { Database } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveBotobHome } from "../../../src/cli/program/botob-home.ts";
import { setupBotobForTerminal, updateManagedBotob } from "../../../src/cli/program/botob-setup.ts";
import { botobServiceIdentity } from "../../../src/cli/program/botob-runtime.ts";
import { isProcessRunning } from "../../../src/cli/updates/index.ts";
import { openRecord } from "../../lib/record.ts";
import { BTB_CAPABILITIES, capabilitiesAnswer, machHeader, placeSharedBtb } from "../../lib/shared-btb.ts";

setDefaultTimeout(30_000);

const roots: string[] = [];
const credentialContents = "0123456789abcdef0123456789abcdef\n";

/** What the stand-in program answers at one look; `strict: false` leaves out the protection against migration. */
type Report = {
  version: string; buildId: string | null; storeSchema: number | null; strict?: boolean;
  server: { state: "absent" } | { state: "active"; pid: number; schema: number; version: string; buildId: string | null };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(wakeFrom = ["octo"]) {
  const root = mkdtempSync(path.join(realpathSync(tmpdir()), "tmb-botob-setup-"));
  roots.push(root);
  const scope = path.join(root, "launch");
  const unrelated = path.join(root, "outside");
  const link = path.join(root, "project-link");
  const managedDir = path.join(root, "botob-releases");
  for (const dir of [scope, unrelated, managedDir]) mkdirSync(dir, { mode: 0o700 });
  symlinkSync(scope, link);
  const record = openRecord({ wake_from: wakeFrom }, scope);
  const recordFile = record.path;
  record.close();
  const version = "0.1.0-dev.23.gh23";
  const buildId = "a".repeat(40);
  const executable = path.join(root, ".local", "bin", "btb");
  mkdirSync(path.dirname(executable), { recursive: true, mode: 0o755 });
  /** Puts a program at the shared place as an update does, so as another file. */
  const place = () => {
    writeFileSync(executable + ".next", machHeader("arm64"), { mode: 0o755 });
    renameSync(executable + ".next", executable);
  };
  place();
  const helper = path.join(managedDir, "enrollment", "tmb-codex-enrollment");
  const botobHome = path.join(root, "bo-to-b-home");
  const identity = botobServiceIdentity(managedDir, scope, botobHome)!;
  const output: string[] = [];
  const errors: string[] = [];
  const calls: unknown[][] = [];
  const runtime: Parameters<typeof setupBotobForTerminal>[0] = {
    compiled: true, installed: path.join(root, "tmb-dev"), attended: true,
    ports: { platform: "darwin", pid: 1 },
    env: { HOME: root, BTB_HOME: botobHome, PATH: "/untrusted-path", UNRELATED_SECRET: "private" },
    cwd: () => link,
    out: line => output.push(line),
    err: line => errors.push(line),
  };
  const updater: Parameters<typeof setupBotobForTerminal>[1] = {
    active: true,
    program: { name: "tmb-dev", channel: "dev" },
    options: { stateDir: root },
  };
  const ready: Report = { version, buildId, storeSchema: 14, server: { state: "absent" } };
  const empty: Report = { ...ready, storeSchema: null };
  const reports: Report[] = [];
  let probed = ready;
  const ports: NonNullable<Parameters<typeof setupBotobForTerminal>[3]> = {
    foreground: () => true,
    runtimePorts: {
      arch: "arm64", platform: "darwin",
      probe: (file, args, options) => {
        if (args[0] === "capabilities") {
          calls.push(["probe", { file, home: options.env.HOME, botobHome: options.env.BTB_HOME }]);
          probed = reports.shift() ?? ready;
          return Buffer.from(JSON.stringify(capabilitiesAnswer(probed.strict === false ? BTB_CAPABILITIES.slice(0, -1) : BTB_CAPABILITIES)));
        }
        const { server, storeSchema } = probed;
        return Buffer.from(JSON.stringify({
          version: 1, result: "runtime",
          client: { version: probed.version, build_id: probed.buildId, supported_schema: 14 },
          store: storeSchema === null ? { state: "absent" } : { state: "present", schema: storeSchema },
          server: server.state === "active" ? { ...server, build_id: server.buildId } : server,
          compatibility: {
            client_store: storeSchema === null ? "not_applicable" : storeSchema === 14 ? "compatible" : "incompatible",
            server_store: server.state === "active" ? "compatible" : "not_applicable",
          },
        }));
      },
    },
    helper: dir => {
      calls.push(["helper", dir]);
      return helper;
    },
    grant: (file, args, options) => {
      calls.push(["grant", file, args, options]);
      if (args[0] === "service-enroll") writeFileSync(args[2]!, credentialContents, { flag: "wx", mode: 0o600 });
      return true;
    },
  };
  const run = (options: Parameters<typeof setupBotobForTerminal>[2] = {}) => setupBotobForTerminal(runtime, updater, options, ports);
  const memory = path.join(managedDir, "botob-home.json");
  return { run, memory, runtime, updater, ports, ready, empty, reports, calls, output, errors, executable, place, helper, root, botobHome, managedDir, scope, unrelated, identity, recordFile };
}

type Fixture = ReturnType<typeof fixture>;
const callNames = (f: Fixture) => f.calls.map(call => call[0]);

test("without the shared program setup names what is missing, asks nothing and remembers no folder", async () => {
  const f = fixture();
  rmSync(f.executable);
  await f.run();
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual(["BoToB setup paused. There is no BoToB program at `~/.local/bin/btb`."]);
  expect(existsSync(f.memory)).toBe(false);
  f.errors.length = 0;
  f.place();
  await f.run();
  expect(callNames(f)).toEqual(["probe", "helper", "grant", "probe", "grant"]);
  expect(f.errors).toEqual([]);
});

test("a program replaced before the first prompt gets no grant, and the next update asks through the new one", async () => {
  const f = fixture();
  const { helper } = f.ports;
  f.ports.helper = (dir) => { f.place(); return helper!(dir); };
  await f.run();
  expect(callNames(f)).toEqual(["probe", "helper"]);
  expect(f.errors).toEqual(["BoToB setup paused because the BoToB program changed. Run the update again."]);
  f.ports.helper = helper!;
  f.calls.length = f.errors.length = 0;
  await f.run();
  expect(callNames(f)).toEqual(["probe", "helper", "grant", "probe", "grant"]);
  expect(f.errors).toEqual([]);
});

test("a program replaced during the first prompt gets no service grant, and the next update asks for it alone", async () => {
  const f = fixture();
  const { grant } = f.ports;
  f.ports.grant = (...args) => { f.place(); return grant!(...args); };
  await f.run();
  expect(callNames(f)).toEqual(["probe", "helper", "grant", "probe"]);
  expect(f.errors.join("\n")).toContain("the BoToB program changed");
  expect(existsSync(f.identity.credentialFile)).toBe(false);
  f.ports.grant = grant!;
  f.calls.length = f.errors.length = 0;
  await f.run();
  expect(callNames(f)).toEqual(["probe", "helper", "probe", "grant"]);
  expect(f.errors).toEqual([]);
});

test("withholds fixture grants when the runtime does not advertise the strict contract", async () => {
  const f = fixture();
  f.reports.push({ ...f.empty, strict: false });
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe"]);
  expect(f.errors).toEqual([expect.stringContaining("BoToB setup paused. The BoToB at `~/.local/bin/btb` is too old")]);
});

test("does not retry without protection when a legacy store appears during an owner prompt", async () => {
  const f = fixture();
  const storeFile = path.join(f.root, "simulated-store-schema");
  f.reports.push(f.empty);
  f.ports.grant = (_, args) => {
    f.calls.push(["grant", args]);
    writeFileSync(storeFile, "9");
    if (args.at(-1) === "--no-migrate") return false;
    writeFileSync(storeFile, "14");
    return true;
  };
  await f.run();
  expect(readFileSync(storeFile, "utf8")).toBe("9");
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant"]);
  expect(f.calls.at(-1)).toEqual(["grant", ["enrollment-authorize", f.scope, f.helper, "--no-migrate"]]);
  expect(f.errors.join("\n")).toContain("did not confirm owner authorization");
});

test("does not offer service approval when the strict capability disappears after enrollment", async () => {
  const f = fixture();
  f.reports.push(f.ready, { ...f.ready, strict: false });
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant", "probe"]);
  expect(f.errors.join("\n")).toContain("is no longer verified");
});

test("requests the two owner approvals separately through the shared program and canonical project", async () => {
  const f = fixture();
  f.reports.push(f.empty, f.ready);
  await f.run();
  const env = { HOME: f.root, BTB_HOME: f.botobHome, PATH: "/usr/bin:/bin" };
  const probe = ["probe", { file: f.executable, home: f.root, botobHome: f.botobHome }];
  expect(f.calls).toEqual([
    probe,
    ["helper", f.managedDir],
    ["grant", f.executable, ["enrollment-authorize", f.scope, f.helper, "--no-migrate"], { cwd: f.scope, env }],
    probe,
    ["grant", f.executable, ["service-enroll", f.identity.service, f.identity.credentialFile, "--directory", f.scope, "--no-migrate"], { cwd: f.scope, env }],
  ]);
  expect(f.output.join("\n")).toContain(f.ready.buildId!);
  expect(f.output.join("\n")).toContain("no store, server absent");
  expect(f.output.join("\n")).toContain("confirmed the owner's authorization for TMB wake delivery");
  expect(f.errors).toEqual([]);
  expect(f.output.join("\n")).not.toContain(credentialContents.trim());
  expect(readFileSync(f.identity.credentialFile, "utf8")).toBe(credentialContents);
  expect(f.output.join("\n")).toContain(
    `a service account that lets the syncer wake the planners of "${f.scope}" through BoToB for GitHub comments that wake_from allows.`,
  );
});

test("skips prior approvals while acknowledging that revocation can invalidate them", async () => {
  const f = fixture();
  await f.run();
  f.calls.length = 0;
  f.output.length = 0;
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper"]);
  const marker = lstatSync(f.identity.credentialFile + ".enrollment");
  expect(marker.mode & 0o7777).toBe(0o600);
  expect(marker).toMatchObject({ nlink: 1, size: 0 });
  expect(f.output.join("\n")).toContain("checks whether the authorization still applies");
  expect(f.output.join("\n")).toContain("does not establish that the service grant is still active");
  expect(readFileSync(f.identity.credentialFile, "utf8")).toBe(credentialContents);
});

test.each(["read-only", "executable", "public", "hard-linked", "symbolic link", "nonempty"] as const)(
  "refuses the %s enrollment approval record before requesting service authorization",
  async kind => {
    const f = fixture();
    const marker = f.identity.credentialFile + ".enrollment";
    const other = f.identity.credentialFile + ".fixture";
    mkdirSync(path.dirname(marker), { mode: 0o700 });
    if (kind === "hard-linked" || kind === "symbolic link") {
      writeFileSync(other, "", { mode: 0o600 });
      if (kind === "hard-linked") linkSync(other, marker);
      else symlinkSync(other, marker);
    } else {
      const mode = kind === "read-only" ? 0o400 : kind === "executable" ? 0o700 : kind === "public" ? 0o644 : 0o600;
      writeFileSync(marker, kind === "nonempty" ? "unexpected content" : "");
      chmodSync(marker, mode);
    }
    const before = lstatSync(marker);
    const contents = readFileSync(marker);
    await f.run();
    expect(f.calls.filter(call => call[0] === "grant")).toEqual([]);
    expect(f.errors.join("\n")).toContain("local enrollment approval record is unsafe");
    expect(lstatSync(marker)).toMatchObject({ ino: before.ino, mode: before.mode, nlink: before.nlink });
    expect(readFileSync(marker)).toEqual(contents);
    expect(existsSync(f.identity.credentialFile)).toBe(false);
  },
);

test("keeps separate owner approvals and credentials for stores A and B", async () => {
  const f = fixture();
  const legacyDir = path.dirname(f.identity.credentialFile);
  mkdirSync(legacyDir, { mode: 0o700 });
  const digest = (value: string) => createHash("sha256").update(value).digest("hex");
  const legacyCredential = path.join(legacyDir, digest(f.scope) + ".key");
  const legacyMarker = legacyCredential + "." + digest(f.botobHome) + ".enrollment";
  writeFileSync(legacyCredential, "a".repeat(32), { mode: 0o600 });
  writeFileSync(legacyMarker, "", { mode: 0o600 });

  const secondHome = path.join(f.root, "other-store");
  const secondIdentity = botobServiceIdentity(f.managedDir, f.scope, secondHome)!;
  const grants = () => f.calls.filter(call => call[0] === "grant").map(call => call[2]);
  await f.run();
  expect(grants()).toEqual([
    ["enrollment-authorize", f.scope, f.helper, "--no-migrate"],
    ["service-enroll", f.identity.service, f.identity.credentialFile, "--directory", f.scope, "--no-migrate"],
  ]);

  f.calls.length = 0;
  f.runtime.env.BTB_HOME = secondHome;
  rmSync(f.memory);
  await f.run();
  expect(grants()).toEqual([
    ["enrollment-authorize", f.scope, f.helper, "--no-migrate"],
    ["service-enroll", secondIdentity.service, secondIdentity.credentialFile, "--directory", f.scope, "--no-migrate"],
  ]);
  expect(secondIdentity.credentialFile).not.toBe(f.identity.credentialFile);

  f.calls.length = 0;
  f.runtime.env.BTB_HOME = f.botobHome;
  rmSync(f.memory);
  await f.run();
  expect(grants()).toEqual([]);
  expect(readFileSync(f.identity.credentialFile, "utf8")).toBe(credentialContents);
  expect(readFileSync(secondIdentity.credentialFile, "utf8")).toBe(credentialContents);
  expect(readFileSync(legacyCredential, "utf8")).toBe("a".repeat(32));
  expect(readFileSync(legacyMarker, "utf8")).toBe("");
});

test("leaves setup unconfirmed when enrollment is denied or interrupted", async () => {
  const f = fixture();
  f.ports.grant = (_, args) => {
    f.calls.push([args[0]]);
    return false;
  };
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "enrollment-authorize"]);
  expect(f.errors.join("\n")).toContain("did not confirm owner authorization for Codex enrollment");
  expect(f.output.join("\n")).not.toContain("confirmed the owner's");
});

test("retries only service approval after the owner accepts enrollment and declines delivery", async () => {
  const f = fixture();
  f.ports.grant = (_, args) => {
    f.calls.push([args[0]]);
    return args[0] === "enrollment-authorize";
  };
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "enrollment-authorize", "probe", "service-enroll"]);
  expect(f.output.join("\n")).toContain("confirmed the owner's Codex enrollment authorization");
  expect(f.errors.join("\n")).toContain("did not confirm authorization for TMB wake delivery");
  f.calls.length = 0;
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "probe", "service-enroll"]);
});

describe("an approval that BoToB does not confirm", () => {
  const refuse = (f: Fixture, refused: string) => {
    f.ports.grant = (_, args) => args[0] !== refused;
  };

  test("names how to take back an earlier enrollment, with a quoted path, and the command that asks anew", async () => {
    const f = fixture();
    renameSync(f.scope, path.join(f.root, "it's here"));
    const scope = path.join(f.root, "it's here");
    f.runtime.cwd = () => scope;
    delete f.runtime.env.BTB_HOME;
    refuse(f, "enrollment-authorize");
    await f.run();
    expect(f.errors).toEqual([
      "BoToB did not confirm owner authorization for Codex enrollment. Service approval was skipped. If you did not decline it, BoToB may hold an earlier approval, which it does not replace: "
      + `run \`~/.local/bin/btb enrollment-revoke '${f.root}/it'\\''s here'\` in a terminal to take it back, then \`tmb-dev update\` in the project's folder asks anew. `
      + "That also ends the approval for any other tmb setup that uses it; names already registered stay.",
    ]);
  });

  test("names `botob install` as the command that asks anew with nobody in wake_from, and a data folder of its own", async () => {
    const f = fixture([]);
    refuse(f, "enrollment-authorize");
    await f.run({ asked: true });
    expect(f.errors).toEqual([expect.stringContaining(`\`BTB_HOME=${f.botobHome} ~/.local/bin/btb enrollment-revoke ${f.scope}\` in a terminal to take it back, then \`tmb-dev botob install\``)]);
  });

  test("names how to take back an earlier service, and that its waiting wakes end", async () => {
    const f = fixture();
    refuse(f, "service-enroll");
    await f.run();
    expect(f.errors).toEqual([expect.stringContaining(`~/.local/bin/btb service-revoke ${f.identity.service}\``)]);
    expect(f.errors[0]).toContain("cancels its wakes that are not sent yet");
  });
});

test("a held writer lock stops setup, which names it and its remedy and leaves it", async () => {
  const f = fixture();
  const lock = `${f.botobHome}.tmb-writer.lock`;
  mkdirSync(lock);
  await f.run();
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual([
    `BoToB setup paused because another tmb process holds BoToB's writer lock, ${JSON.stringify(lock)}. If the lock stays, stop every tmb process that uses BoToB, then remove that empty folder with \`rmdir ${lock}\`.`,
  ]);
  expect(existsSync(lock)).toBe(true);
});

test("an unsafe data folder is named as such, not as a held lock", async () => {
  const f = fixture();
  mkdirSync(f.botobHome, { mode: 0o755 });
  await f.run();
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual([expect.stringContaining("only you can open (mode 0700)")]);
});

describe.skipIf(process.platform !== "darwin")("a signal while an approval prompt is open", () => {
  test.each([["SIGINT", "the group"], ["SIGTERM", "the group"], ["SIGHUP", "the group"], ["SIGTERM", "tmb alone"]] as const)("%s to %s ends the prompt, frees the writer lock and ends setup by that signal", async (signal, target) => {
    const f = fixture();
    placeSharedBtb(f.root);
    const asked = path.join(f.root, "asked");
    writeFileSync(path.join(f.root, "stand-in-btb", "enrollment-authorize.sh"), `echo $PPID > '${asked}.next'; mv '${asked}.next' '${asked}'; exec sleep 20\n`);
    const script = path.join(f.root, "setup.ts");
    writeFileSync(script, `
      import { setupBotobForTerminal } from ${JSON.stringify(path.resolve(import.meta.dir, "../../../src/cli/program/botob-setup.ts"))};
      const runtime = { env: process.env, cwd: () => ${JSON.stringify(f.scope)}, compiled: true, installed: "/tmb-dev", attended: true, out() {}, err: console.error, ports: { platform: "darwin", pid: process.pid } };
      const updater = { active: true, program: { name: "tmb-dev", channel: "dev" }, options: { stateDir: ${JSON.stringify(f.root)} } };
      await setupBotobForTerminal(runtime as never, updater as never, {}, { foreground: () => true, helper: () => ${JSON.stringify(f.helper)} });
    `);
    const setup = Bun.spawn([process.execPath, script], {
      detached: true, stderr: "pipe",
      env: { HOME: f.root, BTB_HOME: f.botobHome, TMB_STATE_DIR: f.root, CODEX_HOME: path.join(f.root, ".codex"), PATH: "/usr/bin:/bin" },
    });
    const lock = `${f.botobHome}.tmb-writer.lock`;
    try {
      while (!existsSync(asked) && setup.exitCode === null) await Bun.sleep(10);
      expect(existsSync(lock)).toBe(true);
      process.kill(target === "the group" ? -setup.pid : setup.pid, signal);
      await setup.exited;
      expect(setup.signalCode).toBe(signal);
      expect(existsSync(lock)).toBe(false);
      expect(await Promise.race([new Response(setup.stderr).text(), Bun.sleep(100).then(() => "")])).toBe("");
      const prompt = Number(readFileSync(asked, "utf8"));
      while (isProcessRunning(prompt)) await Bun.sleep(10);
    } finally {
      try { process.kill(-setup.pid, "SIGKILL"); } catch { /* The whole group has ended. */ }
    }
  });
});

test("reports an incompatible schema and server without running grant operations", async () => {
  const f = fixture();
  f.reports.push({
    ...f.ready, storeSchema: 9,
    server: { state: "active", pid: 22, schema: 9, version: "0.1.0", buildId: null },
  });
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe"]);
  expect(f.output.join("\n")).toContain("store schema 9, server 0.1.0, build unreported, schema 9, PID 22");
  expect(f.errors.join("\n")).toContain("schema differs from the one the program supports");
});

test("asks for both grants while a server of another version serves a compatible store", async () => {
  const f = fixture();
  const server = { state: "active", pid: 22, schema: 14, version: "0.1.0", buildId: null } as const;
  f.reports.push({ ...f.ready, server }, { ...f.ready, server });
  await f.run();
  expect(callNames(f)).toEqual(["probe", "helper", "grant", "probe", "grant"]);
  expect(f.errors).toEqual([]);
});

test("with nobody in wake_from an update asks for nothing, `botob install` for the enrollment alone, and an update for the service once somebody is named", async () => {
  const f = fixture([]);
  await f.run();
  expect(callNames(f)).toEqual(["probe"]);
  expect(f.errors).toEqual([]);

  f.calls.length = 0;
  await f.run({ asked: true });
  expect(callNames(f)).toEqual(["probe", "helper", "grant"]);
  expect(f.output.join("\n")).toContain("confirmed the owner's Codex enrollment authorization");
  expect(existsSync(f.identity.credentialFile)).toBe(false);
  expect(f.errors).toEqual([]);

  f.calls.length = 0;
  writeFileSync(path.join(path.dirname(f.recordFile), "config.toml"), 'wake_from = ["octo"]\n');
  await f.run();
  expect(f.calls.flatMap(([name, , args]) => (name === "grant" ? [(args as string[])[0]] : []))).toEqual(["service-enroll"]);
  expect(f.errors).toEqual([]);
});

test.each([
  "[botob]\nenabled = false\ndeliver_requests = false\n",
  "[botob]\nenabled = false\n",
])("the dropped table %j holds neither approval back", async (table) => {
  const f = fixture();
  writeFileSync(path.join(path.dirname(f.recordFile), "config.toml"), `wake_from = ["octo"]\n\n${table}`);
  await f.run();
  expect(callNames(f)).toEqual(["probe", "helper", "grant", "probe", "grant"]);
  expect(f.errors).toEqual([]);
});

test("preserves an older TMB record during setup", async () => {
  const f = fixture();
  const old = new Database(f.recordFile);
  try {
    old.run("DROP TABLE botob_wake_routes; DROP TABLE botob_bindings; PRAGMA user_version = 77");
  } finally {
    old.close();
  }
  const recordDir = path.dirname(f.recordFile);
  const filesBefore = readdirSync(recordDir).sort();
  const bytesBefore = filesBefore.map(file => readFileSync(path.join(recordDir, file)));
  await f.run();
  expect(readdirSync(recordDir).sort()).toEqual(filesBefore);
  expect(filesBefore.map(file => readFileSync(path.join(recordDir, file)))).toEqual(bytesBefore);
  const kept = new Database(f.recordFile, { readonly: true });
  try {
    expect(kept.query("PRAGMA user_version").get()).toEqual({ user_version: 77 });
  } finally {
    kept.close();
  }
  expect(f.calls.map(([action]) => action)).toEqual(["probe", "helper", "grant", "probe", "grant"]);
  expect(f.errors).toEqual([]);
});

test("skips BoToB entirely for a folder with no project", async () => {
  const f = fixture();
  await setupBotobForTerminal({ ...f.runtime, cwd: () => f.unrelated }, f.updater, {}, f.ports);
  expect(f.calls).toEqual([]);
  expect(f.output).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("requires readable owner configuration before probing BoToB", async () => {
  const f = fixture();
  const config = path.join(path.dirname(f.recordFile), "config.toml");
  writeFileSync(config, "[repos", "utf8");
  await f.run();
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual([expect.stringContaining("Check the project settings")]);
});

test("skips check-only, unattended, background, host agents, roles, Linux, source and opt-outs", async () => {
  const f = fixture();
  await f.run({ checkOnly: true });
  const withEnv = (name: string) => ({ env: { ...f.runtime.env, [name]: "1" } });
  const runtimeOverrides: Partial<typeof f.runtime>[] = [
    withEnv("TMB_UNATTENDED"),
    withEnv("CLAUDECODE"),
    withEnv("CODEX_THREAD_ID"),
    withEnv("TMB_START_ID"),
    withEnv("TMB_NO_UPDATE"),
    withEnv("TMB_NO_BOTOB_INSTALL"),
    { ports: { ...f.runtime.ports, platform: "linux" } },
    { attended: false },
    { compiled: false },
    { installed: null },
  ];
  for (const override of runtimeOverrides) {
    await setupBotobForTerminal({ ...f.runtime, ...override }, f.updater, {}, f.ports);
  }
  await setupBotobForTerminal(f.runtime, { ...f.updater, active: false }, {}, f.ports);
  await setupBotobForTerminal(f.runtime, { ...f.updater, program: { name: "tmb", channel: "stable" } }, {}, f.ports);
  await setupBotobForTerminal(f.runtime, f.updater, {}, { ...f.ports, foreground: () => false });
  expect(f.calls).toEqual([]);
  expect(f.errors).toEqual([]);
});

test("preserves an existing credential and refuses unsafe service state", async () => {
  const f = fixture();
  const serviceDir = path.dirname(f.identity.credentialFile);
  mkdirSync(serviceDir, { mode: 0o700 });
  const target = path.join(f.unrelated, "credential");
  writeFileSync(target, credentialContents);
  symlinkSync(target, f.identity.credentialFile);
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "grant"]);
  expect(f.errors.join("\n")).toContain("existing service credential is unsafe");
  expect(readFileSync(target, "utf8")).toBe(credentialContents);
  chmodSync(serviceDir, 0o755);
  f.calls.length = 0;
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper"]);
  expect(f.errors.join("\n")).toContain("private managed state");
});

test("skips service approval if the command leaves the terminal foreground after enrollment", async () => {
  const f = fixture();
  let foreground = true;
  f.ports.foreground = () => foreground;
  f.ports.grant = (_, args) => {
    f.calls.push([args[0]]);
    foreground = false;
    return true;
  };
  await f.run();
  expect(f.calls.map(call => call[0])).toEqual(["probe", "helper", "enrollment-authorize"]);
});

test("does not report confirmed delivery setup when the private credential is missing", async () => {
  const f = fixture();
  f.ports.grant = () => true;
  await f.run();
  expect(f.output.join("\n")).not.toContain("confirmed the owner's authorization for TMB wake delivery");
  expect(f.errors.join("\n")).toContain("could not verify a private service credential");
});

/** What stands beside and in a BoToB folder: its writer lock, and the folder itself. */
const tracesOf = (home: string) => ["", ".tmb-writer.lock"].filter(end => existsSync(home + end));
const serviceFiles = (f: Fixture) => (existsSync(path.dirname(f.identity.credentialFile)) ? readdirSync(path.dirname(f.identity.credentialFile)).sort() : []);

describe("the BoToB folder a state folder was set up with", () => {
  const setUp = async (home?: string) => {
    const f = fixture();
    if (home === "default") delete f.runtime.env.BTB_HOME;
    await f.run();
    expect(f.errors).toEqual([]);
    expect(JSON.parse(readFileSync(f.memory, "utf8"))).toEqual({ botobHome: f.runtime.env.BTB_HOME ?? path.join(f.root, ".btb") });
    f.calls.length = f.output.length = f.errors.length = 0;
    return f;
  };
  const refusalOf = (f: Fixture, env: NodeJS.ProcessEnv = {}) => resolveBotobHome({ ...f.runtime.env, ...env }, f.root);
  const activationFile = (f: Fixture) => path.join(f.managedDir, "last-activation.json");
  /** Leaves what only an earlier build, which activated a build of its own, wrote. */
  const asEarlierBuild = (f: Fixture, botobHome: string, status = "activated") => {
    rmSync(f.memory, { force: true });
    writeFileSync(activationFile(f), JSON.stringify({ status, version: f.ready.version, botobHome, at: new Date().toISOString() }), { mode: 0o600 });
  };

  test.each([
    ["BTB_HOME is missing", "separate", undefined, false],
    ["BTB_HOME names another folder", "separate", "other", false],
    ["TMB_STATE_DIR is missing, so the user's own state meets a separate folder", "default", "other", false],
    ["an earlier build set the user's own state up and it met a separate folder", "default", "other", true],
  ])("is kept when %s", async (_name, first, second, earlierBuild) => {
    const f = await setUp(first);
    const ours = f.runtime.env.BTB_HOME ?? path.join(f.root, ".btb");
    const other = second === undefined ? path.join(f.root, ".btb") : path.join(f.root, second);
    if (earlierBuild) asEarlierBuild(f, ours);
    if (second === undefined) delete f.runtime.env.BTB_HOME;
    else f.runtime.env.BTB_HOME = other;
    const services = serviceFiles(f);

    await f.run();
    expect(f.errors).toHaveLength(1);
    for (const part of [ours, other, "BTB_HOME", "tmb-dev update"]) expect(f.errors[0]).toContain(part);
    expect(f.calls).toEqual([]);
    expect(tracesOf(other)).toEqual([]);
    expect(serviceFiles(f)).toEqual(services);
  });

  test("moves on purpose once the files the refusal names are removed", async () => {
    const f = await setUp();
    asEarlierBuild(f, f.botobHome);
    writeFileSync(f.memory, JSON.stringify({ botobHome: f.botobHome }), { mode: 0o600 });
    const other = path.join(f.root, "other");
    f.runtime.env.BTB_HOME = other;
    const refused = JSON.stringify(refusalOf(f));
    const named = readdirSync(f.managedDir).map(name => path.join(f.managedDir, name)).filter(file => refused.includes(JSON.stringify(file).slice(1, -1)));
    expect(named.sort()).toEqual([f.memory, activationFile(f)].sort());
    for (const file of named) rmSync(file);
    await f.run();
    expect(f.errors).toEqual([]);
    expect(refusalOf(f)).toEqual({ botobHome: other });
    expect(refusalOf(f, { BTB_HOME: f.botobHome })).toHaveProperty("reason");
  });

  test("is the same through a link, with a trailing slash, and before and after the folder is made", async () => {
    const f = await setUp();
    const link = path.join(f.root, "btb-link");
    const parentLink = path.join(f.root, "parent-link");
    symlinkSync(f.root, parentLink);
    const same = [f.botobHome, f.botobHome + "/", path.join(parentLink, path.basename(f.botobHome))];
    for (const BTB_HOME of same) expect(refusalOf(f, { BTB_HOME })).toEqual({ botobHome: f.botobHome });
    mkdirSync(f.botobHome, { mode: 0o700 });
    symlinkSync(f.botobHome, link);
    for (const BTB_HOME of [...same, link, link + "/"]) expect(refusalOf(f, { BTB_HOME })).toEqual({ botobHome: f.botobHome });
    rmSync(path.dirname(f.identity.credentialFile), { recursive: true });
    f.runtime.env.BTB_HOME = link + "/";
    await f.run();
    const grants = f.calls.filter(call => call[0] === "grant");
    expect(grants).toHaveLength(2);
    for (const [, , , options] of grants) expect(options).toMatchObject({ env: { BTB_HOME: f.botobHome } });
  });

  test.each(["", "relative/btb", "."])("is never taken from BTB_HOME=%j", async value => {
    const f = fixture();
    f.runtime.env.BTB_HOME = value;
    await f.run();
    expect(f.errors).toEqual([expect.stringContaining("absolute")]);
    expect(f.calls).toEqual([]);
    expect(existsSync(f.memory)).toBe(false);
  });

  test("is remembered privately by setup, also from a state folder that only an earlier build set up", async () => {
    const f = fixture();
    asEarlierBuild(f, f.botobHome);
    expect(refusalOf(f, { BTB_HOME: path.join(f.root, "other") })).toHaveProperty("reason");
    await f.run();
    expect(lstatSync(f.memory).mode & 0o7777).toBe(0o600);
    expect(f.calls.filter(call => call[0] === "grant")).toHaveLength(2);
    rmSync(activationFile(f));
    expect(refusalOf(f, { BTB_HOME: path.join(f.root, "other") })).toHaveProperty("reason");
  });

  test("is not remembered from an earlier build that only waited, nor by a setup that cannot use the program", async () => {
    const f = fixture();
    asEarlierBuild(f, f.botobHome, "waiting");
    expect(refusalOf(f, { BTB_HOME: path.join(f.root, "other") })).toEqual({ botobHome: path.join(f.root, "other") });
    f.reports.push({ ...f.ready, strict: false });
    await f.run();
    expect(existsSync(f.memory)).toBe(false);
  });

  test.each<[string, (file: string) => void]>([
    ["is cut short", file => writeFileSync(file, "{", { mode: 0o600 })],
    ["names no folder", file => writeFileSync(file, "{}", { mode: 0o600 })],
    ["names a relative folder", file => writeFileSync(file, JSON.stringify({ botobHome: "btb" }), { mode: 0o600 })],
    ["others can read", file => chmodSync(file, 0o644)],
    ["is a link to nothing", file => { rmSync(file); symlinkSync(file + ".gone", file); }],
    ["is a folder", file => { rmSync(file); mkdirSync(file); }],
  ])("counts as another one when its record %s", async (_name, spoil) => {
    const f = await setUp();
    spoil(f.memory);
    const services = serviceFiles(f);
    expect(refusalOf(f)).toMatchObject({ reason: expect.stringContaining(f.memory) });
    expect(JSON.stringify(refusalOf(f))).toContain(f.botobHome);
    await f.run();
    expect(f.calls).toEqual([]);
    expect(serviceFiles(f)).toEqual(services);
  });

  test.each<[string, (f: Fixture) => { at: string; undo?: () => void }]>([
    ["the managed folder cannot be entered", f => { chmodSync(f.managedDir, 0); return { at: f.managedDir, undo: () => chmodSync(f.managedDir, 0o700) }; }],
    ["the managed folder is a file", f => { rmSync(f.managedDir, { recursive: true }); writeFileSync(f.managedDir, ""); return { at: f.managedDir }; }],
    ["the managed folder is a link loop", f => { rmSync(f.managedDir, { recursive: true }); symlinkSync(f.managedDir, f.managedDir); return { at: f.managedDir }; }],
    ["the record cannot be read", f => { chmodSync(f.memory, 0); return { at: f.memory }; }],
    ["only an earlier build's activation is there and cannot be read", f => {
      asEarlierBuild(f, f.botobHome);
      const activation = activationFile(f);
      chmodSync(activation, 0);
      return { at: activation };
    }],
  ])("is refused with what to repair, and nothing to remove, when %s", async (_name, spoil) => {
    const f = await setUp();
    const { at, undo } = spoil(f);
    try {
      for (const BTB_HOME of [f.botobHome, path.join(f.root, "other")]) {
        const refused = resolveBotobHome({ ...f.runtime.env, BTB_HOME }, f.root);
        expect(refused).toEqual({ reason: expect.stringContaining(JSON.stringify(at)), fix: expect.stringContaining(`Repair ${JSON.stringify(at)}, such as its owner or mode`) });
        expect(JSON.stringify(refused)).not.toContain("remove");
      }
    } finally {
      undo?.();
    }
  });

  test.each([false, true])("is refused when the recorded folder cannot be examined, also for an earlier build: %s", async earlierBuild => {
    const f = await setUp();
    const closed = path.join(f.root, "closed");
    mkdirSync(closed);
    const record = earlierBuild ? activationFile(f) : f.memory;
    if (earlierBuild) rmSync(f.memory);
    writeFileSync(record, JSON.stringify({ status: "activated", botobHome: path.join(closed, "btb") }), { mode: 0o600 });
    chmodSync(closed, 0);
    try {
      const refused = resolveBotobHome(f.runtime.env, f.root);
      expect(refused).toEqual({ reason: expect.stringContaining(JSON.stringify(closed)), fix: expect.stringContaining(`Repair ${JSON.stringify(closed)}`) });
      expect(JSON.stringify(refused)).toContain(`remove ${JSON.stringify(record)}`.replaceAll('"', '\\"'));
    } finally {
      chmodSync(closed, 0o700);
    }
  });

  test("stays the one value when another process remembers its own first", async () => {
    const f = fixture();
    const other = path.join(f.root, "other");
    const { probe } = f.ports.runtimePorts!;
    f.ports.runtimePorts!.probe = (...args) => {
      writeFileSync(f.memory, JSON.stringify({ botobHome: other }), { mode: 0o600 });
      return probe!(...args);
    };
    await f.run();
    expect(callNames(f)).toEqual(["probe"]);
    expect(f.errors).toEqual([expect.stringContaining(other)]);
    expect(JSON.parse(readFileSync(f.memory, "utf8"))).toEqual({ botobHome: other });
  });
});

describe("an install or update of the shared BoToB", () => {
  type Outcome = Awaited<ReturnType<NonNullable<NonNullable<Parameters<typeof updateManagedBotob>[3]>["update"]>>>;
  const current: Outcome = { status: "current", version: "0.1.0" };

  /** A fixture with what an earlier tmb left, and `update` as the commands call it. */
  function updating(outcome: Outcome = current) {
    const f = fixture();
    const requests: object[] = [];
    const pin = `${f.botobHome}.tmb-active.json`;
    const build = path.join(f.managedDir, "0.1.0-arm64");
    writeFileSync(pin, "{}");
    mkdirSync(build);
    const updater = { ...f.updater, channel: "dev", program: { name: "tmb-dev", channel: "dev" } } as unknown as Parameters<typeof updateManagedBotob>[0];
    const update = (options: Parameters<typeof updateManagedBotob>[2] = {}) => updateManagedBotob(updater, f.runtime as unknown as Parameters<typeof updateManagedBotob>[1], options, {
      update: async (request) => (requests.push(request), outcome), runtimePorts: f.ports.runtimePorts!,
    });
    return { ...f, requests, build, update, old: () => [pin, build].filter(existsSync) };
  }

  const problem: Outcome = { status: "problem", code: "unavailable", passes: false, reason: "The reason." };

  test.each<[string, Outcome, boolean, string[], string[]]>([
    ["a first install", { status: "installed", version: "0.2.0" }, false, ["Installed BoToB 0.2.0 at ~/.local/bin/btb."], []],
    ["an update", { status: "updated", version: "0.2.0", from: "0.1.0" }, false, ["Updated BoToB from 0.1.0 to 0.2.0."], []],
    ["nothing newer", current, false, ["BoToB 0.1.0 is up to date."], []],
    ["a problem", problem, false, [], ["Could not install or update BoToB: The reason."]],
    ["a check without a program", { status: "available", version: "0.2.0" }, true, ["BoToB 0.2.0 is available; `tmb-dev update` installs it."], []],
    ["a check with an older one", { status: "available", version: "0.2.0", from: "0.1.0" }, true, ["BoToB 0.2.0 is available; this is 0.1.0; `tmb-dev update` installs it."], []],
    ["a check with data to upgrade", { status: "available", version: "0.2.0", from: "0.2.0" }, true, ["BoToB 0.2.0 is installed, and its data is still to be upgraded; `tmb-dev update` finishes it."], []],
    ["a failed check", problem, true, [], ["Could not check for a newer BoToB: The reason."]],
  ])("says %s in one line; an unattended run says nothing", async (_, outcome, checkOnly, out, err) => {
    const f = updating(outcome);
    const exitCode = outcome.status === "problem" ? 1 : 0;
    expect(await f.update({ checkOnly })).toBe(exitCode);
    expect([f.output, f.errors]).toEqual([out, err]);
    expect(await f.update({ checkOnly, unattended: true })).toBe(exitCode);
    expect([f.output, f.errors]).toEqual([out, err]);
    expect(f.requests).toEqual(Array(2).fill(expect.objectContaining({ checkOnly, botobHome: f.botobHome, stateRoot: f.managedDir })));
  });

  test("removes the old pin and builds also after a problem, and never in a check", async () => {
    const f = updating(problem);
    await f.update({ checkOnly: true });
    expect(f.old()).toHaveLength(2);
    await f.update({ unattended: true });
    expect(f.old()).toEqual([]);
  });

  test("a look that pauses after a problem still removes the old pin and builds", async () => {
    const f = updating();
    writeFileSync(path.join(f.managedDir, "shared-btb.json"), JSON.stringify({ ...problem, at: new Date().toISOString() }));
    await f.update({ unattended: true });
    expect(f.requests).toEqual([]);
    expect(f.old()).toEqual([]);
  });

  test("names what it could not remove", async () => {
    const f = updating();
    rmSync(f.build, { recursive: true });
    symlinkSync(f.unrelated, f.build);
    expect(await f.update()).toBe(0);
    expect(f.errors).toEqual([expect.stringContaining(JSON.stringify(f.build))]);
    expect(f.old()).toEqual([f.build]);
  });

  test.each(["TMB_NO_UPDATE", "TMB_NO_BOTOB_INSTALL", "TMB_START_ID"])("with %s it changes nothing, and only who asked for BoToB hears why", async (name) => {
    const f = updating();
    f.runtime.env[name] = "1";
    await f.update();
    expect(f.errors).toEqual([]);
    expect(await f.update({ asked: true })).toBe(1);
    expect(f.errors).toHaveLength(1);
    expect(f.output).toEqual([]);
    expect(f.requests).toEqual([]);
    expect(f.old()).toHaveLength(2);
  });

  test("a refused data folder stops it before anything runs, with the reason and the fix unless it is unattended", async () => {
    const f = updating();
    f.runtime.env.BTB_HOME = "relative";
    await f.update({ unattended: true });
    expect(f.errors).toEqual([]);
    await f.update();
    expect(f.errors).toEqual([expect.stringMatching(/"relative".*Set BTB_HOME/)]);
    expect(f.requests).toEqual([]);
    expect(f.old()).toHaveLength(2);
  });
});
