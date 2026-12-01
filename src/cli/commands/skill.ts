// `tmb skill`: list the project skills the record holds, and install or remove one (trustmybot/tmb#437).
// Installing and removing are the Human's alone, with no tool: the human gate runs them only on a
// terminal after the Human types yes. The skill's folder is the one the project's host reads project
// skills from, which its adapter knows; the engine does the rest.
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import {
  installProjectSkill,
  listProjectSkills,
  openProjectStore,
  type ProjectSkill,
  type ProjectSkillHost,
  projectRootOf,
  readSettings,
  removeProjectSkill,
  runningName,
  type Store,
  type SubagentRole,
  subagentRolesOf,
  ValueError,
} from "../../engine/index.ts";
import { HUMAN, listed, parseWithJson, ParsedCommand, UsageError } from "../program/index.ts";
import { cannotOpenLine, JSON_NOTE, type RecordContext } from "./record.ts";

type SkillRequest =
  | { readonly action: "list"; readonly json: boolean }
  | { readonly action: "install"; readonly name: string; readonly roles: readonly string[]; readonly json: boolean }
  | { readonly action: "remove"; readonly name: string; readonly json: boolean };

/** One skill's line: its name, its roles, and its state when it is not installed. */
function skillLine(skill: ProjectSkill): string {
  const state = skill.state === "installed" ? "" : `  (${skill.state})`;
  return `${skill.name}${state}\n  roles: ${skill.roles.length > 0 ? skill.roles.join(" ") : "(none)"}`;
}

export class SkillCommand extends ParsedCommand<SkillRequest> {
  readonly name = "skill";
  readonly summary = "List, install and remove the project's skills";
  readonly listing = listed("Project");
  override readonly actions = ["list", "install", "remove"] as const;

  constructor(
    private readonly context: RecordContext,
    /** The hosts tmb knows; the project's own comes from its settings. */
    private readonly adapters: readonly HostAdapter[] = HOST_ADAPTERS,
  ) {
    super();
  }

  usage(): string {
    return `  tmb skill list            List the project skills installed and the roles each is attached to
  tmb skill install <name> --role <role> [--role <role>...]
                            Install the skill in the host's project skill folder and attach it
                            to the roles; again with other roles, replace them (the Human only,
                            on a terminal)
  tmb skill remove <name>   Delete the skill's folder and mark it removed (the Human only, on a
                            terminal)
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): SkillRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "list": {
        const { values, positionals } = parseWithJson(rest, {});
        if (positionals.length > 0) throw new UsageError("skill list takes no arguments");
        return { action, json: values.json === true };
      }
      case "install": {
        const { values, positionals } = parseWithJson(rest, { role: { type: "string", multiple: true } });
        const [name, ...extra] = positionals;
        if (name === undefined || extra.length > 0) throw new UsageError("skill install needs one skill name");
        const roles = values.role ?? [];
        if (roles.length === 0) throw new UsageError("skill install needs --role <role>, once for each role the skill is attached to, so no skill is left unused");
        return { action, name, roles, json: values.json === true };
      }
      case "remove": {
        const { values, positionals } = parseWithJson(rest, {});
        const [name, ...extra] = positionals;
        if (name === undefined || extra.length > 0) throw new UsageError("skill remove needs one skill name");
        return { action, name, json: values.json === true };
      }
      default:
        throw this.actionError(action);
    }
  }

  protected execute(request: SkillRequest): number {
    const projectDir = projectRootOf(this.context.cwd());
    const { output } = this.context;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      output.err(cannotOpenLine(projectDir, opened.error));
      return 1;
    }
    try {
      return this.respond(opened.store, projectDir, request);
    } catch (error) {
      if (!(error instanceof ValueError)) throw error;
      output.err(`tmb skill: ${error.message}`);
      return 1;
    } finally {
      opened.store.close();
    }
  }

  private respond(store: Store, projectDir: string, request: SkillRequest): number {
    const { output } = this.context;
    const print = (value: unknown, text: string) => output.out(request.json ? JSON.stringify(value, null, 2) : text);
    if (request.action === "list") {
      const skills = listProjectSkills(store);
      print(skills, skills.length === 0 ? "No project skill is installed." : skills.map(skillLine).join("\n"));
      return 0;
    }
    const host = this.projectSkillHost(store);
    if (request.action === "install") {
      const skill = installProjectSkill(store, host, projectDir, request.name, request.roles, HUMAN);
      print(skill, `Installed ${skill.name}.\n${skillLine(skill)}`);
      this.writeAgentFiles(store, projectDir, request.json);
      return 0;
    }
    const removal = removeProjectSkill(store, host, projectDir, request.name, HUMAN);
    if (removal.removed) {
      print(removal, `Removed ${request.name}: deleted ${removal.folder}. Commit the deletion.`);
      this.writeAgentFiles(store, projectDir, request.json);
      return 0;
    }
    if (request.json) output.out(JSON.stringify(removal, null, 2));
    output.err(`tmb skill: ${request.name} is marked broken: deleting ${removal.folder} failed: ${removal.error}. Delete the folder, then run \`${runningName()} skill remove ${request.name}\` again.`);
    return 1;
  }

  /**
   * Rewrites the agent files of each host the project is set up for, through the adapter's
   * writeRoles, as `tmb role` does after a change, so each role's `skills:` follows the install or
   * remove. The skill is recorded either way: a failed write is named, never fails the command.
   */
  private writeAgentFiles(store: Store, projectDir: string, json: boolean): void {
    const { output } = this.context;
    const retry = `Run \`${runningName()} init\` to write them again.`;
    let roles: SubagentRole[];
    let ids: Set<string>;
    try {
      const settings = readSettings(store);
      ids = new Set([...Object.keys(settings.host_roles ?? {}), ...(settings.host === null ? [] : [settings.host])]);
      roles = subagentRolesOf(store);
    } catch (error) {
      output.err(`tmb skill: the skill is recorded, but the agent files were not rewritten: ${error instanceof Error ? error.message : String(error)}. ${retry}`);
      return;
    }
    for (const adapter of this.adapters.filter((candidate) => ids.has(candidate.id))) {
      try {
        const lines = adapter.writeRoles?.(projectDir, roles) ?? [];
        if (!json) for (const line of lines.filter((line) => !line.endsWith("nothing to change."))) output.out(line);
      } catch (error) {
        output.err(`tmb skill: the skill is recorded, but ${adapter.name}'s agent files were not rewritten: ${error instanceof Error ? error.message : String(error)}. ${retry}`);
      }
    }
  }

  /** The project's host's project skill folders; refused when the project names no host or its host reads none. */
  private projectSkillHost(store: Store): ProjectSkillHost {
    const id = readSettings(store).host;
    if (id === null) throw new ValueError(`the project names no host, so tmb does not know where its skills are; run \`${runningName()} init\` first`);
    const adapter = this.adapters.find((candidate) => candidate.id === id);
    if (adapter?.projectSkills === undefined) throw new ValueError(`the project's host ${id} reads no project skills tmb knows of`);
    return adapter.projectSkills;
  }
}
