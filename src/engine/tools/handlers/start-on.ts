// The start of a role on another host: when role_hosts names a host other than the caller's, the
// briefs, and team_role_list for a role the project created, carry the tmb command that runs the role there, in place of the hints for starting a subagent
// (ADAPTERS.md, "A worker or reviewer on another host"). role-start.ts says what that command runs.
import { runningName } from "../../platform/index.ts";
import { type LocalSession, roleCommandOf, shellWord, startsByCommand } from "../../team/index.ts";
import { type Actor, type Store, REVIEWER, WORKER } from "../../record/index.ts";
import { familiesBetween, hostsSetUp, readSettings, roleHostRefusal, type RoleModel, type RoleModelPair, modelRulesOf } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { startRefusedOn } from "./subscription-routing.ts";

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
 * `instructions` says how to start on another pair in the role's `range`, when it has one, and for a role the project created, where in the prompt what the agent is to do goes.
 */
export type StartOn = {
  host: string;
  command: string;
  argv: string[];
  folder: string;
  instructions?: string;
  /** The role's range: its preferred pair, its two ends, and the model families between them in order. */
  modelRange?: { preferred: RoleModelPair; minimum: RoleModelPair; maximum: RoleModelPair; between: readonly string[] };
};

/** The `host` of a start whose command chooses among the hosts set up when it runs. */
const CHOSEN_AT_START = "auto";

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
 * The local server, model and optional effort `role` runs on in a local planner session on `host`:
 * the role's own `role_models` pair on that host when it names a server, else the session's pair.
 * Shared by `startOn` in briefs and by a typed `tmb role start` with no `--server`.
 */
export function localSessionPair(
  roleModels: ReturnType<typeof readSettings>["role_models"],
  host: string,
  role: string,
  localSession: LocalSession,
): LocalSession {
  const configured = roleModels?.[host]?.[role];
  if (configured?.server !== undefined) {
    return { server: configured.server, model: configured.model, ...(configured.effort === undefined ? {} : { effort: configured.effort }) };
  }
  return localSession;
}

/**
 * How `role` starts on the host `role_hosts` names, or on the caller's own host when `role_hosts`
 * leaves the role out (or names the caller's host) and the role's pair on that host names a local
 * server or the API's billing (a subagent runs on its session's own server and sign-in), has a range (the
 * command checks each pair), or is one the host's agent file cannot name, so that it starts through `tmb role start`.
 * In a local planner session (`localSession` given), a role with a range starts on its hosted models, on the host `role_hosts`
 * names. Every other role gets `startOn` on the caller's own host with `--server`, `--model` and optional `--effort` from its own
 * local `role_models` pair on that host when it has one, else from `localSession`, whatever its hosted pair's billing.
 * Null when the role runs as the caller's own subagent, when the caller is already that role, or when
 * the caller is no agent. Refuses a host that is not set up or has no adapter.
 * `tmbCommand` runs this tmb; its name when not given.
 */
