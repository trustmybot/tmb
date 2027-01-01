import { spawnSync } from "node:child_process";
import { closeSync, fchmodSync, lstatSync, mkdirSync, openSync, realpathSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import { botobOn, readProjectSettings, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import { botobStateRoot, updateBotob, type Updater } from "../updates/index.ts";
import { materializeBotobEnrollmentHelper } from "./botob-enrollment-helper.ts";
import { rememberBotobHome, resolveBotobHome } from "./botob-home.ts";
import { hasBotobRoleMarkers } from "./botob-lifecycle.ts";
import { botobProgramIdentity, botobServiceIdentity, type BotobRuntime, inspectBotobRuntime, withBotobWriterLock } from "./botob-runtime.ts";
import { botobCredentialAvailable } from "./botob-service.ts";
import { projectAt } from "./project-home.ts";
import type { Runtime } from "./runtime.ts";

const SYSTEM_PATH = "/usr/bin:/bin";
const GRANT_TIMEOUT_MS = 125_000;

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
  runtimePorts?: Parameters<typeof inspectBotobRuntime>[1];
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

const runGrant: Grant = (executable, args, options) => {
  const reply = spawnSync(executable, args, {
    ...options, timeout: GRANT_TIMEOUT_MS, killSignal: "SIGKILL", stdio: ["ignore", "ignore", "inherit"],
  });
  return reply.error === undefined && reply.status === 0;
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

function isEnrollmentApproval(info: Stats): boolean {
  return info.isFile() && info.uid === process.geteuid?.() && (info.mode & 0o7777) === 0o600
    && info.nlink === 1 && info.size === 0;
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
  if (report.version === undefined) return;
  const client = `client ${report.version} at ${JSON.stringify(report.executable)}, ${report.buildId === null ? "built from source" : `build ${report.buildId}`}`;
  const store = report.storeSchema === undefined ? "store schema unverified"
    : report.storeSchema === null ? (report.status === "empty" ? "no store" : "store schema unverified")
    : `store schema ${report.storeSchema}`;
  const server = report.server;
  const running = server?.state === "active" ? `server ${server.version}, build ${server.buildId ?? "unreported"}, schema ${server.schema}, PID ${server.pid}`
    : `server ${server?.state ?? "unverified"}`;
  runtime.out(`BoToB ${client}, ${store}, ${running}.`);
}

function rememberEnrollment(file: string, runtime: SetupRuntime): boolean {
  try {
    const fd = openSync(file, "wx", 0o600);
    try {
      fchmodSync(fd, 0o600);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    runtime.err("The owner approved Codex enrollment. TMB could not record that approval locally for future updates.");
    return false;
  }
}

type VerifiedRuntime = Extract<BotobRuntime, { status: "ready" | "empty" }>;

function offerBotobGrants(
  runtime: SetupRuntime, managedDir: string, scope: string, input: Parameters<typeof inspectBotobRuntime>[0],
  report: VerifiedRuntime, ports: SetupPorts,
): void {
  const { home, botobHome } = input;
  const grant = ports.grant ?? runGrant;
  const identity = botobServiceIdentity(managedDir, scope, botobHome);
  if (identity === null) {
    runtime.err("BoToB setup needs a canonical project directory and a private BoToB home.");
    return;
  }
  const helper = (ports.helper ?? materializeBotobEnrollmentHelper)(managedDir);
  if (helper === null) {
    runtime.err("BoToB setup needs the verified macOS Codex enrollment helper.");
    return;
  }
  prepareGrantDirectory(path.dirname(identity.credentialFile));
  const stillForeground = () => (ports.foreground ?? inForeground)(runtime.ports.pid);
  const grantOptions = { cwd: scope, env: { HOME: home, BTB_HOME: botobHome, PATH: SYSTEM_PATH } };
  const marker = identity.credentialFile + ".enrollment";
  const recorded = lstatSync(marker, { throwIfNoEntry: false });
  if (recorded !== undefined) {
    if (!isEnrollmentApproval(recorded)) {
      runtime.err("BoToB setup paused because the local enrollment approval record is unsafe.");
      return;
    }
    runtime.out("TMB previously recorded owner approval for Codex enrollment. BoToB checks whether the authorization still applies during enrollment.");
  } else {
    const settings = readProjectSettings(scope);
    if (!stillForeground() || !botobOn(settings)) return;
    if (botobProgramIdentity(home) !== report.identity) {
      runtime.err("BoToB setup paused because the BoToB program changed. Run the update again.");
      return;
    }
    runtime.out(`BoToB will request owner approval to enroll eligible Codex main sessions in ${JSON.stringify(scope)}.`);
    if (!grant(report.executable, ["enrollment-authorize", scope, helper, "--no-migrate"], grantOptions)) {
      runtime.err("BoToB did not confirm owner authorization for Codex enrollment. Service approval was skipped.");
      return;
    }
    runtime.out("BoToB confirmed the owner's Codex enrollment authorization.");
    if (!rememberEnrollment(marker, runtime)) return;
  }

  const settings = readProjectSettings(scope);
  if (!botobOn(settings) || settings.botob?.deliver_requests !== true) return;
  const credential = lstatSync(identity.credentialFile, { throwIfNoEntry: false });
  if (credential !== undefined) {
    if (!botobCredentialAvailable(identity.credentialFile)) runtime.err("BoToB service setup paused because the existing service credential is unsafe.");
    else runtime.out("A private BoToB service credential already exists. Its presence does not establish that the service grant is still active.");
    return;
  }

  if (!stillForeground() || botobServiceIdentity(managedDir, scope, botobHome)?.credentialFile !== identity.credentialFile) return;
  const current = inspectBotobRuntime(input, ports.runtimePorts);
  if (current.status !== "ready" || current.identity !== report.identity) {
    if (current.status !== "disabled") sayRuntime(runtime, current);
    runtime.err("BoToB service approval was skipped because the BoToB program changed or is no longer verified for this store.");
    return;
  }
  if (!stillForeground()) return;
  runtime.out(`BoToB will separately request owner approval for a service account that lets the syncer wake the planners of ${JSON.stringify(scope)} through BoToB for GitHub comments that wake_from allows.`);
  const args = ["service-enroll", identity.service, identity.credentialFile, "--directory", scope, "--no-migrate"];
  if (!grant(current.executable, args, grantOptions)) {
    runtime.err("BoToB did not confirm authorization for TMB wake delivery.");
    return;
  }
  if (!botobCredentialAvailable(identity.credentialFile)) {
    runtime.err("BoToB reported service approval, but TMB could not verify a private service credential.");
    return;
  }
  runtime.out("BoToB confirmed the owner's authorization for TMB wake delivery.");
}

function setupSharedProgram(runtime: SetupRuntime, stateDir: string, scope: string, ports: SetupPorts): void {
  const home = runtime.env.HOME || homedir();
  const folder = resolveBotobHome(runtime.env, stateDir);
  if ("reason" in folder) {
    runtime.err(`${folder.reason} ${folder.fix}`);
    return;
  }
  const { botobHome } = folder;
  const input = { enabled: true, home, botobHome };
  const acquired = withBotobWriterLock(botobHome, () => {
    if (!(ports.foreground ?? inForeground)(runtime.ports.pid) || !botobOn(readProjectSettings(scope))) return true;
    const report = inspectBotobRuntime(input, ports.runtimePorts);
    if (report.status === "disabled") return true;
    sayRuntime(runtime, report);
    if (report.status === "blocked") {
      runtime.err(`BoToB setup paused. ${report.reason}`);
      return true;
    }
    const remembered = rememberBotobHome(stateDir, botobHome);
    if ("reason" in remembered) runtime.err(`${remembered.reason} ${remembered.fix}`);
    else offerBotobGrants(runtime, botobStateRoot(stateDir), scope, input, report, ports);
    return true;
  });
  if (acquired === undefined) runtime.err("BoToB setup paused because a writer holds the shared-home lock.");
}

/** Updates the managed selection. The shared program that tmb runs is another one and stays as it is. */
export async function updateManagedBotob(
  updater: Updater, runtime: Runtime, options: NonNullable<Parameters<typeof updateBotob>[2]> = {}, stage?: Parameters<typeof updateBotob>[3],
): Promise<number> {
  return updateBotob(updater, runtime, options, stage);
}

export function setupBotobForTerminal(runtime: SetupRuntime, updater: SetupUpdater, options: SetupOptions = {}, ports: SetupPorts = {}): void {
  if (!eligibleUpdate(runtime, updater, options.checkOnly === true)) return;
  try {
    if (!(ports.foreground ?? inForeground)(runtime.ports.pid)) return;
    const project = projectAt(realpathSync(runtime.cwd()));
    if (project === null) return;
    const scope = realpathSync(project);
    const settings = readProjectSettings(scope);
    if (!botobOn(settings)) return;
    setupSharedProgram(runtime, updater.options.stateDir, scope, ports);
  } catch {
    runtime.err("TMB could not finish BoToB setup. Check the project settings and private managed state.");
  }
}
