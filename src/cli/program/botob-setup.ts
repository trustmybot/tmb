import { spawnSync } from "node:child_process";
import { closeSync, fchmodSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, type Stats, writeSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import { botobOn, readProjectSettings, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import type { Updater } from "../updates/index.ts";
import { materializeBotobEnrollmentHelper } from "./botob-enrollment-helper.ts";
import { hasBotobRoleMarkers } from "./botob-lifecycle.ts";
import {
  botobServiceIdentity, inspectActiveBotobRuntime, inspectBotobRuntime, publishBotobPin, readBotobPin,
  sameBotobPin, stagedBotobPin, withBotobWriterLock, type BotobPin, type BotobRuntime,
} from "./botob-runtime.ts";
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
  confirm?: (pin: BotobPin) => boolean;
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

function confirmCutover(pin: BotobPin): boolean {
  const terminal = openSync("/dev/tty", "r+");
  try {
    const prompt = [
      `Activate managed BoToB ${pin.version} (build ${pin.buildId}) for ${JSON.stringify(pin.botobHome)}?`,
      "Pause all writers and stop earlier BoToB servers. Back up this data home and align all callers on this build.",
      "If the store needs a schema upgrade, complete the supported BoToB upgrade separately.",
      "Type activate to confirm these steps are complete: ",
    ].join("\n");
    writeSync(terminal, prompt);
    const response = Buffer.alloc(64);
    const size = readSync(terminal, response);
    return /^activate\r?\n$/.test(response.toString("utf8", 0, size));
  } finally {
    closeSync(terminal);
  }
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

function sayRuntime(runtime: SetupRuntime, report: Exclude<BotobRuntime, { status: "disabled" }>, selection: "active" | "staged"): void {
  if (!report.executable) return;
  const client = `client ${report.version} at ${JSON.stringify(report.executable)}, build ${report.buildId}`;
  const store = report.storeSchema === undefined ? "store schema unverified"
    : report.storeSchema === null ? (report.status === "empty" ? "no store" : "store schema unverified")
    : `store schema ${report.storeSchema}`;
  const server = report.server;
  const running = server?.state === "active" ? `server ${server.version}, build ${server.buildId ?? "unreported"}, schema ${server.schema}, PID ${server.pid}`
    : `server ${server?.state ?? "unverified"}`;
  runtime.out(`Managed BoToB ${selection} ${client}, ${store}, ${running}.`);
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

function matchesRuntime(report: BotobRuntime, pin: BotobPin): report is VerifiedRuntime {
  return (report.status === "ready" || report.status === "empty") && report.integrationNoMigrate &&
    report.executable === pin.executable && report.buildId === pin.buildId && report.version === pin.version;
}

function offerBotobGrants(
  runtime: SetupRuntime, scope: string, input: Parameters<typeof inspectBotobRuntime>[0],
  pin: BotobPin, report: VerifiedRuntime, ports: SetupPorts,
): void {
  const { home, botobHome } = input;
  const grant = ports.grant ?? runGrant;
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
    if (!stillForeground() || !botobOn(settings) || !sameBotobPin(readBotobPin(botobHome), pin)) return;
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

  if (!stillForeground() || botobServiceIdentity(report.managedDir, scope, botobHome)?.credentialFile !== identity.credentialFile) return;
  const current = inspectActiveBotobRuntime(input, ports.runtimePorts);
  if (current.status !== "ready" || !matchesRuntime(current, pin) || !sameBotobPin(readBotobPin(botobHome), pin)) {
    if (current.status !== "disabled") sayRuntime(runtime, current, "active");
    runtime.err("BoToB service approval was skipped because the selected runtime is no longer verified for this store.");
    return;
  }
  if (!stillForeground()) return;
  runtime.out(`BoToB will separately request owner approval for TMB wake delivery in ${JSON.stringify(scope)}.`);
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

function cutoverCandidate(input: Parameters<typeof inspectBotobRuntime>[0], ports: SetupPorts): BotobPin | null {
  try {
    return stagedBotobPin(input, ports.runtimePorts);
  } catch {
    return null;
  }
}

function setupActiveBuild(runtime: SetupRuntime, stateDir: string, scope: string, ports: SetupPorts): void {
  const home = runtime.env.HOME || homedir();
  const botobHome = runtime.env.BTB_HOME ?? path.join(home, ".btb");
  const input = { enabled: true, stateDir, home, botobHome };
  const stillForeground = () => (ports.foreground ?? inForeground)(runtime.ports.pid);
  const previous = readBotobPin(botobHome);
  const staged = cutoverCandidate(input, ports);
  const switching = staged !== null && !sameBotobPin(staged, previous);
  if (switching) {
    if (previous) {
      const active = inspectActiveBotobRuntime(input, ports.runtimePorts);
      if (active.status !== "disabled") sayRuntime(runtime, active, "active");
    } else {
      runtime.out("No managed BoToB build is active for this home.");
    }
    const candidate = inspectBotobRuntime(input, ports.runtimePorts);
    if (candidate.status === "disabled") return;
    sayRuntime(runtime, candidate, "staged");
    if (candidate.status === "blocked") {
      runtime.err(`BoToB setup paused. ${candidate.reason}`);
      return;
    }
    if (!candidate.integrationNoMigrate) {
      runtime.err("BoToB setup paused. The staged BoToB build lacks protection against automatic store migration.");
      return;
    }
    if (candidate.server.state !== "absent" || !matchesRuntime(candidate, staged)) {
      runtime.err("BoToB cutover requires the verified staged client and no running server.");
      return;
    }
    if (!stillForeground() || !(ports.confirm ?? confirmCutover)(staged)) {
      runtime.out("BoToB cutover declined. The active build selection is unchanged.");
      return;
    }
  }

  const pin = switching ? staged : previous;
  if (pin === null) {
    runtime.err("BoToB setup needs a verified staged release.");
    return;
  }

  const acquired = withBotobWriterLock(botobHome, () => {
    if (!stillForeground() || !botobOn(readProjectSettings(scope))) return true;
    if (!sameBotobPin(readBotobPin(botobHome), previous)) {
      runtime.err("BoToB setup paused because the active build changed. Run the update again.");
      return true;
    }
    const report = switching ? inspectBotobRuntime(input, ports.runtimePorts) : inspectActiveBotobRuntime(input, ports.runtimePorts);
    if (!matchesRuntime(report, pin)) {
      if (report.status !== "disabled") sayRuntime(runtime, report, switching ? "staged" : "active");
      runtime.err(report.status === "blocked" ? `BoToB setup paused. ${report.reason}`
        : "BoToB setup paused because the build or migration protection changed.");
      return true;
    }
    if (switching) {
      if (report.server.state !== "absent" || !sameBotobPin(cutoverCandidate(input, ports), pin)) {
        runtime.err("BoToB cutover paused because the staged build or server changed.");
        return true;
      }
      if (!stillForeground() || !botobOn(readProjectSettings(scope)) || !sameBotobPin(readBotobPin(botobHome), previous)) return true;
      publishBotobPin(pin);
    }
    sayRuntime(runtime, report, "active");
    offerBotobGrants(runtime, scope, input, pin, report, ports);
    return true;
  });
  if (acquired === undefined) runtime.err("BoToB setup paused because a writer holds the shared-home lock.");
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
    setupActiveBuild(runtime, updater.options.stateDir, scope, ports);
  } catch {
    runtime.err("TMB could not finish BoToB setup. Check the project settings and private managed state.");
  }
}
