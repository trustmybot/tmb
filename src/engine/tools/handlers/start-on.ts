// The start of a role on another host: when role_hosts names a host other than the caller's, the
// briefs, and team_role_list for a role the project created, carry the tmb command that runs the role there, in place of the hints for starting a subagent
// (ADAPTERS.md, "A worker or reviewer on another host"). role-start.ts says what that command runs.
import { runningName } from "../../platform/index.ts";
import { roleCommandOf, shellWord } from "../../team/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { hostsSetUp, readSettings, roleHostRefusal } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";

/** The line a created role's prompt opens with on another host, which makes that host's main session its agent. */
export function agentStartLine(name: string): string {
  return `agent=${name}`;
}

/** Where a created role's instructions go, told with its start, since its command ends at the start line. */
export const AGENT_INSTRUCTIONS =
  "What the agent is to do goes after this command, as further words quoted as the shell needs. tmb puts it on the lines after the start line, so write no line break and no \\n in the command. A lone - among those words stands for what the command's standard input holds, which is read only then.";

/** The role a prompt's first line names with agentStartLine, or null when it opens with none. */
export function agentNameInPrompt(prompt: string): string | null {
  return /^agent=([a-z0-9-]+)(?![0-9A-Za-z_-])/u.exec(prompt)?.[1] ?? null;
}

/**
 * The command that starts a role on another host: `command` is `argv` quoted for a shell, and `folder` where it runs.
 * `instructions`, for a role the project created, says where in the prompt what the agent is to do goes.
 */
export type StartOn = { host: string; command: string; argv: string[]; folder: string; instructions?: string };

/** The start of one role on its own host, for the record its start line names, in `folder`, with the review picked for the reviewer. */
export type HostStart = (startLine: string, folder: string, review?: string) => StartOn;

/** Refuses a `host` named for `role`, by role_hosts or by `namedBy`, that is not set up or has no adapter. */
export function roleHostOf(store: Store, role: string, host: string, namedBy = "role_hosts"): void {
  // The config file may be edited by hand, and a host removed after the setting was written.
  const refusal = roleHostRefusal(role, host, hostsSetUp(readSettings(store)));
  if (refusal !== null) throw new HandlerError("refused", `${namedBy}: ${refusal}`);
  if (roleCommandOf(host) === null) throw new HandlerError("refused", `${namedBy}: tmb has no adapter for ${JSON.stringify(host)}, so it cannot start the ${role} there; name another host or leave the role out`);
}

/**
 * How `role` starts on the host role_hosts names, or null when it is the caller's own subagent: the
 * role is left out, its host is the caller's, or the caller is no agent. Refuses a host that is not set up or has no adapter.
 * `tmbCommand` runs this tmb; its name when not given.
 */
export function hostStartOf(store: Store, actor: Actor, role: string, tmbCommand: readonly string[] = [runningName()]): HostStart | null {
  if (actor.kind !== "agent") return null;
  const host = readSettings(store).role_hosts?.[role];
  if (host === undefined || host === actor.host) return null;
  roleHostOf(store, role, host);
  return (startLine, folder, review) => startOnOf(host, role, startLine, folder, review === undefined ? [] : ["--review", review], tmbCommand);
}

/** The command that starts `role` on `host` in `folder`: `flags` follow its start line. */
export function startOnOf(host: string, role: string, startLine: string, folder: string, flags: readonly string[], tmbCommand: readonly string[] = [runningName()]): StartOn {
  const argv = [...tmbCommand, "role", "start", role, startLine, ...flags];
  return { host, command: argv.map(shellWord).join(" "), argv, folder };
}
