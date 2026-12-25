// `tmb skill install` (trustmybot/tmb#112): the one way a skill is placed in the hosts' folders and
// recorded, after the user's yes. Its files are those of its draft; with no draft, those that are in a
// host's folder, as for new roles or an edit made to a copy. Files the user approves for the first
// time, or edited since, pass the skill check first.
import path from "node:path";
import { type Actor, type Extension, type Store, ValueError } from "../record/index.ts";
import { attachableRoles, heldFolders, PROJECT_SKILL_SOURCE, type ProjectSkill, recordInstalled, refuseHeldName, sha256Of, shownSource, skillInForce, skillNameOf, withAttachment, withFolders } from "./project-skills.ts";
import { draftCommandOf, publishedSkillSource, publishedSourceOf, type SkillOrigin } from "./published-skills.ts";
import { checkSkillFolder } from "./skill-check.ts";
import { copyFolder, filesHash, hashOnDisk, isFile, isLink, isThere, placeCopies, type ProjectSkillHost, type SkillTarget, skillTargets } from "./skill-copies.ts";
import { deleteSkillDraft, SKILL_DRAFTS_DIR, type SkillDraft, skillDraftOf } from "./skill-drafts.ts";

/** What an install of a skill takes its files from, for the lines before the user's yes. */
export type SkillInstallSource = {
  /** The folder the files are copied from, relative to the project, with `/` separators. */
  relative: string;
  folder: string;
  draft: boolean;
  /** Where a published skill came from; null for one written in the project. */
  origin: SkillOrigin | null;
};

/** An installed skill, and the error that kept its draft from being deleted, if one did. */
export type SkillInstall = { skill: ProjectSkill; draftLeft: string | null };

/** What the record and the hosts' folders hold of a skill before an install. */
type Standing = {
  name: string;
  targets: SkillTarget[];
  /** The skill's row in force, whatever its source. */
  held: Extension | null;
  /** The approved hash on it. */
  approved: string | null;
  /** The folders it holds copies in. */
  holding: string[];
};

function standingOf(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string): Standing {
  const targets = skillTargets(hosts, projectDir, name);
  const held = skillInForce(store, name) ?? null;
  return { name, targets, held, approved: held === null ? null : sha256Of(held), holding: held === null ? [] : heldFolders(held, targets) };
}

const isPublished = (row: Extension | null) => row !== null && row.source !== PROJECT_SKILL_SOURCE;

const originOfRow = (row: Extension | null): SkillOrigin | null => (row === null ? null : publishedSourceOf(shownSource(row) ?? ""));

function refuseTmbSkill(hosts: readonly ProjectSkillHost[], projectDir: string, file: string): void {
  if (hosts.some((host) => host.isTmbSkill(file))) throw new ValueError(`${path.relative(projectDir, file)} carries tmb's mark, so it is one of tmb's own skills, which tmb installs itself; a project skill is written without the mark under another name`);
}

/**
 * The host's folder an install with no draft takes the files from, with their hash: the one that holds
 * the skill, any of several that hold the same files, or the one that differs from the approved hash,
 * which is the edit the user now approves. Refuses any other disagreement.
 */
function inPlaceSource({ name, targets, held, approved }: Standing, hosts: readonly ProjectSkillHost[], projectDir: string): { relative: string; folder: string; hash: string } {
  const holders = targets
    .filter(({ file }) => isFile(file))
    .map(({ relative, folder, file }) => {
      refuseTmbSkill(hosts, projectDir, file);
      return { relative, folder, hash: filesHash(folder) };
    });
  if (holders.length === 0) {
    const origin = originOfRow(held);
    const next = origin === null ? `write the skill in ${SKILL_DRAFTS_DIR}/${name} first, then install it` : `make the draft again with \`${draftCommandOf(origin)}\`, then install it`;
    throw new ValueError(`there is no ${targets.map(({ file }) => path.relative(projectDir, file)).join(" or ")}, and no draft of ${name}; ${next}`);
  }
  const edited = approved === null ? [] : holders.filter(({ hash }) => hash !== approved);
  const source = new Set(holders.map(({ hash }) => hash)).size === 1 ? holders[0]! : edited.length === 1 ? edited[0]! : null;
  if (source === null) throw new ValueError(`${holders.map(({ relative }) => relative).join(" and ")} hold different files, so tmb cannot tell which to install; keep the files you want in one of them, delete the others, then install again`);
  // A broken row vouches for no other files: they may be the user's own by now, not the published skill's.
  if (isPublished(held) && held!.state !== "installed" && source.hash !== approved) throw new ValueError(`${source.relative} is there already and no installed skill holds it; move it away, then install again`);
  return source;
}

/** The files an install of `name` would take, read before the user's yes. Refuses as the install does when no folder holds them. */
export function skillInstallSource(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string): SkillInstallSource {
  const skill = skillNameOf(name);
  const draft = skillDraftOf(projectDir, skill);
  if (draft !== null) return { relative: draft.relative, folder: draft.folder, draft: true, origin: draft.origin };
  const standing = standingOf(store, hosts, projectDir, skill);
  const { relative, folder } = inPlaceSource(standing, hosts, projectDir);
  return { relative, folder, draft: false, origin: originOfRow(standing.held) };
}

/**
 * The folders whose files make way for those with the hash `hash`: each unedited copy the record holds.
 * Refuses a folder of `mustMatch` that is there with other files.
 */
