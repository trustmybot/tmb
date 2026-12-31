import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, realpathSync, type Stats, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import { botobOn, openProjectStore, readSettings, takeLock, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import type { Updater } from "../updates/index.ts";
import { materializeBotobEnrollmentHelper } from "./botob-enrollment-helper.ts";
import { hasBotobRoleMarkers } from "./botob-lifecycle.ts";
import { inspectBotobRuntime, botobServiceIdentity, type BotobRuntime } from "./botob-runtime.ts";
import { projectAt } from "./project-home.ts";
import type { Runtime } from "./runtime.ts";

const OWNER_GRANT_TIMEOUT_MS = 130_000; // BoToB allows the owner up to two minutes to answer.
const SYSTEM_PATH = "/usr/bin:/bin";

type SetupRuntime = Pick<Runtime, "env" | "cwd" | "compiled" | "installed" | "attended" | "out" | "err"> & {
  ports: Pick<Runtime["ports"], "platform" | "pid">;
};
type SetupUpdater = Pick<Updater, "active"> & {
  program: Pick<Updater["program"], "channel">;
  options: Pick<Updater["options"], "stateDir">;
};
type SetupOptions = { checkOnly?: boolean };
type GrantOptions = { cwd: string; env: NodeJS.ProcessEnv };
type Grant = (file: string, args: readonly string[], options: GrantOptions) => boolean;
type SetupPorts = {
  foreground?: (pid: number) => boolean;
  inspect?: typeof inspectBotobRuntime;
  helper?: typeof materializeBotobEnrollmentHelper;
  grant?: Grant;
};

function inForeground(pid: number): boolean {
  const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "pgid=", "-o", "tpgid="], {
    encoding: "utf8", env: { PATH: SYSTEM_PATH, LC_ALL: "C" }, timeout: 1_000, killSignal: "SIGKILL",
    maxBuffer: 1024, stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.error || result.status !== 0) return false;
  const match = /^\s*([1-9]\d*)\s+([1-9]\d*)\s*$/.exec(result.stdout);
  return match !== null && match[1] === match[2];
}

const grantWithOwnerPrompt: Grant = (file, args, options) => {
  const result = spawnSync(file, args, {
    ...options, stdio: "ignore", timeout: OWNER_GRANT_TIMEOUT_MS, killSignal: "SIGKILL",
  });
  return result.error === undefined && result.status === 0;
};

function eligibleUpdate(runtime: SetupRuntime, updater: SetupUpdater, checkOnly: boolean): boolean {
  const { env } = runtime;
  return !checkOnly && updater.active && updater.program.channel === "dev"
    && runtime.compiled && runtime.installed !== null && runtime.attended && runtime.ports.platform === "darwin"
    && env.TMB_NO_UPDATE !== "1" && env.TMB_NO_BOTOB_INSTALL !== "1" && env[UNATTENDED_VARIABLE] !== "1"
    && !hasBotobRoleMarkers(env) && !env.CI && !env.CODEX_CI && !env.CODEX_THREAD_ID
    && !HOST_ADAPTERS.some(host => host.askHuman?.inSession(env)
      || (host.sessionIdVariable !== undefined && Boolean(env[host.sessionIdVariable])));
}

function setupSettings(scope: string) {
  const opened = openProjectStore(scope, { create: false });
  if (!opened.ok) return null;
  try {
    return readSettings(opened.store);
  } finally {
    opened.store.close();
  }
}

function privateFile(info: Stats): boolean {
  return info.isFile() && info.uid === process.geteuid?.() && (info.mode & 0o077) === 0;
}

function prepareGrantDirectory(dir: string): void {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0 || realpathSync(dir) !== dir) {
    throw new Error("Unsafe BoToB grant directory");
  }
}

function sayRuntime(runtime: SetupRuntime, report: Exclude<BotobRuntime, { status: "disabled" }>): void {
  if (!report.executable) return;
  const client = `client ${report.version} at ${JSON.stringify(report.executable)}, build ${report.buildId}`;
  const store = report.storeSchema === undefined ? "store schema unverified"
    : report.storeSchema === null ? (report.status === "empty" ? "no store" : "store schema unverified")
    : `store schema ${report.storeSchema}`;
  const server = report.server;
  const running = server?.state === "active" ? `server ${server.version}, build ${server.buildId ?? "unreported"}, schema ${server.schema}, PID ${server.pid}`
    : `server ${server?.state ?? "unverified"}`;
  runtime.out(`Managed BoToB ${client}, ${store}, ${running}.`);
}

function rememberEnrollment(file: string, runtime: SetupRuntime): void {
  try {
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  } catch {
    runtime.err("The owner approved Codex enrollment. TMB could not record that approval locally for future updates.");
  }
}

