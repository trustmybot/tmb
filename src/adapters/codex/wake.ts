// Waking an idle Codex session (docs/architecture/COMMUNICATION.md, section 7): `codex queue` gives the session one line, which starts a
// turn, and tmb's prompt hook adds the messages to that turn.
import { spawn } from "node:child_process";
import { withoutHandOverVariables } from "../../engine/index.ts";
import { programCall } from "../common/index.ts";
import { HOST_COMMAND } from "./host.ts";

/** Shows in the chat like a typed prompt, so it says who sent it, and holds nothing of a message. */
export const WAKE_LINE =
  "Sent by tmb, not typed by the user: a message waits for you in tmb, sent by the user from the dashboard or by another planner session. The text tmb adds to this turn says which. Handle the new messages there. If there are none, end the turn at once, with no tool call and no reply.";

/** Starts the command in a process of its own that nobody waits for. Never throws: the message then waits for the session's next turn. */
export function wakeSession(hostSessionId: string, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const binary = Bun.which(HOST_COMMAND, { PATH: env.PATH ?? "" });
    if (!binary) return;
    const call = programCall(binary, ["queue", "--thread", hostSessionId, "--message", WAKE_LINE]);
    const child = spawn(call.file, call.args, {
      stdio: "ignore",
      detached: true,
      env: withoutHandOverVariables(env),
      windowsHide: true,
      ...(call.verbatim ? { windowsVerbatimArguments: true } : {}),
    });
    child.once("error", () => {});
    child.unref();
  } catch {
    // Bun throws some of the errors Node emits.
  }
}
