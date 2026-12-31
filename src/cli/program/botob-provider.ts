import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { type BotobService, type BotobServiceProvider, UNATTENDED_VARIABLE } from "../../engine/index.ts";
import { consumeBotobEnrollmentResult, hasBotobRoleMarkers } from "./botob-lifecycle.ts";
import { botobServiceIdentity, inspectBotobRuntime } from "./botob-runtime.ts";
import { botobCredentialAvailable, botobReceiptLookup, type BotobServiceOptions } from "./botob-service.ts";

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
  inspect?: typeof inspectBotobRuntime;
  service?: (options: BotobServiceOptions) => BotobService;
  receiptLookup?: typeof botobReceiptLookup;
};

export function acceptsCodexBotobCall(meta: unknown, hostSessionId: string, environmentSessionId?: string): boolean {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  const call = meta as Record<string, unknown>;
  const turn = call["x-codex-turn-metadata"];
  return hostSessionId !== "" && call.sessionId === hostSessionId
    && (environmentSessionId === undefined || environmentSessionId === hostSessionId)
    && (call.threadId === undefined || call.threadId === hostSessionId)
    && turn !== null && typeof turn === "object" && "thread_source" in turn && turn.thread_source === "user";
}

/** The engine calls this after checking project settings, sender and recipients. */
export function managedBotobProvider(
  { projectDir, stateDir, installedDev, env }: ProviderOptions,
  { inspect = inspectBotobRuntime, service, receiptLookup = botobReceiptLookup }: ProviderPorts = {},
): BotobServiceProvider | undefined {
  const home = env.HOME;
  if (!installedDev || !home || env[UNATTENDED_VARIABLE] === "1"
      || hasBotobRoleMarkers(env)) return undefined;
  const botobHome = env.BTB_HOME ?? path.join(home, ".btb");
  const managedDir = path.join(stateDir, "botob-releases");

  const qualifyRuntime = (scope: string, forWrite = false): QualifiedRuntime | undefined => {
    try {
      if (realpathSync(projectDir) !== scope) return undefined;
      const identity = botobServiceIdentity(managedDir, scope, botobHome);
      if (identity === null) return undefined;
      const services = path.dirname(identity.credentialFile);
      const info = lstatSync(services);
      if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0
          || realpathSync(services) !== services || !botobCredentialAvailable(identity.credentialFile)) return undefined;
      const runtime = inspect({ enabled: true, stateDir, home, botobHome });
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

  const provider: BotobServiceProvider = (scope) => {
    if (service === undefined) return undefined;
    const selected = qualifyRuntime(scope, true);
    if (selected === undefined) return undefined;
    return {
      notify: (key, targets) => {
        const current = qualifyRuntime(scope, true);
        if (current === undefined || current.options.executable !== selected.options.executable
            || current.version !== selected.version || current.buildId !== selected.buildId) {
          return targets.map(({ name }) => ({ recipient: name, status: "not_sent" }));
        }
        return service(current.options).notify(key, targets);
      },
      receipt: (key, names) => {
        const current = qualifyRuntime(scope);
        return current === undefined
          ? names.map(recipient => ({ recipient, status: "unknown" }))
          : service(current.options).receipt(key, names);
      },
    };
  };
  provider.receiptLookup = (scope) => {
    if (qualifyRuntime(scope) === undefined) return undefined;
    return {
      receipt: (key, names) => {
        const options = qualifyRuntime(scope)?.options;
        return options === undefined
          ? names.map(recipient => ({ recipient, status: "unknown" }))
          : receiptLookup(options).receipt(key, names);
      },
    };
  };
  provider.consumeEnrollment = (store, session, scope) => {
    if (session.host === "codex") {
      consumeBotobEnrollmentResult(store, { managedDir, projectDir: scope, hostSessionId: session.hostSessionId });
    }
  };
  return provider;
}
