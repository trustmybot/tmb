// `tmb skill`: list the skills the record holds, vet a published one or make a draft of it, install,
// restore or remove one (trustmybot/tmb#437, #112). Installing and removing are the user's alone, with
// no tool: the human gate runs them only on a terminal after the user types yes. Vetting reads only, a
// draft is read by no host, and a restore copies only files the user approved, so none of them asks. The skill's folders are those the project's
// hosts read project skills from, which their adapters know; the engine does the rest.
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import {
  draftCommandOf,
  draftInstalledSkill,
  draftPublishedSkill,
  hostsSetUp,
  installSkill,
  listProjectSkills,
  openProjectStore,
  originPath,
  type ProjectSkill,
  type ProjectSkillHost,
  type ProjectSkillRemoval,
  projectRootOf,
  publishedSkillSource,
  type PublishedSkillSource,
  type PublishedSkillVet,
  publishedSourceOf,
  readSettings,
  readSkillInstall,
  readSkillRemoval,
  removeSkill,
  restoreSkills,
  runningName,
  SKILL_DRAFTS_DIR,
  type SkillDraft,
  type SkillEvalScores,
  type SkillInstallReading,
  type SkillRemovalReading,
  type SkillRestoreResult,
  skillTargets,
  type Store,
  type SubagentRole,
  subagentRolesOf,
  ValueError,
  vetPublishedSkill,
} from "../../engine/index.ts";
import { type Approved, HUMAN, listed, parseWithJson, ParsedCommand, UsageError } from "../program/index.ts";
import { cannotOpenLine, JSON_NOTE, type RecordContext } from "./record.ts";
import { installCommandOf, skillFolderAdvice, undecidedAdvice } from "./skill-advice.ts";
import { skillReaders } from "./skill-hosts.ts";

type SkillRequest =
  | { readonly action: "list"; readonly json: boolean }
  | { readonly action: "vet"; readonly url: string; readonly path?: string; readonly ref?: string; readonly json: boolean }
  | { readonly action: "draft"; readonly from: PublishedSkillSource | { readonly installed: string }; readonly json: boolean }
  | { readonly action: "install"; readonly name: string; readonly roles: readonly string[]; readonly json: boolean }
  | { readonly action: "restore"; readonly json: boolean }
  | { readonly action: "remove"; readonly name: string; readonly json: boolean };

/** One skill's lines: its name, its state when it is not installed, its source and its roles. */
function skillLine(skill: ProjectSkill): string {
  const state = skill.state === "installed" ? "" : `  (${skill.state})`;
  return `${skill.name}${state}\n  source: ${skill.source ?? "(none)"}\n  roles: ${skill.roles.length > 0 ? skill.roles.join(" ") : "(none)"}`;
}

/** What a vet found, ending with the draft command pinned to its commit. */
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
    "The vet keeps none of these files. Make a draft of it, pinned to this commit, and read it there; the planner then fits it to tmb and the project's hosts before you install it:",
    `  ${vet.draft}`,
  ].join("\n");
}

/** What a draft was made of, and the steps that follow. */
function draftLines({ name, relative, origin }: SkillDraft): string {
  return [
    `Made a draft of ${name} in ${relative}${origin === null ? "" : `, from ${publishedSkillSource(origin.url, origin.path, origin.commit)}`}. No host reads it, and nothing is recorded.`,
    `The planner fits it to tmb and to the project's hosts and gives it a test case; then the user runs \`${installCommandOf(name)}\`.`,
  ].join("\n");
}

