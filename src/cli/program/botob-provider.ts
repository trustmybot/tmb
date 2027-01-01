import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { type BotobService, type BotobServiceProvider, readProjectSettings, UNATTENDED_VARIABLE, wakeFromNamesSomebody } from "../../engine/index.ts";
import { enrollmentMarker, isEnrollmentApproval } from "./botob-enrollment-helper.ts";
import { resolveBotobHome } from "./botob-home.ts";
import { consumeBotobEnrollmentResult, hasBotobRoleMarkers } from "./botob-lifecycle.ts";
import { botobServiceIdentity, inspectBotobRuntime, takeBotobWriterLock, withBotobWriterLock } from "./botob-runtime.ts";
import { botobCredentialAvailable, botobReceiptLookup, botobResumeDelivery, botobService, type BotobServiceOptions } from "./botob-service.ts";

const MANAGED_FOLDER = "botob-releases";

type ProviderOptions = {
  projectDir: string;
  stateDir: string;
  installedDev: boolean;
  env: NodeJS.ProcessEnv;
};

type QualifiedRuntime = {
  options: BotobServiceOptions;
  identity: string;
  canResumeDelivery: boolean;
};

type ProviderPorts = {
  inspect?: typeof inspectBotobRuntime;
  service?: (options: BotobServiceOptions) => BotobService;
  receiptLookup?: typeof botobReceiptLookup;
  resume?: typeof botobResumeDelivery;
};

type CredentialedService = { service: string; credentialFile: string; botobHome: string };

/** How a project's service credential stands on disk: `at` is the path that is there and not safe to use, and `unchecked` says that tmb could not look. */
export type ServiceCredential =
  | { state: "usable"; service: CredentialedService }
  | { state: "missing" | "unchecked" }
  | { state: "unsafe_file" | "unsafe_folder"; at: string };

type LocalSetup = Pick<ProviderOptions, "stateDir" | "env">;
type Missing = { state: "missing" | "unchecked" } | { state: "unsafe_folder"; at: string };

/** Where setup keeps the service credential and the enrollment approval of the project at `scope`, or why there is none to look at. */
function approvalsOf({ stateDir, env }: LocalSetup, scope: string): { state: "found"; service: CredentialedService } | Missing {
  try {
    const folder = resolveBotobHome(env, stateDir);
    if ("reason" in folder) return { state: "unchecked" };
    const managedDir = path.join(stateDir, MANAGED_FOLDER);
    if (lstatSync(managedDir, { throwIfNoEntry: false }) === undefined) return { state: "missing" };
    const identity = botobServiceIdentity(managedDir, scope, folder.botobHome);
    if (identity === null) return { state: "unchecked" };
    const { credentialFile } = identity;
    const services = path.dirname(credentialFile);
    const info = lstatSync(services, { throwIfNoEntry: false });
    if (info === undefined) return { state: "missing" };
    if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0 || realpathSync(services) !== services) {
      return { state: "unsafe_folder", at: services };
    }
    return { state: "found", service: { ...identity, botobHome: folder.botobHome } };
  } catch {
    return { state: "unchecked" };
  }
}

/** Looks for the private service credential of the project at `scope`; runs no btb and takes no lock. It does not show that BoToB still grants the service anything. */
export function serviceCredential(setup: LocalSetup, scope: string): ServiceCredential {
  try {
    const found = approvalsOf(setup, scope);
    if (found.state !== "found") return found;
    const { service } = found;
    const { credentialFile } = service;
    if (lstatSync(credentialFile, { throwIfNoEntry: false }) === undefined) return { state: "missing" };
    return botobCredentialAvailable(credentialFile) ? { state: "usable", service } : { state: "unsafe_file", at: credentialFile };
  } catch {
    return { state: "unchecked" };
  }
}

/** Whether tmb recorded the owner's approval of enrollment for a project; `at` and `unchecked` as in ServiceCredential. */
export type EnrollmentApproval = { state: "recorded" | "missing" | "unchecked" } | { state: "unsafe_file" | "unsafe_folder"; at: string };

/** Looks for that record as setup leaves it; runs no btb, so it does not show what BoToB itself holds. */
export function enrollmentApproval(setup: LocalSetup, scope: string): EnrollmentApproval {
  try {
    const found = approvalsOf(setup, scope);
    if (found.state !== "found") return found;
    const marker = enrollmentMarker(found.service.credentialFile);
    const info = lstatSync(marker, { throwIfNoEntry: false });
    if (info === undefined) return { state: "missing" };
    return isEnrollmentApproval(info) ? { state: "recorded" } : { state: "unsafe_file", at: marker };
  } catch {
    return { state: "unchecked" };
  }
}

