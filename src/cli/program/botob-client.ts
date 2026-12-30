// The installed BoToB client, `btb`, as tmb's hooks use it: its version and its exit codes, never its text for people.
import { spawnSync } from "node:child_process";
import { type BotobClient, withoutHandOverVariables } from "../../engine/index.ts";

/** The client's versions tmb was checked with. */
export const CHECKED_BTB_VERSIONS: readonly string[] = ["0.1.0"];

/** How long all of one question to the client may take. */
const LIMIT_MS = 2_000;

/** The client on the PATH of `env`; `sessionVariable` is where the host names its session to a command it runs. */
export function botobClient(env: NodeJS.ProcessEnv, sessionVariable: string, limitMs = LIMIT_MS): BotobClient {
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
  };
}
