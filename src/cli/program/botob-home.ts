// The BoToB data folder this process may use. BTB_HOME names it, and a process that lost the variable
// would fall back to the user's own ~/.btb, so the state folder remembers the one it was set up with.
import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { botobStateRoot } from "../updates/index.ts";
import { readOwnedJson } from "./botob-runtime.ts";

/** Why no BoToB folder may be used, and what the user can do. */
export type BotobHomeRefusal = { reason: string; fix: string };
export type BotobHome = { botobHome: string } | BotobHomeRefusal;

/** What an earlier build, which kept a BoToB of its own, wrote when it made one active for a folder. */
type LastActivation = { status: "activated" | "waiting"; botobHome: string };

export const lastActivationFile = (stateDir: string) => path.join(botobStateRoot(stateDir), "last-activation.json");
const rememberedFile = (stateDir: string) => path.join(botobStateRoot(stateDir), "botob-home.json");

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

/** A record or folder that TMB cannot examine; `at` is what the user has to repair. */
class Unexamined extends Error {
  constructor(readonly at: string) {
    super(`TMB cannot examine ${JSON.stringify(at)}`);
  }
}

/** `file` itself, or the folder above it that keeps TMB from looking at it. */
function obstacleTo(file: string): string {
  try {
    lstatSync(file);
    return file;
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : obstacleTo(parent);
  }
}

const obstacleOf = (error: unknown, stateDir: string): string => error instanceof Unexamined ? error.at : botobStateRoot(stateDir);

function recordedFolder(folder: string): string {
  try {
    return realFolder(folder);
  } catch {
    throw new Unexamined(obstacleTo(folder));
  }
}

/** What a record holds: undefined without a record, and a null `folder` when its contents name none. Throws Unexamined. */
function readRecord(file: string, read: () => { botobHome?: unknown } | null): { folder: string | null } | undefined {
  try {
    if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return undefined;
    const folder = read()?.botobHome;
    return { folder: typeof folder === "string" && path.isAbsolute(folder) ? folder : null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === undefined) return { folder: null };
    throw new Unexamined(obstacleTo(file));
  }
}

function rememberedRecord(stateDir: string) {
  const file = rememberedFile(stateDir);
  return readRecord(file, () => lstatSync(file).isFile()
    ? readOwnedJson(path.join(realpathSync(path.dirname(file)), path.basename(file)), 0o7177) : null);
}

/** The last activation that succeeded, which is what a state folder from an earlier build has to go by. */
function activatedRecord(stateDir: string) {
  const file = lastActivationFile(stateDir);
  return readRecord(file, () => {
    const last = JSON.parse(readFileSync(file, "utf8")) as LastActivation | null;
    return last?.status === "activated" ? last : null;
  });
}

function activatedHome(stateDir: string): string | undefined {
  const folder = activatedRecord(stateDir)?.folder ?? undefined;
  return folder === undefined ? undefined : recordedFolder(folder);
}

function namesAnotherFolder(folder: string, botobHome: string): boolean {
  try {
    return realFolder(folder) !== botobHome;
  } catch {
    return true;
  }
}

/** Whether the last activation has nothing left to tell: the folder it names is the one remembered for good. */
export function isActivationRemembered(stateDir: string, botobHome: string): boolean {
  try {
    const remembered = rememberedRecord(stateDir)?.folder ?? null;
    const activated = activatedRecord(stateDir)?.folder ?? null;
    return remembered !== null && !namesAnotherFolder(remembered, botobHome)
      && (activated === null || !namesAnotherFolder(activated, botobHome));
  } catch {
    return false;
  }
}

const repair = (at: string): string =>
  `Repair ${JSON.stringify(at)}, such as its owner or mode: TMB must be able to read a record, and a folder must be a real one that TMB can enter.`;

/** How this state folder may be set up with `botobHome`: the files to remove, or what to repair when TMB cannot look at them. */
function howToMove(stateDir: string, botobHome: string): string {
  try {
    const files = rememberedRecord(stateDir) === undefined ? [] : [rememberedFile(stateDir)];
    const activated = activatedRecord(stateDir)?.folder ?? null;
    if (activated !== null && namesAnotherFolder(activated, botobHome)) files.push(lastActivationFile(stateDir));
    return `To move this setup to ${JSON.stringify(botobHome)} on purpose, remove ${files.map(file => JSON.stringify(file)).join(" and ")}, then run \`tmb-dev update\` with the same BTB_HOME.`;
  } catch (error) {
    return repair(obstacleOf(error, stateDir));
  }
}

/**
 * The BoToB folder of this environment as a real path, when this state folder may use it: the one function every caller
 * asks before it calls btb, writes a grant or takes the writer lock. It writes nothing and never throws.
 */
export function resolveBotobHome(env: NodeJS.ProcessEnv, stateDir: string): BotobHome {
  let named = env.BTB_HOME ?? "~/.btb";
  let botobHome: string;
  try {
    named = env.BTB_HOME ?? path.join(env.HOME || homedir(), ".btb");
    if (!path.isAbsolute(named)) throw new Error("Expected an absolute BoToB folder");
    botobHome = realFolder(named);
  } catch {
    return {
      reason: `TMB does not use BoToB here: its folder ${JSON.stringify(named)} is not an absolute path that can be resolved.`,
      fix: "Set BTB_HOME to the absolute path of the BoToB folder, or unset it to use ~/.btb.",
    };
  }
  const refusal = `TMB does not use the BoToB folder ${JSON.stringify(botobHome)}`;
  let expected: string | undefined;
  try {
    const record = rememberedRecord(stateDir);
    if (record?.folder === null) {
      return {
        reason: `${refusal}: the record of the folder this setup uses, ${JSON.stringify(rememberedFile(stateDir))}, cannot be read. BTB_HOME may be missing or different here.`,
        fix: `Check BTB_HOME. ${howToMove(stateDir, botobHome)}`,
      };
    }
    expected = record === undefined ? activatedHome(stateDir) : recordedFolder(record.folder);
  } catch (error) {
    const at = obstacleOf(error, stateDir);
    return {
      reason: `${refusal}: it cannot tell which folder this setup uses, as it cannot examine ${JSON.stringify(at)}.`,
      fix: [...new Set([repair(at), howToMove(stateDir, botobHome)])].join(" "),
    };
  }
  if (expected !== undefined && expected !== botobHome) {
    return {
      reason: `This TMB setup uses the BoToB folder ${JSON.stringify(expected)}, but this process would use ${JSON.stringify(botobHome)}, so TMB does not use BoToB here. BTB_HOME, or TMB_STATE_DIR, is likely missing or different.`,
      fix: `To keep this setup, set BTB_HOME to ${JSON.stringify(expected)}. ${howToMove(stateDir, botobHome)}`,
    };
  }
  return { botobHome };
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
