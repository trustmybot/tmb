// The names Claude Code's open sessions show, from `claude agents --json`, which lists them with the id each one's hooks give
// (code.claude.com/docs/en/agent-view). Asked only when a session's name is needed; a failure of any kind means no names.
import { spawnSync } from "node:child_process";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { isObject, type JsonObject, programCall } from "../common/index.ts";
import { HOST_COMMAND } from "./host.ts";

/** How long tmb waits for the list: a tool call waits with it. */
const NAMES_TIMEOUT_MS = 3_000;

/** The sessions `claude agents --json` lists; none when `binary` is missing, or when it fails or takes longer than `timeout`. Never throws. */
export function listedSessions(env: NodeJS.ProcessEnv, timeout: number, binary: string | null = Bun.which(HOST_COMMAND, { PATH: env.PATH ?? "" })): JsonObject[] {
  try {
    if (!binary) return [];
    const call = programCall(binary, ["agents", "--json"]);
    const result = spawnSync(call.file, call.args, {
      encoding: "utf8",
      timeout,
      // A program that ignores SIGTERM would hold the caller past the timeout.
      killSignal: "SIGKILL",
      env: withoutHandOverVariables(env),
      stdio: ["ignore", "pipe", "ignore"],
      ...(call.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    const listed: unknown = result.status === 0 ? JSON.parse(result.stdout) : [];
    return Array.isArray(listed) ? listed.filter(isObject) : [];
  } catch {
    return [];
  }
}

/** Each open session's name by its session id; a session with no name is left out. Never throws. */
export function sessionNames(env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  return new Map(listedSessions(env, NAMES_TIMEOUT_MS).flatMap(({ sessionId, name }) => (typeof sessionId === "string" && typeof name === "string" && name.trim() !== "" ? [[sessionId, name.trim()] as const] : [])));
}
