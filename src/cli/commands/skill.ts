// `tmb skill`: list the skills the record holds, vet a published one, install, restore or remove one
// (trustmybot/tmb#437, #112). Installing and removing are the Human's alone, with no tool: the human
// gate runs them only on a terminal after the Human types yes. Vetting reads only, and a restore
// copies only files the Human approved, so neither asks. The skill's folders are those the project's
// hosts read project skills from, which their adapters know; the engine does the rest.
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import {
  heldFolders,
  hostsSetUp,
  installCommandOf,
  installProjectSkill,
  installPublishedSkill,
  isSkillName,
  listProjectSkills,
  openProjectStore,
  type ProjectSkill,
  type ProjectSkillHost,
  type ProjectSkillRemoval,
  PROJECT_SKILL_SOURCE,
  projectRootOf,
  type PublishedSkillSource,
  type PublishedSkillVet,
  readSettings,
  removeSkill,
  restoreSkills,
  runningName,
  skillInForce,
  type SkillRestoreResult,
  skillTargets,
  type Store,
  type SubagentRole,
  subagentRolesOf,
  ValueError,
  vetPublishedSkill,
  withFolders,
} from "../../engine/index.ts";
import { HUMAN, listed, parseWithJson, ParsedCommand, UsageError } from "../program/index.ts";
import { cannotOpenLine, JSON_NOTE, type RecordContext } from "./record.ts";
import { skillReaders } from "./skill-hosts.ts";

type SkillRequest =
  | { readonly action: "list"; readonly json: boolean }
  | { readonly action: "vet"; readonly url: string; readonly path?: string; readonly ref?: string; readonly json: boolean }
  | { readonly action: "install"; readonly name: string; readonly roles: readonly string[]; readonly from?: PublishedSkillSource; readonly json: boolean }
  | { readonly action: "restore"; readonly json: boolean }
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

/** What a restore copied, and what it left with what settles it. */
function restoreLines({ restored, left, unrestorable }: SkillRestoreResult): string {
  const lines = [
    ...restored.map(({ name, copied, reinstalled }) => `Restored ${name}${copied.length === 0 ? "" : ` into ${copied.join(", ")}`}${reinstalled ? " (installed again)" : ""}.`),
    ...left.map(({ name, folder }) => `Left ${folder}: its files are not the approved ones of ${name}; \`${runningName()} doctor\` says what settles it.`),
    ...unrestorable.map(({ name, source, reason, error }) => {
      if (reason === "failed") return `Could not restore ${name}: ${error}`;
      const why = reason === "no_hash" ? "an older tmb installed it and recorded no hash of its files" : "no copy has the approved files";
      return `Could not restore ${name}: ${why}; the user runs \`${installCommandOf(name, source)}\` again.`;
    }),
  ];
  return lines.length === 0 ? "Every installed skill is in the skill folder of every host set up." : lines.join("\n");
}

/** What a remove deleted, and each copy it kept with the command that deletes it. */
function removalLines(name: string, { folders, kept }: ProjectSkillRemoval, published: boolean): string {
  const commit = published ? "It was kept out of git, so there is nothing to commit." : "Commit the deletion.";
  return [
    folders.length === 0 ? `Removed ${name} from the record; no copy was deleted.` : `Removed ${name}: deleted ${folders.join(", ")}. ${commit}`,
    ...kept.map((copy) => `Kept ${copy.folder}, ${copy.reason === "edited" ? "edited since it was approved" : "which tmb's record does not hold"}; to delete it: ${copy.delete}`),
  ].join("\n");
}

/** The skill named after `skill install` or `skill remove`, past the options and their values. */
function namedSkill(args: readonly string[]): string | undefined {
  return args.find((arg, index) => !arg.startsWith("--") && !["--role", "--from", "--path", "--commit"].includes(args[index - 1] ?? ""));
}

/**
 * The lines before the Human's yes to `skill install` or `skill remove`: each folder it writes to or
 * deletes, with the hosts that read it. Empty when there is no such plan, as with no record, no host
 * or no skill to remove: the command then refuses in its own words.
 */
