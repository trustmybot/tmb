// `tmb session`: list the open planner sessions by their addresses, and give one a new address, the user's alone. The planner's
// sessions send each other messages with the tool session_message.
import { activityProbeOf, HOST_ADAPTERS, sessionNamesOf } from "../../adapters/index.ts";
import { type BotobStanding, type ListedSession, listSessions, type ProjectConnections, readHostNames, renameSession, signsOf, withBotob } from "../../engine/index.ts";
import { listed, parseWithJson, ParsedCommand, UsageError } from "../program/index.ts";
import { JSON_NOTE, inRecord, type RecordContext } from "./record.ts";

type SessionRequest = { readonly action: "list"; readonly json: boolean } | { readonly action: "rename"; readonly from: string; readonly to: string; readonly json: boolean };

export class SessionCommand extends ParsedCommand<SessionRequest> {
  readonly name = "session";
  readonly summary = "List the open planner sessions and rename one";
  readonly listing = listed("Work");
  override readonly actions = ["list", "rename"] as const;

  constructor(
    private readonly context: RecordContext,
    private readonly connections?: ProjectConnections,
    private readonly adapters = HOST_ADAPTERS,
  ) {
    super();
  }

  usage(): string {
    return `  tmb session list          List the open planner sessions: address, shown name, host, at work or idle
  tmb session rename <address> <new address>
                            Give a planner session another address (the user only, on a terminal)
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): SessionRequest {
    const [action, ...rest] = args;
    if (action !== "list" && action !== "rename") throw this.actionError(action);
    const { values, positionals } = parseWithJson(rest, {});
    const json = values.json === true;
    if (action === "list") {
      if (positionals.length > 0) throw new UsageError(`session list takes no arguments, got ${positionals.join(" ")}`);
      return { action, json };
    }
    const [from, to, ...extra] = positionals;
    if (from === undefined || to === undefined || extra.length > 0) throw new UsageError("session rename needs the session's address and its new one");
    return { action, from, to, json };
  }

  protected async execute(request: SessionRequest): Promise<number> {
    return inRecord(this.context, this.name, async ({ store, projectDir }) => {
      const { output } = this.context;
      if (request.action === "rename") {
        const address = renameSession(store, request.from, request.to);
        output.out(request.json ? JSON.stringify({ address }, null, 2) : `The session's address is now ${address}.`);
        return;
      }
      readHostNames(store, sessionNamesOf(this.adapters), store.sessions.plannerSessions().map(({ host }) => host));
      const sessions = withBotob(store, listSessions(store, null, signsOf(projectDir, { activity: activityProbeOf(this.adapters), connections: this.connections })));
      if (request.json) output.out(JSON.stringify(sessions, null, 2));
      else output.out(sessions.length === 0 ? "No planner session is open." : sessions.map(sessionLine).join("\n"));
    });
  }
}

/** The session's standing with BoToB, which has none while the setting is off. */
function botobText(standing: BotobStanding | undefined): string {
  if (standing === undefined) return "";
  return `  BoToB: ${standing.state === "proven" ? `proven ${standing.proven_at}` : standing.state === "asked" ? "asked, not proven" : "not asked"}`;
}

function sessionLine({ address, shown_name, host, state, botob }: ListedSession & { botob?: BotobStanding }): string {
  return `${address}  ${host}  ${state === "at_work" ? "at work" : "idle"}${shown_name === null ? "" : `  ${JSON.stringify(shown_name)}`}${botobText(botob)}`;
}
