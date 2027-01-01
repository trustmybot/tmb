import { spawn, spawnSync } from "node:child_process";
import { closeSync, fchmodSync, lstatSync, mkdirSync, openSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS } from "../../adapters/index.ts";
import { readProjectSettings, UNATTENDED_VARIABLE, wakeFromNamesSomebody } from "../../engine/index.ts";
import { botobStateRoot, isSharedBotobPaused, PLACE_BOTOB_VARIABLE, type SharedBotobOutcome, type Updater, updateSharedBotob } from "../updates/index.ts";
import { cleanUpOldBotob } from "./botob-clean-up.ts";
import { enrollmentMarker, isEnrollmentApproval, materializeBotobEnrollmentHelper } from "./botob-enrollment-helper.ts";
import { rememberBotobHome, resolveBotobHome } from "./botob-home.ts";
import { hasBotobRoleMarkers } from "./botob-lifecycle.ts";
import { botobOnPath } from "./botob-on-path.ts";
import { askingCommand, botobRepair, earlierApproval, writerLockRemedy } from "./botob-repair.ts";
import { botobProgramIdentity, botobServiceIdentity, botobWriterLockPath, type BotobRuntime, hasSafeBotobHome, inspectBotobRuntime, type RuntimePorts, takeBotobWriterLock } from "./botob-runtime.ts";
import { botobCredentialAvailable } from "./botob-service.ts";
import { projectAt } from "./project-home.ts";
import type { Runtime } from "./runtime.ts";

const SYSTEM_PATH = "/usr/bin:/bin";
const GRANT_TIMEOUT_MS = 125_000;
/** What ends this process while a prompt is open: Ctrl-C, a stop and a closed terminal. */
const ENDING_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const BOTOB_INSTALL = ["botob", "install"];

