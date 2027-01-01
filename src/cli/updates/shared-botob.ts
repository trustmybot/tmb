// The one BoToB program of this device, `~/.local/bin/btb`, which every project shares. BoToB owns
// that place: tmb gets the first release and has it install itself, and then only asks it to update.
import { spawn } from "node:child_process";
import { lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { isObject, takeLock } from "../../engine/index.ts";
import {
  botobTarget, type BotobTargetOptions, compareReleaseVersions, findBotobRelease, type FoundBotobRelease, ReleaseProblem, type RunCommand,
  runCommand, withVerifiedBotob,
} from "./botob-release.ts";
import { BOTOB_MAX_JSON_BYTES, type BotobMacArchitecture, isBotobVersion } from "./botob-validation.ts";
import { readJson, writeJson } from "./update-state.ts";

export const BOTOB_RELEASES_DIR = "botob-releases";

/** Where tmb keeps what it knows of BoToB. */
export const botobStateRoot = (stateDir: string): string => path.join(stateDir, BOTOB_RELEASES_DIR);

const SELF_UPDATE = "self_update";
const LOCK_FILE = "shared-btb.lock";
const OUTCOME_FILE = "shared-btb.json";
/** Which problem a session start told the owner of. */
const TOLD_FILE = "shared-btb-told.json";
/** One fixed name, so that the next run removes what a killed one left. */
const DOWNLOAD_FOLDER = ".shared-btb-download";

/** tmb's own limits. `change` is for a whole install or update, in which BoToB may wait a shorter time for running sends before it upgrades its data. */
const LIMITS = { change: 10 * 60_000, check: 60_000, question: 5_000 };
/** The longest a whole install or update takes: beside the change itself, the questions, the download and the checks. */
export const SHARED_BOTOB_LIMIT_MS = LIMITS.change + 3 * 60_000;

/** How long an unattended look leaves BoToB alone after a problem that only the owner can settle. */
const PAUSE_MS = 60 * 60_000;

/** What `gh` reads for its sign-in and its network. */
const GH_VARIABLES = [
  "GH_TOKEN", "GITHUB_TOKEN", "GH_CONFIG_DIR", "XDG_CONFIG_HOME",
  "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR",
];

/** The one place of the shared program, for everything in tmb that runs BoToB. */
export const sharedBotobProgram = (home: string): string => path.join(home, ".local", "bin", "btb");

type Problem = { passes: boolean; reason: string };

/** The codes of `btb update --json`. */
const BOTOB_PROBLEMS = {
  update_running: { passes: true, reason: "Another install or update of BoToB is running, so try again when it is done." },
  gh_missing: { passes: true, reason: "BoToB comes through GitHub CLI, which was not found, so install `gh` from https://cli.github.com and run `gh auth login`." },
  gh_signed_out: { passes: true, reason: "GitHub CLI is not signed in to github.com, so run `gh auth login`." },
  release_unavailable: { passes: true, reason: "No BoToB release for this Mac could be reached, so check the network and that your GitHub account may read trustmybot/botob-core." },
  place_unusable: { passes: false, reason: "`~/.local/bin/btb` must be a regular file of yours that you can run, in a folder of yours, and nobody else may write either, so move what is there away or correct the permissions, then try again." },
  source_build: { passes: false, reason: "The BoToB at `~/.local/bin/btb` was built from source and cannot update itself, so move it away to let tmb install the newest release." },
  checksum_mismatch: { passes: false, reason: "The BoToB download does not match its published checksum and was not installed, so try again, and report it to BoToB if it happens again." },
  program_unusable: { passes: false, reason: "The newest BoToB release does not run correctly on this Mac, so wait for a newer release and then try again." },
  data_upgrade_failed: { passes: false, reason: "BoToB could not upgrade its data and kept the version from before, so try again, and wait for a newer release if it fails again." },
  unavailable: { passes: false, reason: "BoToB could not finish its install or update, so check `~/.local/bin/btb runtime --json` and then try again." },
  not_shared_program: { passes: false, reason: "BoToB does not take `~/.local/bin/btb` for its shared program, so check that HOME names your home folder and then try again." },
  invalid_arguments: { passes: false, reason: "BoToB did not accept tmb's request to update, so update tmb and then try again." },
} satisfies Record<string, Problem>;

const OWN_PROBLEMS = {
  timeout: { passes: true, reason: "BoToB did not finish in time and was stopped, so try again later." },
  unknown_code: { passes: false, reason: "BoToB reported a problem that this tmb does not know, so update tmb and then try again." },
  answer_unreadable: { passes: false, reason: "The BoToB at `~/.local/bin/btb` gave no answer that tmb can read, so try again, and if it still gives none, move `~/.local/bin/btb` away to let tmb install the newest release." },
  state_unwritable: { passes: false, reason: "tmb could not write its BoToB state folder, so check the folder's permissions and then try again." },
} satisfies Record<string, Problem>;

const PROBLEMS = { ...BOTOB_PROBLEMS, ...OWN_PROBLEMS };

export type SharedBotobProblemCode = keyof typeof PROBLEMS;

/** `passes`: whether the problem can pass by itself, so that the next look tries again; any other is for the owner. */
type SharedBotobProblem = { status: "problem"; code: SharedBotobProblemCode; passes: boolean; reason: string; version?: string };

export type SharedBotobOutcome =
  | { status: "installed"; version: string; from?: string }
  | { status: "updated"; version: string; from: string }
  | { status: "current"; version: string }
  /** `from` is missing when no program is there, and equals `version` when only BoToB's data is still to be upgraded. */
  | { status: "available"; version: string; from?: string }
  | SharedBotobProblem;

export type LastSharedBotobOutcome = SharedBotobOutcome & { at: string };

export type SharedBotobOptions = BotobTargetOptions & {
  /** tmb's BoToB state folder. */
  stateRoot: string;
  checkOnly?: boolean;
  /** BoToB's data folder. */
  botobHome: string;
};

type ClientOptions = { cwd: string; env: Record<string, string>; timeout: number };
type ClientEnd = { stdout: string; exitCode: number | null; timedOut: boolean };
type RunClient = (program: string, args: readonly string[], options: ClientOptions) => Promise<ClientEnd>;

export type SharedBotobPorts = {
  release?: RunCommand;
  client?: RunClient;
  limits?: Partial<typeof LIMITS>;
  user?: number;
};

type Context = {
  program: string;
  home: string;
  botobHome: string;
  stateRoot: string;
  env: NodeJS.ProcessEnv;
  arch: BotobMacArchitecture;
  checkOnly: boolean;
  user: number | undefined;
  release: RunCommand;
  client: RunClient;
  limits: typeof LIMITS;
};

const problem = (code: SharedBotobProblemCode, version?: string): SharedBotobProblem =>
  ({ status: "problem", code, ...PROBLEMS[code], ...(version === undefined ? {} : { version }) });

/** Runs `btb` in a session of its own, so without a terminal, and ends its process group at the limit. */
const runClient: RunClient = (program, args, { cwd, env, timeout }) => new Promise((resolve, reject) => {
  const child = spawn(program, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "ignore"] });
  const chunks: Buffer[] = [];
  let size = 0;
  const end = (timedOut: boolean) => {
    clearTimeout(timer);
    resolve({ stdout: size > BOTOB_MAX_JSON_BYTES ? "" : Buffer.concat(chunks).toString("utf8"), exitCode: child.exitCode, timedOut });
  };
  const timer = setTimeout(() => {
    try {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
    child.stdout.destroy();
    end(true);
  }, timeout);
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size <= BOTOB_MAX_JSON_BYTES) chunks.push(chunk);
  });
  child.on("error", error => {
    clearTimeout(timer);
    reject(error);
  });
  child.on("close", () => end(false));
});

