// A published skill (trustmybot/tmb#112, docs/flows/4_EXTENDING.md "A published skill from git"): a
// folder holding a SKILL.md in a git repository. The Human vets it, which reads only, then installs
// it pinned to the commit the vet showed. tmb fetches it with git into a temporary folder, copies the
// folder into each host's project skill folder, keeps each copy out of git through
// `.git/info/exclude`, and records one `extensions` row whose source is `<url>#<path>@<sha>` and
// whose attachments hold the roles, the commit, a hash of the files and its copies. Where each
// folder goes and what tmb's mark is are the hosts', as for a project skill.
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitFailure, runGit, runningName, GIT_ENV, withoutCredentials } from "../platform/index.ts";
import { type Actor, type Extension, type Store, ValueError } from "../record/index.ts";
import {
  attachableRoles,
  heldFolders,
  isSkillName,
  PROJECT_SKILL_SOURCE,
  type ProjectSkill,
  recordInstalled,
  refuseHeldName,
  sha256Of,
  shellWord,
  skillNameOf,
  withFolders,
} from "./project-skills.ts";
import { copyFolder, filesHash, filesOf, hashOnDisk, isLink, isThere, placeCopies, type ProjectSkillHost, type SkillFileEntry, skillTargets } from "./skill-copies.ts";

/** Where a published skill is: its repository, the folder in it ("" for the root), and the commit. */
export type PublishedSkillSource = { url: string; path?: string; commit: string };

/** What a vet reports: nothing is recorded or copied. */
export type PublishedSkillVet = {
  /** How far tmb vouches for the source: `unlisted`, as no registry lists it. */
  tier: "unlisted";
  name: string;
  url: string;
  /** The folder in the repository; "" for its root. */
  path: string;
  /** The full sha the ref resolved to. */
  commit: string;
  files: SkillFileEntry[];
  /** The frontmatter's `allowed-tools` as written; null when it has none. */
  allowedTools: string | null;
  /** The install command, pinned to the commit; the Human names the roles. */
  install: string;
};

/** A full commit sha, SHA-1 or SHA-256, as an install is pinned to. */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** git never asks for a password on a terminal here: a source that needs one fails with git's error. */

/** The source an installed published skill is recorded under, with no credentials of its address. */
export function publishedSkillSource(url: string, folder: string, commit: string): string {
  return `${withoutCredentials(url)}#${folder}@${commit}`;
}

/** The repository's address, the folder in it and the commit of a recorded source; null for one that names none, such as a project skill's. */
export function publishedSourceOf(source: string): { url: string; path: string; commit: string } | null {
  const at = source.lastIndexOf("@");
  const hash = source.lastIndexOf("#", at);
  return at === -1 || hash === -1 ? null : { url: source.slice(0, hash), path: source.slice(hash + 1, at), commit: source.slice(at + 1) };
}

/** The command that installs the skill `name`, a published one from its source; the user names the roles. */
function installCommand(name: string, from: { url: string; path: string; commit: string } | null): string {
  const words = from === null ? [] : ["--from", shellWord(from.url), ...(from.path === "" ? [] : ["--path", shellWord(from.path)]), "--commit", from.commit];
  return [runningName(), "skill", "install", name, "--role", "<role>", ...words].join(" ");
}

/** The command that installs the skill `name` again from its recorded `source`. */
export function installCommandOf(name: string, source: string | null): string {
  return installCommand(name, source === null || source === PROJECT_SKILL_SOURCE ? null : publishedSourceOf(source));
}

function urlOf(url: string): string {
  const trimmed = url.trim();
  if (trimmed === "") throw new ValueError("a published skill needs the git url of its repository, as --from <url>");
  if (trimmed.startsWith("-")) throw new ValueError(`a git url does not start with "-", got ${JSON.stringify(url)}`);
  return trimmed;
}

/** The folder in the repository with `/` separators and no leading or trailing one; "" for the root. Refuses one that leaves the repository. */
function folderOf(folder: string | undefined): string {
  if (folder === undefined) return "";
  const parts = folder.replaceAll("\\", "/").split("/").filter((part) => part !== "" && part !== ".");
  if (folder.startsWith("/") || parts.includes("..")) throw new ValueError(`--path is a folder inside the repository, got ${JSON.stringify(folder)}`);
  return parts.join("/");
}

function commitOf(commit: string): string {
  const sha = commit.trim().toLowerCase();
  if (!FULL_SHA.test(sha)) throw new ValueError(`--commit is the full commit sha the vet printed, got ${JSON.stringify(commit)}`);
  return sha;
}

/**
 * Fetches `ref` of `url`, one commit deep, into the empty folder `dir`, checks it out, and returns
 * the full sha it resolved to. Refuses with git's error when the fetch fails.
 */