function offerBotobGrants(runtime: SetupRuntime, stateDir: string, scope: string, ports: SetupPorts): void {
  const home = runtime.env.HOME || homedir();
  const botobHome = runtime.env.BTB_HOME ?? path.join(home, ".btb");
  const inspect = () => (ports.inspect ?? inspectBotobRuntime)({ enabled: true, stateDir, home, botobHome });
  const report = inspect();
  if (report.status === "disabled") return;
  sayRuntime(runtime, report);
  if (report.status === "blocked") {
    runtime.err(`BoToB setup paused. ${report.reason}`);
    return;
  }

  const identity = botobServiceIdentity(report.managedDir, scope, botobHome);
  if (identity === null) {
    runtime.err("BoToB setup needs a canonical project directory and a private BoToB home.");
    return;
  }
  const helper = (ports.helper ?? materializeBotobEnrollmentHelper)(report.managedDir);
  if (helper === null) {
    runtime.err("BoToB setup needs the verified macOS Codex enrollment helper.");
    return;
  }
  prepareGrantDirectory(path.dirname(identity.credentialFile));
  const release = takeLock(identity.credentialFile + ".setup.lock");
  if (release === null) {
    runtime.err("BoToB setup is already running for this project.");
    return;
  }
  try {
    const stillForeground = () => (ports.foreground ?? inForeground)(runtime.ports.pid);
    const grant = ports.grant ?? grantWithOwnerPrompt;
    const grantOptions = { cwd: scope, env: { HOME: home, BTB_HOME: botobHome, PATH: SYSTEM_PATH } };
    const marker = identity.credentialFile + ".enrollment";
    const recorded = lstatSync(marker, { throwIfNoEntry: false });
    if (recorded !== undefined) {
      if (!privateFile(recorded) || recorded.size !== 0) {
        runtime.err("BoToB setup paused because the local enrollment approval record is unsafe.");
        return;
      }
      runtime.out("TMB previously recorded owner approval for Codex enrollment. BoToB checks whether the authorization still applies during enrollment.");
    } else {
      const settings = setupSettings(scope);
      if (!stillForeground() || settings === null || !botobOn(settings)) return;
      runtime.out(`BoToB will request owner approval to enroll eligible Codex main sessions in ${JSON.stringify(scope)}.`);
      if (!grant(report.executable, ["enrollment-authorize", scope, helper], grantOptions)) {
        runtime.err("BoToB did not confirm owner authorization for Codex enrollment. Service approval was skipped.");
        return;
      }
      runtime.out("BoToB confirmed the owner's Codex enrollment authorization.");
      rememberEnrollment(marker, runtime);
    }

    const settings = setupSettings(scope);
    if (settings === null || !botobOn(settings) || settings.botob?.deliver_requests !== true) return;
    const credential = lstatSync(identity.credentialFile, { throwIfNoEntry: false });
    if (credential !== undefined) {
      if (!privateFile(credential)) runtime.err("BoToB service setup paused because the existing service credential is unsafe.");
      else runtime.out("A private BoToB service credential already exists. Its presence does not establish that the service grant is still active.");
      return;
    }

    if (!stillForeground() || botobServiceIdentity(report.managedDir, scope, botobHome)?.credentialFile !== identity.credentialFile) return;
    const current = inspect();
    if (current.status !== "ready" || current.executable !== report.executable || current.buildId !== report.buildId) {
      if (current.status !== "disabled") sayRuntime(runtime, current);
      runtime.err("BoToB service approval was skipped because the selected runtime is no longer verified for this store.");
      return;
    }
    if (!stillForeground()) return;
    runtime.out(`BoToB will separately request owner approval for TMB wake delivery in ${JSON.stringify(scope)}.`);
    const args = ["service-enroll", identity.service, identity.credentialFile, "--directory", scope];
    if (!grant(current.executable, args, grantOptions)) {
      runtime.err("BoToB did not confirm authorization for TMB wake delivery.");
      return;
    }
    const created = lstatSync(identity.credentialFile, { throwIfNoEntry: false });
    if (created === undefined || !privateFile(created)) {
      runtime.err("BoToB reported service approval, but TMB could not verify a private service credential.");
      return;
    }
    runtime.out("BoToB confirmed the owner's authorization for TMB wake delivery.");
  } finally {
    release();
  }
}

export function setupBotobForTerminal(runtime: SetupRuntime, updater: SetupUpdater, options: SetupOptions = {}, ports: SetupPorts = {}): void {
  if (!eligibleUpdate(runtime, updater, options.checkOnly === true)) return;
  try {
    if (!(ports.foreground ?? inForeground)(runtime.ports.pid)) return;
    const project = projectAt(realpathSync(runtime.cwd()));
    if (project === null) return;
    const scope = realpathSync(project);
    const settings = setupSettings(scope);
    if (settings === null || !botobOn(settings)) return;
    offerBotobGrants(runtime, updater.options.stateDir, scope, ports);
  } catch {
    runtime.err("TMB could not finish BoToB setup. Check the project settings and private managed state.");
  }
}
