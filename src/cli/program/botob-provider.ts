import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { botobOn, type BotobService, type BotobServiceProvider, readProjectSettings, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import { isBotobEnrollmentSession } from "./botob-enrollment-helper.ts";
import { resolveBotobHome } from "./botob-home.ts";
import { consumeBotobEnrollmentResult, hasBotobRoleMarkers } from "./botob-lifecycle.ts";
import { botobServiceIdentity, inspectActiveBotobRuntime, inspectBotobRuntime, takeBotobWriterLock, withBotobWriterLock } from "./botob-runtime.ts";
import { botobCredentialAvailable, botobReceiptLookup, botobService, type BotobServiceOptions } from "./botob-service.ts";

type ProviderOptions = {
  projectDir: string;
  stateDir: string;
  installedDev: boolean;
  env: NodeJS.ProcessEnv;
};

type QualifiedRuntime = {
  options: BotobServiceOptions;
  version: string;
  buildId: string;
};

type ProviderPorts = {
  inspect?: typeof inspectActiveBotobRuntime;
  service?: (options: BotobServiceOptions) => BotobService;
  receiptLookup?: typeof botobReceiptLookup;
};

export function acceptsCodexBotobCall(meta: unknown, hostSessionId: string, environmentSessionId?: string): boolean {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  const call = meta as Record<string, unknown>;
  const turn = call["x-codex-turn-metadata"];
  return isBotobEnrollmentSession(hostSessionId) && call.sessionId === hostSessionId
    && (environmentSessionId === undefined || environmentSessionId === hostSessionId)
    && call.threadId === hostSessionId
    && turn !== null && typeof turn === "object" && "thread_source" in turn && turn.thread_source === "user";
}

/** The engine calls this after checking project settings, sender and recipients. */
export function managedBotobProvider(
  { projectDir, stateDir, installedDev, env }: ProviderOptions,
  { inspect = inspectActiveBotobRuntime, service = botobService, receiptLookup = botobReceiptLookup }: ProviderPorts = {},
): BotobServiceProvider | undefined {
  const home = env.HOME;
  if (!installedDev || !home || env[UNATTENDED_VARIABLE] === "1"
      || hasBotobRoleMarkers(env)) return undefined;
  const managedDir = path.join(stateDir, "botob-releases");

  const isProviderScope = (scope: string) => {
    try {
      return realpathSync(projectDir) === scope;
    } catch {
      return false;
    }
  };

  const isDeliveryScope = (scope: string): boolean => {
    if (!isProviderScope(scope)) return false;
    const settings = readProjectSettings(scope);
    return botobOn(settings) && settings.botob?.deliver_requests === true;
  };

  /** The BoToB folder to use now, asked at each call: a long-lived process must see what the state folder remembers since. */
  const usableHome = (): string | undefined => {
    const folder = resolveBotobHome(env, stateDir);
    return "reason" in folder ? undefined : folder.botobHome;
  };

  /** The project's service with its private credential on disk; asks no client and takes no lock. */
  const credentialedService = (scope: string) => {
    try {
      if (!isDeliveryScope(scope)) return undefined;
      const botobHome = usableHome();
      if (botobHome === undefined) return undefined;
      const identity = botobServiceIdentity(managedDir, scope, botobHome);
      if (identity === null) return undefined;
      const services = path.dirname(identity.credentialFile);
      const info = lstatSync(services);
      if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0
          || realpathSync(services) !== services || !botobCredentialAvailable(identity.credentialFile)) return undefined;
      return { ...identity, botobHome };
    } catch {
      return undefined;
    }
  };

  const qualifyRuntime = (scope: string, forWrite = false): QualifiedRuntime | undefined => {
    try {
      const credentialed = credentialedService(scope);
      if (credentialed === undefined) return undefined;
      const { botobHome } = credentialed;
      const input = { enabled: true, stateDir, home, botobHome };
      const active = inspect(input);
      const runtime = forWrite || active.status === "ready" ? active : inspectBotobRuntime(input);
      if (runtime.status !== "ready" || runtime.managedDir !== managedDir || (forWrite && !runtime.integrationNoMigrate)) return undefined;
      return {
        options: { ...credentialed, executable: runtime.executable, scope, home, integrationNoMigrate: runtime.integrationNoMigrate },
        version: runtime.version,
        buildId: runtime.buildId,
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
        const current = qualifyRuntime(scope, true);
        if (current === undefined || current.options.botobHome !== selected.options.botobHome || current.options.executable !== selected.options.executable ||
            current.version !== selected.version || current.buildId !== selected.buildId ||
            !isDeliveryScope(scope)) return unavailable();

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
    const selected = qualifyRuntime(scope, true);
    return selected === undefined ? undefined : qualifiedService(scope, selected, false);
  };
  provider.reserveWriter = (scope) => {
    const credentialed = credentialedService(scope);
    if (credentialed === undefined) return undefined;
    const release = takeBotobWriterLock(credentialed.botobHome);
    if (release === undefined) return undefined;
    const selected = qualifyRuntime(scope, true);
    if (selected?.options.botobHome !== credentialed.botobHome) {
      release();
      return undefined;
    }
    return { service: qualifiedService(scope, selected, true), release };
  };
  provider.receiptLookup = scope => qualifyRuntime(scope) === undefined ? undefined : { receipt: receipt(scope) };
  provider.consumeEnrollment = (store, session, scope) => {
    if (session.host !== "codex" || !isProviderScope(scope)) return;
    const botobHome = usableHome();
    if (botobHome !== undefined) {
      consumeBotobEnrollmentResult(store, { managedDir, projectDir: scope, hostSessionId: session.hostSessionId, botobHome });
    }
  };
  return provider;
}