function fetchCommit(dir: string, url: string, ref: string): string {
  const env = { ...GIT_ENV, GIT_DIR: path.join(dir, ".git"), GIT_WORK_TREE: dir };
  const git = (args: string[], what: string) => {
    const result = runGit(dir, args, env);
    if (!result.ok) throw new ValueError(`${what} failed: ${gitFailure(result)}`);
    return result.stdout;
  };
  git(["init", "-q"], "preparing a folder to fetch into");
  git(["fetch", "-q", "--depth", "1", "--no-tags", url, ref], `fetching ${ref} from ${withoutCredentials(url)}`);
  const commit = git(["rev-parse", "--verify", "FETCH_HEAD^{commit}"], `resolving ${ref}`);
  git(["-c", "advice.detachedHead=false", "checkout", "-q", "--detach", commit], `checking out ${commit}`);
  return commit;
}

/** The frontmatter of a SKILL.md as YAML fields; refuses a file with none. */
function frontmatterOf(text: string, shown: string): Record<string, unknown> {
  const lines = text.split(/\r?\n/u);
  if (lines[0]?.trim() !== "---") throw new ValueError(`${shown} has no frontmatter; a skill opens with a --- line, its name and description, and a closing --- line`);
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) throw new ValueError(`${shown}'s frontmatter is not closed with a --- line`);
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(lines.slice(1, end).join("\n"));
  } catch (error) {
    throw new ValueError(`${shown}'s frontmatter is not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new ValueError(`${shown}'s frontmatter is not a set of \`key: value\` fields`);
  return parsed as Record<string, unknown>;
}

/** `allowed-tools` as written: a text as it is, a list as its items separated by spaces; null when absent. */
function allowedToolsOf(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map(String).join(" ");
  return String(value);
}

/**
 * Refuses a `--path` that is a link or goes through one: a committed link could point at a folder
 * outside the repository, whose files the vet would list and the install copy (Edge case 7).
 */
function refuseLinkedFolder(root: string, folder: string): void {
  const parts = folder === "" ? [] : folder.split("/");
  for (let index = 1; index <= parts.length; index += 1) {
    const shown = parts.slice(0, index).join("/");
    const full = path.join(root, ...parts.slice(0, index));
    if (isLink(full)) throw new ValueError(`${shown} is a link; --path names a folder of the repository itself, so nothing outside it is copied`);
    if (!existsSync(full)) return;
  }
}

type CheckedFolder = { name: string; files: SkillFileEntry[]; allowedTools: string | null; dir: string };

/**
 * Checks the fetched folder `folder` of the checkout `root`: it holds a SKILL.md whose frontmatter
 * name is a valid skill name and which carries no tmb mark.
 */
function checkFolder(root: string, folder: string, hosts: readonly ProjectSkillHost[]): CheckedFolder {
  const dir = path.join(root, folder);
  const shownDir = folder === "" ? "the repository's root" : folder;
  refuseLinkedFolder(root, folder);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new ValueError(`the repository has no folder ${shownDir} at this commit`);
  const realRoot = realpathSync(root);
  const realDir = realpathSync(dir);
  if (realDir !== realRoot && !realDir.startsWith(`${realRoot}${path.sep}`)) throw new ValueError(`${shownDir} lies outside the repository, so nothing of it is copied`);
  const skillFile = path.join(dir, "SKILL.md");
  const shown = folder === "" ? "SKILL.md" : `${folder}/SKILL.md`;
  if (!existsSync(skillFile) || !lstatSync(skillFile).isFile()) throw new ValueError(`${shownDir} holds no SKILL.md, so it is no skill; name the skill's folder with --path`);
  const fields = frontmatterOf(readFileSync(skillFile, "utf8"), shown);
  const name = fields.name;
  if (typeof name !== "string" || !isSkillName(name)) {
    throw new ValueError(`${shown}'s name must be lowercase letters, digits and single hyphens, as a skill's folder is named, got ${JSON.stringify(name ?? null)}`);
  }
  if (hosts.some((host) => host.isTmbSkill(skillFile))) throw new ValueError(`${shown} carries tmb's mark, so it is one of tmb's own skills, which tmb installs itself`);
  return { name, files: filesOf(dir), allowedTools: allowedToolsOf(fields["allowed-tools"]), dir };
}

/** Runs `use` on a fresh temporary folder, which is removed afterwards whatever happens. */
function inTemporaryFolder<T>(use: (dir: string) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), "tmb-published-skill-"));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Vets the skill in folder `folder` (the root when left out) of the git repository `url` at `ref`
 * (HEAD when left out). Reads only: records nothing, copies nothing, and removes what it fetched.
 * Refuses a failed fetch, a bad ref, and a folder with no SKILL.md, a bad name or tmb's mark.
 */