type SetupRuntime = Pick<Runtime, "env" | "cwd" | "compiled" | "installed" | "attended" | "out" | "err"> & {
  ports: Pick<Runtime["ports"], "platform" | "pid">;
};
type SetupUpdater = Pick<Updater, "active"> & {
  program: Pick<Updater["program"], "name" | "channel">;
  options: Pick<Updater["options"], "stateDir">;
};
type SetupOptions = {
  checkOnly?: boolean;
  /** For `botob install`, which asks for the enrollment also where no comment wake waits for it. */
  asked?: boolean;
};
type GrantOptions = { cwd: string; env: NodeJS.ProcessEnv };
type Grant = (file: string, args: readonly string[], options: GrantOptions, stop: AbortSignal) => boolean | Promise<boolean>;
type SetupPorts = {
  foreground?: (pid: number) => boolean;
  runtimePorts?: RuntimePorts;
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

const runGrant: Grant = (executable, args, options, stop) => new Promise((resolve) => {
  const child = spawn(executable, args, {
    ...options, signal: stop, timeout: GRANT_TIMEOUT_MS, killSignal: "SIGKILL", stdio: ["ignore", "ignore", "inherit"],
  });
  child.once("error", () => resolve(false));
  child.once("close", status => resolve(status === 0));
});

/**
 * Runs `fn` under the writer lock; false when another process holds it. A signal that ends this process stops what
 * `fn` waits for and frees the lock first. `fn` must wait for a prompt without blocking, or no signal is heard.
 */
async function underWriterLock(botobHome: string, fn: (stop: AbortSignal) => Promise<void>): Promise<boolean> {
  const stop = new AbortController();
  let release: (() => void) | undefined;
  const stopListening = () => {
    for (const signal of ENDING_SIGNALS) process.off(signal, end);
  };
  const end = (signal: NodeJS.Signals) => {
    stop.abort();
    try {
      release?.();
    } finally {
      stopListening();
      process.kill(process.pid, signal);
    }
  };
  for (const signal of ENDING_SIGNALS) process.on(signal, end);
  try {
    release = takeBotobWriterLock(botobHome);
    if (release === undefined) return false;
    await fn(stop.signal);
    return true;
  } finally {
    release?.();
    // A signal that came during a blocking step is heard only at the next turn.
    await new Promise(resolve => setImmediate(resolve));
    stopListening();
  }
}

function eligibleUpdate(runtime: SetupRuntime, updater: SetupUpdater, checkOnly: boolean): boolean {
  const { env } = runtime;
  return !checkOnly && updater.active && updater.program.channel === "dev"
    && runtime.compiled && runtime.installed !== null && runtime.attended && runtime.ports.platform === "darwin"
    && env.TMB_NO_UPDATE !== "1" && env.TMB_NO_BOTOB_INSTALL !== "1" && env[UNATTENDED_VARIABLE] !== "1"
    && !hasBotobRoleMarkers(env) && !env.CI && !env.CODEX_CI && !env.CODEX_THREAD_ID
    && !HOST_ADAPTERS.some(host => host.askHuman?.inSession(env)
      || (host.sessionIdVariable !== undefined && Boolean(env[host.sessionIdVariable])));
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

type Offer = {
  runtime: SetupRuntime;
  program: SetupUpdater["program"];
  stateDir: string;
  scope: string;
  asked: boolean;
  ports: SetupPorts;
};

async function offerBotobGrants(
  { runtime, program, stateDir, scope, asked, ports }: Offer, input: Parameters<typeof inspectBotobRuntime>[0],
  report: VerifiedRuntime, stop: AbortSignal,
): Promise<void> {
  const wakesSomebody = wakeFromNamesSomebody(readProjectSettings(scope));
  if (!wakesSomebody && !asked) return;
  const managedDir = botobStateRoot(stateDir);
  const { home, botobHome } = input;
  const earlier = (kind: "enrollment" | "service") =>
    `If you did not decline it, ${earlierApproval(kind, { env: { ...runtime.env, HOME: home }, stateDir }, scope, askingCommand(program.name, wakesSomebody))}`;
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
  const marker = enrollmentMarker(identity.credentialFile);
  const recorded = lstatSync(marker, { throwIfNoEntry: false });
  if (recorded !== undefined) {
    if (!isEnrollmentApproval(recorded)) {
      runtime.err("BoToB setup paused because the local enrollment approval record is unsafe.");
      return;
    }
    runtime.out("TMB previously recorded owner approval for Codex enrollment. BoToB checks whether the authorization still applies during enrollment.");
  } else {
    if (!stillForeground()) return;
    if (botobProgramIdentity(home) !== report.identity) {
      runtime.err("BoToB setup paused because the BoToB program changed. Run the update again.");
      return;
    }
    runtime.out(`BoToB will request owner approval to enroll eligible Codex main sessions in ${JSON.stringify(scope)}.`);
    if (!await grant(report.executable, ["enrollment-authorize", scope, helper, "--no-migrate"], grantOptions, stop)) {
      runtime.err(`BoToB did not confirm owner authorization for Codex enrollment. Service approval was skipped. ${earlier("enrollment")}`);
      return;
    }
    runtime.out("BoToB confirmed the owner's Codex enrollment authorization.");
    if (!rememberEnrollment(marker, runtime)) return;
  }

  // Only comment wakes use the service.
  if (!wakesSomebody) return;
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
  if (!await grant(current.executable, args, grantOptions, stop)) {
    runtime.err(`BoToB did not confirm authorization for TMB wake delivery. ${earlier("service")}`);
    return;
  }
  if (!botobCredentialAvailable(identity.credentialFile)) {
    runtime.err("BoToB reported service approval, but TMB could not verify a private service credential.");
    return;
  }
  runtime.out("BoToB confirmed the owner's authorization for TMB wake delivery.");
}

async function setupSharedProgram(offer: Offer): Promise<void> {
  const { runtime, program, stateDir, ports } = offer;
  const home = runtime.env.HOME || homedir();
  const folder = resolveBotobHome(runtime.env, stateDir);
  if ("reason" in folder) {
    runtime.err(`${folder.reason} ${folder.fix}`);
    return;
  }
  const { botobHome } = folder;
  const input = { enabled: true, home, botobHome };
  if (!hasSafeBotobHome(botobHome)) {
    runtime.err(`BoToB setup paused. To go on, ${botobRepair("folders_unsafe", program.name)}.`);
    return;
  }
  const acquired = await underWriterLock(botobHome, async (stop) => {
    if (!(ports.foreground ?? inForeground)(runtime.ports.pid)) return;
    const report = inspectBotobRuntime(input, ports.runtimePorts);
    if (report.status === "disabled") return;
    sayRuntime(runtime, report);
    if (report.status === "blocked") {
      runtime.err(`BoToB setup paused. ${report.reason}`);
      return;
    }
    const remembered = rememberBotobHome(stateDir, botobHome);
    if ("reason" in remembered) runtime.err(`${remembered.reason} ${remembered.fix}`);
    else await offerBotobGrants(offer, input, report, stop);
  });
  if (!acquired) {
    runtime.err(`BoToB setup paused because another tmb process holds BoToB's writer lock, ${JSON.stringify(botobWriterLockPath(botobHome))}. If the lock stays, ${writerLockRemedy(botobHome)}.`);
  }
}

type UpdateOptions = {
  checkOnly?: boolean;
  /** A look with nobody watching: it prints nothing, and pauses after a problem that only the owner can settle. */
  unattended?: boolean;
  /** For `botob install`, which says why this tmb may not. */
  asked?: boolean;
};

/** What differs in a test. */
export type BotobUpdatePorts = {
  update?: typeof updateSharedBotob;
  runtimePorts?: RuntimePorts;
  setup?: SetupPorts;
  /** Runs this program with `args` for `updateBotobAlone`. */
  run?: typeof runAlone;
};

/** Why this tmb leaves BoToB alone; null when it may install and update it. */
function whyNoBotobUpdate(updater: Updater, { env, compiled, ports }: Runtime): string | null {
  if (env.TMB_NO_UPDATE === "1" || env.TMB_NO_BOTOB_INSTALL === "1") return "BoToB updates are disabled by TMB_NO_UPDATE=1 or TMB_NO_BOTOB_INSTALL=1.";
  if (!compiled || !updater.active || updater.channel !== "dev" || ports.platform !== "darwin"
      || (process.arch !== "arm64" && process.arch !== "x64")) {
    return "BoToB comes with an installed, updatable tmb-dev on macOS arm64 or x64.";
  }
  return hasBotobRoleMarkers(env) ? "A role's own process does not install or update BoToB. Run it in your own terminal." : null;
}

function outcomeLine(outcome: Exclude<SharedBotobOutcome, { status: "problem" }>, name: string): string {
  const { version } = outcome;
  switch (outcome.status) {
    case "installed":
      return `Installed BoToB ${version} at ~/.local/bin/btb${outcome.from === undefined ? "" : `, in place of ${outcome.from}`}.`;
    case "updated":
      return `Updated BoToB from ${outcome.from} to ${version}.`;
    case "current":
      return `BoToB ${version} is up to date.`;
    case "available": {
      if (outcome.from === version) return `BoToB ${version} is installed, and its data is still to be upgraded; \`${name} update\` finishes it.`;
      return `BoToB ${version} is available${outcome.from === undefined ? "" : `; this is ${outcome.from}`}; \`${name} update\` installs it.`;
    }
  }
}

/**
 * Installs the shared BoToB or has it update itself, then removes what an earlier tmb kept of its own. The exit code is
 * 1 when that failed or this tmb may not; only `botob install` passes it on.
 */
export async function updateManagedBotob(
  updater: Updater, runtime: Runtime, { checkOnly = false, unattended = false, asked = false }: UpdateOptions = {},
  { update = updateSharedBotob, runtimePorts }: BotobUpdatePorts = {},
): Promise<number> {
  const { env } = runtime;
  const say = unattended ? () => {} : runtime.out;
  const fail = (reason: string): number => {
    if (!unattended) runtime.err(reason);
    return 1;
  };
  const why = whyNoBotobUpdate(updater, runtime);
  if (why !== null) return asked ? fail(why) : 1;

  const { stateDir } = updater.options;
  const folder = resolveBotobHome(env, stateDir);
  if ("reason" in folder) return fail(`${folder.reason} ${folder.fix}`);
  const { botobHome } = folder;
  const stateRoot = botobStateRoot(stateDir);
  const outcome = unattended && isSharedBotobPaused(stateRoot) ? null : await update({ stateRoot, channel: updater.channel, platform: runtime.ports.platform, env, botobHome, checkOnly });
  const left = checkOnly ? [] : cleanUpOldBotob({ stateDir, home: env.HOME ?? "", botobHome }, runtimePorts);

  if (left.length > 0) fail(`TMB could not remove what an earlier version kept of BoToB: ${left.map(file => JSON.stringify(file)).join(", ")}. \`${updater.program.name} doctor\` says why.`);
  if (outcome === null) return 1;
  if (outcome.status === "skipped") return fail(outcome.reason);
  if (outcome.status === "problem") return fail(`Could not ${checkOnly ? "check for a newer" : "install or update"} BoToB: ${outcome.reason}`);
  say(outcomeLine(outcome, updater.program.name));
  if (outcome.status === "installed" || outcome.status === "updated") {
    const found = botobOnPath(env.HOME ?? "", env.PATH ?? "", runtime.ports.platform);
    if (found?.state === "another") say(`But ${found.summary}. To settle it, ${found.remedy}.`);
  }
  return 0;
}

/** Runs a command in a process group of its own and waits for its end, which it reaches also when this process is stopped. */
function runAlone(command: readonly string[], env: NodeJS.ProcessEnv): Promise<{ out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const [file, ...args] = command;
    const child = spawn(file!, args, { detached: true, stdio: ["ignore", "pipe", "pipe"], env });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (out += text));
    child.stderr.setEncoding("utf8").on("data", (text: string) => (err += text));
    child.once("error", reject);
    child.once("close", () => resolve({ out: out.trimEnd(), err: err.trimEnd() }));
  });
}

