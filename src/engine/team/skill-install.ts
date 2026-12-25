// `tmb skill install` (trustmybot/tmb#112): the one way a skill is placed in the hosts' folders and
// recorded, after the user's yes, which covers what the reading made before it said and nothing else.
// Its files are those of its draft; with no draft, those that are in a host's folder, as for new roles
// or an edit made to a copy. Files the user approves for the first time, or edited since, pass the
// skill check first.
import path from "node:path";
import { type Actor, type Extension, type Store, ValueError } from "../record/index.ts";
import { attachableRoles, heldFolders, moveAwayStep, notAsShown, PROJECT_SKILL_SOURCE, type ProjectSkill, recordInstalled, refuseHeldName, sha256Of, shownSource, skillInForce, skillNameOf, undecidedFolders, withAttachment, withFolders } from "./project-skills.ts";
import { draftCommandOf, publishedSkillSource, publishedSourceOf, type SkillOrigin } from "./published-skills.ts";
import { checkSkillFolder } from "./skill-check.ts";
import { contentsHash, copyFolder, exactFilesHash, filesHash, hashOnDisk, isFile, isLink, isThere, placeCopies, type ProjectSkillHost, refuseUnreadable, resolvedPlace, type SkillTarget, skillTargets } from "./skill-copies.ts";
import { deleteSkillDraft, originPath, SKILL_DRAFTS_DIR, type SkillDraft, skillDraftOf } from "./skill-drafts.ts";