/** The service by which the listener wakes sessions for comments; the engine picks the session and checks the project's settings first. */
export function managedBotobProvider(
  { projectDir, stateDir, installedDev, env }: ProviderOptions,
  { inspect = inspectBotobRuntime, service = botobService, receiptLookup = botobReceiptLookup, resume = botobResumeDelivery }: ProviderPorts = {},
): BotobServiceProvider | undefined {
  const home = env.HOME;
  if (!installedDev || !home || env[UNATTENDED_VARIABLE] === "1"
      || hasBotobRoleMarkers(env)) return undefined;
  const managedDir = path.join(stateDir, MANAGED_FOLDER);

  const isProviderScope = (scope: string) => {
    try {
      return realpathSync(projectDir) === scope;
    } catch {
      return false;
    }
  };

  const isDeliveryScope = (scope: string): boolean => isProviderScope(scope) && wakeFromNamesSomebody(readProjectSettings(scope));

  /** The BoToB folder to use now, asked at each call: a long-lived process must see what the state folder remembers since. */
  const usableHome = (): string | undefined => {
    const folder = resolveBotobHome(env, stateDir);
    return "reason" in folder ? undefined : folder.botobHome;
  };

  const credentialedService = (scope: string) => {
    try {
      const credential = isDeliveryScope(scope) ? serviceCredential({ stateDir, env }, scope) : undefined;
      return credential?.state === "usable" ? credential.service : undefined;
    } catch {
      return undefined;
    }
  };

  const qualifyRuntime = (scope: string): QualifiedRuntime | undefined => {
    try {
      const credentialed = credentialedService(scope);
      if (credentialed === undefined) return undefined;
      const { botobHome } = credentialed;
      const runtime = inspect({ enabled: true, home, botobHome });
      if (runtime.status !== "ready") return undefined;
      return {
        options: { ...credentialed, executable: runtime.executable, scope, home },
        identity: runtime.identity,
        canResumeDelivery: runtime.resumeDelivery,
      };
    } catch {
      return undefined;
    }
  };

  const receipt = (scope: string): BotobService["receipt"] => (key, names) => {
    const options = qualifyRuntime(scope)?.options;
    return options === undefined
      ? names.map(recipient => ({ recipient, status: "unknown" }))
      : receiptLookup(options).receipt(key, names);
  };

  const qualifiedService = (scope: string, selected: QualifiedRuntime, reserved: boolean): BotobService => ({
    notify: (key, targets) => {
      const unavailable = (status: "not_sent" | "unknown" = "not_sent") =>
        targets.map(({ name }) => ({ recipient: name, status }));
      let attempted = false;
      const submit = () => {
        const current = qualifyRuntime(scope);
        if (current === undefined || current.options.botobHome !== selected.options.botobHome ||
            current.identity !== selected.identity || !isDeliveryScope(scope)) return unavailable();

        const client = service(current.options);
        attempted = true;
        return client.notify(key, targets);
      };
      try {
        if (!isDeliveryScope(scope) || usableHome() !== selected.options.botobHome) return unavailable();
        return reserved ? submit() : withBotobWriterLock(selected.options.botobHome, submit) ?? unavailable();
      } catch {
        return unavailable(attempted ? "unknown" : "not_sent");
      }
    },
    receipt: receipt(scope),
  });

  const provider: BotobServiceProvider = (scope) => {
    const selected = qualifyRuntime(scope);
    return selected === undefined ? undefined : qualifiedService(scope, selected, false);
  };
  provider.reserveWriter = (scope) => {
    const credentialed = credentialedService(scope);
    if (credentialed === undefined) return undefined;
    const release = takeBotobWriterLock(credentialed.botobHome);
    if (release === undefined) return undefined;
    const selected = qualifyRuntime(scope);
    if (selected?.options.botobHome !== credentialed.botobHome) {
      release();
      return undefined;
    }
    return { service: qualifiedService(scope, selected, true), release };
  };
  provider.receiptLookup = scope => qualifyRuntime(scope) === undefined ? undefined : { receipt: receipt(scope) };
  provider.resumeDelivery = (scope) => {
    const resumable = (): BotobServiceOptions | undefined => {
      const runtime = qualifyRuntime(scope);
      return runtime?.canResumeDelivery ? runtime.options : undefined;
    };
    const selected = resumable();
    if (selected === undefined) return;
    withBotobWriterLock(selected.botobHome, () => {
      const current = resumable();
      if (current?.botobHome === selected.botobHome) resume(current);
    });
  };
  provider.consumeEnrollment = (store, session, scope) => {
    // tmb wakes no other host's chat for a comment, also one registered in BoToB; a throw keeps the wake for another session.
    if (session.host !== "codex") throw new Error(`tmb wakes no ${session.host} chat through BoToB`);
    if (!isProviderScope(scope)) return;
    const botobHome = usableHome();
    if (botobHome !== undefined) {
      consumeBotobEnrollmentResult(store, { managedDir, projectDir: scope, hostSessionId: session.hostSessionId, botobHome });
    }
  };
  return provider;
}