/**
 * `updateManagedBotob` in a process of its own, for a caller with a time limit: the program that installed this one
 * may stop it after 10 minutes, which is also tmb's limit for BoToB's install or update alone.
 */
export async function updateBotobAlone(updater: Updater, runtime: Runtime, { run = runAlone }: BotobUpdatePorts = {}): Promise<void> {
  if (whyNoBotobUpdate(updater, runtime) !== null) return;
  try {
    const { out, err } = await run([...runtime.ownCommand(), ...BOTOB_INSTALL], { ...runtime.env, [PLACE_BOTOB_VARIABLE]: undefined });
    if (out !== "") runtime.out(out);
    if (err !== "") runtime.err(err);
  } catch {
    runtime.err(`Could not start the install of BoToB. Run \`${[updater.program.name, ...BOTOB_INSTALL].join(" ")}\`.`);
  }
}

/** Asks the owner for the approvals that the project of this folder still lacks, when a person is at a terminal. */
export async function setupBotobForTerminal(
  runtime: SetupRuntime, updater: SetupUpdater, { checkOnly = false, asked = false }: SetupOptions = {}, ports: SetupPorts = {},
): Promise<void> {
  if (!eligibleUpdate(runtime, updater, checkOnly)) return;
  try {
    if (!(ports.foreground ?? inForeground)(runtime.ports.pid)) return;
    const project = projectAt(realpathSync(runtime.cwd()));
    if (project === null) return;
    const scope = realpathSync(project);
    // Throws on settings tmb cannot read, before BoToB asks for anything.
    readProjectSettings(scope);
    await setupSharedProgram({ runtime, program: updater.program, stateDir: updater.options.stateDir, scope, asked, ports });
  } catch {
    runtime.err("TMB could not finish BoToB setup. Check the project settings and private managed state.");
  }
}
