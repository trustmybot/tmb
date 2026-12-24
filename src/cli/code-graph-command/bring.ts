// Brings a code-graph this tmb can use into its state folder and makes it the one in use: the newest
// release the program takes that passes the check. The one in use stays until another has passed. One
// process at a time does this for a state folder.
import { existsSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { codeGraphDir, codeGraphInUse, type CodeGraphInUse, codeGraphRangeOf, damagedCodeGraphFiles, putCodeGraphInUse, runningProgramOf, whyNotLoaded } from "../../engine/index.ts";
import { CHECK_INTERVAL_MS, compareVersions, isLocked, isProcessRunning, PLACE_TIMEOUT_MS, type PlacedCodeGraph, readJson, sessionEntries, takeLock, type UpdaterOptions, writeJson } from "../updates/index.ts";
import { checkInOwnProcess } from "./check.ts";
import { discard, LOCAL_PROGRAM, namesIn } from "./link.ts";
import { codeGraphUrl, download, type Files, releaseOf, taggedVersions } from "./releases.ts";

/** Which install, as `updaterOptions` answers it. */
export type Install = Pick<UpdaterOptions, "version" | "target" | "stateDir" | "program" | "handedOver"> & Partial<Pick<UpdaterOptions, "enabled">>;

export type CodeGraphPorts = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** The command that runs this tmb, which checks a new code-graph in a process of its own. */
  command?: readonly string[];
  /** The check itself, in a test: why the code-graph in a folder cannot be used, or null. */
  check?: (dir: string) => Promise<string | null>;
};

/** A version this tmb's check refused, so it is not downloaded again by the same tmb. */
type Refusal = { version: string; reason: string; tmb: string };

const LOCK_FILE = "bring.lock";
const REFUSED_FILE = "refused.json";
const FAILED_FILE = "failed.json";
const LAST_LOOK_FILE = "last-look.json";
/** How long a copy stays after another took its place, for a command still running on it, which no session's lease names. */
const OLD_COPY_STAYS_MS = 60 * 60 * 1000;
/** How long a failed try stands for the calls after it, so a machine with no network is not held up at each hook. */
const FAILURE_STANDS_MS = 60_000;
const LOCK_POLL_MS = 200;
/** How many releases one call downloads that then fail the check, before it gives up on finding an older one that works. */
const MOST_REFUSED = 3;

/** What is wrong with the code-graph in use, so another is brought; `unchecked` when only this tmb's check of it is missing. */
export type Flaw = { state: "missing" | "damaged" | "unusable"; detail: string; unchecked?: true };

export const programNameOf = (install: Install): string => (install.program ?? runningProgramOf(install.target, install.version)).name;

function rangeOf(install: Install): string | null {
  return codeGraphRangeOf(install.program ?? runningProgramOf(install.target, install.version));
}

/** Whether this program takes a newer code-graph while it has one it can use: not with updates off, nor when pinned to one version. */
function looksForNewer(install: Install): boolean {
  const program = install.program ?? runningProgramOf(install.target, install.version);
  return install.enabled !== false && (program.channel !== null || program.name === LOCAL_PROGRAM);
}

/** Whether a session start looks for a newer one: the last finished look was long enough ago, and none is under way. */
export function isLookDue(install: Install): boolean {
  const last = readJson<{ at: string }>(path.join(codeGraphDir(install.stateDir), LAST_LOOK_FILE));
  return looksForNewer(install) && !isBringing(install) && !(last !== null && Date.now() - Date.parse(last.at) < CHECK_INTERVAL_MS);
}

function takes(install: Install, version: string): boolean {
  const range = rangeOf(install);
  return range === null || Bun.semver.satisfies(version, range);
}

const refusedFile = (install: Install): string => path.join(codeGraphDir(install.stateDir), REFUSED_FILE);

/** The refusals of this very tmb; another version of it checks anew. */
function refusals(install: Install): Refusal[] {
  const kept = readJson<Refusal[]>(refusedFile(install));
  return Array.isArray(kept) ? kept.filter((refusal) => refusal.tmb === install.version) : [];
}

function refuse(install: Install, version: string, reason: string): void {
  writeJson(refusedFile(install), [...refusals(install).filter((refusal) => refusal.version !== version), { version, reason, tmb: install.version }]);
}