/** What a restore copied, and what it left with what settles it. */
function restoreLines({ restored, left, unrestorable }: SkillRestoreResult, adviceFor: (name: string, folder: string) => string): string {
  const lines = [
    ...restored.map(({ name, copied, reinstalled }) => `Restored ${name}${copied.length === 0 ? "" : ` into ${copied.join(", ")}`}${reinstalled ? " (installed again)" : ""}.`),
    ...left.map(({ name, folder }) => `Left ${folder}: its files are not the approved ones of ${name}; ${adviceFor(name, folder)}.`),
    ...unrestorable.map(({ name, source, reason, folders = [], error }) => {
      if (reason === "failed") return `Could not restore ${name}: ${error}`;
      if (reason === "undecided") return `Could not restore ${name}: nothing tells which of ${folders.join(" and ")} is the copy an older tmb installed; ${undecidedAdvice(name, folders)}.`;
      const why = reason === "no_hash" ? "an older tmb installed it and recorded no hash of its files" : "no copy has the approved files";
      // Its approved files are the fitted ones, which its commit does not hold.
      const origin = publishedSourceOf(source ?? "");
      const next = origin === null ? "" : `make the draft again with \`${draftCommandOf(origin)}\` and fit it, then `;
      return `Could not restore ${name}: ${why}; ${next}the user runs \`${installCommandOf(name)}\` again.`;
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

const INSTALL_OPTIONS = { role: { type: "string", multiple: true }, from: { type: "string" }, path: { type: "string" }, commit: { type: "string" } } as const;

/**
 * True when `argv` is a `skill install --from`, which is refused whoever runs it: the gate then asks
 * no yes, so an agent, too, reads which command to run in its place.
 */
export function isRefusedSkillInstall(argv: readonly string[]): boolean {
  const [command, action, ...rest] = argv;
  if (command !== "skill" || action !== "install") return false;
  try {
    return parseWithJson(rest, INSTALL_OPTIONS).values.from !== undefined;
  } catch (error) {
    if (error instanceof UsageError) return false;
    throw error;
  }
}

/** The newest scores any host's evaluator holds for the skill `name`. */
function lastScores(projectDir: string, name: string): SkillEvalScores | null {
  const scores = HOST_ADAPTERS.flatMap((adapter) => adapter.evaluateSkill?.lastScores?.(projectDir, name) ?? []);
  return scores.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
}

/** What the user approves beside the folders: where the files come from, the roles and the last evaluation. */
function installPlanLines(projectDir: string, { name, roles, from, draft, hash, origin }: SkillInstallReading): string[] {
  const scores = lastScores(projectDir, name);
  const changed = scores !== null && scores.sha256 !== null && scores.sha256 !== hash;
  const evaluated =
    scores === null
      ? "none, so it has no scores"
      : `${scores.withSkill.toFixed(2)} with the skill, ${scores.withoutSkill.toFixed(2)} without it, in the run of ${scores.startedAt}${changed ? "; the files have changed since that run" : ""}`;
  return [
    `Files: ${draft ? "the draft in " : ""}${from}`,
    `Origin: ${origin === null ? "written in the project" : publishedSkillSource(origin.url, origin.path, origin.commit)}`,
    ...(draft && origin !== null ? [`  as ${originPath(name)} says; if the draft was written in the project instead, delete ${originPath(name)} first`] : []),
    `Roles: ${roles.join(", ")}`,
    `Last evaluation: ${evaluated}`,
  ];
}

/** What a remove deletes and what it keeps, each folder on its line. */
function removalPlanLines({ name, hashed, deletes, keeps }: SkillRemovalReading, folderLine: (relative: string) => string): string[] {
  const there = deletes.filter(({ contents }) => contents !== null).map(({ folder }) => folderLine(folder));
  const heading = hashed
    ? `Removing ${name} deletes each of these folders, whose files are as you approved them:`
    : `Removing ${name} deletes each of these folders as it is: an older tmb recorded no hash of the files, so nothing tells whether they were edited since:`;
  return [
    ...(there.length === 0 ? [`Removing ${name} deletes no folder.`] : [heading, ...there]),
    ...(keeps.length === 0 ? [] : ["It keeps:", ...keeps.map(({ folder, reason }) => `${folderLine(folder)}: ${reason === "edited" ? "edited since you approved it" : "tmb's record does not hold it"}`)]),
  ];
}

/** The lines before the user's yes to `skill install` or `skill remove`, with the one reading they are made from, which the yes covers. */
export type SkillPlan = { lines: string[]; approved: Approved; published: boolean };

/**
 * What the call `argv`, a `skill install` or `skill remove`, would do: each folder it writes to, deletes
 * or keeps, with the hosts that read it, and for an install what is approved. Null when there is no such
 * plan, as with no record, no host, no skill to take or files that fail the check: the command then
 * refuses in its own words.
 */
export function skillPlan(cwd: string, argv: readonly string[], adapters: readonly HostAdapter[] = HOST_ADAPTERS): SkillPlan | null {
  const [, action, ...rest] = argv;
  try {
    const { values, positionals } = parseWithJson(rest, action === "install" ? INSTALL_OPTIONS : {});
    const [name] = positionals;
    if (name === undefined) return null;
    const projectDir = projectRootOf(cwd);
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) return null;
    try {
      const readers = skillReaders(opened.store, adapters);
      if (readers.length === 0) return null;
      const hosts = readers.map(({ skills }) => skills);
      const targets = skillTargets(hosts, projectDir, name);
      const folderLine = (relative: string) => {
        const reading = targets.find((target) => target.relative === relative)?.hosts ?? [];
        const names = readers.filter(({ skills }) => reading.includes(skills)).map((reader) => reader.name);
        return `  ${relative}  (${names.length === 0 ? "read by no host set up" : `read by ${names.join(", ")}`})`;
      };
      if (action === "remove") {
        const approved = readSkillRemoval(opened.store, hosts, projectDir, name);
        return { lines: removalPlanLines(approved, folderLine), approved, published: approved.published };
      }
      const roles = "role" in values && Array.isArray(values.role) ? values.role : [];
      const approved = readSkillInstall(opened.store, hosts, projectDir, name, roles);
      return { lines: [`Installing ${name} puts the same files in each of these folders:`, ...approved.folders.map(folderLine), ...installPlanLines(projectDir, approved)], approved, published: approved.origin !== null };
    } finally {
      opened.store.close();
    }
  } catch (error) {
    if (error instanceof ValueError || error instanceof UsageError) return null;
    throw error;
  }
}

export class SkillCommand extends ParsedCommand<SkillRequest> {
  readonly name = "skill";
  readonly summary = "List, vet, draft, install, restore and remove the project's skills";
  readonly listing = listed("Project");
  override readonly actions = ["list", "vet", "draft", "install", "restore", "remove"] as const;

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
                            commit, files and allowed-tools, with the draft command pinned to
                            that commit; records nothing
  tmb skill draft --from <git url> [--path <folder>] --commit <sha>
                            Copy a published skill at that commit into ${SKILL_DRAFTS_DIR}/<name>,
                            which no host reads, for the planner to fit; records nothing
  tmb skill draft <name>    Copy an installed skill's approved files into ${SKILL_DRAFTS_DIR}/<name>, a
                            published one's with its origin, to change it there and install it
                            again; records nothing
  tmb skill install <name> --role <role> [--role <role>...]
                            Check the skill's draft in ${SKILL_DRAFTS_DIR}/<name>, copy it into the
                            skill folder of every host set up, attach it to the roles and delete
                            the draft; a published skill is kept out of git. With no draft, an
                            installed skill's roles are replaced, and an edit made to one copy is
                            approved and copied to the others. Refused when anything it showed
                            changed before the yes (the user only, on a terminal)
  tmb skill restore         Copy each installed skill into the skill folders that lack it, as
                            after a host is added; copies only files the user approved, so it
                            asks no yes, and changes no folder that is there
  tmb skill remove <name>   Delete each copy tmb holds and mark the skill removed; a copy edited
                            since it was approved is kept and named. The copy of an older tmb
                            that recorded no hash is deleted as it is, which the lines before
                            the yes say; when several folders differ, all are kept (the user only, on a terminal)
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
      case "draft": {
        const { values, positionals } = parseWithJson(rest, { from: { type: "string" }, path: { type: "string" }, commit: { type: "string" } });
        const [name, ...extra] = positionals;
        if (values.from === undefined) {
          if (name === undefined || extra.length > 0) throw new UsageError("skill draft needs the name of one installed skill, or --from <git url> for a published one; a new skill is drafted by writing its folder");
          if (values.path !== undefined || values.commit !== undefined) throw new UsageError("skill draft takes --path and --commit with --from <git url> only; an installed skill's draft is made from its approved copy");
          return { action, from: { installed: name }, json: values.json === true };
        }
        if (name !== undefined) throw new UsageError("skill draft takes no skill name with --from; it reads the name from the source's SKILL.md");
        if (values.commit === undefined) throw new UsageError("skill draft needs --commit <sha>, the commit `skill vet` printed, so the draft is pinned to what was vetted");
        return { action, from: { url: values.from, commit: values.commit, ...(values.path === undefined ? {} : { path: values.path }) }, json: values.json === true };
      }
      case "install": {
        const { values, positionals } = parseWithJson(rest, INSTALL_OPTIONS);
        if (values.from !== undefined) {
          const draft = draftCommandOf({ url: values.from, ...(values.path === undefined ? {} : { path: values.path }), ...(values.commit === undefined ? {} : { commit: values.commit }) });
          throw new UsageError(`skill install takes no --from: a published skill is never installed directly. Make a draft of it with \`${draft}\`; the planner fits the draft first, then the user installs it by its name`);
        }
        if (values.path !== undefined || values.commit !== undefined) throw new UsageError("skill install takes no --path or --commit; `skill draft` does");
        const [name, ...extra] = positionals;
        if (name === undefined || extra.length > 0) throw new UsageError("skill install needs one skill name");
        const roles = values.role ?? [];
        if (roles.length === 0) throw new UsageError("skill install needs --role <role>, once for each role the skill is attached to, so no skill is left unused");
        return { action, name, roles, json: values.json === true };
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

  protected execute(request: SkillRequest, approved: Approved | null): number {
    const projectDir = projectRootOf(this.context.cwd());
    const { output } = this.context;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      output.err(cannotOpenLine(projectDir, opened.error));
      return 1;
    }
    try {
      return this.respond(opened.store, projectDir, request, approved);
    } catch (error) {
      if (!(error instanceof ValueError)) throw error;
      output.err(`tmb skill: ${error.message}`);
      return 1;
    } finally {
      opened.store.close();
    }
  }

  private respond(store: Store, projectDir: string, request: SkillRequest, approved: Approved | null): number {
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
    if (request.action === "draft") {
      const draft = "installed" in request.from ? draftInstalledSkill(store, hosts, projectDir, request.from.installed) : draftPublishedSkill(hosts, projectDir, request.from);
      print({ name: draft.name, folder: draft.relative, origin: draft.origin }, draftLines(draft));
      return 0;
    }
    if (request.action === "restore") {
      const result = restoreSkills(store, hosts, projectDir, HUMAN);
      print(result, restoreLines(result, (name, folder) => skillFolderAdvice(store, hosts, projectDir, name, folder)));
      this.writeAgentFiles(store, projectDir, request.json);
      return result.left.length === 0 && result.unrestorable.length === 0 ? 0 : 1;
    }
    if (request.action === "install") {
      const { skill, draftLeft } = installSkill(store, hosts, projectDir, request.name, request.roles, approved?.action === "install" ? approved : null, HUMAN);
      print(skill, `Installed ${skill.name}.\n${skillLine(skill)}`);
      if (draftLeft !== null) output.err(`tmb skill: ${skill.name} is installed, but its draft was not deleted: ${draftLeft}. Delete ${SKILL_DRAFTS_DIR}/${skill.name} and what is beside it.`);
      this.writeAgentFiles(store, projectDir, request.json);
      return 0;
    }
    const shown = approved?.action === "remove" ? approved : null;
    const removal = removeSkill(store, hosts, projectDir, request.name, shown, HUMAN);
    if (removal.removed) {
      print(removal, removalLines(request.name, removal, shown?.published === true));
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
