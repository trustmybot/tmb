// A session's front replaces its own process with the installed build, on the same connection
// (docs/flows/1_INSTALL.md, "Hot update"): the process keeps its id and its open streams, and the
// program in it changes. What the new front needs to go on is the hand-over, passed in a file only
// this user can read, which the new front deletes as it reads it. The front asks the installed
// build first whether it takes a front over; a build that does not clearly say yes is left alone.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { HANDED_OVER_VARIABLE, INSTALLED_FILE_VARIABLE, stampOf } from "./updater-options.ts";

/** The shape of `HandOver`. A change to it takes the next number, so no front reads one it does not know. */
const HAND_OVER_FORMAT = 1;
/** The flag, with a format number, that asks a build whether it takes a front over. */
export const TAKES_OVER_FLAG = "takes-over";
/** The flag, with the hand-over's file, that starts a front in place of another. */
export const TAKE_OVER_FLAG = "take-over";
/** How long the installed build has to say whether it takes a front over. */
const ASK_TIMEOUT_MS = 10_000;

/** All a front needs to go on with another front's session. */
export type HandOver = {
  /** The version the session's engine runs. */
  engineVersion: string;
  /** The host's `initialize` request; null for a host that sent none. */
  initialize: Request | null;
  /** The request that opens a new engine as the host's calls need it. */
  opening: Request;
  /** The open `subscriptions/listen` requests, as the host sent them, and whether it has their acknowledgement. */
  subscriptions: { line: string; acknowledged: boolean }[];
  /** How many of the engines' own requests the host was sent, so no id is used twice. */
  engineRequestCount: number;
  /** The bytes read from the host and not yet handled, in base64: they may end inside a character. */
  unread: string;
};

type Request = { method?: string; params?: Record<string, unknown> };

/** What the installed build says of taking a front over: its version, or why it cannot. */
export type Successor = {
  version: string;
  /** Whether the installed file is still the one that answered. */
  current: () => boolean;
};

/** How a front replaces its own process. */
export type FrontReplacement = {
  /** The installed build when it can take the front over, else why the front stays. Asks each installed file once. */
  successor: () => Promise<Successor | string>;
  /** Replaces this process; it returns only by throwing, with this process as it was. */
  replace: (handOver: HandOver) => never;
  /** Called with why the front stays although its engine moved; with null once it may move again. */
  onStays: (reason: string | null) => void;
};

/** The answer to a running program that asks, with the `format` of what it hands over, whether this build takes it over; `own` is the format this build reads. */
export function takesOverAnswer(format: string, version: string, own: number = HAND_OVER_FORMAT): string {
  return format === String(own) ? `yes ${version}` : "no";
}

/** Runs the tmb at `file` with `args`; resolves to what it printed, or null when it fails, takes too long or `signal` ends the wait. */
export function ask(file: string, args: readonly string[], signal?: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    // Asked as a handed-over call, as for its version, so the installed tmb answers for itself.
    const child = spawn(file, args, {
      env: { ...withoutHandOverVariables(process.env), [HANDED_OVER_VARIABLE]: "1", [INSTALLED_FILE_VARIABLE]: file },
      stdio: ["ignore", "pipe", "ignore"],
      timeout: ASK_TIMEOUT_MS,
      killSignal: "SIGKILL",
      signal,
    });
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString()));
    child.once("error", () => resolve(null));
    child.once("close", (code) => resolve(code === 0 ? said : null));
  });
}

/** Asks the tmb at `file` whether its `command` takes over a running one that hands over in `format`; resolves to its version, or null without a clear yes. */
export async function askTakesOver(file: string, command: "mcp" | "dashboard", format: number, signal?: AbortSignal): Promise<string | null> {
  const said = await ask(file, [command, `--${TAKES_OVER_FLAG}`, String(format)], signal);
  return /^yes (\S+)\s*$/.exec(said ?? "")?.[1] ?? null;
}

