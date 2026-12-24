// The start of a role on another host: when role_hosts names a host other than the caller's, the
// briefs, and team_role_list for a role the project created, carry the command that runs the role there, in place of the hints for starting a subagent
// (ADAPTERS.md, "A worker or reviewer on another host"). The host's adapter builds the command.
import { roleCommandOf, shellWord, subagentRolesOf } from "../../team/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { hostsSetUp, readSettings, roleHostRefusal } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";

/** The line a created role's prompt opens with on another host, which makes that host's main session its agent. */
export function agentStartLine(name: string): string {
  return `agent=${name}`;
}

/** The role a prompt's first line names with agentStartLine, or null when it opens with none. */
export function agentNameInPrompt(prompt: string): string | null {
  return /^agent=([a-z0-9-]+)(?![0-9A-Za-z_-])/u.exec(prompt)?.[1] ?? null;
}

/** The command that starts a role on another host: `command` is `argv` quoted for a shell with its stdin ended, and `folder` where it runs. */
export type StartOn = { host: string; command: string; argv: string[]; folder: string };

/** Ends the command's stdin: a host's run of one prompt may read a piped stdin to its end before it starts, and the planner's shell may never end it. */
const NO_STDIN = "< /dev/null";

/** The start of one role on its own host, for the record its start line names, in `folder`. */
export type HostStart = (startLine: string, folder: string) => StartOn;

/**
 * How `role` starts on the host role_hosts names, or null when it is the caller's own subagent: the
 * role is left out, its host is the caller's, or the caller is no agent. Refuses a host that is not set up or has no adapter.
 */
export function hostStartOf(store: Store, actor: Actor, role: string): HostStart | null {
  if (actor.kind !== "agent") return null;
  const settings = readSettings(store);
  const host = settings.role_hosts?.[role];
  if (host === undefined || host === actor.host) return null;
  // The config file may be edited by hand, and a host removed after the setting was written.
  const refusal = roleHostRefusal(role, host, hostsSetUp(settings));
  if (refusal !== null) throw new HandlerError("refused", `role_hosts: ${refusal}`);
  const build = roleCommandOf(host);
  if (build === null) throw new HandlerError("refused", `role_hosts: tmb has no adapter for ${JSON.stringify(host)}, so it cannot start the ${role} there; name another host or leave the role out`);
  const run = subagentRolesOf(store, host).find(({ name }) => name === role)!;
  return (startLine, folder) => {
    const argv = build(run, startLine, folder);
    return { host, command: [...argv.map(shellWord), NO_STDIN].join(" "), argv, folder };
  };
}