function copiesToReplace({ holding, approved }: Standing, projectDir: string, hash: string, there: readonly string[], mustMatch: readonly string[]): string[] {
  const replace: string[] = [];
  for (const relative of there) {
    const folder = copyFolder(projectDir, relative);
    const found = hashOnDisk(folder);
    if (found === hash) continue;
    if (holding.includes(relative) && found !== null && found === approved && !isLink(folder)) replace.push(folder);
    else if (mustMatch.includes(relative)) throw new ValueError(`${relative} is there already with other files, and is no unedited copy of tmb's; move it away, then install again`);
  }
  return replace;
}

type Files = { from: string; hash: string; there: string[]; replace: string[]; published: boolean };

/** Copies the approved files into each folder that lacks them, then runs `record` with the folders that hold them. */
function place<T>({ targets }: Standing, projectDir: string, { from, hash, there, replace, published }: Files, record: (files: { sha256: string; copies: string[] }) => T): T {
  const add = targets.filter(({ folder }) => !isThere(folder)).map(({ folder }) => folder);
  const copies = withFolders(targets.map(({ relative }) => relative), there);
  return placeCopies({ projectDir, from, add, replace, keepOutOfGit: published }, () => record({ sha256: hash, copies }));
}

/** The folders of the hosts and of the record that are there, each once. */
const foldersThere = ({ targets, holding }: Standing, projectDir: string) => withFolders(targets.map(({ relative }) => relative), holding).filter((relative) => isThere(copyFolder(projectDir, relative)));

function installInPlace(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, standing: Standing, roles: string[], actor: Actor): ProjectSkill {
  const { name, targets, held, approved } = standing;
  const source = inPlaceSource(standing, hosts, projectDir);
  if (source.hash !== approved) checkSkillFolder(projectDir, source.relative, { testCase: held === null, filesOnly: true });
  const there = foldersThere(standing, projectDir);
  const replace = copiesToReplace(standing, projectDir, source.hash, there, targets.map(({ relative }) => relative));
  return place(standing, projectDir, { from: source.folder, hash: source.hash, there, replace, published: isPublished(held) }, (files) =>
    recordInstalled(store, held, { name, source: held === null ? PROJECT_SKILL_SOURCE : held.source, attachments: held === null ? [{ roles, ...files }] : withAttachment(held, { roles, ...files }) }, actor),
  );
}

/**
 * The source a draft's row has. A row in force keeps its own when it is the draft's, credentials an
 * older tmb recorded included; the same published skill at another commit gets a new one. Any other
 * source that holds the name is refused.
 */
function sourceOfDraft(store: Store, { name, origin }: SkillDraft, held: Extension | null): string {
  const source = origin === null ? PROJECT_SKILL_SOURCE : publishedSkillSource(origin.url, origin.path, origin.commit);
  const before = originOfRow(held);
  if (origin !== null && before !== null && before.url === origin.url && before.path === origin.path) return before.commit === origin.commit ? held!.source! : source;
  refuseHeldName(store, name, source);
  return source;
}

function installDraft(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, standing: Standing, draft: SkillDraft, roles: string[], actor: Actor): ProjectSkill {
  const { name, held, approved, holding } = standing;
  const { relative, folder, origin } = draft;
  if (isLink(folder)) throw new ValueError(`${relative} is a link; a draft is a folder of its own, so nothing outside it is copied`);
  const file = path.join(folder, "SKILL.md");
  if (isFile(file)) refuseTmbSkill(hosts, projectDir, file);
  const source = sourceOfDraft(store, draft, held);
  checkSkillFolder(projectDir, relative, { testCase: held === null, filesOnly: true });

  const there = foldersThere(standing, projectDir);
  // A project skill's copy may be the user's own files, the same as the draft's; a published one is only ever tmb's.
  const unheld = origin === null ? undefined : there.find((each) => !holding.includes(each) && (approved === null || hashOnDisk(copyFolder(projectDir, each)) !== approved));
  if (unheld !== undefined) throw new ValueError(`${unheld} is there already and no installed skill holds it; move it away, then install again`);
  const hash = filesHash(folder);
  const replace = copiesToReplace(standing, projectDir, hash, there, there);

  return place(standing, projectDir, { from: folder, hash, there, replace, published: origin !== null }, (files) => {
    const patch = { roles, ...(origin === null ? {} : { commit: origin.commit }), ...files };
    const attachments = held === null ? [patch] : withAttachment(held, patch);
    return store.transaction(() => {
      const moved = held !== null && held.source !== source;
      if (moved) store.markExtensionRemoved(held.id, actor);
      return recordInstalled(store, moved ? null : held, { name, source, attachments }, actor);
    });
  });
}

/**
 * Installs the skill `name` in each folder `hosts` read it from and attaches it to `roles`: from its
 * draft, which is deleted once the record holds the skill, or with none from a host's folder. Unedited
 * copies make way; an edited copy, a folder with other files that the record does not hold, tmb's mark,
 * an unknown role, a name another source holds and files that fail the skill check are refused. A
 * refused or failed install records nothing, takes back what it copied and leaves the draft as it was.
 */
export function installSkill(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, roles: readonly string[], actor: Actor): SkillInstall {
  const skill = skillNameOf(name);
  const attached = attachableRoles(store, roles);
  const standing = standingOf(store, hosts, projectDir, skill);
  const draft = skillDraftOf(projectDir, skill);
  if (draft === null) return { skill: installInPlace(store, hosts, projectDir, standing, attached, actor), draftLeft: null };
  const installed = installDraft(store, hosts, projectDir, standing, draft, attached, actor);
  try {
    deleteSkillDraft(projectDir, skill);
    return { skill: installed, draftLeft: null };
  } catch (error) {
    return { skill: installed, draftLeft: error instanceof Error ? error.message : String(error) };
  }
}