async function runBotob(context: Context, program: string, args: readonly string[], timeout: number, extraEnv: NodeJS.ProcessEnv = {}): Promise<ClientEnd> {
  const { home, botobHome, env, client } = context;
  const given = { HOME: home, BTB_HOME: botobHome, PATH: env.PATH, ...extraEnv };
  const known = Object.entries(given).filter((entry): entry is [string, string] => entry[1] !== undefined);
  try {
    return await client(program, args, { cwd: home, env: Object.fromEntries(known), timeout });
  } catch {
    return { stdout: "", exitCode: null, timedOut: false };
  }
}

/** The answer in version 1 of BoToB's JSON, or null for anything else. */
function answerOf({ stdout }: ClientEnd): Record<string, unknown> | null {
  try {
    const answer: unknown = JSON.parse(stdout);
    return isObject(answer) && answer.version === 1 ? answer : null;
  } catch {
    return null;
  }
}

async function ask(context: Context, operation: "capabilities" | "runtime"): Promise<{ answer: Record<string, unknown> } | SharedBotobProblem> {
  const end = await runBotob(context, context.program, [operation, "--json"], context.limits.question);
  if (end.timedOut) return problem("timeout");
  const answer = end.exitCode === 0 ? answerOf(end) : null;
  return answer?.result === operation ? { answer } : problem("answer_unreadable");
}