export function hostStartOf(
  store: Store,
  actor: Actor,
  role: string,
  tmbCommand: readonly string[] = [runningName()],
  localSession?: LocalSession,
): HostStart | null {
  if (actor.kind !== "agent") return null;
  const settings = readSettings(store);
  const policy = settings.quota_balancer;
  const managed = role === WORKER || role === REVIEWER;
  const named = managed && policy?.enabled === false ? actor.host : settings.role_hosts?.[role];
  if (policy && actor.role !== role && (policy.enabled || policy.limits)) {
    // A brief cannot promise a quota reading will still hold at launch.
    const host = managed && policy.enabled ? undefined : named ?? actor.host;
    return (line, folder, review) => startOnOf(host ?? CHOSEN_AT_START, role, line, folder,
      [...(review === undefined ? [] : ["--review", review]), ...(host ? ["--host", host] : [])],
      tmbCommand, host ? settings.role_models?.[host]?.[role] : undefined);
  }
  if (localSession !== undefined) {
    if (actor.role === role) return null;
    const host = named !== undefined && settings.role_models?.[named]?.[role]?.range !== undefined ? named : actor.host;
    roleHostOf(store, role, host);
    const configured = settings.role_models?.[host]?.[role];
    if (configured?.range !== undefined) {
      return (startLine, folder, review) =>
        startOnOf(host, role, startLine, folder, [...(review === undefined ? [] : ["--review", review]), "--host", host], tmbCommand, configured);
    }
    const pair = localSessionPair(settings.role_models, host, role, localSession);
    const localFlags = [
      "--host",
      actor.host,
      "--server",
      pair.server,
      "--model",
      pair.model,
      ...(pair.effort === undefined ? [] : ["--effort", pair.effort]),
    ];
    return (startLine, folder, review) =>
      startOnOf(actor.host, role, startLine, folder, [...(review === undefined ? [] : ["--review", review]), ...localFlags], tmbCommand);
  }
  const host = named ?? actor.host;
  const pair = settings.role_models?.[host]?.[role];
  if (host === actor.host && (actor.role === role || pair === undefined || (!startsByCommand(pair) && pair.range === undefined && modelRulesOf(host).needsCommandForModel?.(pair) !== true))) return null;
  roleHostOf(store, role, host);
  return (startLine, folder, review) =>
    startOnOf(host, role, startLine, folder, [...(review === undefined ? [] : ["--review", review]), ...(named === undefined ? ["--host", host] : [])], tmbCommand, pair);

}

/** What is offered for a start of a role: the command, or why Quota Balancer lets it start nowhere and what the choices are. */
export type OfferedStart = (...work: Parameters<HostStart>) => { startOn: StartOn } | { startRefused: string };

/**
 * hostStartOf as the briefs and team_role_list offer it. Where Quota Balancer refuses the role's pair on every host the command
 * may run on, the reason takes the command's place, and no subagent does: the user chose the pair.
 */
export function offeredStartOf(store: Store, actor: Actor, role: string, tmbCommand?: readonly string[], localSession?: LocalSession): OfferedStart | null {
  const start = hostStartOf(store, actor, role, tmbCommand, localSession);
  if (start === null) return null;
  const settings = readSettings(store);
  return (...work) => {
    const startOn = start(...work);
    const startRefused = startRefusedOn(role, startOn.host === CHOSEN_AT_START ? hostsSetUp(settings) : [startOn.host], settings, { localSession });
    return startRefused === null ? { startOn } : { startRefused };
  };
}

/** The fixed subcommand words every `startOn` command puts after the tmb program. */
const ROLE_START_WORDS = ["role", "start"] as const;

/** The shell-quoted prefix every `startOn` command opens with: `<command> role start`. */
export function startOnCommandPrefix(tmbCommand: readonly string[] = [runningName()]): string {
  return [...tmbCommand, ...ROLE_START_WORDS].map(shellWord).join(" ");
}

/** The words of the command that continues `role` with the answer to `questionId`. */
export function continueArgv(role: string, questionId: string, tmbCommand: readonly string[] = [runningName()]): string[] {
  return [...tmbCommand, ...ROLE_START_WORDS, role, "--resume", questionId];
}

/** The command that starts `role` on `host` in `folder`: `flags` follow its start line. */
export function startOnOf(host: string, role: string, startLine: string, folder: string, flags: readonly string[], tmbCommand: readonly string[] = [runningName()], preference?: RoleModel): StartOn {
  const argv = [...tmbCommand, ...ROLE_START_WORDS, role, startLine, ...flags];
  const start = { host, command: argv.map(shellWord).join(" "), argv, folder };
  if (preference?.range === undefined) return start;
  const { model, effort, range } = preference;
  return {
    ...start,
    modelRange: {
      preferred: { model, ...(effort === undefined ? {} : { effort }) },
      minimum: range[0],
      maximum: range[1],
      between: familiesBetween(range),
    },
    instructions: "Run the command for the preferred pair. For another pair in modelRange append --model <model> and --effort <effort>. A model between the ends takes any effort its host does; the minimum's own model takes its effort or a higher one, the maximum's own model its effort or a lower one.",
  };
}
