// `tmb skill`: list the skills the record holds, vet a published one, and install or remove one
// (trustmybot/tmb#437, #112). Installing and removing are the Human's alone, with no tool: the human
// gate runs them only on a terminal after the Human types yes. Vetting reads only, so it asks nothing.
// The skill's folder is the one the project's host reads project skills from, which its adapter knows;
// the engine does the rest.
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import {
  installProjectSkill,
  installPublishedSkill,
  hostsSetUp,
  listProjectSkills,
  openProjectStore,
  type ProjectSkill,
  type ProjectSkillHost,
  PROJECT_SKILL_SOURCE,
  projectRootOf,
  type PublishedSkillSource,
  type PublishedSkillVet,
  readSettings,
  removeSkill,
  runningName,
  type Store,
  type SubagentRole,
  subagentRolesOf,
  ValueError,
  vetPublishedSkill,
} from "../../engine/index.ts";
import { HUMAN, listed, parseWithJson, ParsedCommand, UsageError } from "../program/index.ts";
import { cannotOpenLine, JSON_NOTE, type RecordContext } from "./record.ts";

type SkillRequest =
  | { readonly action: "list"; readonly json: boolean }
  | { readonly action: "vet"; readonly url: string; readonly path?: string; readonly ref?: string; readonly json: boolean }
  | { readonly action: "install"; readonly name: string; readonly roles: readonly string[]; readonly from?: PublishedSkillSource; readonly json: boolean }
  | { readonly action: "remove"; readonly name: string; readonly json: boolean };

/** One skill's lines: its name, its state when it is not installed, its source and its roles. */
function skillLine(skill: ProjectSkill): string {
  const state = skill.state === "installed" ? "" : `  (${skill.state})`;
  return `${skill.name}${state}\n  source: ${skill.source ?? "(none)"}\n  roles: ${skill.roles.length > 0 ? skill.roles.join(" ") : "(none)"}`;
}

/** What a vet found, ending with the install command pinned to its commit. */
function vetLines(vet: PublishedSkillVet): string {
  const files = vet.files.map((file) => `    ${file.path}  ${file.size} bytes`);
  return [
    `${vet.name}: tier ${vet.tier}`,
    `  from: ${vet.url}`,
    `  path: ${vet.path === "" ? "(the repository's root)" : vet.path}`,
    `  commit: ${vet.commit}`,
    `  files:`,
    ...files,
    `  allowed-tools: ${vet.allowedTools ?? "(none)"}`,
    "Read the files before you install. To install it, pinned to this commit, with the roles it serves:",
    `  ${vet.install}`,
  ].join("\n");
}

export class SkillCommand extends ParsedCommand<SkillRequest> {
  readonly name = "skill";
  readonly summary = "List, vet, install and remove the project's skills";
  readonly listing = listed("Project");
  override readonly actions = ["list", "vet", "install", "remove"] as const;

  constructor(
    private readonly context: RecordContext,
    /** The hosts tmb knows; the project's own comes from its settings. */
    private readonly adapters: readonly HostAdapter[] = HOST_ADAPTERS,
  ) {
    super();
  }