/** What an install would do, from one reading of the record and the disk: the lines before the user's yes are made from it. */
export type SkillInstallReading = {
  action: "install";
  name: string;
  roles: string[];
  /** The folder the files are copied from, relative to the project, with `/` separators. */
  from: string;
  draft: boolean;
  /** The hash of its files. */
  hash: string;
  /** Their `exactFilesHash`, which tells what the recorded hash does not. */
  exact: string;
  /** The folders that hold these files afterwards. */
  folders: string[];
  /** Those of them that are there already, each with the hash of all it holds. */
  there: { folder: string; contents: string | null }[];
  /** The path that `from` and each of `folders` resolves to, so that no link sends a copy or a delete elsewhere. */
  places: string[];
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
 * which is the edit the user now approves. Only a folder the record holds can be an edit. Refuses any
 * other disagreement.
 */
function inPlaceSource({ name, targets, held, approved, holding }: Standing, hosts: readonly ProjectSkillHost[], projectDir: string): { relative: string; folder: string; hash: string } {
  const undecided = held === null || approved !== null ? [] : undecidedFolders(held, targets);
  if (undecided.length > 0) throw new ValueError(`${undecided.join(" and ")} hold different files, and an older tmb did not record which it installed; ${moveAwayStep(undecided)}, then install again`);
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
  const copies = approved === null ? holders : holders.filter(({ relative, hash }) => hash === approved || holding.includes(relative));
  if (copies.length === 0) {
    const [first, ...more] = holders.map(({ relative }) => relative);
    const which = more.length === 0 ? `${first} is there already with other files, and tmb's record does not hold it; move it away` : `${[first, ...more].join(" and ")} are there already with other files, and tmb's record holds none of them; ${moveAwayStep([first!, ...more])}`;
    throw new ValueError(`${which}, then install again`);
  }
  const edited = approved === null ? [] : copies.filter(({ hash }) => hash !== approved);
  const source = new Set(copies.map(({ hash }) => hash)).size === 1 ? copies[0]! : edited.length === 1 ? edited[0]! : null;
  if (source === null) throw new ValueError(`${copies.map(({ relative }) => relative).join(" and ")} hold different files, so tmb cannot tell which to install; keep the files you want in one of them, delete the others, then install again`);
  // A broken row vouches for no other files: they may be the user's own by now, not the published skill's.
  if (isPublished(held) && held!.state !== "installed" && source.hash !== approved) throw new ValueError(`${source.relative} is there already and no installed skill holds it; move it away, then install again`);
  return source;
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

/** The folders of the hosts and of the record that are there, each once. */
const foldersThere = ({ targets, holding }: Standing, projectDir: string) => withFolders(targets.map(({ relative }) => relative), holding).filter((relative) => isThere(copyFolder(projectDir, relative)));

/** An install read and checked in full, with nothing changed yet. */
type Prepared = {
  reading: SkillInstallReading;
  standing: Standing;
  folder: string;
  there: string[];
  replace: string[];
  /** Records the skill, with the files placed. */
  record: (files: { sha256: string; copies: string[] }, actor: Actor) => ProjectSkill;
};

function readingOf(standing: Standing, projectDir: string, there: readonly string[], replace: readonly string[], install: Pick<SkillInstallReading, "roles" | "from" | "draft" | "hash" | "exact" | "origin">): SkillInstallReading {
  const same = there.filter((relative) => replace.includes(copyFolder(projectDir, relative)) || hashOnDisk(copyFolder(projectDir, relative)) === install.hash);
  const folders = withFolders(standing.targets.map(({ relative }) => relative), same);
  return {
    action: "install",
    name: standing.name,
    ...install,
    folders,
    there: same.map((folder) => ({ folder, contents: contentsHash(copyFolder(projectDir, folder)) })),
    places: [install.from, ...folders].map((folder) => resolvedPlace(copyFolder(projectDir, folder))),
  };
}

/** Whether files that are in a host's folder are to pass the check: new to the record, or not the ones it vouches for. */
function needsCheck({ held, approved }: Standing, hash: string): boolean {
  if (held === null) return true;
  // An older build's row has no hash, and nothing says that its files were edited.
  return approved === null ? held.state !== "installed" : hash !== approved;
}

function prepareInPlace(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, standing: Standing, roles: string[]): Prepared {
  const { name, targets, held } = standing;
  const source = inPlaceSource(standing, hosts, projectDir);
  if (needsCheck(standing, source.hash)) checkSkillFolder(projectDir, source.relative, { testCase: held === null, filesOnly: true });
  const there = foldersThere(standing, projectDir);
  const replace = copiesToReplace(standing, projectDir, source.hash, there, targets.map(({ relative }) => relative));
  const reading = readingOf(standing, projectDir, there, replace, { roles, from: source.relative, draft: false, hash: source.hash, exact: exactFilesHash(source.folder), origin: originOfRow(held) });
  const record: Prepared["record"] = (files, actor) =>
    recordInstalled(store, held, { name, source: held === null ? PROJECT_SKILL_SOURCE : held.source, attachments: held === null ? [{ roles, ...files }] : withAttachment(held, { roles, ...files }) }, actor);
  return { reading, standing, folder: source.folder, there, replace, record };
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
  if (origin !== null && held?.source === PROJECT_SKILL_SOURCE) {
    throw new ValueError(`${name} is held already by a project skill, and ${originPath(name)} says the draft is a published one; delete ${originPath(name)} if you wrote the draft in the project, or remove the installed skill first with \`skill remove ${name}\``);
  }
  refuseHeldName(store, name, source);
  return source;
}

function prepareDraft(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, standing: Standing, draft: SkillDraft, roles: string[]): Prepared {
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
  const reading = readingOf(standing, projectDir, there, replace, { roles, from: relative, draft: true, hash, exact: exactFilesHash(folder), origin });

  const record: Prepared["record"] = (files, actor) => {
    const patch = { roles, ...(origin === null ? {} : { commit: origin.commit }), ...files };
    const attachments = held === null ? [patch] : withAttachment(held, patch);
    return store.transaction(() => {
      const moved = held !== null && held.source !== source;
      if (moved) store.markExtensionRemoved(held.id, actor);
      return recordInstalled(store, moved ? null : held, { name, source, attachments }, actor);
    });
  };
  return { reading, standing, folder, there, replace, record };
}

function prepare(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, roles: readonly string[]): Prepared {
  const skill = skillNameOf(name);
  const attached = attachableRoles(store, roles);
  return refuseUnreadable(projectDir, () => {
    const standing = standingOf(store, hosts, projectDir, skill);
    const draft = skillDraftOf(projectDir, skill);
    return draft === null ? prepareInPlace(store, hosts, projectDir, standing, attached) : prepareDraft(store, hosts, projectDir, standing, draft, attached);
  });
}

/** Copies the approved files into each folder that lacks them, then records the folders that hold them. */
function place({ reading, standing: { targets }, folder, there, replace, record }: Prepared, projectDir: string, actor: Actor): ProjectSkill {
  const { hash, exact, origin } = reading;
  const add = targets.filter(({ relative }) => !there.includes(relative)).map((target) => target.folder);
  const joined = there.map((relative) => copyFolder(projectDir, relative));
  const copies = withFolders(targets.map(({ relative }) => relative), there);
  return placeCopies({ projectDir, from: folder, hash, exact, add, replace, joined, keepOutOfGit: origin !== null }, () => record({ sha256: hash, copies }, actor));
}

/** Reads and checks what an install of `name` for `roles` would do, changing nothing. Refuses as the install does. */
export function readSkillInstall(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, roles: readonly string[]): SkillInstallReading {
  return prepare(store, hosts, projectDir, name, roles).reading;
}

/** What each part of a reading is called in the refusal of one that changed. */
const SHOWN_PARTS = {
  name: "the name",
  hash: "the files",
  exact: "the files",
  from: "the folder the files come from",
  draft: "the folder the files come from",
  origin: "the origin",
  roles: "the roles",
  folders: "the folders",
  there: "a folder",
  places: "the path a folder resolves to",
} as const;

function refuseChanged(now: SkillInstallReading, shown: SkillInstallReading | null): void {
  if (shown === null) throw notAsShown(now.name, null);
  for (const part of Object.keys(SHOWN_PARTS) as (keyof typeof SHOWN_PARTS)[]) {
    if (JSON.stringify(now[part]) !== JSON.stringify(shown[part])) throw notAsShown(now.name, SHOWN_PARTS[part]);
  }
}

/**
 * Installs the skill `name` in each folder `hosts` read it from and attaches it to `roles`: from its
 * draft, which is deleted once the record holds the skill, or with none from a host's folder. `shown`
 * is the reading the user said yes to: when anything in it differs by now, or nothing was shown, the
 * install is refused. Unedited copies make way; an edited copy, a folder with other files that the
 * record does not hold, tmb's mark, an unknown role, a name another source holds and files that fail
 * the skill check are refused. A refused or failed install records nothing, takes back what it copied
 * and leaves the draft as it was.
 */
export function installSkill(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, roles: readonly string[], shown: SkillInstallReading | null, actor: Actor): SkillInstall {
  const prepared = prepare(store, hosts, projectDir, name, roles);
  refuseChanged(prepared.reading, shown);
  const skill = place(prepared, projectDir, actor);
  if (!prepared.reading.draft) return { skill, draftLeft: null };
  try {
    deleteSkillDraft(projectDir, prepared.reading.name);
    return { skill, draftLeft: null };
  } catch (error) {
    return { skill, draftLeft: error instanceof Error ? error.message : String(error) };
  }
}