type Place = "absent" | "usable" | "unusable";

/** The folder that holds the shared program: a real one of `user`'s that nobody else can write. The folders above it may be links. */
export function botobFolderState(program: string, user = process.geteuid?.()): Place {
  try {
    const folder = lstatSync(realpathSync(path.dirname(program)));
    return folder.isDirectory() && folder.uid === user && (folder.mode & 0o022) === 0 ? "usable" : "unusable";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unusable";
  }
}

/** What stands at the shared place. It is never changed from here, whatever it is; BoToB makes a missing folder. */
function placeState({ program, user }: Context): Place {
  const folder = botobFolderState(program, user);
  if (folder !== "usable") return folder;
  try {
    const file = lstatSync(program);
    return file.isFile() && file.uid === user && (file.mode & 0o100) !== 0 && (file.mode & 0o022) === 0 ? "usable" : "unusable";
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unusable";
  }
}

async function installedVersion(context: Context): Promise<{ version: string; isRelease: boolean } | SharedBotobProblem> {
  const runtime = await ask(context, "runtime");
  if ("status" in runtime) return runtime;
  const client = isObject(runtime.answer.client) ? runtime.answer.client : {};
  return isBotobVersion(client.version)
    ? { version: client.version, isRelease: typeof client.build_id === "string" }
    : problem("answer_unreadable");
}