  usage(): string {
    return `  tmb skill list            List the skills installed, each with its source and the roles it is
                            attached to
  tmb skill vet --from <git url> [--path <folder>] [--ref <ref>]
                            Fetch a published skill into a temporary folder and report its
                            commit, files and allowed-tools, with the install command pinned to
                            that commit; records nothing
  tmb skill install <name> --role <role> [--role <role>...]
                            Install the skill in the host's project skill folder and attach it
                            to the roles; again with other roles, replace them (the Human only,
                            on a terminal)
  tmb skill install <name> --role <role>... --from <git url> [--path <folder>] --commit <sha>
                            Install a published skill at that commit, kept out of git (the
                            Human only, on a terminal)
  tmb skill remove <name>   Delete the skill's folder and mark it removed; a published skill's
                            exclude line goes too (the Human only, on a terminal)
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
      case "vet": {
        const { values, positionals } = parseWithJson(rest, { from: { type: "string" }, path: { type: "string" }, ref: { type: "string" } });
        if (positionals.length > 0) throw new UsageError("skill vet takes no skill name; it reads the name from the source's SKILL.md");
        if (values.from === undefined) throw new UsageError("skill vet needs --from <git url>");
        return { action, url: values.from, ...(values.path === undefined ? {} : { path: values.path }), ...(values.ref === undefined ? {} : { ref: values.ref }), json: values.json === true };
      }
      case "install": {
        const { values, positionals } = parseWithJson(rest, { role: { type: "string", multiple: true }, from: { type: "string" }, path: { type: "string" }, commit: { type: "string" } });
        const [name, ...extra] = positionals;
        if (name === undefined || extra.length > 0) throw new UsageError("skill install needs one skill name");
        const roles = values.role ?? [];
        if (roles.length === 0) throw new UsageError("skill install needs --role <role>, once for each role the skill is attached to, so no skill is left unused");
        if (values.from === undefined) {
          if (values.path !== undefined || values.commit !== undefined) throw new UsageError("skill install takes --path and --commit only with --from <git url>");
          return { action, name, roles, json: values.json === true };
        }
        if (values.commit === undefined) {
          throw new UsageError("skill install --from needs --commit <sha>, the commit `skill vet` printed, so the install is pinned to what was vetted");
        }
        const from = { url: values.from, commit: values.commit, ...(values.path === undefined ? {} : { path: values.path }) };
        return { action, name, roles, from, json: values.json === true };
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
    if (request.action === "vet") {
      const vet = vetPublishedSkill(host, request.url, request.path, request.ref);
      print(vet, vetLines(vet));
      return 0;
    }
    if (request.action === "install") {
      const skill =
        request.from === undefined
          ? installProjectSkill(store, host, projectDir, request.name, request.roles, HUMAN)
          : installPublishedSkill(store, host, projectDir, request.name, request.roles, request.from, HUMAN);
      print(skill, `Installed ${skill.name}.\n${skillLine(skill)}`);
      this.writeAgentFiles(store, projectDir, request.json);
      return 0;
    }
    const published = listProjectSkills(store).some((skill) => skill.name === request.name && skill.source !== PROJECT_SKILL_SOURCE);
    const removal = removeSkill(store, host, projectDir, request.name, HUMAN);
    if (removal.removed) {
      print(removal, `Removed ${request.name}: deleted ${removal.folder}.${published ? " It was kept out of git, so there is nothing to commit." : " Commit the deletion."}`);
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
    let ids: Set<string>;
    // Each host's roles carry that host's own models.
    const roles = new Map<string, SubagentRole[]>();
    try {
      ids = new Set(hostsSetUp(readSettings(store)));
      for (const adapter of this.adapters.filter((candidate) => ids.has(candidate.id))) roles.set(adapter.id, subagentRolesOf(store, adapter.id));
    } catch (error) {
      output.err(`tmb skill: the skill is recorded, but the agent files were not rewritten: ${error instanceof Error ? error.message : String(error)}. ${retry}`);
      return;
    }
    for (const adapter of this.adapters.filter((candidate) => ids.has(candidate.id))) {
      try {
        const lines = adapter.writeRoles?.(projectDir, roles.get(adapter.id)!) ?? [];
        if (!json) for (const line of lines.filter((line) => !line.endsWith("nothing to change."))) output.out(line);
      } catch (error) {
        output.err(`tmb skill: the skill is recorded, but ${adapter.name}'s agent files were not rewritten: ${error instanceof Error ? error.message : String(error)}. ${retry}`);
      }
    }
  }

  /** The project skill folders of the first host set up that reads any; refused when the project names no host or none reads any. */
  private projectSkillHost(store: Store): ProjectSkillHost {
    const ids = hostsSetUp(readSettings(store));
    if (ids.length === 0) throw new ValueError(`the project names no host, so tmb does not know where its skills are; run \`${runningName()} init\` first`);
    for (const id of ids) {
      const projectSkills = this.adapters.find((candidate) => candidate.id === id)?.projectSkills;
      if (projectSkills !== undefined) return projectSkills;
    }
    throw new ValueError(`the project's ${ids.length === 1 ? "host" : "hosts"} ${ids.join(", ")} read${ids.length === 1 ? "s" : ""} no project skills tmb knows of`);
  }
}
