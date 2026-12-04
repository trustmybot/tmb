// A published skill (trustmybot/tmb#112, docs/flows/4_EXTENDING.md "A published skill from git"): a
// folder holding a SKILL.md in a git repository. The Human vets it, which reads only, then installs
// it pinned to the commit the vet showed. tmb fetches it with git into a temporary folder, copies the
// folder into the host's project skill folder, keeps it out of git through `.git/info/exclude`, and
// records one `extensions` row whose source is `<url>#<path>@<sha>` and whose attachments hold the
// roles, the commit and a hash of the files. Where the folder goes and what tmb's mark is are the
// host's, as for a project skill.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitFailure, runGit, runningName } from "../platform/index.ts";
import { type Actor, type Store, ValueError } from "../record/index.ts";
import {
  attachableRoles,
  isSkillName,
  PROJECT_SKILL_SOURCE,
  type ProjectSkill,
  type ProjectSkillHost,
  type ProjectSkillRemoval,
  refuseHeldName,
  removeProjectSkill,
  removeSkillFolder,
  skillNameOf,
  viewOf,
  withRoles,
} from "./project-skills.ts";

/** Where a published skill is: its repository, the folder in it ("" for the root), and the commit. */
export type PublishedSkillSource = { url: string; path?: string; commit: string };

/** One file of a published skill's folder: its path in the folder, with `/` separators, and its size in bytes. */
export type PublishedSkillFile = { path: string; size: number };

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
  files: PublishedSkillFile[];
  /** The frontmatter's `allowed-tools` as written; null when it has none. */
  allowedTools: string | null;
  /** The install command, pinned to the commit; the Human names the roles. */
  install: string;
};

/** A full commit sha, SHA-1 or SHA-256, as an install is pinned to. */
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** git never asks for a password on a terminal here: a source that needs one fails with git's error. */
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0" };

/** The source an installed published skill is recorded under. */
export function publishedSkillSource(url: string, folder: string, commit: string): string {
  return `${url}#${folder}@${commit}`;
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

/** A word as a shell reads it back: quoted when it holds anything but plain characters. */
export function shellWord(word: string): string {
  return /^[\w./:@%+=,~-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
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
  git(["fetch", "-q", "--depth", "1", "--no-tags", url, ref], `fetching ${ref} from ${url}`);
  const commit = git(["rev-parse", "--verify", "FETCH_HEAD^{commit}"], `resolving ${ref}`);
  git(["-c", "advice.detachedHead=false", "checkout", "-q", "--detach", commit], `checking out ${commit}`);
  return commit;
}

/** Each file of `folder`, sorted by path, leaving out git's own folder. Refuses a link, which could point outside it. */
function filesOf(folder: string): PublishedSkillFile[] {
  const files: PublishedSkillFile[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === ".git") continue;
      const full = path.join(dir, entry);
      const shown = prefix === "" ? entry : `${prefix}/${entry}`;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) throw new ValueError(`${shown} is a link; a published skill's folder holds files only, so nothing outside it is copied`);
      if (stat.isDirectory()) walk(full, shown);
      else if (stat.isFile()) files.push({ path: shown, size: stat.size });
    }
  };
  walk(folder, "");
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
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