async function askToUpdate(context: Context): Promise<SharedBotobOutcome> {
  const { program, checkOnly, limits, env } = context;
  const ghEnv = Object.fromEntries(GH_VARIABLES.map(name => [name, env[name]]));
  const end = await runBotob(context, program, checkOnly ? ["update", "--check", "--json"] : ["update", "--json"],
    checkOnly ? limits.check : limits.change, { ...ghEnv, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" });
  if (end.timedOut) return problem("timeout");
  const answer = answerOf(end);
  if (answer?.result === "error" && end.exitCode !== 0 && typeof answer.error === "string") {
    return problem(Object.hasOwn(BOTOB_PROBLEMS, answer.error) ? answer.error as keyof typeof BOTOB_PROBLEMS : "unknown_code");
  }
  if (answer?.result !== "update" || end.exitCode !== 0 || !isBotobVersion(answer.from) || !isBotobVersion(answer.to)) {
    return problem("answer_unreadable");
  }
  const { state, from, to: version } = answer;
  if (state === "current") return { status: "current", version };
  if (checkOnly && (state === "available" || state === "unfinished")) return { status: "available", version, from };
  if (!checkOnly && state === "updated") return { status: "updated", version, from };
  return problem("answer_unreadable");
}

/** `btb install` has no JSON answer: its exit status and the program that answers afterwards decide. */
async function install(context: Context, found: FoundBotobRelease, from?: string): Promise<SharedBotobOutcome> {
  const { version } = found.release;
  const folder = path.join(context.stateRoot, DOWNLOAD_FOLDER);
  try {
    await rm(folder, { recursive: true, force: true });
    const end = await withVerifiedBotob(found, folder, executable => runBotob(context, executable, ["install"], context.limits.change), context.release);
    if (end.timedOut) return problem("timeout", version);
    if (placeState(context) === "unusable") return problem("place_unusable", version);
    if (end.exitCode !== 0) return problem("unavailable", version);
  } catch (error) {
    return problem(error instanceof ReleaseProblem ? error.code : "state_unwritable", version);
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => {});
  }
  const installed = await installedVersion(context);
  if ("status" in installed) return { ...installed, version };
  if (compareReleaseVersions(installed.version, version) < 0) return problem("program_unusable", version);
  return { status: "installed", version: installed.version, ...(from === undefined ? {} : { from }) };
}

async function bringUpToDate(context: Context): Promise<SharedBotobOutcome> {
  const place = placeState(context);
  if (place === "unusable") return problem("place_unusable");

  let from: string | undefined;
  let release: string | undefined;
  if (place === "usable") {
    const asked = await ask(context, "capabilities");
    if ("status" in asked) return asked;
    const { capabilities } = asked.answer;
    if (!Array.isArray(capabilities)) return problem("answer_unreadable");
    if (capabilities.includes(SELF_UPDATE)) return askToUpdate(context);
    const installed = await installedVersion(context);
    if (!("status" in installed)) {
      from = installed.version;
      if (installed.isRelease) release = installed.version;
    }
  }

  const found = await findBotobRelease(context, context.release);
  if (found.status === "problem") return problem(found.code);
  const { version } = found.release;
  // `btb install` would refuse to go back to an older release after a download at every look.
  if (release !== undefined && compareReleaseVersions(release, version) >= 0) return { status: "current", version: release };
  if (context.checkOnly) return { status: "available", version, ...(from === undefined ? {} : { from }) };
  return install(context, found, from);
}

/**
 * Installs the shared BoToB when it is missing and has it update itself otherwise. With `checkOnly`
 * it only tells what there is to do, and writes nothing.
 */
export async function updateSharedBotob(options: SharedBotobOptions, ports: SharedBotobPorts = {}): Promise<SharedBotobOutcome | { status: "skipped"; reason: string }> {
  const target = botobTarget(options);
  if ("skipped" in target) return { status: "skipped", reason: target.skipped };
  const { stateRoot, botobHome, env = process.env, checkOnly = false } = options;
  const home = env.HOME ?? "";
  if (!path.isAbsolute(home)) return problem("place_unusable");
  const context: Context = {
    program: sharedBotobProgram(home), home, botobHome, stateRoot, env, arch: target.arch, checkOnly,
    user: ports.user ?? process.geteuid?.(),
    release: ports.release ?? runCommand, client: ports.client ?? runClient, limits: { ...LIMITS, ...ports.limits },
  };
  if (checkOnly) return bringUpToDate(context);

  let unlock: (() => void) | null;
  try {
    mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
    unlock = takeLock(path.join(stateRoot, LOCK_FILE));
  } catch {
    return problem("state_unwritable");
  }
  if (!unlock) return problem("update_running");
  try {
    const outcome = await bringUpToDate(context);
    try {
      writeJson(path.join(stateRoot, OUTCOME_FILE), { ...outcome, at: new Date().toISOString() } satisfies LastSharedBotobOutcome);
      // The same problem after a success is a new one.
      if (outcome.status !== "problem") rmSync(path.join(stateRoot, TOLD_FILE), { force: true });
    } catch {
      // The outcome stands, and the caller has it: only doctor misses it.
    }
    return outcome;
  } finally {
    unlock();
  }
}

/** The last outcome that was not a check, for doctor. */
export function lastSharedBotobOutcome(stateRoot: string): LastSharedBotobOutcome | null {
  return readJson<LastSharedBotobOutcome>(path.join(stateRoot, OUTCOME_FILE));
}

/** Whether an unattended look leaves BoToB alone now: each try downloads the release again and may stop all sends meanwhile. */
export function isSharedBotobPaused(stateRoot: string): boolean {
  const last = lastSharedBotobOutcome(stateRoot);
  if (last?.status !== "problem" || last.passes) return false;
  const age = Date.now() - Date.parse(last.at);
  return age >= 0 && age < PAUSE_MS;
}

/** A problem is the same one while its code and the release it came up with stay, whenever it was met. */
type ToldProblem = Pick<SharedBotobProblem, "code" | "version">;

export function wasProblemTold(stateRoot: string, { code, version }: ToldProblem): boolean {
  const told = readJson<ToldProblem>(path.join(stateRoot, TOLD_FILE));
  return told !== null && told.code === code && told.version === version;
}

/** Remembers that the owner was told of this problem, so that a later session start does not say it again. */
export function rememberToldProblem(stateRoot: string, { code, version }: ToldProblem): void {
  writeJson(path.join(stateRoot, TOLD_FILE), { code, version } satisfies ToldProblem);
}
