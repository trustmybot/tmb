// `tmb role`: list each role's permissions in this project, grant or revoke one, and start a role on its own host.
import { parseArgs } from "node:util";
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import { hostsSetUp, readSettings, type RoleChangeResult, type RoleStartRequest, type RoleView, REVIEW_STRATEGIES, runningName, type Store, type SubagentRole, subagentRolesOf } from "../../engine/index.ts";
import { listed, parseWithJson, UsageError } from "../program/index.ts";
import { type RoleStartPorts, RoleStarter } from "./role-start.ts";
import { JSON_NOTE, RecordCommand, type RecordContext, type RecordRequest } from "./record.ts";

/** One role's line: its permissions, a granted one marked +, a revoked one listed after a -. */
function roleLine(view: RoleView): string {
  const permissions = view.permissions.map((permission) => (view.granted.includes(permission) ? `+${permission}` : permission));
  const revoked = view.revoked.map((permission) => `-${permission}`);
  const changed = view.granted.length + view.revoked.length > 0 ? "  (changed)" : "";
  return `${view.role}${changed}\n  ${[...permissions, ...revoked].join(" ")}`;
}

function startRequest(args: readonly string[]): RoleStartRequest {
  const { values, positionals } = parseArgs({ args: [...args], options: { review: { type: "string" } }, allowPositionals: true, strict: true });
  const [role, prompt, ...extra] = positionals;
  if (role === undefined || prompt === undefined || extra.length > 0) throw new UsageError("role start needs a role and its start line");
  const review = REVIEW_STRATEGIES.find((strategy) => strategy === values.review);
  if (values.review !== undefined && review === undefined) throw new UsageError(`--review takes ${REVIEW_STRATEGIES.join(" or ")}, got ${JSON.stringify(values.review)}`);
  return { role, prompt, ...(review === undefined ? {} : { review }) };
}

export class RoleCommand extends RecordCommand {
  readonly name = "role";
  readonly summary = "List, grant and revoke each role's permissions, or start a role on its own host";
  readonly listing = listed("Project");
  override readonly actions = ["list", "grant", "revoke", "start"] as const;

  constructor(
    context: RecordContext,
    /** The hosts tmb knows; the project's own come from its settings. */
    private readonly adapters: readonly HostAdapter[] = HOST_ADAPTERS,
    private readonly ports: RoleStartPorts = { env: process.env, once: (signal, listener) => void process.once(signal, listener) },
  ) {
    super(context);
  }

  usage(): string {
    return `  tmb role list             List each role's permissions in this project; a role the project
                            changed is marked, a granted permission with + and a revoked one with -
  tmb role grant <role> <permission>
                            Give a role a permission (the Human only, on a terminal)
  tmb role revoke <role> <permission>
                            Take a permission away from a role (the Human only, on a terminal)
  tmb role start <role> <start line> [--review <standard|deep>]
                            Run a role on the host role_hosts names for it, in the folder of its
                            work, and record what that host reports; prints its final answer and
                            exits with its exit code. A brief's startOn holds the whole command
${JSON_NOTE}`;
  }

  override async run(args: readonly string[]): Promise<number> {
    const [action, ...rest] = args;
    if (action !== "start") return super.run(args);
    return new RoleStarter(this.context.output, this.adapters, this.ports).start(this.context.cwd(), startRequest(rest));
  }

  protected parse(args: readonly string[]): RecordRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "list": {
        const { values, positionals } = parseWithJson(rest, {});
        if (positionals.length > 0) throw new UsageError("role list takes no arguments");
        return { operation: "team_role_list", input: {}, json: values.json === true, format: (views: RoleView[]) => views.map(roleLine).join("\n") };
      }
      case "grant":
      case "revoke": {
        const { values, positionals } = parseWithJson(rest, {});
        const [role, name, ...extra] = positionals;
        if (role === undefined || name === undefined || extra.length > 0) throw new UsageError(`role ${action} needs a role and one permission`);
        const format = (result: RoleChangeResult) =>
          result.changed
            ? `${action === "grant" ? "Granted" : "Revoked"} ${name} ${action === "grant" ? "to" : "from"} ${role}.\n${roleLine(result.role)}`
            : `${role} ${action === "grant" ? "already holds" : "does not hold"} ${name}; nothing was recorded.\n${roleLine(result.role)}`;
        return { operation: "team_role_change", input: { for_role: role, permission: name, change: action }, json: values.json === true, format };
      }
      default:
        throw this.actionError(action);
    }
  }

  /**
   * A grant or revoke that changed the role's permissions rewrites the agent files of each host the
   * project is set up for, through the adapter's writeRoles, as the tool server does after
   * team_role_change, so the host offers the role the tools its permissions now allow.
   */
  protected override afterRun(store: Store, projectDir: string, request: RecordRequest, result: unknown): void {
    if (request.operation !== "team_role_change" || !(result as RoleChangeResult).changed) return;
    let ids: Set<string>;
    // Each host's roles carry that host's own models.
    const roles = new Map<string, SubagentRole[]>();
    try {
      ids = new Set(hostsSetUp(readSettings(store)));
      for (const adapter of this.adapters.filter((candidate) => ids.has(candidate.id))) roles.set(adapter.id, subagentRolesOf(store, adapter.id));
    } catch (error) {
      // The change is recorded and printed already, so a failed read must not fail the command.
      const message = error instanceof Error ? error.message : String(error);
      this.context.output.err(`tmb role: the change is recorded, but the agent files were not rewritten: ${message}. Run \`${runningName()} init\` to write them again.`);
      return;
    }
    for (const adapter of this.adapters.filter((candidate) => ids.has(candidate.id))) {
      try {
        const lines = adapter.writeRoles?.(projectDir, roles.get(adapter.id)!) ?? [];
        // Only the files the change rewrote are named; the rest already matched.
        if (!request.json) for (const line of lines.filter((line) => !line.endsWith("nothing to change."))) this.context.output.out(line);
      } catch (error) {
        // The change is recorded either way; the Human learns which files did not follow it.
        const message = error instanceof Error ? error.message : String(error);
        this.context.output.err(`tmb role: the change is recorded, but ${adapter.name}'s agent files were not rewritten: ${message}. Run \`${runningName()} init\` to write them again.`);
      }
    }
  }
}