/** True when `file` is a symbolic link, whether or not what it points at exists. */
function isLink(file: string): boolean {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

type CheckedFolder = { name: string; files: PublishedSkillFile[]; allowedTools: string | null; dir: string };

/**
 * Checks the fetched folder `folder` of the checkout `root`: it holds a SKILL.md whose frontmatter
 * name is a valid skill name and which carries no tmb mark.
 */
function checkFolder(root: string, folder: string, host: ProjectSkillHost): CheckedFolder {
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
  if (host.isTmbSkill(skillFile)) throw new ValueError(`${shown} carries tmb's mark, so it is one of tmb's own skills, which tmb installs itself`);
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

/** The sha256 over the files, sorted by path: each file's path, a NUL, its bytes, and a NUL. */
function filesHash(dir: string, files: readonly PublishedSkillFile[]): string {
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(`${file.path}\0`);
    hash.update(readFileSync(path.join(dir, ...file.path.split("/"))));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Vets the skill in folder `folder` (the root when left out) of the git repository `url` at `ref`
 * (HEAD when left out). Reads only: records nothing, copies nothing, and removes what it fetched.
 * Refuses a failed fetch, a bad ref, and a folder with no SKILL.md, a bad name or tmb's mark.
 */
export function vetPublishedSkill(host: ProjectSkillHost, url: string, folder?: string, ref?: string): PublishedSkillVet {
  const source = urlOf(url);
  const inRepo = folderOf(folder);
  const wanted = ref === undefined || ref.trim() === "" ? "HEAD" : ref.trim();
  if (wanted.startsWith("-")) throw new ValueError(`a ref does not start with "-", got ${JSON.stringify(ref)}`);
  return inTemporaryFolder((dir) => {
    const commit = fetchCommit(dir, source, wanted);
    const checked = checkFolder(dir, inRepo, host);
    const install = [runningName(), "skill", "install", checked.name, "--role", "<role>", "--from", shellWord(source), ...(inRepo === "" ? [] : ["--path", shellWord(inRepo)]), "--commit", commit];
    return { tier: "unlisted", name: checked.name, url: source, path: inRepo, commit, files: checked.files, allowedTools: checked.allowedTools, install: install.join(" ") };
  });
}

/** The project's `.git/info/exclude`, as git names it, so a worktree's is its repository's. */
function excludeFileOf(projectDir: string): string {
  const result = runGit(projectDir, ["rev-parse", "--git-path", "info/exclude"], GIT_ENV);
  if (!result.ok) throw new ValueError(`the project is not in a git repository, so a published skill cannot be kept out of git: ${gitFailure(result)}`);
  return path.resolve(projectDir, result.stdout);
}

/**
 * The line that keeps `folder` out of git: its path from the repository's top level, between slashes.
 * git reads `info/exclude` from the top level, so a project in a subfolder of its repository puts
 * that subfolder, as `git rev-parse --show-prefix` names it, before the folder's path in the project.
 */
function excludeLineOf(projectDir: string, folder: string): string {
  const relative = path.relative(projectDir, folder);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) throw new ValueError(`the host's skill folder ${folder} is outside the project, so it cannot be kept out of its git`);
  const prefix = runGit(projectDir, ["rev-parse", "--show-prefix"], GIT_ENV);
  if (!prefix.ok) throw new ValueError(`the project is not in a git repository, so a published skill cannot be kept out of git: ${gitFailure(prefix)}`);
  return `/${gitignoreLiteral(`${prefix.stdout}${relative.split(path.sep).join("/")}`)}/`;
}

/**
 * `text` as a gitignore pattern that matches only itself: each backslash, `*`, `?` and `[` escaped
 * with a backslash, per gitignore(5), and a leading `!` or `#` too. A project in `mono/pk[g]` is then kept
 * out of git, and its remove finds the same line.
 */
function gitignoreLiteral(text: string): string {
  return text.replace(/[\\*?[]/g, "\\$&").replace(/^[!#]/, "\\$&");
}

function readLines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
}

/** Adds `line` to the exclude file once; true when it was not there before. */
function addExcludeLine(file: string, line: string): boolean {
  const lines = readLines(file);
  if (lines.includes(line)) return false;
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
  return true;
}

/** Takes every copy of `line` out of the exclude file; one with none is left as it is. */
function removeExcludeLine(file: string, line: string): void {
  const lines = readLines(file);
  if (!lines.includes(line)) return;
  writeFileSync(file, lines.filter((each) => each !== line).join("\n"));
}

/** Copies the vetted files of `from` into `to`, which must not exist yet. */
function copyFiles(from: string, to: string, files: readonly PublishedSkillFile[]): void {
  mkdirSync(to, { recursive: true });
  for (const file of files) {
    const target = path.join(to, ...file.path.split("/"));
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(from, ...file.path.split("/")), target);
  }
}

/**
 * Installs the published skill `name` from `from`, pinned to its commit, and attaches it to `roles`.
 * Fetches that commit, checks the folder as the vet does and that its name is `name`, copies it into
 * the host's project skill folder, adds the folder to `.git/info/exclude`, and records one row. The
 * same source and commit installed already only has its roles replaced, with nothing fetched. Refused,
 * with nothing recorded and no folder left, when another source holds the name, the fetch fails, the
 * commit is not in the repository, the folder fails the check or the copy fails.
 */
export function installPublishedSkill(store: Store, host: ProjectSkillHost, projectDir: string, name: string, roles: readonly string[], from: PublishedSkillSource, actor: Actor): ProjectSkill {
  const skill = skillNameOf(name);
  const attached = attachableRoles(store, roles);
  const url = urlOf(from.url);
  const inRepo = folderOf(from.path);
  const commit = commitOf(from.commit);
  const source = publishedSkillSource(url, inRepo, commit);
  refuseHeldName(store, skill, source);
  const held = store.findExtension("skill", skill, source);
  if (held !== null && held.state === "installed") {
    store.setExtensionAttachments(held.id, withRoles(held, attached), actor);
    return viewOf(store.getExtension(held.id)!);
  }
  const folder = path.dirname(host.skillFile(projectDir, skill));
  const excludeFile = excludeFileOf(projectDir);
  const excludeLine = excludeLineOf(projectDir, folder);
  // No installed row holds the folder here (that case returned above), so whatever is there is not
  // this install's to replace, even with a removed or broken row for the same source (Edge case 8).
  if (existsSync(folder) || isLink(folder)) {
    throw new ValueError(`${path.relative(projectDir, folder)} is there already and no installed skill holds it; move it away, or install it as a project skill`);
  }
  return inTemporaryFolder((dir) => {
    const fetched = fetchCommit(dir, url, commit);
    if (fetched !== commit) throw new ValueError(`${url} resolved ${commit} to ${fetched}; install the commit the vet printed`);
    const checked = checkFolder(dir, inRepo, host);
    if (checked.name !== skill) throw new ValueError(`the skill at this source is named ${checked.name}, not ${skill}; install it as ${checked.name}`);
    const sha256 = filesHash(checked.dir, checked.files);
    let added = false;
    let copied = false;
    try {
      if (existsSync(folder) || isLink(folder)) throw new ValueError(`${path.relative(projectDir, folder)} appeared while the skill was fetched; move it away and install again`);
      copied = true;
      copyFiles(checked.dir, folder, checked.files);
      added = addExcludeLine(excludeFile, excludeLine);
      return viewOf(store.recordExtensionInstall({ kind: "skill", name: skill, source, attachments: [{ roles: attached, commit, sha256 }] }, actor));
    } catch (error) {
      if (copied) rmSync(folder, { recursive: true, force: true });
      if (added) removeExcludeLine(excludeFile, excludeLine);
      if (error instanceof ValueError) throw error;
      throw new ValueError(`copying the skill into ${folder} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}

/**
 * Removes the installed skill `name`, whatever its source: a project skill as `removeProjectSkill`
 * does, a published one by deleting its folder and its `.git/info/exclude` line, then marking its
 * row removed. A failed delete marks the row broken. Refuses a name no skill in force holds.
 */
export function removeSkill(store: Store, host: ProjectSkillHost, projectDir: string, name: string, actor: Actor): ProjectSkillRemoval {
  const skill = skillNameOf(name);
  const held = store.listExtensions({ kind: "skill" }).find((extension) => extension.name === skill && extension.state !== "removed");
  if (held === undefined || held.source === PROJECT_SKILL_SOURCE) return removeProjectSkill(store, host, projectDir, skill, actor);
  const folder = path.dirname(host.skillFile(projectDir, skill));
  return removeSkillFolder(store, held.id, folder, actor, () => removeExcludeLine(excludeFileOf(projectDir), excludeLineOf(projectDir, folder)));
}
