// The names Claude Code's open sessions show, from `claude agents --json`, which lists them with the id each one's hooks give
// (code.claude.com/docs/en/agent-view). Asked only when a session's name is needed; a failure of any kind means no names.
import { spawnSync } from "node:child_process";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { isObject, programCall } from "../common/index.ts";
import { HOST_COMMAND } from "./host.ts";

/** How long tmb waits for the list: a tool call waits with it. */
const NAMES_TIMEOUT_MS = 3_000;

/** Each open session's name by its session id; a session with no name is left out. Never throws. */
export function sessionNames(env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  try {
    const binary = Bun.which(HOST_COMMAND, { PATH: env.PATH ?? "" });
    if (!binary) return new Map();
    const call = programCall(binary, ["agents", "--json"]);
    const result = spawnSync(call.file, call.args, {
      encoding: "utf8",
      timeout: NAMES_TIMEOUT_MS,
      env: withoutHandOverVariables(env),
      stdio: ["ignore", "pipe", "ignore"],
      ...(call.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    const listed: unknown = result.status === 0 ? JSON.parse(result.stdout) : [];
    if (!Array.isArray(listed)) return new Map();
    return new Map(listed.filter(isObject).flatMap(({ sessionId, name }) => (typeof sessionId === "string" && typeof name === "string" && name.trim() !== "" ? [[sessionId, name.trim()] as const] : [])));
  } catch {
    return new Map();
  }
}