/** `inUse` is the version in use, null when there is none, and `flaw` what is wrong with it; `chosen` says in one line that it was chosen by name, null when it was not; `refused` has one line, with the reason, for each newer one this very tmb refused, newest first. */
export type CodeGraphStanding = { readonly inUse: string | null; readonly flaw: string | null; readonly chosen: string | null; readonly refused: readonly string[] };

/** Which code-graph is in use, and which newer ones were refused and why, whichever process refused them. Reads small files and file sizes alone. */
export function codeGraphStanding(install: Install, ports: CodeGraphPorts = {}): CodeGraphStanding {
  const copy = codeGraphInUse(install.stateDir);
  const newer = refusals(install).filter(({ version }) => copy === null || compareVersions(version, copy.version) > 0).sort((a, b) => compareVersions(b.version, a.version));
  return {
    inUse: copy?.version ?? null,
    flaw: flawOf(install, copy, ports.platform ?? process.platform)?.detail ?? null,
    chosen: copy === null ? null : chosenLine(install, copy),
    refused: newer.map(({ version, reason }) => `code-graph ${version}${copy === null ? "" : " is newer, but"} does not work with ${programNameOf(install)} ${install.version}: ${reason}`),
  };
}

function chosenLine(install: Install, { version, newestWhenChosen }: CodeGraphInUse): string | null {
  if (newestWhenChosen === undefined) return null;
  const passedOver = compareVersions(newestWhenChosen, version) > 0 ? `, so the newer ${newestWhenChosen} is passed over` : "";
  return `code-graph ${version} was chosen by name${passedOver}; \`${programNameOf(install)} code-graph install\` returns to the newest`;
}

/** `codeGraphStanding` as the lines an update prints; none for a run from source, which uses the package of its checkout. */
export function standingLines(install: Install, ports: CodeGraphPorts = {}): string[] {
  if (install.target === null) return [];
  const { inUse, flaw, chosen, refused } = codeGraphStanding(install, ports);
  const name = programNameOf(install);
  const first = inUse === null ? `${name} has no code-graph yet.` : flaw === null ? `${name} uses code-graph ${inUse}.` : `${name} cannot use its code-graph ${inUse}: ${flaw}`;
  return [first, ...(chosen === null ? [] : [chosen]), ...refused];
}

/** The last try that left this tmb with no usable code-graph. */
type Failure = { at: string; problem: string; tmb: string };

const failureFile = (install: Install): string => path.join(codeGraphDir(install.stateDir), FAILED_FILE);

function keepFailure(install: Install, problem: string): void {
  try {
    writeJson(failureFile(install), { at: new Date().toISOString(), problem, tmb: install.version } satisfies Failure);
  } catch {
    // A folder that cannot be written is the failure itself, and its caller says so.
  }
}

/** Why the last try of this very tmb failed, when that was after `since`, a minute ago unless given; null otherwise. */
export function recentFailure(install: Install, since: number = Date.now() - FAILURE_STANDS_MS): string | null {
  const failure = readJson<Failure>(failureFile(install));
  if (failure === null || failure.tmb !== install.version) return null;
  const at = Date.parse(failure.at);
  return at > since && at <= Date.now() ? failure.problem : null;
}

/** Whether a process is bringing a code-graph into this state folder now. */
export function isBringing(install: Install): boolean {
  return isLocked(path.join(codeGraphDir(install.stateDir), LOCK_FILE));
}

/** What is wrong with `copy`, the code-graph in use, for this install; null when it is usable. Reads file sizes and two small files: cheap enough for every session start. */
export function flawOf(install: Install, copy: CodeGraphInUse | null, platform: NodeJS.Platform): Flaw | null {
  if (copy === null) return { state: "missing", detail: `${codeGraphDir(install.stateDir)} holds none` };
  const bad = damagedCodeGraphFiles(copy.dir, copy.files, platform);
  if (bad.length > 0) return !existsSync(copy.dir) ? { state: "missing", detail: `${copy.dir} is not there` } : { state: "damaged", detail: `in ${copy.dir}, ${bad.join(", ")} is missing or damaged` };
  if (copy.newestWhenChosen === undefined && !takes(install, copy.version)) return { state: "unusable", detail: `it is outside ${rangeOf(install)}, the versions ${programNameOf(install)} takes` };
  const refusal = refusals(install).find(({ version }) => version === copy.version);
  if (refusal !== undefined) return { state: "unusable", detail: `it does not work with ${programNameOf(install)} ${install.version}: ${refusal.reason}` };
  if (copy.checkedBy !== install.version) return { state: "unusable", detail: `${programNameOf(install)} ${install.version} has not checked it yet`, unchecked: true };
  // The check loaded it and this process could not: a file changed since, though not in size.
  const reason = whyNotLoaded(copy.dir);
  return reason === null ? null : { state: "damaged", detail: `it did not load: ${reason}` };
}