export function vetPublishedSkill(hosts: readonly ProjectSkillHost[], url: string, folder?: string, ref?: string): PublishedSkillVet {
  const source = urlOf(url);
  const inRepo = folderOf(folder);
  const wanted = ref === undefined || ref.trim() === "" ? "HEAD" : ref.trim();
  if (wanted.startsWith("-")) throw new ValueError(`a ref does not start with "-", got ${JSON.stringify(ref)}`);
  const shown = withoutCredentials(source);
  return inTemporaryFolder((dir) => {
    const commit = fetchCommit(dir, source, wanted);
    const checked = checkFolder(dir, inRepo, hosts);
    return { tier: "unlisted", name: checked.name, url: shown, path: inRepo, commit, files: checked.files, allowedTools: checked.allowedTools, install: installCommand(checked.name, { url: shown, path: inRepo, commit }) };
  });
}

/** The row in force of the skill `name` from `url` at `place`, its folder and commit; the two addresses are compared without their credentials. */
function heldFrom(store: Store, name: string, url: string, place: string): Extension | undefined {
  const address = withoutCredentials(url);
  return store
    .listExtensions({ kind: "skill" })
    .find(({ name: held, state, source }) => held === name && state !== "removed" && source !== null && source.endsWith(place) && withoutCredentials(source.slice(0, -place.length)) === address);
}

/**
 * Installs the published skill `name` from `from`, pinned to its commit, in each folder `hosts` read it
 * from, each kept out of git, and attaches it to `roles`. Fetches that commit, checks the folder as the
 * vet does and that its name is `name`, and records one row. The same source and commit installed
 * already has its roles replaced and the folders that lack it filled, from a copy on disk that is
 * unedited or else from the source; a copy edited since stays as it is. Refused, with nothing recorded
 * and nothing left on disk, when another source holds the name, a folder the record does not hold is
 * there, the fetch fails, the commit is not in the repository, the folder fails the check or a copy fails.
 */
export function installPublishedSkill(store: Store, hosts: readonly ProjectSkillHost[], projectDir: string, name: string, roles: readonly string[], from: PublishedSkillSource, actor: Actor): ProjectSkill {
  const skill = skillNameOf(name);
  const attached = attachableRoles(store, roles);
  const url = urlOf(from.url);
  const inRepo = folderOf(from.path);
  const commit = commitOf(from.commit);
  const held = heldFrom(store, skill, url, `#${inRepo}@${commit}`) ?? null;
  // An older tmb recorded the address as it was typed; its row stays the skill's one row.
  const source = held?.source ?? publishedSkillSource(url, inRepo, commit);
  refuseHeldName(store, skill, source);

  const targets = skillTargets(hosts, projectDir, skill);
  const holding = held === null ? [] : heldFolders(held, targets);
  const approved = held === null ? null : sha256Of(held);
  const installed = held?.state === "installed";
  for (const { relative, folder } of targets.filter((target) => isThere(target.folder))) {
    // Only an installed row vouches for a folder: a removed or broken one's may be the user's by now (Edge case 8).
    if (installed && (holding.includes(relative) || (approved !== null && hashOnDisk(folder) === approved))) continue;
    throw new ValueError(`${relative} is there already and no installed skill holds it; move it away, or install it as a project skill`);
  }

  const add = targets.filter(({ folder }) => !isThere(folder)).map(({ folder }) => folder);
  const elsewhere = holding.filter((relative) => isThere(copyFolder(projectDir, relative)));
  const copies = withFolders(targets.map(({ relative }) => relative), elsewhere);
  const record = (sha256: string | null) => recordInstalled(store, held, { name: skill, source, attachments: [{ roles: attached, commit, ...(sha256 === null ? {} : { sha256 }), copies }] }, actor);
  if (installed && add.length === 0) return record(approved);
  const place = (dir: string, sha256: string) => placeCopies({ projectDir, from: dir, add, keepOutOfGit: true }, () => record(sha256));
  if (installed && approved !== null) {
    const intact = copies.map((relative) => copyFolder(projectDir, relative)).find((folder) => hashOnDisk(folder) === approved);
    if (intact !== undefined) return place(intact, approved);
  }
  return inTemporaryFolder((dir) => {
    const fetched = fetchCommit(dir, url, commit);
    if (fetched !== commit) throw new ValueError(`${withoutCredentials(url)} resolved ${commit} to ${fetched}; install the commit the vet printed`);
    const checked = checkFolder(dir, inRepo, hosts);
    if (checked.name !== skill) throw new ValueError(`the skill at this source is named ${checked.name}, not ${skill}; install it as ${checked.name}`);
    const sha256 = filesHash(checked.dir, checked.files);
    if (installed && approved !== null && sha256 !== approved) throw new ValueError(`the files at ${commit} are not the ones approved before; remove ${skill}, then vet and install it again`);
    return place(checked.dir, sha256);
  });
}
