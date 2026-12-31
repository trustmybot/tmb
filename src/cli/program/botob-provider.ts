import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { botobOn, type BotobService, type BotobServiceProvider, readProjectSettings, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import { isBotobEnrollmentSession } from "./botob-enrollment-helper.ts";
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
  const botobHome = env.BTB_HOME ?? path.join(home, ".btb");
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

  const qualifyRuntime = (scope: string, forWrite = false): QualifiedRuntime | undefined => {
    try {
      if (!isDeliveryScope(scope)) return undefined;
      const identity = botobServiceIdentity(managedDir, scope, botobHome);
      if (identity === null) return undefined;
      const services = path.dirname(identity.credentialFile);
      const info = lstatSync(services);
      if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0
          || realpathSync(services) !== services || !botobCredentialAvailable(identity.credentialFile)) return undefined;
      const input = { enabled: true, stateDir, home, botobHome };
      const active = inspect(input);
      const runtime = forWrite || active.status === "ready" ? active : inspectBotobRuntime(input);
      if (runtime.status !== "ready" || runtime.managedDir !== managedDir || (forWrite && !runtime.integrationNoMigrate)) return undefined;
      return {
        options: { ...identity, executable: runtime.executable, scope, home, botobHome, integrationNoMigrate: runtime.integrationNoMigrate },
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
        if (current === undefined || current.options.executable !== selected.options.executable ||
            current.version !== selected.version || current.buildId !== selected.buildId ||
            !isDeliveryScope(scope)) return unavailable();

        const client = service(current.options);
        attempted = true;
        return client.notify(key, targets);
      };
      try {
        if (!isDeliveryScope(scope)) return unavailable();
        return reserved ? submit() : withBotobWriterLock(botobHome, submit) ?? unavailable();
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
    if (!isDeliveryScope(scope)) return undefined;
    const release = takeBotobWriterLock(botobHome);
    if (release === undefined) return undefined;
    const selected = qualifyRuntime(scope, true);
    if (selected === undefined) {
      release();
      return undefined;
    }
    return { service: qualifiedService(scope, selected, true), release };
  };
  provider.receiptLookup = scope => qualifyRuntime(scope) === undefined ? undefined : { receipt: receipt(scope) };
  provider.consumeEnrollment = (store, session, scope) => {
    if (session.host === "codex" && isProviderScope(scope)) {
      consumeBotobEnrollmentResult(store, { managedDir, projectDir: scope, hostSessionId: session.hostSessionId, botobHome });
    }
  };
  return provider;
}