/** Replaces the running program, as Node's `process.execve`; a platform or runtime may have none. */
export type Execve = (file: string, args: string[], env: Record<string, string>) => void;

/** Why a program stays where there is no `process.execve`. */
export const CANNOT_REPLACE = "this system cannot replace a running process";

export function ownExecve(): Execve | null {
  return typeof process.execve === "function" ? (process.execve.bind(process) as Execve) : null;
}

/** Replaces this process by the tmb at `file`, started with `args`; it returns only by throwing. */
export function replaceProcess(execve: Execve, file: string, args: readonly string[], env: NodeJS.ProcessEnv): never {
  // The new program runs the installed file itself, so it is not one serving a handed-over call.
  const own = Object.fromEntries(Object.entries(withoutHandOverVariables(env)).filter((entry): entry is [string, string] => entry[1] !== undefined));
  execve(file, [file, ...args], own);
  throw new Error("the process was not replaced");
}

/**
 * The replacement of this front by the tmb installed at `file`, started with `args`. `handOverFile` is
 * where the hand-over goes, named for this process, which the new front keeps.
 */
export function replacementBy(options: {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  handOverFile: string;
  onStays: (reason: string | null) => void;
  /** The process's own unless given; null when it has none. */
  execve?: Execve | null;
}): FrontReplacement {
  const { file, handOverFile } = options;
  const execve = options.execve === undefined ? ownExecve() : options.execve;
  let asked: { stamp: string | null; version: string | null } | null = null;
  return {
    onStays: options.onStays,
    successor: async () => {
      if (execve === null) return CANNOT_REPLACE;
      const stamp = stampOf(file);
      if (asked === null || asked.stamp !== stamp) asked = { stamp, version: stamp === null ? null : await askTakesOver(file, "mcp", HAND_OVER_FORMAT) };
      if (asked.version === null) return "the installed build did not say that it can take a running front over";
      return { version: asked.version, current: () => stampOf(file) === stamp };
    },
    replace: (handOver) => {
      writeHandOver(handOverFile, handOver);
      try {
        return replaceProcess(execve!, file, [...options.args, `--${TAKE_OVER_FLAG}`, handOverFile], options.env);
      } catch (error) {
        rmSync(handOverFile, { force: true });
        throw error;
      }
    },
  };
}

export function writeHandOver(file: string, handOver: HandOver): void {
  mkdirSync(path.dirname(file), { recursive: true });
  // One left by an ended process of the same id: writing over it would keep its permissions.
  rmSync(file, { force: true });
  writeFileSync(file, JSON.stringify({ format: HAND_OVER_FORMAT, ...handOver }), { mode: 0o600, flag: "wx" });
}

/** Reads the hand-over at `file` and deletes the file, whatever it holds. Throws when it is not a whole one. */
export function readHandOver(file: string): HandOver {
  try {
    const text = readFileSync(file, "utf8");
    rmSync(file, { force: true });
    const read = JSON.parse(text) as HandOver & { format: unknown };
    if (read.format !== HAND_OVER_FORMAT) throw new Error(`its format is ${JSON.stringify(read.format)}, not ${HAND_OVER_FORMAT}`);
    const whole =
      typeof read.engineVersion === "string" &&
      (read.initialize === null || typeof read.initialize === "object") &&
      typeof read.opening?.method === "string" &&
      Array.isArray(read.subscriptions) &&
      read.subscriptions.every((subscription) => typeof subscription?.line === "string" && typeof subscription.acknowledged === "boolean") &&
      Number.isInteger(read.engineRequestCount) &&
      typeof read.unread === "string";
    if (!whole) throw new Error("it lacks a part");
    return read;
  } catch (error) {
    throw new Error(`cannot go on with this session: its hand-over ${file} cannot be read (${error instanceof Error ? error.message : String(error)}). To go on, restart the host.`);
  }
}