export function skillPlanLines(cwd: string, argv: readonly string[]): string[] {
  const [, action, ...rest] = argv;
  const name = namedSkill(rest);
  if (name === undefined || !isSkillName(name)) return [];
  const projectDir = projectRootOf(cwd);
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return [];
  try {
    const readers = skillReaders(opened.store, HOST_ADAPTERS);
    const targets = skillTargets(readers.map(({ skills }) => skills), projectDir, name);
    const held = skillInForce(opened.store, name);
    if (targets.length === 0 || (action === "remove" && held === undefined)) return [];
    const holding = held === undefined ? [] : heldFolders(held, targets);
    const folders = action === "remove" ? holding : withFolders(targets.map(({ relative }) => relative), holding);
    const readBy = (relative: string) => {
      const hosts = targets.find((target) => target.relative === relative)?.hosts ?? [];
      const names = readers.filter(({ skills }) => hosts.includes(skills)).map((reader) => reader.name);
      return names.length === 0 ? "read by no host set up" : `read by ${names.join(", ")}`;
    };
    const opening = action === "remove" ? `Removing ${name} deletes its copy in each of these folders; a copy edited since you approved it is kept:` : `Installing ${name} puts the same files in each of these folders:`;
    return [opening, ...folders.map((relative) => `  ${relative}  (${readBy(relative)})`)];
  } catch (error) {
    if (error instanceof ValueError) return [];
    throw error;
  } finally {
    opened.store.close();
  }
}

export class SkillCommand extends ParsedCommand<SkillRequest> {
  readonly name = "skill";
  readonly summary = "List, vet, install, restore and remove the project's skills";
  readonly listing = listed("Project");
  override readonly actions = ["list", "vet", "install", "restore", "remove"] as const;

  constructor(
    private readonly context: RecordContext,
    /** The hosts tmb knows; the project's own come from its settings. */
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
                            Copy the skill into the skill folder of every host set up and attach
                            it to the roles; again, it replaces the roles, and an edit made to
                            one copy is approved and copied to the others (the user only, on a
                            terminal)
  tmb skill install <name> --role <role>... --from <git url> [--path <folder>] --commit <sha>
                            Install a published skill at that commit into the skill folder of
                            every host set up, kept out of git (the user only, on a terminal)
  tmb skill restore         Copy each installed skill into the skill folders that lack it, as
                            after a host is added; copies only files the user approved, so it
                            asks no yes, and changes no folder that is there
  tmb skill remove <name>   Delete each copy tmb holds and mark the skill removed; a copy edited
                            since it was approved is kept and named (the user only, on a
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
      case "restore": {
        const { values, positionals } = parseWithJson(rest, {});
        if (positionals.length > 0) throw new UsageError("skill restore takes no arguments");
        return { action, json: values.json === true };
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
    const hosts = this.projectSkillHosts(store);
    if (request.action === "vet") {
      const vet = vetPublishedSkill(hosts, request.url, request.path, request.ref);
      print(vet, vetLines(vet));
      return 0;
    }
    if (request.action === "restore") {
      const result = restoreSkills(store, hosts, projectDir, HUMAN);
      print(result, restoreLines(result));
      this.writeAgentFiles(store, projectDir, request.json);
      return result.left.length === 0 && result.unrestorable.length === 0 ? 0 : 1;
    }
    if (request.action === "install") {
      const skill =
        request.from === undefined
          ? installProjectSkill(store, hosts, projectDir, request.name, request.roles, HUMAN)
          : installPublishedSkill(store, hosts, projectDir, request.name, request.roles, request.from, HUMAN);
      print(skill, `Installed ${skill.name}.\n${skillLine(skill)}`);
      this.writeAgentFiles(store, projectDir, request.json);
      return 0;
    }
    const published = listProjectSkills(store).some((skill) => skill.name === request.name && skill.source !== PROJECT_SKILL_SOURCE);
    const removal = removeSkill(store, hosts, projectDir, request.name, HUMAN);
    if (removal.removed) {
      print(removal, removalLines(request.name, removal, published));
      this.writeAgentFiles(store, projectDir, request.json);
      return 0;
    }
    if (request.json) output.out(JSON.stringify(removal, null, 2));
    output.err(`tmb skill: ${request.name} is marked broken: deleting ${removal.folder} failed: ${removal.error}. Delete the folder, then run \`${runningName()} skill remove ${request.name}\` again.`);
    return 1;
  }

  /**
   * Rewrites the agent files of each host the project is set up for, through the adapter's
   * writeRoles, as `tmb role` does after a change, so each role's `skills:` follows the install,
   * restore or remove. The skill is recorded either way: a failed write is named, never fails the
   * command.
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

  /** What each host set up that reads project skills knows of them; refused when the project names no host or none reads any. */
  private projectSkillHosts(store: Store): ProjectSkillHost[] {
    const ids = hostsSetUp(readSettings(store));
    if (ids.length === 0) throw new ValueError(`the project names no host, so tmb does not know where its skills are; run \`${runningName()} init\` first`);
    const readers = skillReaders(store, this.adapters);
    if (readers.length === 0) throw new ValueError(`the project's ${ids.length === 1 ? "host" : "hosts"} ${ids.join(", ")} read${ids.length === 1 ? "s" : ""} no project skills tmb knows of`);
    return readers.map(({ skills }) => skills);
  }
}
