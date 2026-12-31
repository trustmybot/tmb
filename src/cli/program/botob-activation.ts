import path from "node:path";
import { botobOn, readProjectSettings, takeLock } from "../../engine/index.ts";
import { botobStateRoot, writeJson } from "../updates/index.ts";
import { type BotobHomeRefusal, type LastActivation, lastActivationFile, rememberBotobHome, resolveBotobHome } from "./botob-home.ts";
import {
  type BotobPin, inspectBotobRuntime, matchesBotobPin, publishBotobPin, readBotobPin,
  sameBotobPin, selectedBotobPin, stagedBotobPin, withBotobWriterLock,
} from "./botob-runtime.ts";

type ActivationInput = { env: NodeJS.ProcessEnv; scope: string; stateDir: string; home: string };
type RuntimePorts = Parameters<typeof inspectBotobRuntime>[1];

export type BotobActivation =
  | { status: "skipped" | "unchanged" }
  | { status: "activated"; version: string; botobHome: string }
  | ({ status: "refused" } & BotobHomeRefusal)
  | { status: "waiting"; version?: string; reason: string };

/** The BoToB home of this environment when the selected build is already active there; else null. Reads the selection and the pin only, and runs no client. */
export function homeOfActiveSelection(env: NodeJS.ProcessEnv, stateDir: string, ports: RuntimePorts = {}): string | null {
  try {
    const folder = resolveBotobHome(env, stateDir);
    if ("reason" in folder) return null;
    const { botobHome } = folder;
    const selected = selectedBotobPin({ stateDir, botobHome }, ports);
    return selected !== null && sameBotobPin(selected, readBotobPin(botobHome)) ? botobHome : null;
  } catch {
    return null;
  }
}

function keepActivation(stateDir: string, activation: LastActivation): void {
  try {
    writeJson(lastActivationFile(stateDir), activation);
  } catch {
    // Doctor's diagnostic only: the active pin decides what runs.
  }
}

class ActivationWait extends Error {}

const projectEnabled = (scope: string): boolean => botobOn(readProjectSettings(scope));

function verifySwitch(input: Parameters<typeof inspectBotobRuntime>[0], pin: BotobPin, ports: RuntimePorts): void {
  const report = inspectBotobRuntime(input, ports);
  if (report.status === "blocked") throw new ActivationWait(report.reason);
  if (report.status === "disabled" || !matchesBotobPin(report, pin)) {
    throw new ActivationWait("The selected build changed or lacks protection against automatic store migration.");
  }
  if (report.server.state !== "absent") throw new ActivationWait("A BoToB server is running for this home.");
}

/** `outcome`, once this state folder remembers `botobHome`; a refusal when it remembers another. */
function remembering(stateDir: string, botobHome: string, outcome: BotobActivation): BotobActivation {
  const folder = rememberBotobHome(stateDir, botobHome);
  return "reason" in folder ? { status: "refused", ...folder } : outcome;
}

function switchBuild(input: ActivationInput & { botobHome: string }, pin: BotobPin, ports: RuntimePorts): BotobActivation {
  const { scope, stateDir, home, botobHome } = input;
  const inputs = { enabled: true, stateDir, home, botobHome };
  const previous = readBotobPin(botobHome);
  verifySwitch(inputs, pin, ports);

  // The lock updateBotob holds while it changes the selection.
  const releaseSelection = takeLock(path.join(botobStateRoot(stateDir), "selection.lock"));
  if (releaseSelection === null) throw new ActivationWait("Another process is updating managed BoToB.");
  try {
    const switched = withBotobWriterLock(botobHome, (): BotobActivation => {
      const current = readBotobPin(botobHome);
      if (sameBotobPin(current, pin)) return remembering(stateDir, botobHome, { status: "unchanged" });
      const stillCurrent = () => sameBotobPin(readBotobPin(botobHome), previous) && sameBotobPin(stagedBotobPin(inputs, ports), pin);
      if (!stillCurrent()) throw new ActivationWait("The selected or active build changed during verification.");
      verifySwitch(inputs, pin, ports);
      if (!stillCurrent()) throw new ActivationWait("The selected or active build changed during verification.");
      if (!projectEnabled(scope)) return { status: "skipped" };
      const kept = remembering(stateDir, botobHome, { status: "activated", version: pin.version, botobHome });
      if (kept.status === "activated") publishBotobPin(pin);
      return kept;
    });
    if (switched === undefined) throw new ActivationWait("A writer holds the shared-home lock. If a writer was interrupted, stop every writer for this home, verify that none still uses the lock, then remove the empty .tmb-writer.lock directory next to the home.");
    return switched;
  } finally {
    releaseSelection();
  }
}

/** Makes the selected build the active one for a trusted project's BoToB home. Never throws: a switch that cannot be verified keeps the earlier pin, and the next eligible call tries again. A folder other than the one this state folder remembers is refused before any client runs. */
export function activateSelectedBotob(input: ActivationInput, ports: RuntimePorts = {}): BotobActivation {
  const { env, scope, stateDir } = input;
  if (env.TMB_NO_UPDATE === "1" || env.TMB_NO_BOTOB_INSTALL === "1") return { status: "skipped" };
  let version: string | undefined;
  let botobHome: string | undefined;
  let outcome: BotobActivation;
  try {
    if (!projectEnabled(scope)) return { status: "skipped" };
    const folder = resolveBotobHome(env, stateDir);
    if ("reason" in folder) return { status: "refused", ...folder };
    botobHome = folder.botobHome;
    // A try that only waits replaces the last activation, the one proof an earlier build left.
    if (folder.activatedBefore) rememberBotobHome(stateDir, botobHome);
    const selected = selectedBotobPin({ stateDir, botobHome }, ports);
    if (selected === null) return { status: "skipped" };
    version = selected.version;
    if (sameBotobPin(selected, readBotobPin(botobHome))) return remembering(stateDir, botobHome, { status: "unchanged" });
    outcome = switchBuild({ ...input, botobHome }, selected, ports);
  } catch (error) {
    const reason = error instanceof ActivationWait ? error.message : "The project settings, selected build or private BoToB state could not be verified.";
    outcome = { status: "waiting", ...(version === undefined ? {} : { version }), reason };
  }
  if (version !== undefined && botobHome !== undefined && (outcome.status === "activated" || outcome.status === "waiting")) {
    keepActivation(stateDir, { ...outcome, version, botobHome, at: new Date().toISOString() });
  }
  return outcome;
}