/**
 * Runs `work` alone among the processes that bring a code-graph into this state folder, waiting for the one at
 * it. With `settled`, waits no longer once that answers other than null, and returns its answer instead.
 */
export async function whileAlone<T>(install: Install, work: () => Promise<T>, settled: () => T | null = () => null): Promise<T> {
  const lock = path.join(codeGraphDir(install.stateDir), LOCK_FILE);
  let release: (() => void) | null = null;
  for (const stop = Date.now() + PLACE_TIMEOUT_MS; release === null; ) {
    release = writing(lock, () => takeLock(lock));
    if (release !== null) break;
    const answer = settled();
    if (answer !== null) return answer;
    if (Date.now() > stop) throw new Error(`another ${programNameOf(install)} has been bringing a code-graph for ${PLACE_TIMEOUT_MS / 60_000} minutes; try again later`);
    await Bun.sleep(LOCK_POLL_MS);
  }
  try {
    return await work();
  } finally {
    release();
  }
}

/** Runs what writes `file`, saying which one could not be written. */
function writing<T>(file: string, write: () => T): T {
  try {
    return write();
  } catch (error) {
    throw new Error(`could not write ${file} (${(error as Error).message}); check the disk's free space and the folder's permissions, then try again`);
  }
}

/** Runs `bring`, and keeps why it failed for the calls right after it, until one works. */
export async function keepingFailure<T>(install: Install, bring: () => Promise<T>): Promise<T> {
  try {
    const brought = await bring();
    rmSync(failureFile(install), { force: true });
    return brought;
  } catch (error) {
    keepFailure(install, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

/**
 * The versions to try, in order: with a usable `current`, only newer ones; else all this program takes, newest
 * first. One chosen by name stands for all released by then, and is itself tried first again when it cannot be
 * used, after the newer ones when this call `looks` for those.
 */
async function candidatesOf(install: Install, url: string, current: CodeGraphInUse | null, flaw: Flaw | null, looks: boolean): Promise<string[]> {
  const taken = (await taggedVersions(url)).filter((version) => takes(install, version));
  if (current === null) return taken;
  const newer = taken.filter((version) => compareVersions(version, current.newestWhenChosen ?? current.version) > 0);
  if (flaw === null) return newer;
  return current.newestWhenChosen === undefined ? taken : [...new Set([...(looks ? newer : []), current.version, ...taken])];
}

/** The version of the newer code-graph `placeCodeGraph` would download with `newest`; null when there is none. Changes nothing. */
export async function newerCodeGraph(install: Install, ports: CodeGraphPorts): Promise<string | null> {
  if (!looksForNewer(install)) return null;
  const platform = ports.platform ?? process.platform;
  const url = codeGraphUrl(ports.env ?? process.env);
  const current = codeGraphInUse(install.stateDir);
  const refused = refusals(install).map(({ version }) => version);
  const candidates = await candidatesOf(install, url, current, flawOf(install, current, platform), true);
  return firstReleased(url, candidates.filter((version) => !refused.includes(version)), platform);
}

/** The first of `versions` whose release has its files for this machine; null when none has. */
async function firstReleased(url: string, versions: readonly string[], platform: NodeJS.Platform): Promise<string | null> {
  for (const version of versions) if ((await releaseOf(url, version, platform)) !== null) return version;
  return null;
}

type Check = NonNullable<CodeGraphPorts["check"]>;

function checkOf({ check, command }: CodeGraphPorts): Check {
  if (check !== undefined) return check;
  if (command === undefined) throw new Error("no command was given to check a code-graph with");
  return (dir) => checkInOwnProcess(command, dir);
}

/**
 * Makes sure a usable code-graph is in use, and with `newest` that it is the newest usable one, when this program looks for one. With
 * `endChoice` it looks whichever program this is, and a version chosen by name is as any other from then on. Call it
 * in `whileAlone`. Its `problem` says what failed while the one in use stays; throws when none is usable. A newer
 * one that was refused is no failure: `codeGraphStanding` names it.
 */
export async function bringCopy(install: Install, ports: CodeGraphPorts, { newest, endChoice = false }: { newest: boolean; endChoice?: boolean }): Promise<PlacedCodeGraph> {
  const platform = ports.platform ?? process.platform;
  const check = checkOf(ports);
  const readCurrent = () => {
    const copy = codeGraphInUse(install.stateDir);
    return copy !== null && endChoice ? { ...copy, newestWhenChosen: undefined } : copy;
  };
  const current = readCurrent();
  let flaw = flawOf(install, current, platform);
  if (current !== null && flaw?.unchecked) {
    const reason = await check(current.dir);
    // As it is on disk: a choice ends only once the look for the newest did not fail.
    if (reason === null) putCodeGraphInUse(install.stateDir, { ...codeGraphInUse(install.stateDir)!, checkedBy: install.version });
    else refuse(install, current.version, reason);
    flaw = flawOf(install, readCurrent(), platform);
  }
  const looks = endChoice || (newest && looksForNewer(install));
  if (flaw === null && !looks) return { done: null, problem: null };

  /** The version that stays when nothing newer is brought; null when it cannot be used. */
  const stays = flaw === null ? current!.version : null;
  const refused: string[] = [];
  let done: string | null = null;
  try {
    const url = codeGraphUrl(ports.env ?? process.env);
    const candidates = await candidatesOf(install, url, current, flaw, looks);
    const known = refusals(install);
    for (const version of candidates) {
      const before = known.find((refusal) => refusal.version === version);
      if (before !== undefined) {
        // Part of the error when none is left to use.
        if (stays === null) refused.push(`${version}: ${before.reason}`);
        continue;
      }
      // One chosen by name that is brought again stays chosen.
      const tried = await tryVersion(install, ports, version, current, flaw, version === current?.version ? current.newestWhenChosen : undefined);
      if (tried === null) continue;
      if (tried.refused === null) {
        done = tried.done;
        break;
      }
      if (refused.push(`${version}: ${tried.refused}`) >= MOST_REFUSED) break;
    }
    if (done === null && stays === null) {
      const range = rangeOf(install);
      const which = `code-graph release${range === null ? "" : ` in ${range}`}`;
      throw new Error(refused.length > 0 ? `no ${which} works with ${programNameOf(install)} ${install.version} (${refused.join("; ")})` : `${url} has no ${which} with files for this machine`);
    }
    if (done === null && endChoice) putCodeGraphInUse(install.stateDir, readCurrent()!);
    keepLook(install);
  } catch (error) {
    if (stays === null) throw error;
    return { done, problem: `could not bring a newer code-graph, so ${stays} stays in use: ${(error as Error).message}` };
  }
  return { done, problem: null };
}

/**
 * Makes `version`, asked for by name, the code-graph in use: older or newer, in this program's range or not, refused
 * before or not. The one in use already is recorded as chosen, with no download. Returns what it did in one line. Throws, saying why, when it cannot; the one in use then stays.
 * Call it in `whileAlone`.
 */
export async function bringNamed(install: Install, ports: CodeGraphPorts, version: string): Promise<string> {
  const platform = ports.platform ?? process.platform;
  const current = codeGraphInUse(install.stateDir);
  const flaw = flawOf(install, current, platform);
  const inUse = flaw === null && current!.version === version;
  const url = codeGraphUrl(ports.env ?? process.env);
  const tagged = await taggedVersions(url);
  if (!inUse && !tagged.includes(version)) throw new Error(`${url} has no code-graph release ${version}`);
  // Only what was out by now is passed over: a tag may be there before its files.
  const newest = await firstReleased(url, tagged.filter((other) => takes(install, other)), platform);
  if (inUse) {
    putCodeGraphInUse(install.stateDir, { ...current!, newestWhenChosen: newest ?? version });
    return `code-graph ${version} is in use already; recorded it as chosen by name`;
  }
  const tried = await tryVersion(install, ports, version, current, flaw, newest ?? version);
  if (tried === null) throw new Error(`the code-graph release ${version} at ${url} has no files for this machine, or not yet`);
  if (tried.refused !== null) throw new Error(`code-graph ${version} does not work with ${programNameOf(install)} ${install.version}: ${tried.refused}`);
  return tried.done;
}

type Tried = { refused: string } | { refused: null; done: string };

/** Downloads `version`, checks it, and puts it in use in the place of `current` or refuses it; null when its release has no files for this machine. */
async function tryVersion(install: Install, ports: CodeGraphPorts, version: string, current: CodeGraphInUse | null, flaw: Flaw | null, newestWhenChosen: string | undefined): Promise<Tried | null> {
  const files = await bringVersion(install, codeGraphUrl(ports.env ?? process.env), version, ports.platform ?? process.platform, flaw?.state === "damaged" && version === current?.version);
  if (files === null) return null;
  const dir = path.join(codeGraphDir(install.stateDir), version);
  const refused = await checkOf(ports)(dir);
  if (refused === null) {
    putCodeGraphInUse(install.stateDir, { version, newestWhenChosen, replacedRefused: replacedRefusedBy(install, current, version), left: leftFor(install, current, version), checkedBy: install.version, files });
    // One asked for by name may have been refused before.
    if (refusals(install).some((refusal) => refusal.version === version)) writeJson(refusedFile(install), refusals(install).filter((refusal) => refusal.version !== version));
    return { refused, done: `installed code-graph ${version} in ${dir}` };
  }
  refuse(install, version, refused);
  // It goes, unless it was there before, for a session still on it.
  removeOldCopies(install);
  return { refused };
}

/** Downloads `version` beside the others and renames it into place whole, over one that is `damaged`; null when its release has no files for this machine. */
async function bringVersion(install: Install, url: string, version: string, platform: NodeJS.Platform, damaged: boolean): Promise<Files | null> {
  const dir = path.join(codeGraphDir(install.stateDir), version);
  const partial = path.join(codeGraphDir(install.stateDir), `.${version}.${process.pid}.tmp`);
  try {
    const files = await download(url, version, partial, platform);
    // A whole one that is there already may be in use by a session, and stays.
    if (files === null || (!damaged && damagedCodeGraphFiles(dir, files, platform).length === 0)) return files;
    discard(dir);
    writing(dir, () => renameSync(partial, dir));
    return files;
  } finally {
    discard(partial);
  }
}

/** `CodeGraphInUse.replacedRefused` once `version` takes the place of `current`: the newest one refused, over later changes too, while `version` is older. */
function replacedRefusedBy(install: Install, current: CodeGraphInUse | null, version: string): string | undefined {
  if (current === null) return undefined;
  const refused = refusals(install).some((refusal) => refusal.version === current.version) ? [current.version] : [];
  if (current.replacedRefused !== undefined) refused.push(current.replacedRefused);
  return refused.filter((other) => compareVersions(other, version) > 0).sort(compareVersions).at(-1);
}

/** `CodeGraphInUse.left` once `version` takes the place of `current`. */
function leftFor(install: Install, current: CodeGraphInUse | null, version: string): Record<string, string> {
  if (current === null) return {};
  const left = { ...current.left, ...(current.version === version ? {} : { [current.version]: new Date().toISOString() }) };
  return Object.fromEntries(Object.entries(left).filter(([name]) => name !== version && existsSync(path.join(codeGraphDir(install.stateDir), name))));
}

/** Only a finished look counts: one that failed is tried again at the next session start. */
function keepLook(install: Install): void {
  try {
    writeJson(path.join(codeGraphDir(install.stateDir), LAST_LOOK_FILE), { at: new Date().toISOString() });
  } catch {
    // The next session start looks again.
  }
}

/**
 * Deletes every copy but the one in use, those a running session's lease names and those whose place
 * was taken under an hour ago; and what a download cut short left. One that cannot be deleted, as one
 * Windows holds open, stays for the next call. Call it in `whileAlone`.
 */
export function removeOldCopies(install: Install): void {
  const inUse = codeGraphInUse(install.stateDir);
  const dir = codeGraphDir(install.stateDir);
  const leased = sessionEntries(install.stateDir).filter((entry) => isProcessRunning(entry.pid)).flatMap((entry) => entry.codeGraphs);
  const kept = [inUse?.version, ...leased];
  const leftLately = (name: string) => Date.now() - Date.parse(inUse?.left[name] ?? "") < OLD_COPY_STAYS_MS;
  for (const name of namesIn(dir)) if (!kept.includes(name) && !name.startsWith(LOCK_FILE) && !name.endsWith(".json") && !leftLately(name)) discard(path.join(dir, name));
}
