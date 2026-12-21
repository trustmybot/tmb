// `tmb role`: list each role's permissions in this project, and grant or revoke one.
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import { hostsSetUp, readSettings, type RoleChangeResult, type RoleView, runningName, type Store, type SubagentRole, subagentRolesOf } from "../../engine/index.ts";
import { listed, parseWithJson, UsageError } from "../program/index.ts";
import { JSON_NOTE, RecordCommand, type RecordContext, type RecordRequest } from "./record.ts";

/** One role's line: its permissions, a granted one marked +, a revoked one listed after a -. */
function roleLine(view: RoleView): string {
  const permissions = view.permissions.map((permission) => (view.granted.includes(permission) ? `+${permission}` : permission));
  const revoked = view.revoked.map((permission) => `-${permission}`);
  const changed = view.granted.length + view.revoked.length > 0 ? "  (changed)" : "";
  return `${view.role}${changed}\n  ${[...permissions, ...revoked].join(" ")}`;
}

export class RoleCommand extends RecordCommand {
  readonly name = "role";
  readonly summary = "List, grant and revoke each role's permissions";
  readonly listing = listed("Project");
  override readonly actions = ["list", "grant", "revoke"] as const;

  constructor(
    context: RecordContext,
    /** The hosts tmb knows; the project's own come from its settings. */
    private readonly adapters: readonly HostAdapter[] = HOST_ADAPTERS,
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
${JSON_NOTE}`;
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
