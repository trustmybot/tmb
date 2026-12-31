// The BoToB data folder this process may use. BTB_HOME names it, and a process that lost the variable
// would fall back to the user's own ~/.btb, so the state folder remembers the one it was set up with.
import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { botobStateRoot, readJson } from "../updates/index.ts";
import { readOwnedJson } from "./botob-runtime.ts";

/** Why no BoToB folder may be used, and what the user can do. */
export type BotobHomeRefusal = { reason: string; fix: string };
/** `activatedBefore`: no folder is remembered yet, but this state folder made a build active for this one. */
export type BotobHome = { botobHome: string; activatedBefore: boolean } | BotobHomeRefusal;

export type LastActivation = { status: "activated" | "waiting"; version: string; botobHome: string; at: string; reason?: string };

export const lastActivationFile = (stateDir: string) => path.join(botobStateRoot(stateDir), "last-activation.json");
const rememberedFile = (stateDir: string) => path.join(botobStateRoot(stateDir), "botob-home.json");

export function lastBotobActivation(stateDir: string): LastActivation | null {
  return readJson<LastActivation>(lastActivationFile(stateDir));
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";

/** `folder` with every link resolved, as far as it is on disk. */
function realFolder(folder: string): string {
  try {
    return realpathSync(folder);
  } catch (error) {
    const parent = path.dirname(folder);
    if (!isMissing(error) || parent === folder) throw error;
    return path.join(realFolder(parent), path.basename(folder));
  }
}

function folderIn(record: { botobHome?: unknown } | null): string {
  const folder = record?.botobHome;
  if (typeof folder !== "string" || !path.isAbsolute(folder)) throw new Error("Expected an absolute BoToB folder");
  return realFolder(folder);
}

/** The folder the state folder remembers, or undefined when it remembers none. Throws when the record cannot be read. */
function rememberedHome(stateDir: string): string | undefined {
  const file = rememberedFile(stateDir);
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return undefined;
  return folderIn(readOwnedJson(path.join(realpathSync(path.dirname(file)), path.basename(file)), 0o7177));
}

/** The folder of the last activation that succeeded, which is what a state folder from an earlier build has to go by. */
function activatedHome(stateDir: string): string | undefined {
  const last = lastBotobActivation(stateDir);
  if (last?.status !== "activated") return undefined;
  try {
    return folderIn(last);
  } catch {
    return undefined;
  }
}

/** The files to remove so that this state folder may be set up with `botobHome`. */
function filesToMove(stateDir: string, botobHome: string): string {
  const activated = activatedHome(stateDir);
  const files = [rememberedFile(stateDir)].filter(file => lstatSync(file, { throwIfNoEntry: false }) !== undefined);
  if (activated !== undefined && activated !== botobHome) files.push(lastActivationFile(stateDir));
  return files.map(file => JSON.stringify(file)).join(" and ");
}

/**
 * The BoToB folder of this environment as a real path, when this state folder may use it: the one function every caller
 * asks before it calls btb, publishes a build, writes a grant or takes the writer lock. It writes nothing.
 */
export function resolveBotobHome(env: NodeJS.ProcessEnv, stateDir: string): BotobHome {
  const named = env.BTB_HOME ?? path.join(env.HOME || homedir(), ".btb");
  let botobHome: string;
  try {
    if (!path.isAbsolute(named)) throw new Error("Expected an absolute BoToB folder");
    botobHome = realFolder(named);
  } catch {
    return {
      reason: `TMB does not use BoToB here: its folder ${JSON.stringify(named)} is not an absolute path that can be resolved.`,
      fix: "Set BTB_HOME to the absolute path of the BoToB folder, or unset it to use ~/.btb.",
    };
  }
  const move = () => `To move this setup to ${JSON.stringify(botobHome)} on purpose, remove ${filesToMove(stateDir, botobHome)}, then run \`tmb-dev update\` with the same BTB_HOME.`;
  let remembered: string | undefined;
  try {
    remembered = rememberedHome(stateDir);
  } catch {
    return {
      reason: `TMB does not use the BoToB folder ${JSON.stringify(botobHome)}: the record of the folder this setup uses, ${JSON.stringify(rememberedFile(stateDir))}, cannot be read. BTB_HOME may be missing or different here.`,
      fix: `Check BTB_HOME. ${move()}`,
    };
  }
  const expected = remembered ?? activatedHome(stateDir);
  if (expected !== undefined && expected !== botobHome) {
    return {
      reason: `This TMB setup uses the BoToB folder ${JSON.stringify(expected)}, but this process would use ${JSON.stringify(botobHome)}, so TMB does not use BoToB here. BTB_HOME, or TMB_STATE_DIR, is likely missing or different.`,
      fix: `To keep this setup, set BTB_HOME to ${JSON.stringify(expected)}. ${move()}`,
    };
  }
  return { botobHome, activatedBefore: remembered === undefined && expected !== undefined };
}

/** Remembers `botobHome` for this state folder unless a folder is remembered already, then answers as resolveBotobHome does for it. Throws when it cannot be written. */
export function rememberBotobHome(stateDir: string, botobHome: string): BotobHome {
  const file = rememberedFile(stateDir);
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) {
    const temporary = `${file}.${randomUUID()}`;
    try {
      writeFileSync(temporary, JSON.stringify({ botobHome }) + "\n", { flag: "wx", mode: 0o600 });
      // A link, unlike a rename, never replaces what another process remembered first.
      linkSync(temporary, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return resolveBotobHome({ BTB_HOME: botobHome }, stateDir);
}
