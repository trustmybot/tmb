// The installed BoToB client, `btb`, as tmb's hooks and its tool server use it: its version and its exit codes, never its text for people.
import { spawnSync } from "node:child_process";
import { type BotobRun, HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import { type BotobClient, LOCAL_SESSION_VARIABLES, ROLE_START_VARIABLES, withoutHandOverVariables } from "../../engine/index.ts";

/** The client's versions tmb was checked with. */
export const CHECKED_BTB_VERSIONS: readonly string[] = ["0.1.0"];

/** How long all of one question to the client may take. */
const LIMIT_MS = 2_000;
/** How long one send may take. */
const SEND_LIMIT_MS = 5_000;

/** The client on the PATH of `env`; `sessionVariable` is where the host names its session to a command it runs. */
export function botobClient(env: NodeJS.ProcessEnv, sessionVariable: string, limitMs = LIMIT_MS, sendLimitMs = SEND_LIMIT_MS): BotobClient {
  const program = (): string | null => Bun.which("btb", { PATH: env.PATH ?? "" });

  /** What a call that exits 0 before `deadline` wrote to the stdout that is kept; null for any other end. */
  const run = (file: string, args: readonly string[], deadline: number, stdout: "pipe" | "ignore", extra: NodeJS.ProcessEnv = {}): string | null => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) return null;
    // SIGKILL, as a client that hangs may ignore a softer signal.
    const ended = spawnSync(file, args, { env: { ...withoutHandOverVariables(env), ...extra }, stdio: ["ignore", stdout, "ignore"], encoding: "utf8", timeout, killSignal: "SIGKILL" });
    return ended.status === 0 && ended.error === undefined ? (ended.stdout ?? "") : null;
  };

  /** The program, when its version is a checked one. */
  const checked = (deadline: number): string | null => {
    const file = program();
    const version = file === null ? undefined : run(file, ["--version"], deadline, "pipe")?.trim().replace(/^btb /, "");
    return version !== undefined && CHECKED_BTB_VERSIONS.includes(version) ? file : null;
  };

  return {
    ready: () => {
      try {
        return checked(Date.now() + limitMs) !== null;
      } catch {
        return false;
      }
    },
    holds: (address, hostSessionId) => {
      try {
        const deadline = Date.now() + limitMs;
        const file = checked(deadline);
        return file !== null && run(file, ["history", address], deadline, "ignore", { [sessionVariable]: hostSessionId }) !== null;
      } catch {
        return false;
      }
    },
    send: (address, hostSessionId, text) => {
      const file = program();
      if (file === null) return "not_sent";
      try {
        const ended = spawnSync(file, ["send", address], { env: { ...withoutHandOverVariables(env), [sessionVariable]: hostSessionId }, input: text, stdio: ["pipe", "ignore", "ignore"], timeout: sendLimitMs, killSignal: "SIGKILL" });
        if (ended.status === 0) return "accepted";
        // A program that never started has no process id. Every other end may have come after the client saved the message, exit 1 included.
        return ended.error !== undefined && !ended.pid ? "not_sent" : "unknown";
      } catch {
        return "unknown";
      }
    },
  };
}

/** What the environment says of the host's session for BoToB, any variable of a role start or a local planner session counting as one; nothing on a host with no such name. */
export function botobRunOf(adapter: HostAdapter | undefined, env: NodeJS.ProcessEnv): { botob?: BotobRun } {
  if (adapter?.botob === undefined) return {};
  const { session, surface } = adapter.botob;
  return {
    botob: {
      client: botobClient(env, session),
      startNamed: [...ROLE_START_VARIABLES, ...LOCAL_SESSION_VARIABLES].some((name) => env[name] !== undefined && env[name] !== ""),
      otherHostSession: HOST_ADAPTERS.some(({ id, botob }) => id !== adapter.id && botob !== undefined && env[botob.session] !== undefined),
      session: env[session],
      ...(surface === undefined ? {} : { surface: env[surface] }),
    },
  };
}
