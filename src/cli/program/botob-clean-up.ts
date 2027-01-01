// What an earlier tmb left: it kept BoToB builds of its own, selected one and pinned it for the data folder. Once the
// shared program answers they go, the pin first: an older tmb that still runs reads it before each send, and without a
// selection it pins nothing again.
import { lstatSync, readdirSync, rmSync, type Stats, unlinkSync } from "node:fs";
import path from "node:path";
import { isLocked, takeLock } from "../../engine/index.ts";
import { botobStateRoot, isBotobVersion } from "../updates/index.ts";
import { isActivationRemembered, lastActivationFile, resolveBotobHome } from "./botob-home.ts";
import { botobWriterLockPath, inspectBotobRuntime, type RuntimePorts, withBotobWriterLock } from "./botob-runtime.ts";

type Place = { stateDir: string; home: string; botobHome: string };
/** `removable`: a plain file or a folder of this user, as an earlier tmb made it; anything else is the owner's to look at. */
type OldCopy = { file: string; removable: boolean };

/** An updater of an older tmb holds it while it changes the selection. */
const selectionLock = (stateDir: string): string => path.join(botobStateRoot(stateDir), "selection.lock");

const isBuild = (name: string): boolean => /-(?:arm64|x64)$/.test(name) && isBotobVersion(name.replace(/-(?:arm64|x64)$/, ""));

/** The names below the state folder, in the order they go. */
const OLD_NAMES: readonly { matches: (name: string) => boolean; isFolder: boolean }[] = [
  { matches: name => /^selection-(?:arm64|x64)\.json$/.test(name), isFolder: false },
  { matches: isBuild, isFolder: true },
  { matches: name => name.startsWith(".stage-") || name.startsWith(".probe-"), isFolder: true },
  { matches: name => name === "last-check.json", isFolder: false },
];

function statOf(file: string): Stats | undefined {
  try {
    return lstatSync(file, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

function isOwn(file: string, isFolder: boolean): boolean {
  const info = statOf(file);
  return info !== undefined && info.uid === process.geteuid?.() && (isFolder ? info.isDirectory() : info.isFile());
}

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
}

/** What is left, in the order it goes; the pin only when the data folder is known, and the last activation only once that folder is remembered for good. */
function oldCopies(stateDir: string, botobHome: string | null): OldCopy[] {
  const pin = botobHome === null ? null : `${botobHome}.tmb-active.json`;
  const root = botobStateRoot(stateDir);
  const names = namesIn(root);
  const isOwnRoot = isOwn(root, true);
  const activation = lastActivationFile(stateDir);
  const isActivationDone = botobHome !== null && statOf(activation) !== undefined && isActivationRemembered(stateDir, botobHome);
  return [
    ...(pin === null || statOf(pin) === undefined ? [] : [{ file: pin, removable: isOwn(pin, false) }]),
    ...OLD_NAMES.flatMap(({ matches, isFolder }) => names.filter(matches).map((name) => {
      const file = path.join(root, name);
      return { file, removable: isOwnRoot && isOwn(file, isFolder) };
    })),
    ...(isActivationDone ? [{ file: activation, removable: isOwnRoot && isOwn(activation, false) }] : []),
  ];
}

function remove(file: string): boolean {
  try {
    if (statOf(file)?.isDirectory()) rmSync(file, { recursive: true });
    else unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes what an earlier tmb left once the shared program can be used with this data folder. While an older updater or
 * a writer is at work it removes nothing, and the next run tries again. Returns what it found and may not or could not remove. Never throws.
 */
export function cleanUpOldBotob({ stateDir, home, botobHome }: Place, ports: RuntimePorts = {}): string[] {
  const isUsable = () => ["ready", "empty"].includes(inspectBotobRuntime({ enabled: true, home, botobHome }, ports).status);
  const stuck: string[] = [];
  const removeAll = () => {
    for (const { file, removable } of oldCopies(stateDir, botobHome)) if (!removable || !remove(file)) stuck.push(file);
  };
  try {
    if (oldCopies(stateDir, botobHome).length === 0 || !isUsable()) return [];
    const unlock = takeLock(selectionLock(stateDir));
    if (unlock === null) return [];
    try {
      withBotobWriterLock(botobHome, () => {
        if (isUsable()) removeAll();
      });
    } finally {
      unlock();
    }
  } catch {
    // The next run goes on from here, and doctor names what is left.
  }
  return stuck;
}

/** What is left of an earlier tmb's BoToB, and what keeps the next update from removing it; null when nothing is left. Runs the shared program, to ask. */
export function leftOldBotob(env: NodeJS.ProcessEnv, stateDir: string, ports: RuntimePorts = {}): { files: string[]; obstacle: string | null } | null {
  const folder = resolveBotobHome(env, stateDir);
  const botobHome = "reason" in folder ? null : folder.botobHome;
  const copies = oldCopies(stateDir, botobHome);
  if (copies.length === 0) return null;

  const obstacle = (): string | null => {
    const optOut = ["TMB_NO_UPDATE", "TMB_NO_BOTOB_INSTALL"].find(name => env[name] === "1");
    if (optOut !== undefined) return `${optOut}=1 turns BoToB's updates off.`;
    if ("reason" in folder) return folder.reason;
    const report = inspectBotobRuntime({ enabled: true, home: env.HOME ?? "", botobHome: folder.botobHome }, ports);
    if (report.status === "blocked") return report.reason;
    if (isLocked(selectionLock(stateDir))) return "Another tmb is changing its BoToB selection.";
    const writerLock = botobWriterLockPath(folder.botobHome);
    if (statOf(writerLock) !== undefined) {
      return `A writer holds ${JSON.stringify(writerLock)}. If it stays, stop every tmb process that uses BoToB, then remove that empty folder.`;
    }
    const foreign = copies.filter(({ removable }) => !removable).map(({ file }) => JSON.stringify(file));
    return foreign.length === 0 ? null : `TMB removes only plain files and folders of yours, so look at ${foreign.join(", ")} and remove it yourself.`;
  };
  return { files: copies.map(({ file }) => file), obstacle: obstacle() };
}
