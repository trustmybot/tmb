// The record's extensions checked against the disk (trustmybot/tmb#437): broken rows, installed
// project skills whose skill file is gone, and skill folders or agent files the record does not
// hold, which no work is routed to. It reads only and is a warning at most.
import path from "node:path";
import { extensionDrift, foldersWithoutSkillFile, hostsSetUp, type ExtensionDiskHost, isMissingDetail, noDrift, PROJECT_SKILL_SOURCE, type ProjectSkillHost, publishedSourceOf, type Settings, shellWord, shownSource, SKILLS, type Store, undecidedSkills } from "../../../engine/index.ts";
import { skillFolderAdvice, undecidedAdvice } from "../skill-advice.ts";
import type { DoctorEnv, Finding } from "./types.ts";
import { finding, plural } from "./use.ts";

const CHECK = "extensions";

const SHIPPED_SKILLS: ReadonlySet<string> = new Set(SKILLS.map((skill) => skill.name));

/** The skill and agent folders of each host set up in the project whose adapter knows both. */
function diskHostsOf(env: DoctorEnv, settings: Settings): ExtensionDiskHost[] {
  return hostsSetUp(settings).flatMap((id) => {
    const adapter = env.adapters.find((candidate) => candidate.id === id);
    if (adapter?.projectSkills === undefined || adapter.teamFiles === undefined) return [];
    return [{ skills: adapter.projectSkills, files: adapter.teamFiles }];
  });
}

/** The vet command for a published skill's recorded source, `<url>#<path>@<sha>`, at its commit, quoted as vet's draft line is. */
function vetCommandOf(tmb: string, source: string): string {
  const from = publishedSourceOf(source);
  if (from === null) return `${tmb} skill vet --from <git url>`;
  return `${tmb} skill vet --from ${shellWord(from.url)}${from.path === "" ? "" : ` --path ${shellWord(from.path)}`} --ref ${from.commit}`;
}

/**
 * What settles a broken skill row. One marked for its missing skill file whose folder is there gets the
 * step of that folder. Else a project skill is restored and installed again; a published one is
 * removed, then vetted again at its source, as its folder may hold other files by now.
 */
function brokenSkillAdvice(tmb: string, store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, detail: string | null): string {
  const folders = isMissingDetail(detail) ? foldersWithoutSkillFile(hosts, projectDir, name) : [];
  if (folders.length > 0) return folders.map((folder) => skillFolderAdvice(store, hosts, projectDir, name, folder)).join("; ");
  const row = store.listExtensions({ kind: "skill", state: "broken" }).find((extension) => extension.name === name);
  const source = (row === undefined ? null : shownSource(row)) ?? PROJECT_SKILL_SOURCE;
  if (source === PROJECT_SKILL_SOURCE) return `restore it and run \`${tmb} skill install ${name} --role <role>\`, or run \`${tmb} skill remove ${name}\``;
  return `it is the published skill from ${source}: run \`${tmb} skill remove ${name}\`, then \`${vetCommandOf(tmb, source)}\` and the draft command it prints`;
}

/** Names each place the record and the disk disagree, for each host set up, with what settles it; ok when they agree. */
export function extensionsCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding {
  const hosts = diskHostsOf(env, settings);
  // With no host that knows its folders, only the rows the record holds alone are checked.
  const drifts = (hosts.length === 0 ? [null] : hosts).map((host) => {
    const drift = extensionDrift(store, projectDir, host);
    // A folder named as a skill of tmb's own is a host file: that check names it and what settles it.
    return { ...drift, untrackedSkills: drift.untrackedSkills.filter(({ name }) => !SHIPPED_SKILLS.has(name)) };
  });
  const readers = hosts.map(({ skills }) => skills);
  const undecided = undecidedSkills(store, readers, projectDir);
  if (undecided.length === 0 && drifts.every(noDrift)) return finding(CHECK, { status: "ok", summary: "the record's extensions and the files on disk agree" });
  const tmb = env.program.name;
  const shown = (file: string) => path.relative(projectDir, file);
  const folderAdvice = (name: string, folder: string) => skillFolderAdvice(store, readers, projectDir, name, shown(folder).split(path.sep).join("/"));
  const missingAdvice = (name: string, file: string) =>
    foldersWithoutSkillFile(readers, projectDir, name).includes(shown(path.dirname(file)).split(path.sep).join("/")) ? folderAdvice(name, path.dirname(file)) : `run \`${tmb} skill restore\``;
  // A broken row is the record's own, so each host's check names it: it is listed once.
  const details = [
    ...undecided.map(({ name, folders }) => `nothing tells which of ${folders.join(" and ")} is the copy of ${name} that an older tmb installed: ${undecidedAdvice(name, folders)}`),
    ...new Set(
      drifts.flatMap((drift) => [
        ...drift.missingSkills.map(({ name, file }) => `project skill ${name} is installed but ${shown(file)} is missing: ${missingAdvice(name, file)}, or run \`${tmb} skill remove ${name}\``),
        ...drift.editedSkills.map(({ name, file }) => `skill ${name} in ${shown(file)} differs from the approved files: ${folderAdvice(name, file)}`),
        ...drift.broken.map(({ kind, name, detail }) => `${kind.replace("_", " ")} ${name} is recorded as broken${detail === null ? "" : `: ${detail}`}${kind === "skill" ? `; ${brokenSkillAdvice(tmb, store, readers, projectDir, name, detail)}` : ""}`),
        ...drift.untrackedSkills.map(({ name, file }) => `${shown(file)} is a project skill the record does not hold, so no work is routed to it: run \`${tmb} skill install ${name} --role <role>\`, or delete the folder`),
        ...drift.untrackedAgents.map(({ name, file }) => `${shown(file)} is an agent file tmb did not write and no created role names, so no work is routed to it: have the planner create the ${name} role with team_role_create, or delete the file`),
      ]),
    ),
  ];
  return finding(CHECK, {
    status: "warn",
    summary: `${plural(details.length, "place")} where the record's extensions and the files on disk disagree`,
    details,
    fix: { say: "each line says what settles it; tmb changes none of these files itself" },
  });
}
